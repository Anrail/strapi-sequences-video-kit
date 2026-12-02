/** Encodes one job into a bundle directory (spec sections 6 and 7). */
import { createWriteStream } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { encodeAf } from './af/encode';
import type { readSamples } from './af/samples';
import { describeFile, writeBundle } from './bundle';
import { CancelledError, SvkError } from './errors';
import { silentEmitter, type Emit } from './events';
import { mp4Args, outputSize, posterArgs, shouldSkip } from './ffmpeg/args';
import { probe as probeFile, type ProbeResult } from './ffmpeg/probe';
import { runFfmpeg } from './ffmpeg/run';
import { encodeHls } from './hls/encode';
import {
  PROTOCOL,
  type Bundle,
  type BundleOutput,
  type JobSpec,
  type Output,
  type PosterOutput,
  type Probe,
} from './protocol';
import { PROCESSOR_VERSION } from './version';

export interface EncodeTools {
  ffmpeg: string;
  ffprobe: string;
  ffmpegVersion: string;
}

export interface EncodeDeps {
  run?: typeof runFfmpeg;
  read?: typeof readSamples;
  probe?: typeof probeFile;
  download?: (url: string, file: string, signal?: AbortSignal) => Promise<void>;
}

export interface EncodeResult {
  bundle: Bundle | null;
  bundlePath: string | null;
  status: 'ok' | 'partial' | 'failed';
}

/** Client errors do not go away on a retry, except a timeout and a rate limit. */
const isPermanentStatus = (status: number) =>
  status >= 400 && status < 500 && status !== 408 && status !== 429;

const downloadFile = async (url: string, file: string, signal?: AbortSignal): Promise<void> => {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new SvkError(`cannot download the source: HTTP ${response.status}`, {
      retryable: !isPermanentStatus(response.status),
    });
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file), { signal });
};

/** The local file to encode: `sourcePath`, or a downloaded copy of `source.url`. */
const resolveInput = async ({
  spec,
  sourcePath,
  tmpDir,
  signal,
  download,
}: {
  spec: JobSpec;
  sourcePath?: string;
  tmpDir: string;
  signal?: AbortSignal;
  download: NonNullable<EncodeDeps['download']>;
}): Promise<string> => {
  if (sourcePath !== undefined) return sourcePath;
  const { url } = spec.source;
  if (url === undefined || !/^https?:\/\//i.test(url)) {
    throw new SvkError('source.url must be an http(s) URL when no local source file is given', {
      retryable: false,
    });
  }
  const file = join(tmpDir, 'source');
  await download(url, file, signal);
  return file;
};

const removeDir = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 3 });

const emptyDir = async (dir: string) => {
  for (const name of await readdir(dir)) await removeDir(join(dir, name));
};

