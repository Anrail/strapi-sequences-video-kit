import { execFile as nodeExecFile } from 'node:child_process';
import type { Core } from '@strapi/strapi';
import { PROTOCOL } from 'sequences-video-kit-processor/protocol';

import { getConfig, type ResolvedConfig } from '../config';
import { PLUGIN_ID } from '../constants';
import type { ProcessorMode } from '../core/settings';
import { checkWorkDir, type WorkDirCheck } from '../core/workdir';

const DOCTOR_TIMEOUT_MS = 15000;
const DOCTOR_TTL_MS = 60000;
const DEFAULT_SIZE_LIMIT = 1000000000;
const MAX_ERROR_LENGTH = 500;

export type ExecFile = (
  file: string,
  args: string[],
  options: { timeout: number; env: NodeJS.ProcessEnv },
  callback: (error: Error | null, stdout: string, stderr: string) => void
) => void;

interface Tool {
  ok: boolean;
  version?: string;
}

interface Encoders {
  libx264: boolean;
  libx265: boolean;
  aac: boolean;
}

interface Doctor {
  processor: {
    ok: boolean;
    command: string[];
    version?: string;
    protocol?: { min: number; max: number };
    error?: string;
  };
  ffmpeg: Tool;
  ffprobe: Tool;
  encoders: Encoders;
}

export interface LastWorker {
  processorId: string;
  processor: string;
  at: string;
}

export interface Status extends Doctor {
  processorMode: ProcessorMode;
  protocolOk: boolean;
  workDir: WorkDirCheck & { path: string | null };
  sizeLimit: number;
  maxMasterBytes: number;
  provider: string;
  lastWorker: LastWorker | null;
  /** `server.url`, else the origin of the request: the `--server` of the worker's commands. */
  serverUrl: string;
}

/** The JSON of `svk doctor --json` (spec 6). */
interface Report {
  processor: string;
  protocol: { min: number; max: number };
  ffmpeg?: string | null;
  ffprobe?: string | null;
  encoders?: Partial<Encoders>;
}

const parseReport = (stdout: string): Report | undefined => {
  try {
    const report = JSON.parse(stdout);
    const isReport =
      typeof report?.processor === 'string' &&
      Number.isInteger(report.protocol?.min) &&
      Number.isInteger(report.protocol?.max);
    return isReport ? report : undefined;
  } catch {
    return undefined;
  }
};

const tool = (version: string | null | undefined): Tool =>
  version ? { ok: true, version } : { ok: false };

const failedDoctor = (command: string[], error: string): Doctor => ({
  processor: { ok: false, command, error },
  ffmpeg: { ok: false },
  ffprobe: { ok: false },
  encoders: { libx264: false, libx265: false, aac: false },
});

const runDoctor = (config: ResolvedConfig, execFile: ExecFile): Promise<Doctor> => {
  const command = config.processorCommand;
  if (command.length === 0) {
    return Promise.resolve(
      failedDoctor(
        command,
        'the processor was not found: install sequences-video-kit-processor ' +
          'or set SVK_PROCESSOR_COMMAND'
      )
    );
  }

  const [file, ...args] = command;
  const options = {
    timeout: DOCTOR_TIMEOUT_MS,
    env: { ...process.env, SVK_FFMPEG: config.ffmpegPath, SVK_FFPROBE: config.ffprobePath },
  };
  // The head: a crash of Node names its error before the stack.
  const failure = (reason: string) =>
    failedDoctor(command, `svk doctor failed: ${reason.trim().slice(0, MAX_ERROR_LENGTH)}`);

  return new Promise<Doctor>((resolve) => {
    execFile(file, [...args, 'doctor', '--json'], options, (error, stdout, stderr) => {
      if ((error as { killed?: boolean } | null)?.killed) {
        const seconds = DOCTOR_TIMEOUT_MS / 1000;
        resolve(failedDoctor(command, `svk doctor timed out after ${seconds} s`));
        return;
      }
      // The doctor exits non-zero when ffmpeg is missing but still prints its report.
      const report = parseReport(stdout);
      if (!report) {
        resolve(
          error
            ? failure(stderr.trim() || error.message)
            : failedDoctor(command, 'svk doctor did not print a JSON report')
        );
        return;
      }
      resolve({
        processor: { ok: true, command, version: report.processor, protocol: report.protocol },
        ffmpeg: tool(report.ffmpeg),
        ffprobe: tool(report.ffprobe),
        encoders: {
          libx264: report.encoders?.libx264 === true,
          libx265: report.encoders?.libx265 === true,
          aac: report.encoders?.aac === true,
        },
      });
    });
  }).catch((error: Error) => failure(error.message));
};

const defaultExecFile: ExecFile = (file, args, options, callback) => {
  nodeExecFile(file, args, options, callback);
};

interface Dependencies {
  strapi: Core.Strapi;
  execFile?: ExecFile;
  now?: () => number;
}

const status = ({ strapi, execFile = defaultExecFile, now = Date.now }: Dependencies) => {
  let cache: { time: number; doctor: Promise<Doctor> } | undefined;

  /** One run per minute; concurrent calls share it. */
  const doctor = (config: ResolvedConfig) => {
    if (!cache || now() - cache.time >= DOCTOR_TTL_MS) {
      cache = { time: now(), doctor: runDoctor(config, execFile) };
    }
    return cache.doctor;
  };

  return {
    async status(): Promise<Status> {
      const config = getConfig(strapi);
      const upload = strapi.config.get('plugin::upload') as
        { sizeLimit?: number; provider?: string } | undefined;
      const [settings, report, workDir, lastWorker] = await Promise.all([
        strapi.plugin(PLUGIN_ID).service('settings').get(),
        doctor(config),
        checkWorkDir({ workDir: config.workDir, appRoot: strapi.dirs.app.root }),
        // Informational: a store that fails to read never fails the status.
        strapi
          .store({ type: 'plugin', name: PLUGIN_ID })
          .get({ key: 'worker' })
          .then((value: LastWorker | null) => value ?? null)
          .catch(() => null),
      ]);
      const { protocol } = report.processor;
      // The same choice as the run command of a job (`assets.get`).
      const serverUrl =
        (strapi.config.get('server.url') as string | undefined) ||
        (strapi.requestContext?.get()?.request.origin ?? '');

      return {
        processorMode: settings.processorMode,
        ...report,
        protocolOk:
          protocol !== undefined && protocol.min <= PROTOCOL.max && protocol.max >= PROTOCOL.min,
        workDir: { path: config.workDir, ...workDir },
        sizeLimit: upload?.sizeLimit ?? DEFAULT_SIZE_LIMIT,
        maxMasterBytes: config.maxMasterBytes,
        provider: upload?.provider || 'local',
        lastWorker,
        serverUrl: serverUrl.replace(/\/+$/, ''),
      };
    },
  };
};

export default status;
