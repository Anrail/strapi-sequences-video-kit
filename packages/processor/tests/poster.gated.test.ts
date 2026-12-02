/** Needs a real ffmpeg with libwebp: run with `SVK_FFMPEG=<path to ffmpeg>`. */
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeJob } from '../src/encode';
import { probe } from '../src/ffmpeg/probe';
import { runFfmpeg } from '../src/ffmpeg/run';
import { validateBundle, type JobSpec } from '../src/protocol';

const TMP = join(__dirname, '..', '.tmp');

const spec = (jobId: string): JobSpec => ({
  protocol: 1,
  jobId,
  kind: 'stream',
  source: {},
  outputs: [
    {
      id: 'poster',
      type: 'poster',
      time: 1,
      maxWidth: 1920,
      smallWidth: 854,
      quality: 80,
    },
  ],
});

describe.skipIf(!process.env.SVK_FFMPEG)('poster output', () => {
  const bin = process.env.SVK_FFMPEG ?? '';
  const ffprobe = process.env.SVK_FFPROBE ?? bin.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1');
  let dir: string | undefined;

  beforeAll(async () => {
    await mkdir(TMP, { recursive: true });
    dir = await mkdtemp(join(TMP, 'poster-'));
  });

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const source = async (name: string, size: string): Promise<string> => {
    const file = join(dir!, `${name}.mp4`);
    await runFfmpeg({
      bin,
      args: [
        '-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`,
        '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', file,
      ], // prettier-ignore
      totalFrames: 60,
    });
    return file;
  };

  const encodeAndCheck = async (name: string, size: string, full: number, small: number) => {
    const outDir = join(dir!, `${name}-out`);
    await mkdir(outDir, { recursive: true });
    const result = await encodeJob({
      spec: spec(name),
      outDir,
      sourcePath: await source(name, size),
      tools: { ffmpeg: bin, ffprobe, ffmpegVersion: 'test' },
    });
    expect(result.status).toBe('ok');
    expect(validateBundle(result.bundle).ok).toBe(true);
    const [poster] = result.bundle!.outputs;
    expect(poster!.files!.map((file) => [file.name, file.role])).toEqual([
      ['poster.webp', 'poster'],
      ['poster-small.webp', 'poster'],
    ]);
    expect(poster!.meta!.width).toBe(full);

    for (const [file, width] of [
      ['poster.webp', full],
      ['poster-small.webp', small],
    ] as const) {
      const path = join(outDir, 'poster', file);
      const head = await readFile(path);
      expect(head.subarray(0, 4).toString('latin1')).toBe('RIFF');
      expect(head.subarray(8, 12).toString('latin1')).toBe('WEBP');
      expect((await probe({ bin: ffprobe, file: path })).width).toBe(width);
    }
  };

  it('writes 1280 and 854 wide posters from a 1280x720 clip', async () => {
    await encodeAndCheck('wide', '1280x720', 1280, 854);
  }, 120_000);

  it('writes both files at 640 from a 640x360 clip', async () => {
    await encodeAndCheck('narrow', '640x360', 640, 640);
  }, 120_000);
});