export const encodeJob = async ({
  spec,
  outDir,
  sourcePath,
  tools,
  emit = silentEmitter,
  signal,
  deps = {},
}: {
  spec: JobSpec;
  outDir: string;
  sourcePath?: string;
  tools: EncodeTools;
  emit?: Emit;
  signal?: AbortSignal;
  deps?: EncodeDeps;
}): Promise<EncodeResult> => {
  const { run = runFfmpeg, read, probe = probeFile, download = downloadFile } = deps;
  const tmpDir = join(outDir, '.tmp');
  const fps = spec.common?.fps;
  const threads = spec.limits?.threads ?? 0;
  const nice = spec.limits?.nice;

  const throwIfAborted = () => {
    if (signal?.aborted) throw new CancelledError();
  };

  const encodeOutput = async (
    output: Output,
    input: string,
    source: ProbeResult
  ): Promise<BundleOutput> => {
    const { id } = output;
    const totalFrames = fps === undefined ? source.frames : Math.round(source.duration * fps);
    const progress = (stage: 'encode' | 'pack', percent: number) =>
      emit({ event: 'progress', output: id, stage, percent });
    const dir = join(outDir, id);

    /** An output that is one file written by ffmpeg. */
    const singleFile = async (
      name: string,
      role: 'poster' | 'fallback',
      args: (file: string) => string[]
    ): Promise<BundleOutput> => {
      await mkdir(dir, { recursive: true });
      await run({
        bin: tools.ffmpeg,
        args: args(join(dir, name)),
        totalFrames,
        nice,
        signal,
        onProgress: (percent) => progress('encode', percent),
      });
      return {
        id,
        type: output.type,
        status: 'ok',
        files: [await describeFile(dir, name, role)],
      };
    };

    /** `poster.webp` and `poster-small.webp` from one ffmpeg run. */
    const encodePoster = async (
      poster: PosterOutput,
      posterInput: string,
      posterSource: ProbeResult
    ): Promise<BundleOutput> => {
      await mkdir(dir, { recursive: true });
      await run({
        bin: tools.ffmpeg,
        args: posterArgs({
          input: posterInput,
          output: poster,
          threads,
          file: join(dir, 'poster.webp'),
          smallFile: join(dir, 'poster-small.webp'),
        }),
        totalFrames,
        nice,
        signal,
        onProgress: (percent) => progress('encode', percent),
      });
      const { width, height } = outputSize(posterSource, poster.maxWidth);
      return {
        id,
        type: 'poster',
        status: 'ok',
        meta: { width, height },
        files: [
          await describeFile(dir, 'poster.webp', 'poster'),
          await describeFile(dir, 'poster-small.webp', 'poster'),
        ],
      };
    };

    switch (output.type) {
      case 'af':
        return encodeAf({
          input,
          output,
          source,
          fps,
          threads,
          nice,
          totalFrames,
          outDir,
          bin: tools.ffmpeg,
          signal,
          onProgress: progress,
          run,
          read,
        });
      case 'poster':
        return encodePoster(output, input, source);
      case 'mp4':
        return singleFile('fallback.mp4', 'fallback', (file) =>
          mp4Args({ input, output, fps, threads, file })
        );
      case 'hls':
        return encodeHls({
          input,
          output,
          source,
          threads,
          nice,
          outDir,
          bin: tools.ffmpeg,
          signal,
          onProgress: progress,
          run,
        });
    }
  };

  /** A failure of one output is recorded and the job goes on; cancellation is not. */
  const attemptOutput = async (
    output: Output,
    input: string,
    source: ProbeResult
  ): Promise<BundleOutput> => {
    const { id, type } = output;
    if (shouldSkip(output, source, spec.outputs)) {
      return { id, type, status: 'skipped', reason: 'wider than the source' };
    }
    try {
      return await encodeOutput(output, input, source);
    } catch (error) {
      if (signal?.aborted || error instanceof CancelledError) throw error;
      await removeDir(join(outDir, id));
      return { id, type, status: 'failed', reason: (error as Error).message };
    }
  };

  const encode = async (): Promise<EncodeResult> => {
    await mkdir(tmpDir, { recursive: true });
    throwIfAborted();
    emit({
      event: 'start',
      jobId: spec.jobId,
      outputs: spec.outputs.map((output) => output.id),
      processor: PROCESSOR_VERSION,
      ffmpeg: tools.ffmpegVersion,
    });

    const input = await resolveInput({ spec, sourcePath, tmpDir, signal, download });
    throwIfAborted();
    const source = await probe({ bin: tools.ffprobe, file: input });
    throwIfAborted();
    emit({ event: 'probe', ...source });

    const outputs: BundleOutput[] = [];
    for (const output of spec.outputs) {
      const result = await attemptOutput(output, input, source);
      throwIfAborted();
      outputs.push(result);
      const { status, reason } = result;
      emit({ event: 'output', output: output.id, status, ...(reason ? { reason } : {}) });
    }
    await removeDir(tmpDir);

    const failed = outputs.filter((output) => output.status === 'failed');
    if (failed.length > 0 && !outputs.some((output) => output.status === 'ok')) {
      const reasons = failed.map((output) => `${output.id}: ${output.reason}`).join('; ');
      emit({ event: 'error', message: `every output failed: ${reasons}`, retryable: true });
      return { bundle: null, bundlePath: null, status: 'failed' };
    }

    const status = failed.length > 0 ? 'partial' : 'ok';
    const { width, height, duration, frames, hasAudio } = source;
    const probed: Probe = { width, height, fps: source.fps, duration, frames, hasAudio };
    const bundle: Bundle = {
      protocol: PROTOCOL.max,
      jobId: spec.jobId,
      processor: PROCESSOR_VERSION,
      ffmpeg: tools.ffmpegVersion,
      probe: probed,
      outputs,
    };
    const bundlePath = await writeBundle(outDir, bundle);
    throwIfAborted();
    emit({ event: 'done', status, bundle: bundlePath });
    return { bundle, bundlePath, status };
  };

  try {
    return await encode();
  } catch (error) {
    if (signal?.aborted || error instanceof CancelledError) {
      await emptyDir(outDir);
      throw error instanceof CancelledError ? error : new CancelledError();
    }
    await removeDir(tmpDir);
    emit({
      event: 'error',
      message: (error as Error).message,
      retryable: error instanceof SvkError ? error.retryable : true,
    });
    throw error;
  }
};
