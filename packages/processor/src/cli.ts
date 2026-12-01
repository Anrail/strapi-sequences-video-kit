import { mkdir, readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { encodeJob as runEncodeJob } from './encode';
import { CancelledError, ProbeError, SvkError } from './errors';
import { ndjsonEmitter, type Emit } from './events';
import { detectTools as findTools, probe as probeFile } from './ffmpeg/probe';
import { PROTOCOL, validateJobSpec, type JobSpec, type NdjsonEvent } from './protocol';
import { PROCESSOR_VERSION } from './version';

export interface Io {
  out: { write(chunk: string): unknown };
  err: { write(chunk: string): unknown };
}

/** Replaced by tests. */
export interface Deps {
  encodeJob?: typeof runEncodeJob;
  detectTools?: typeof findTools;
  probe?: typeof probeFile;
  /** Aborts the job, like SIGTERM does. */
  signal?: AbortSignal;
}

const USAGE = `Usage: svk --version
       svk doctor [--json]
       svk probe <file> [--json]
       svk encode --spec <job.json> --out <dir> [--source <path>] [--progress ndjson]
Global options: --ffmpeg <path>, --ffprobe <path>, --work-dir <dir>
`;

const OPTIONS = {
  version: { type: 'boolean', short: 'v' },
  json: { type: 'boolean' },
  spec: { type: 'string' },
  out: { type: 'string' },
  source: { type: 'string' },
  progress: { type: 'string' },
  ffmpeg: { type: 'string' },
  ffprobe: { type: 'string' },
  'work-dir': { type: 'string' },
} satisfies ParseArgsConfig['options'];

const GLOBAL_OPTIONS = ['ffmpeg', 'ffprobe', 'work-dir'];

const COMMANDS = {
  doctor: { options: ['json'], files: 0 },
  probe: { options: ['json'], files: 1 },
  encode: { options: ['spec', 'out', 'source', 'progress'], files: 0 },
};

const parse = (argv: string[]) =>
  parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: true });

type Values = ReturnType<typeof parse>['values'];

interface Context {
  values: Values;
  io: Io;
  deps: Deps;
  ffmpeg: string;
  ffprobe: string;
}

const usageError = (io: Io, message?: string): number => {
  io.err.write(message === undefined ? USAGE : `${message}\n${USAGE}`);
  return 2;
};

const doctor = async ({ values, io, deps, ffmpeg, ffprobe }: Context): Promise<number> => {
  const tools = await (deps.detectTools ?? findTools)({ ffmpeg, ffprobe });
  const versionOf = (tool: { ok: boolean; version?: string }) =>
    tool.ok ? (tool.version ?? 'unknown') : null;
  const report = {
    processor: PROCESSOR_VERSION,
    protocol: { min: PROTOCOL.min, max: PROTOCOL.max },
    ffmpeg: versionOf(tools.ffmpeg),
    ffprobe: versionOf(tools.ffprobe),
    encoders: tools.encoders,
    node: process.versions.node,
  };

  if (values.json) {
    io.out.write(`${JSON.stringify(report)}\n`);
  } else {
    const encoders = Object.entries(report.encoders)
      .map(([name, available]) => `${name} ${available ? 'yes' : 'no'}`)
      .join(', ');
    io.out.write(
      `svk ${report.processor} (protocol ${PROTOCOL.min}..${PROTOCOL.max}), node ${report.node}\n` +
        `ffmpeg: ${report.ffmpeg ?? 'not found'}\n` +
        `ffprobe: ${report.ffprobe ?? 'not found'}\n` +
        `encoders: ${encoders}\n`
    );
  }
  return tools.ffmpeg.ok && tools.encoders.libx264 ? 0 : 1;
};

const probe = async (file: string, { values, io, deps, ffprobe }: Context): Promise<number> => {
  try {
    const result = await (deps.probe ?? probeFile)({ bin: ffprobe, file });
    if (values.json) {
      io.out.write(`${JSON.stringify(result)}\n`);
    } else {
      for (const [key, value] of Object.entries(result)) io.out.write(`${key}: ${value}\n`);
    }
    return 0;
  } catch (error) {
    if (!(error instanceof ProbeError)) throw error;
    io.err.write(`${error.message}\n`);
    return 2;
  }
};

const humanLine = (event: NdjsonEvent): string => {
  switch (event.event) {
    case 'start':
      return (
        `job ${event.jobId}: ${event.outputs.join(', ')} ` +
        `(processor ${event.processor}, ffmpeg ${event.ffmpeg})`
      );
    case 'probe':
      return (
        `source: ${event.width}x${event.height}, ${event.fps} fps, ` +
        `${event.duration} s, ${event.frames} frames`
      );
    case 'progress':
      return `${event.output} ${event.stage} ${event.percent}%`;
    case 'output':
      return `${event.output}: ${event.status}${event.reason ? ` (${event.reason})` : ''}`;
    case 'log':
      return `${event.level}: ${event.message}`;
    case 'done':
      return `done: ${event.status}`;
    case 'error':
      return `error: ${event.message}`;
  }
};

