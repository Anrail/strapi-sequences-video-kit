/** Runs one ffmpeg process: progress, priority, cancellation and errors (spec section 6). */
import { spawn as spawnProcess, type SpawnOptions } from 'node:child_process';
import { setPriority as setProcessPriority } from 'node:os';
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { CancelledError, FfmpegError } from '../errors';

/** The part of `ChildProcess` the processor uses. */
export interface ChildLike {
  pid?: number | undefined;
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
  on(event: 'close', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
}

export type SpawnFn = (command: string, args: string[], options: SpawnOptions) => ChildLike;

const STDERR_TAIL_BYTES = 4096;

export const defaultSpawn: SpawnFn = (command, args, options) =>
  spawnProcess(command, args, options);

/** Keeps the last 4096 bytes of a stream; the returned function reads them. */
export const collectTail = (stream: Readable | null): (() => string) => {
  let tail = Buffer.alloc(0);
  stream?.on('data', (chunk: Buffer) => {
    tail = Buffer.concat([tail, chunk]).subarray(-STDERR_TAIL_BYTES);
  });
  return () => tail.toString('utf8');
};

/** Turns the `-progress` output into percents of `totalFrames`, each reported once. */
const progressParser = (totalFrames: number, onProgress: (percent: number) => void) => {
  const decoder = new StringDecoder('utf8');
  let rest = '';
  let sent: number | undefined;
  const report = (percent: number) => {
    if (percent === sent) return;
    sent = percent;
    onProgress(percent);
  };
  return (chunk: Buffer) => {
    const lines = (rest + decoder.write(chunk)).split('\n');
    rest = lines.pop() ?? '';
    if (totalFrames <= 0) return;
    for (const line of lines.map((text) => text.trim())) {
      const frame = /^frame=\s*(\d+)$/.exec(line);
      if (frame) report(Math.min(100, Math.floor((Number(frame[1]) * 100) / totalFrames)));
      else if (line === 'progress=end') report(100);
    }
  };
};

export const runFfmpeg = ({
  bin,
  args,
  totalFrames,
  nice,
  onProgress,
  signal,
  spawn = defaultSpawn,
  setPriority = setProcessPriority,
}: {
  bin: string;
  args: string[];
  /** Expected output frame count; 0 or less turns progress off. */
  totalFrames: number;
  nice?: number;
  onProgress?: (percent: number) => void;
  signal?: AbortSignal;
  spawn?: SpawnFn;
  setPriority?: (pid: number, priority: number) => void;
}): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new CancelledError());
      return;
    }
    const startError = (error: unknown) =>
      new FfmpegError(`cannot run ${bin}: ${(error as Error).message}`, {
        retryable: false,
        code: null,
        stderrTail: '',
      });

    let child: ChildLike;
    try {
      // Global options go first: ffmpeg ignores the trailing ones.
      child = spawn(bin, ['-nostats', '-progress', 'pipe:1', ...args], {
        stdio: 'pipe',
        windowsHide: true,
      });
    } catch (error) {
      reject(startError(error));
      return;
    }

    if (nice !== undefined && child.pid !== undefined) {
      try {
        setPriority(child.pid, nice);
      } catch {
        // Not every system allows it; the encode runs at the normal priority then.
      }
    }

    // stdout is always read, so that a full pipe never blocks ffmpeg.
    child.stdout?.on('data', progressParser(totalFrames, onProgress ?? (() => {})));
    const stderrTail = collectTail(child.stderr);

    const abort = () => child.kill('SIGTERM');
    signal?.addEventListener('abort', abort, { once: true });
    const cleanUp = () => signal?.removeEventListener('abort', abort);

    child.on('error', (error) => {
      // After an abort the `close` event settles the run.
      if (signal?.aborted) return;
      cleanUp();
      reject(startError(error));
    });
    child.on('close', (code) => {
      cleanUp();
      if (signal?.aborted) reject(new CancelledError());
      else if (code === 0) resolve();
      else {
        const tail = stderrTail();
        reject(
          new FfmpegError(`${bin} exited with code ${code}: ${tail}`, {
            retryable: true,
            code,
            stderrTail: tail,
          })
        );
      }
    });
  });
