import { execFile as nodeExecFile } from 'node:child_process';

import type { ResolvedConfig } from '../config';

export type ExecFile = (
  file: string,
  args: string[],
  options: { timeout: number; env: NodeJS.ProcessEnv },
  callback: (error: Error | null, stdout: string, stderr: string) => void
) => void;

export interface ProcessorResult {
  code: number;
  stdout: string;
  stderr: string;
}

const defaultExecFile: ExecFile = (file, args, options, callback) => {
  nodeExecFile(file, args, options, callback);
};

/** The environment of `svk` (spec 3.1). */
export const processorEnv = (
  config: Pick<ResolvedConfig, 'ffmpegPath' | 'ffprobePath'>
): NodeJS.ProcessEnv => ({
  ...process.env,
  SVK_FFMPEG: config.ffmpegPath,
  SVK_FFPROBE: config.ffprobePath,
});

/** Runs `svk` to its end. A non-zero exit is a result; only a failed start throws. */
export const runProcessor = (
  command: string[],
  args: string[],
  {
    env,
    timeoutMs,
    execFile = defaultExecFile,
  }: { env: NodeJS.ProcessEnv; timeoutMs: number; execFile?: ExecFile }
): Promise<ProcessorResult> =>
  new Promise((resolve, reject) => {
    const [file, ...prefix] = command;
    if (!file) {
      reject(
        new Error(
          'the processor was not found: install sequences-video-kit-processor ' +
            'or set SVK_PROCESSOR_COMMAND'
        )
      );
      return;
    }
    execFile(file, [...prefix, ...args], { timeout: timeoutMs, env }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ code: 0, stdout, stderr });
        return;
      }
      const { code, killed } = error as { code?: number | string | null; killed?: boolean };
      // A string code names a system error of the start, except for too much output.
      if (typeof code === 'string' && code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
        reject(error);
        return;
      }
      resolve({
        // A process ended by a signal has no exit code.
        code: typeof code === 'number' ? code : 1,
        stdout,
        stderr: killed ? `${stderr}\ntimed out after ${timeoutMs / 1000} s` : stderr,
      });
    });
  });
