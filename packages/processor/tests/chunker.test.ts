import { mkdir, mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildManifest, createChunker } from '../src/af/chunker';
import type { Sample } from '../src/af/samples';

const TMP = join(__dirname, '..', '.tmp');

/** 40-byte samples with distinct contents and a key frame every `gop` samples. */
const samples = (count: number, gop = 3): Sample[] =>
  Array.from({ length: count }, (_, i) => ({
    data: new Uint8Array(40).fill(i + 1),
    t: i * 33333,
    key: i % gop === 0,
  }));

let dir: string;

beforeEach(async () => {
  await mkdir(TMP, { recursive: true });
  dir = await mkdtemp(join(TMP, 'chunker-'));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const run = async (input: Sample[], chunkBytes = 100) => {
  const chunker = createChunker({ chunkBytes, dir });
  for (const sample of input) await chunker.push(sample);
  return chunker.finish();
};

/** Index of the first sample of every chunk. */
const starts = (frames: { c: number }[]) =>
  frames.flatMap((frame, i) => (i === 0 || frame.c !== frames[i - 1]!.c ? [i] : []));

describe('createChunker', () => {
  it('throws when the first sample is not a key frame', async () => {
    const chunker = createChunker({ chunkBytes: 100, dir });
    await expect(chunker.push({ data: new Uint8Array(40), t: 0, key: false })).rejects.toThrow(
      'first sample is not a key frame'
    );
    expect(await readdir(dir)).toEqual([]);
  });

  it('starts a chunk only at a key frame once the chunk has reached chunkBytes', async () => {
    const { frames, chunks } = await run(samples(10));
    expect(starts(frames)).toEqual([0, 3, 6, 9]);
    expect(chunks.map((chunk) => chunk.size)).toEqual([120, 120, 120, 40]);
  });

  it('passes over a key frame while the chunk is smaller than chunkBytes', async () => {
    const { frames } = await run(samples(10), 130);
    expect(starts(frames)).toEqual([0, 6]);
  });

  it('closes a chunk that is exactly chunkBytes at the next key frame', async () => {
    const { frames } = await run(samples(10), 120);
    expect(starts(frames)).toEqual([0, 3, 6, 9]);
  });

  it('describes every frame with its chunk, offset, length, time and type', async () => {
    const { frames } = await run(samples(5));
    expect(frames).toEqual([
      { c: 0, o: 0, l: 40, t: 0, ty: 'key' },
      { c: 0, o: 40, l: 40, t: 33333, ty: 'delta' },
      { c: 0, o: 80, l: 40, t: 66666, ty: 'delta' },
      { c: 1, o: 0, l: 40, t: 99999, ty: 'key' },
      { c: 1, o: 40, l: 40, t: 133332, ty: 'delta' },
    ]);
  });

  it('writes files whose size and bytes match the samples of the chunk', async () => {
    const input = samples(10);
    const { frames, chunks } = await run(input);
    expect(chunks.map((chunk) => chunk.file)).toEqual([
      'c000.bin',
      'c001.bin',
      'c002.bin',
      'c003.bin',
    ]);
    expect((await readdir(dir)).sort()).toEqual(chunks.map((chunk) => chunk.file));
    for (const [index, chunk] of chunks.entries()) {
      const own = frames.filter((frame) => frame.c === index);
      expect(own.reduce((sum, frame) => sum + frame.l, 0)).toBe(chunk.size);
      expect((await stat(join(dir, chunk.file))).size).toBe(chunk.size);
      const expected = Buffer.concat(
        input.filter((_, i) => frames[i]!.c === index).map((sample) => sample.data)
      );
      expect((await readFile(join(dir, chunk.file))).equals(expected)).toBe(true);
    }
  });

  it('writes a chunk when the next one starts, and the last one in finish', async () => {
    const chunker = createChunker({ chunkBytes: 100, dir });
    const input = samples(4);
    for (const sample of input.slice(0, 3)) await chunker.push(sample);
    expect(await readdir(dir)).toEqual([]);
    await chunker.push(input[3]!);
    expect(await readdir(dir)).toEqual(['c000.bin']);
    await chunker.finish();
    expect((await readdir(dir)).sort()).toEqual(['c000.bin', 'c001.bin']);
  });

  it('names the files with nameOf', async () => {
    const chunker = createChunker({ chunkBytes: 100, dir, nameOf: (i) => `part-${i}.bin` });
    for (const sample of samples(4)) await chunker.push(sample);
    const { chunks } = await chunker.finish();
    expect(chunks.map((chunk) => chunk.file)).toEqual(['part-0.bin', 'part-1.bin']);
    expect((await readdir(dir)).sort()).toEqual(['part-0.bin', 'part-1.bin']);
  });
});

describe('buildManifest', () => {
  it('builds the manifest with the keys in the order of the format', async () => {
    const { chunks, frames } = await run(samples(5));
    const manifest = buildManifest({
      frames,
      chunks,
      description: 'AWQAH//h',
      fps: 30,
      height: 720,
      width: 1280,
      codec: 'avc1.64001f',
    });
    expect(Object.keys(manifest)).toEqual([
      'codec',
      'width',
      'height',
      'fps',
      'description',
      'totalFrames',
      'chunks',
      'frames',
    ]);
    expect(manifest).toEqual({
      codec: 'avc1.64001f',
      width: 1280,
      height: 720,
      fps: 30,
      description: 'AWQAH//h',
      totalFrames: 5,
      chunks,
      frames,
    });
  });
});
