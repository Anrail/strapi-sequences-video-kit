/** Produces one ActiveFrame output: encode, read the samples, write chunks and the manifest. */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describeFile } from '../bundle';
import { CancelledError } from '../errors';
import { afArgs, outputSize } from '../ffmpeg/args';
import { runFfmpeg } from '../ffmpeg/run';
import type { AfOutput, BundleFile, BundleOutput } from '../protocol';
import { buildManifest, createChunker } from './chunker';
import { readSamples } from './samples';

const MANIFEST = 'manifest.json';

export const encodeAf = async ({
  input,
  output,
  source,
  fps,
  threads,
  nice,
  totalFrames = 0,
  outDir,
  bin,
  signal,
  onProgress,
  run = runFfmpeg,
  read = readSamples,
}: {
  input: string;
  output: AfOutput;
  /** Frame size of the input. */
  source: { width: number; height: number };
  fps?: number;
  threads: number;
  nice?: number;
  /** Expected output frame count; without it the encode stage reports no progress. */
  totalFrames?: number;
  outDir: string;
  bin: string;
  signal?: AbortSignal;
  onProgress?: (stage: 'encode' | 'pack', percent: number) => void;
  run?: typeof runFfmpeg;
  read?: typeof readSamples;
}): Promise<BundleOutput> => {
  const tmpDir = join(outDir, '.tmp');
  const dir = join(outDir, output.id);
  const tmpFile = join(tmpDir, `${output.id}.mp4`);
  await mkdir(tmpDir, { recursive: true });
  await mkdir(dir, { recursive: true });

  const size = outputSize(source, output.maxWidth);
  await run({
    bin,
    args: afArgs({ input, output, size, fps, threads, tmpFile }),
    totalFrames,
    nice,
    signal,
    onProgress: (percent) => onProgress?.('encode', percent),
  });

  onProgress?.('pack', 0);
  const track = await read(tmpFile);
  const chunker = createChunker({ chunkBytes: output.chunkBytes, dir });
  for await (const sample of track.samples) {
    if (signal?.aborted) throw new CancelledError();
    await chunker.push(sample);
  }
  const manifest = buildManifest({
    codec: track.codec,
    width: track.width,
    height: track.height,
    fps: fps ?? Math.round(track.measuredFps),
    description: track.description,
    ...(await chunker.finish()),
  });
  await writeFile(join(dir, MANIFEST), JSON.stringify(manifest));
  await rm(tmpFile, { force: true });

  const names = manifest.chunks.map((chunk) => chunk.file);
  const files: BundleFile[] = [];
  for (const name of names) files.push(await describeFile(dir, name, 'chunk'));
  files.push(await describeFile(dir, MANIFEST, 'af-manifest', names));
  onProgress?.('pack', 100);

  return {
    id: output.id,
    type: 'af',
    status: 'ok',
    meta: {
      width: manifest.width,
      height: manifest.height,
      codec: manifest.codec,
      fps: manifest.fps,
      totalFrames: manifest.totalFrames,
      bytes: files.reduce((sum, file) => sum + file.bytes, 0),
    },
    files,
  };
};
