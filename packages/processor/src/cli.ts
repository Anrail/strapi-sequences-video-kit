import { mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { encodeJob as runEncodeJob } from './encode';
import { CancelledError, ProbeError, SvkError } from './errors';
import { humanLine, ndjsonEmitter, type Emit } from './events';
import { detectTools as findTools, probe as probeFile } from './ffmpeg/probe';
import { PROTOCOL, validateJobSpec, type JobSpec, type RunEvent } from './protocol';
import { PROCESSOR_VERSION } from './version';
import { createClient, HttpError } from './worker/client';
import { runJob, type RunDeps } from './worker/run';

export interface Io {
  out: { write(chunk: string): unknown };
  err: { write(chunk: string): unknown };
}

/** Replaced by tests. */
export interface Deps extends Pick<RunDeps, 'worker'> {
  encodeJob?: typeof runEncodeJob;
  detectTools?: typeof findTools;
  probe?: typeof probeFile;
  /** Aborts the job, like SIGTERM does. */
  signal?: AbortSignal;
}

const USAGE = `Usage: svk --version
       svk doctor [--json] [--server <url>] [--token-file <path>]
       svk probe <file> [--json]
       svk encode --spec <job.json> --out <dir> [--source <path>] [--progress ndjson]
       svk run --job <id> [--server <url>] [--source <path>] [--json] [--token-file <path>]
       svk help [command]   (also: svk <command> --help; svk run --help lists everything)
Global options: --ffmpeg <path>, --ffprobe <path>, --work-dir <dir>
run reads the token from --token-file or SVK_TOKEN and the server from --server or SVK_SERVER.
run exits 0 published, 1 retryable, 2 failed, 3 setup, 4 not claimable, 130 cancelled.
`;

/** `svk run --help`: all an agent needs, without reading the source. */
const RUN_HELP = `svk run - run one queued Video Kit job of a Strapi project in local-cli mode.
It claims the job, downloads the master, encodes it, uploads the bundle and waits for publishing.

Usage:
  svk run --job <id> [--server <url>] [--source <path>] [--json] [--token-file <path>]
          [--work-dir <dir>] [--ffmpeg <path>] [--ffprobe <path>]

Options:
  --job <id>            Id of the job (a positive integer). Required.
  --server <url>        Base URL of Strapi, e.g. https://cms.example.com. Else SVK_SERVER.
  --source <path>       Encode this local file instead of downloading the master.
  --json                Write NDJSON events to stdout; the last line is the summary.
  --token-file <path>   Read the token from this file (on POSIX only you may read it).
  --work-dir <dir>      Directory of the resume state (default ~/.svk); see Resume.
  --ffmpeg, --ffprobe   Executables (else SVK_FFMPEG, SVK_FFPROBE, then PATH).
  --help                Print this text.

Token: the environment variable SVK_TOKEN, or --token-file. A custom API token with every
  action of Sequences-video-kit > worker. There is no --token: never pass it as an argument.
Server: --server or the environment variable SVK_SERVER.

Resume: state is kept in <work-dir>/runs/<host>-<job>/. After exit 1 run the same command
  again: it continues and sends only the missing parts. Do not touch that directory.

Examples:
  svk run --server https://cms.example.com --job 42 --json
  svk run --server https://cms.example.com --job 42 --source ./master.mp4 --json
  svk doctor --json --server https://cms.example.com    (pre-flight: tools, token, protocol)

Exit codes:
  0    Published (done or partial). Report the result; for partial, name the failed outputs.
  1    Retryable (network, 5xx, ffmpeg crash, disk, lost lease). Run the same command again.
  2    The job failed for good (invalid spec, unreadable source, bundle rejected). Report it.
  3    Setup problem (token missing, rejected or without the worker actions; protocol
       mismatch; ffmpeg or libx264 missing; bad arguments). Fix it, then run again.
  4    Not claimable (taken, finished, cancelled, not queued or not in local-cli mode). Stop.
  130  Cancelled by the editor or interrupted by a signal. Report it.

--json output: NDJSON, one event per line: start, probe, progress, output, log, error, done,
  claim, upload, publish. The last line is always the summary:
  {"event":"summary","ok":true,"exitCode":0,"jobId":"42","status":"done","message":"...",
   "uploaded":{"files":4,"sentParts":4,"skippedParts":0}}
  ok is true only for exit 0. status is done, partial, failed, cancelled, interrupted,
  lease-lost, not-claimable, setup-error or retryable-error. message (optional) says why.
  uploaded counts the files and parts sent, and parts skipped on a resume.
`;

const OPTIONS = {
  version: { type: 'boolean', short: 'v' },
  json: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  spec: { type: 'string' },
  out: { type: 'string' },
  source: { type: 'string' },
  progress: { type: 'string' },
  job: { type: 'string' },
  server: { type: 'string' },
  'token-file': { type: 'string' },
  ffmpeg: { type: 'string' },
  ffprobe: { type: 'string' },
  'work-dir': { type: 'string' },
} satisfies ParseArgsConfig['options'];

const GLOBAL_OPTIONS = ['ffmpeg', 'ffprobe', 'work-dir'];

const COMMANDS = {
  doctor: { options: ['json', 'server', 'token-file'], files: 0 },
  probe: { options: ['json'], files: 1 },
  encode: { options: ['spec', 'out', 'source', 'progress'], files: 0 },
  run: { options: ['job', 'server', 'source', 'json', 'token-file'], files: 0 },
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

/** A usage error of `run`: exit 3, and with --json the summary line an agent reads. */
const runUsageError = (io: Io, message: string, json: boolean, jobId = ''): number => {
  if (json) {
    const summary: RunEvent = {
      event: 'summary',
      ok: false,
      exitCode: 3,
      jobId,
      status: 'setup-error',
      message,
      uploaded: { files: 0, sentParts: 0, skippedParts: 0 },
    };
    io.out.write(`${JSON.stringify(summary)}\n`);
    io.err.write(`${message}\n`);
  } else {
    io.err.write(`${message}\n${USAGE}`);
  }
  return 3;
};

interface ServerCheck {
  ok: boolean;
  url: string;
  plugin?: string;
  protocol?: { min: number; max: number };
  error?: string;
}

const HELLO_TIMEOUT_MS = 5000;

/** One `GET hello` with the token: no retries, a 5 s timeout. The token never leaves this scope. */
const checkServer = async (given: string, tokenFile: string | undefined): Promise<ServerCheck> => {
  const url = given.replace(/\/+$/, '');
  const failed = (error: string): ServerCheck => ({ ok: false, url, error });
  let token: string;
  try {
    token = await readToken(tokenFile);
  } catch (error) {
    const message = (error as Error).message;
    return failed(message.startsWith('no API token') ? 'SVK_TOKEN is not set' : message);
  }
  const redact = (text: string) => text.split(token).join('***');
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('protocol');
  } catch {
    return failed(`--server must be an http(s) URL such as https://cms.example.com`);
  }
  const client = createClient({
    server: url,
    token,
    retries: 0,
    signal: AbortSignal.timeout(HELLO_TIMEOUT_MS),
  });
  try {
    const hello = await client.hello();
    return { ok: true, url, plugin: hello.plugin, protocol: hello.protocol };
  } catch (error) {
    if (error instanceof HttpError) {
      switch (error.status) {
        case 401:
          return failed('the server rejected the token (401): check SVK_TOKEN or --token-file');
        case 403:
          return failed(
            'the token lacks the worker actions (403): tick every action of ' +
              'Sequences-video-kit > worker, on a Custom API token'
          );
        case 426:
          return failed(
            'protocol mismatch (426): upgrade the older of sequences-video-kit-processor ' +
              `and strapi-sequences-video-kit (${redact(error.message)})`
          );
        case 404:
          return failed(
            `no worker routes at ${url} (404): check --server and that the plugin is installed`
          );
        default:
          return failed(`${url} answered HTTP ${error.status}: ${redact(error.message)}`);
      }
    }
    const message =
      (error as Error).name === 'TimeoutError'
        ? `no answer within ${HELLO_TIMEOUT_MS / 1000} s`
        : redact((error as Error).message);
    return failed(message.startsWith('cannot reach') ? message : `cannot reach ${url}: ${message}`);
  }
};

const doctor = async ({ values, io, deps, ffmpeg, ffprobe }: Context): Promise<number> => {
  const tools = await (deps.detectTools ?? findTools)({ ffmpeg, ffprobe });
  const versionOf = (tool: { ok: boolean; version?: string }) =>
    tool.ok ? (tool.version ?? 'unknown') : null;
  const toolsOk = tools.ffmpeg.ok && tools.encoders.libx264 && tools.encoders.libwebp;
  const problems: string[] = [];
  if (!tools.ffmpeg.ok) problems.push('ffmpeg not found (set SVK_FFMPEG or --ffmpeg)');
  if (!tools.ffprobe.ok) problems.push('ffprobe not found (set SVK_FFPROBE or --ffprobe)');
  if (tools.ffmpeg.ok && !tools.encoders.libx264) problems.push('libx264 missing');
  if (tools.ffmpeg.ok && !tools.encoders.libwebp) problems.push('libwebp missing');

  const given = values.server || process.env.SVK_SERVER || '';
  const server = given === '' ? undefined : await checkServer(given, values['token-file']);
  if (server && !server.ok) problems.push(server.error ?? `cannot reach ${server.url}`);

  const report = {
    processor: PROCESSOR_VERSION,
    protocol: { min: PROTOCOL.min, max: PROTOCOL.max },
    ffmpeg: versionOf(tools.ffmpeg),
    ffprobe: versionOf(tools.ffprobe),
    encoders: tools.encoders,
    node: process.versions.node,
    ok: problems.length === 0,
    problems,
    ...(server ? { server } : {}),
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
        `encoders: ${encoders}\n` +
        (server ? `server: ${server.ok ? `ok (plugin ${server.plugin})` : server.error}\n` : '')
    );
  }
  if (!toolsOk) return 1;
  return server && !server.ok ? 3 : 0;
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

/** The token of `run`: the content of --token-file, else SVK_TOKEN; never an argument. */
const readToken = async (file: string | undefined): Promise<string> => {
  if (file === undefined) {
    const token = (process.env.SVK_TOKEN ?? '').trim();
    if (token === '') throw new Error('no API token: set SVK_TOKEN or pass --token-file <path>');
    return token;
  }
  let mode: number;
  let text: string;
  try {
    mode = (await stat(file)).mode;
    text = await readFile(file, 'utf8');
  } catch (error) {
    throw new Error(`cannot read --token-file ${file}: ${(error as Error).message}`);
  }
  if (process.platform !== 'win32' && (mode & 0o077) !== 0) {
    throw new Error(`--token-file ${file} can be read by others: run chmod 600 on it`);
  }
  if (text.trim() === '') throw new Error(`--token-file ${file} is empty`);
  return text.trim();
};

const runCommand = async ({ values, io, deps, ffmpeg, ffprobe }: Context): Promise<number> => {
  const json = values.json === true;
  const job = values.job;
  const fail = (message: string) => runUsageError(io, message, json, job);
  if (job === undefined) return fail('run needs --job <id>');
  if (!/^[1-9]\d{0,15}$/.test(job)) return fail('--job must be a positive integer');

  const given = values.server || process.env.SVK_SERVER || '';
  if (given === '') return fail('run needs --server <url> or SVK_SERVER');
  let server: string;
  try {
    const url = new URL(given);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('protocol');
    server = given.replace(/\/+$/, '');
  } catch {
    return fail('--server must be an http(s) URL such as https://cms.example.com');
  }

  let token: string;
  try {
    token = await readToken(values['token-file']);
  } catch (error) {
    return fail((error as Error).message);
  }

  return runJob(
    {
      job,
      server,
      token,
      workDir: resolve(values['work-dir'] || join(homedir(), '.svk')),
      source: values.source,
      json,
      ffmpeg,
      ffprobe,
    },
    io,
    deps
  );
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
    // Without a strict parser, is the command `run`?
    const loose = parseArgs({
      args: argv,
      options: OPTIONS,
      strict: false,
      allowPositionals: true,
    });
    if (loose.positionals[0] === 'run') {
      return runUsageError(io, (error as Error).message, loose.values.json === true);
    }
    return usageError(io, (error as Error).message);
  }

  const { values, positionals } = parsed;
  const helpTarget = positionals[0] === 'help' ? positionals[1] : positionals[0];
  if (values.help || positionals[0] === 'help') {
    io.out.write(helpTarget === 'run' ? RUN_HELP : USAGE);
    return 0;
  }
  if (values.version) {
    io.out.write(`${PROCESSOR_VERSION}\n`);
    return 0;
  }

  const [name = '', ...files] = positionals;
  if (!Object.hasOwn(COMMANDS, name)) return usageError(io);
  const command = COMMANDS[name as keyof typeof COMMANDS];
  const allowed = [...command.options, ...GLOBAL_OPTIONS];
  const extra = Object.keys(values).find((option) => !allowed.includes(option));
  const json = values.json === true;
  if (extra !== undefined) {
    const message = `${name} does not take --${extra}`;
    return name === 'run' ? runUsageError(io, message, json, values.job) : usageError(io, message);
  }
  if (files.length !== command.files) {
    return name === 'run'
      ? runUsageError(io, `run does not take the argument '${files[0]}'`, json, values.job)
      : usageError(io);
  }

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
    if (name === 'run') return await runCommand(context);
    return await encode(context);
  } catch (error) {
    io.err.write(`${(error as Error).message}\n`);
    return 1;
  }
}