/** The job spec of a file; every failure here is permanent. */
const readSpec = async (path: string): Promise<JobSpec> => {
  const invalid = (reason: string) =>
    new SvkError(`invalid job spec ${path}: ${reason}`, { retryable: false });
  let input: unknown;
  try {
    input = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw invalid((error as Error).message);
  }
  const result = validateJobSpec(input);
  if (!result.ok) throw invalid(result.errors.join('; '));
  return result.spec;
};

/** Creates the output directory; an existing one must be empty. */
const prepareOutDir = async (dir: string): Promise<void> => {
  const invalid = (reason: string) => new SvkError(`--out ${dir} ${reason}`, { retryable: false });
  try {
    await mkdir(dir, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw invalid('is not a directory');
    throw error;
  }
  if ((await readdir(dir)).length > 0) throw invalid('is not empty');
};

const encode = async ({ values, io, deps, ffmpeg, ffprobe }: Context): Promise<number> => {
  const { spec: specFile, out, source, progress } = values;
  if (specFile === undefined || out === undefined) {
    return usageError(io, 'encode needs --spec and --out');
  }
  if (progress !== undefined && progress !== 'ndjson') {
    return usageError(io, '--progress supports only ndjson');
  }

  const write: Emit =
    progress === 'ndjson'
      ? ndjsonEmitter((line) => io.out.write(line))
      : (event) => io.err.write(`${humanLine(event)}\n`);
  let errorReported = false;
  const emit: Emit = (event) => {
    if (event.event === 'error') errorReported = true;
    write(event);
  };

  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on('SIGTERM', abort);
  process.on('SIGINT', abort);
  deps.signal?.addEventListener('abort', abort, { once: true });
  if (deps.signal?.aborted) abort();

  try {
    const spec = await readSpec(specFile);
    const outDir = resolve(out);
    await prepareOutDir(outDir);
    const tools = await (deps.detectTools ?? findTools)({ ffmpeg, ffprobe });
    for (const [name, tool] of Object.entries({ ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe })) {
      if (!tool.ok) {
        throw new SvkError(`cannot run ${name} at ${tool.path}`, { retryable: false });
      }
    }

    const { status, bundlePath } = await (deps.encodeJob ?? runEncodeJob)({
      spec,
      outDir,
      sourcePath: source,
      tools: { ffmpeg, ffprobe, ffmpegVersion: tools.ffmpeg.version ?? 'unknown' },
      emit,
      signal: controller.signal,
    });
    if (progress === undefined && bundlePath !== null) io.out.write(`${bundlePath}\n`);
    return status === 'failed' ? 1 : 0;
  } catch (error) {
    if (error instanceof CancelledError) {
      io.err.write('cancelled\n');
      return 130;
    }
    const retryable = error instanceof SvkError ? error.retryable : true;
    if (!errorReported) {
      emit({ event: 'error', message: (error as Error).message, retryable });
    }
    return retryable ? 1 : 2;
  } finally {
    process.off('SIGTERM', abort);
    process.off('SIGINT', abort);
    deps.signal?.removeEventListener('abort', abort);
  }
};

/** Entry point of the `svk` command. Resolves to the process exit code. */
export async function main(
  argv: string[],
  io: Io = { out: process.stdout, err: process.stderr },
  deps: Deps = {}
): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    return usageError(io, (error as Error).message);
  }

  const { values, positionals } = parsed;
  if (values.version) {
    io.out.write(`${PROCESSOR_VERSION}\n`);
    return 0;
  }

  const [name = '', ...files] = positionals;
  if (!Object.hasOwn(COMMANDS, name)) return usageError(io);
  const command = COMMANDS[name as keyof typeof COMMANDS];
  const allowed = [...command.options, ...GLOBAL_OPTIONS];
  const extra = Object.keys(values).find((option) => !allowed.includes(option));
  if (extra !== undefined) return usageError(io, `${name} does not take --${extra}`);
  if (files.length !== command.files) return usageError(io);

  const context: Context = {
    values,
    io,
    deps,
    ffmpeg: values.ffmpeg || process.env.SVK_FFMPEG || 'ffmpeg',
    ffprobe: values.ffprobe || process.env.SVK_FFPROBE || 'ffprobe',
  };
  try {
    if (name === 'doctor') return await doctor(context);
    if (name === 'probe') return await probe(files[0]!, context);
    return await encode(context);
  } catch (error) {
    io.err.write(`${(error as Error).message}\n`);
    return 1;
  }
}
