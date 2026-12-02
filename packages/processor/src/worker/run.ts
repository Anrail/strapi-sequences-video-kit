/** `svk run --job`: claim or resume, encode, upload, complete and wait (D21 items 8 and 9). */
import { createWriteStream } from 'node:fs';
import { open, rename, stat } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import { encodeJob as runEncodeJob } from '../encode';
import { CancelledError, SvkError } from '../errors';
import { humanLine, type Emit, type RunEmit } from '../events';
import { detectTools as findTools } from '../ffmpeg/probe';
import {
  validateJobSpec,
  type Bundle,
  type BundleFile,
  type JobSpec,
  type RunEvent,
  type RunStatus,
  type UploadTotals,
} from '../protocol';
import { createClient, HttpError, type FileSession } from './client';
import {
  deleteLease,
  readLease,
  readSpec,
  removeDir,
  reusableBundle,
  runDirOf,
  writeLease,
  writeSpec,
} from './state';

/** Seconds between the heartbeats of an active job, and while the server publishes. */
export const HEARTBEAT_MS = 10_000;
export const POLL_MS = 2_000;
const LOG_TAIL_BYTES = 8192;
const FINAL = ['done', 'partial', 'failed', 'cancelled'];

export interface RunOptions {
  job: string;
  server: string;
  token: string;
  workDir: string;
  source?: string;
  json: boolean;
  ffmpeg: string;
  ffprobe: string;
}

export interface RunDeps {
  encodeJob?: typeof runEncodeJob;
  detectTools?: typeof findTools;
  /** Aborts the run, like SIGTERM does. */
  signal?: AbortSignal;
  /** Timings, replaced by tests. */
  worker?: {
    retryDelay?: (ms: number, signal?: AbortSignal) => Promise<void>;
    heartbeatMs?: number;
    pollMs?: number;
  };
}

export interface RunIo {
  out: { write(chunk: string): unknown };
  err: { write(chunk: string): unknown };
}

/** The end of a run: its exit code, its status in the summary and why. */
class Stop extends Error {
  constructor(
    public exitCode: number,
    public status: RunStatus,
    message?: string
  ) {
    super(message);
  }
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', done);
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', done, { once: true });
  });

const setupMessage = (error: HttpError): string | undefined => {
  switch (error.status) {
    case 401:
      return 'the server rejected the token (401): check SVK_TOKEN or --token-file';
    case 403:
      return (
        'the token may not call the worker routes (403): it needs every action of ' +
        'Sequences-video-kit > worker, and must be an API token'
      );
    case 426:
      return `protocol mismatch (426): ${error.message}`;
    default:
      return undefined;
  }
};

const finalStop = (status: string, error?: string): Stop => {
  if (status === 'done') return new Stop(0, status);
  if (status === 'partial')
    return new Stop(0, status, `some outputs failed: ${error ?? 'unknown'}`);
  if (status === 'failed') {
    return new Stop(2, 'failed', `the job failed on the server: ${error ?? 'unknown'}`);
  }
  return new Stop(130, 'cancelled', 'the job was cancelled');
};

const isActive = (status: string) => !FINAL.includes(status) && status !== 'publishing';

export const runJob = async (
  options: RunOptions,
  io: RunIo,
  deps: RunDeps = {}
): Promise<number> => {
  const { job, server, token, json } = options;
  const heartbeatMs = deps.worker?.heartbeatMs ?? HEARTBEAT_MS;
  const pollMs = deps.worker?.pollMs ?? POLL_MS;
  const dir = runDirOf(options.workDir, server, job);
  const bundleDir = join(dir, 'bundle');

  const controller = new AbortController();
  let abortReason: 'signal' | 'cancel' | 'lease-lost' | undefined;
  const abort = (reason: NonNullable<typeof abortReason>) => {
    abortReason ??= reason;
    controller.abort();
  };
  const onSignal = () => abort('signal');
  const onDepsSignal = () => abort('signal');

  const client = createClient({
    server,
    token,
    retryDelay: deps.worker?.retryDelay,
    signal: controller.signal,
  });

  const uploaded: UploadTotals = { files: 0, sentParts: 0, skippedParts: 0 };
  const redact = (text: string) => (token === '' ? text : text.split(token).join('***'));

  let logTail = '';
  let lastProgress: { output: string; percent: number } | undefined;
  let lastError: string | undefined;
  const emit: RunEmit = (event: RunEvent) => {
    if (event.event === 'progress') lastProgress = { output: event.output, percent: event.percent };
    if (event.event === 'error') lastError = event.message;
    const line = redact(humanLine(event));
    logTail = Buffer.from(`${logTail}${line}\n`).subarray(-LOG_TAIL_BYTES).toString('utf8');
    if (json) io.out.write(`${redact(JSON.stringify(event))}\n`);
    else io.err.write(`${line}\n`);
  };

  let lease = '';
  let stage = 'encoding';
  let timer: NodeJS.Timeout | undefined;
  let beating = false;

  const abortedStop = (): Stop => {
    if (abortReason === 'cancel') return new Stop(130, 'cancelled', 'the job was cancelled');
    if (abortReason === 'lease-lost') {
      return new Stop(1, 'lease-lost', 'the lease was lost; run the same command again');
    }
    return new Stop(130, 'interrupted', 'interrupted; run the same command again to resume');
  };
  const checkAborted = () => {
    if (controller.signal.aborted) throw abortedStop();
  };

  /** One heartbeat of the timer: a cancel or a lost lease aborts the run, an error is ignored. */
  const tick = async () => {
    if (beating || controller.signal.aborted) return;
    beating = true;
    try {
      const reply = await client.heartbeat(job, {
        lease,
        stage,
        ...(lastProgress ? { progress: lastProgress } : {}),
        logTail,
      });
      if (reply.cancel) abort('cancel');
    } catch (error) {
      if (error instanceof HttpError && error.status === 410) abort('lease-lost');
    } finally {
      beating = false;
    }
  };
  const stopBeating = () => {
    clearInterval(timer);
    timer = undefined;
  };
  const enterStage = async (next: string) => {
    stage = next;
    timer ??= setInterval(() => void tick(), heartbeatMs);
    await tick();
    checkAborted();
  };

  const failJob = async (message: string, retryable: boolean): Promise<never> => {
    stopBeating();
    try {
      await client.fail(job, { lease, error: redact(message), retryable, logTail });
    } catch {
      // The exit code is the same whether or not the server heard of it.
    }
    throw new Stop(retryable ? 1 : 2, retryable ? 'retryable-error' : 'failed', message);
  };

  const preflight = async (tools: Awaited<ReturnType<typeof findTools>>) => {
    for (const [name, tool] of Object.entries({ ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe })) {
      if (!tool.ok) throw new Stop(3, 'setup-error', `cannot run ${name} at ${tool.path}`);
    }
    if (!tools.encoders.libx264) throw new Stop(3, 'setup-error', 'ffmpeg has no libx264 encoder');
    if (options.source !== undefined) {
      const found = await stat(options.source).catch(() => undefined);
      if (!found?.isFile()) {
        throw new Stop(3, 'setup-error', `--source ${options.source} is not a readable file`);
      }
    }
    try {
      await client.hello();
    } catch (error) {
      if (error instanceof HttpError) {
        const message =
          setupMessage(error) ??
          (error.status === 404
            ? `no worker routes at ${server} (404): check --server and that the plugin is installed`
            : undefined);
        if (message) throw new Stop(3, 'setup-error', message);
      }
      throw error;
    }
  };

  /** The saved lease, if the server still honours it: the status of the job, else undefined. */
  const resume = async (): Promise<
    { spec: JobSpec; status: string; error?: string } | undefined
  > => {
    const saved = await readLease(dir, job, server);
    if (saved === undefined) return undefined;
    let reply;
    try {
      reply = await client.heartbeat(job, { lease: saved });
    } catch (error) {
      if (error instanceof HttpError && error.status === 410) {
        await deleteLease(dir);
        return undefined;
      }
      throw error;
    }
    if (reply.cancel) {
      emit({ event: 'claim', jobId: job, server, resumed: true });
      throw new Stop(130, 'cancelled', 'the job was cancelled');
    }
    const found = validateJobSpec(await readSpec(dir));
    if (!found.ok) {
      await deleteLease(dir);
      return undefined;
    }
    lease = saved;
    emit({ event: 'claim', jobId: job, server, resumed: true });
    return {
      spec: JSON.parse(JSON.stringify(found.spec)),
      status: reply.status ?? 'encoding',
      error: reply.error,
    };
  };

  const claim = async (tools: Awaited<ReturnType<typeof findTools>>): Promise<JobSpec> => {
    const encoders = Object.entries(tools.encoders)
      .filter(([, available]) => available)
      .map(([name]) => name);
    let claimed;
    try {
      claimed = await client.claim({
        processorId: hostname(),
        capabilities: { encoders },
        jobId: job,
      });
    } catch (error) {
      if (error instanceof HttpError && (error.status === 409 || error.status === 404)) {
        throw new Stop(4, 'not-claimable', error.message);
      }
      throw error;
    }
    lease = claimed.lease;
    const found = validateJobSpec(claimed.job);
    if (!found.ok) {
      return failJob(`invalid job spec: ${found.errors.join('; ')}`, false);
    }
    const spec: JobSpec = JSON.parse(JSON.stringify(found.spec));
    const previous = await readSpec(dir);
    if (previous !== undefined && !isDeepStrictEqual(previous, spec)) await removeDir(bundleDir);
    await writeSpec(dir, spec);
    await writeLease(dir, { lease, jobId: job, server });
    emit({ event: 'claim', jobId: job, server, resumed: false });
    return spec;
  };

  /** The master as a local file: `--source`, or `source.url` downloaded without credentials. */
  const getSource = async (spec: JobSpec): Promise<string> => {
    if (options.source !== undefined) return options.source;
    const target = join(dir, 'source');
    const expected = spec.source.bytes;
    const existing = await stat(target).catch(() => undefined);
    if (existing && expected !== undefined && existing.size === expected) {
      emit({ event: 'log', level: 'info', message: 'reusing the source of an earlier run' });
      return target;
    }
    const { url } = spec.source;
    if (url === undefined || !/^https?:\/\//i.test(url)) {
      return failJob('source.url must be an http(s) URL when no --source is given', false);
    }
    const part = join(dir, 'source.part');
    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        const permanent =
          response.status >= 400 &&
          response.status < 500 &&
          response.status !== 408 &&
          response.status !== 429;
        throw new SvkError(`cannot download the source: HTTP ${response.status}`, {
          retryable: !permanent,
        });
      }
      await pipeline(Readable.fromWeb(response.body), createWriteStream(part), {
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) throw error;
      if (error instanceof SvkError) throw error;
      throw new SvkError(`cannot download the source: ${(error as Error).message}`, {
        retryable: true,
      });
    }
    const { size } = await stat(part);
    if (expected !== undefined && size !== expected) {
      throw new SvkError(`the source has ${size} bytes, expected ${expected}`, {
        retryable: true,
      });
    }
    await rename(part, target);
    return target;
  };

  const encode = async (
    spec: JobSpec,
    tools: Awaited<ReturnType<typeof findTools>>
  ): Promise<Bundle> => {
    const reused = await reusableBundle(dir, spec);
    if (reused) {
      emit({ event: 'log', level: 'info', message: 'reusing the bundle of an earlier run' });
      return reused;
    }
    if (!tools.encoders.libwebp && spec.outputs.some((output) => output.type === 'poster')) {
      throw new Stop(3, 'setup-error', 'ffmpeg has no libwebp encoder, which a poster needs');
    }
    await removeDir(bundleDir);
    checkAborted();
    try {
      const sourcePath = await getSource(spec);
      checkAborted();
      const result = await (deps.encodeJob ?? runEncodeJob)({
        spec,
        outDir: bundleDir,
        sourcePath,
        tools: {
          ffmpeg: options.ffmpeg,
          ffprobe: options.ffprobe,
          ffmpegVersion: tools.ffmpeg.version ?? 'unknown',
        },
        emit: emit as Emit,
        signal: controller.signal,
      });
      if (result.status === 'failed' || !result.bundle) {
        return await failJob(lastError ?? 'every output failed', true);
      }
      return result.bundle;
    } catch (error) {
      if (error instanceof Stop) throw error;
      if (controller.signal.aborted) throw abortedStop();
      if (error instanceof CancelledError) throw new Stop(130, 'interrupted', error.message);
      const retryable = error instanceof SvkError ? error.retryable : true;
      return failJob((error as Error).message, retryable);
    }
  };

  const readPart = async (path: string, n: number, partBytes: number, bytes: number) => {
    const handle = await open(path, 'r');
    try {
      const length = Math.min(partBytes, bytes - n * partBytes);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, n * partBytes);
      return buffer;
    } finally {
      await handle.close();
    }
  };

  /** Sends one file; `force` sends every part whatever the server already has. */
  const uploadFile = async (output: string, file: BundleFile, force: boolean) => {
    const path = join(bundleDir, output, file.name);
    const session: FileSession = await client.files(job, {
      lease,
      output,
      name: file.name,
      bytes: file.bytes,
      sha256: file.sha256,
    });
    const totalParts = Math.ceil(file.bytes / session.partBytes);
    let sentParts = 0;
    let skippedParts = 0;
    if (session.done) {
      skippedParts = totalParts;
    } else {
      const sendParts = async (have: Set<number>) => {
        skippedParts = 0;
        for (let n = 0; n < totalParts; n += 1) {
          checkAborted();
          if (have.has(n)) {
            skippedParts += 1;
            continue;
          }
          await client.putPart(
            job,
            session.uploadId,
            n,
            await readPart(path, n, session.partBytes, file.bytes),
            lease
          );
          sentParts += 1;
        }
      };
      await sendParts(force ? new Set() : new Set(session.receivedParts));
      try {
        await client.completeFile(job, session.uploadId, lease);
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 400) throw error;
        await sendParts(new Set());
        await client.completeFile(job, session.uploadId, lease);
      }
    }
    uploaded.files += 1;
    uploaded.sentParts += sentParts;
    uploaded.skippedParts += skippedParts;
    emit({ event: 'upload', output, name: file.name, sentParts, skippedParts, totalParts });
  };

  const filesOf = (bundle: Bundle) =>
    bundle.outputs
      .filter((output) => output.status === 'ok')
      .flatMap((output) => (output.files ?? []).map((file) => ({ output: output.id, file })));

  const complete = async (bundle: Bundle): Promise<string> => {
    const send = async () => (await client.complete(job, { lease, bundle })).status;
    try {
      return await send();
    } catch (error) {
      if (error instanceof HttpError && error.status === 400) {
        return failJob(`the server rejected the bundle: ${error.message}`, false);
      }
      if (!(error instanceof HttpError) || error.status !== 422) throw error;
      const missing = (
        error.details as { missing?: { output: string; name: string }[] } | undefined
      )?.missing;
      const again = filesOf(bundle).filter(({ output, file }) =>
        (missing ?? []).some((item) => item.output === output && item.name === file.name)
      );
      for (const { output, file } of again.length > 0 ? again : filesOf(bundle)) {
        await uploadFile(output, file, true);
      }
      try {
        return await send();
      } catch (second) {
        if (second instanceof HttpError && second.status === 422) {
          throw new Stop(1, 'retryable-error', `the server still misses files: ${second.message}`);
        }
        throw second;
      }
    }
  };

  /** Heartbeats while the server publishes, until the job is final. */
  const wait = async (first: string, firstError?: string): Promise<Stop> => {
    let status = first;
    let error = firstError;
    emit({ event: 'publish', status });
    while (!FINAL.includes(status)) {
      await sleep(pollMs, controller.signal);
      checkAborted();
      const reply = await client.heartbeat(job, {
        lease,
        stage: 'publishing',
        ...(lastProgress ? { progress: lastProgress } : {}),
        logTail,
      });
      status = reply.cancel ? 'cancelled' : (reply.status ?? status);
      error = reply.error ?? error;
    }
    if (status !== first) emit({ event: 'publish', status });
    return finalStop(status, error);
  };

  const execute = async (): Promise<Stop> => {
    const tools = await (deps.detectTools ?? findTools)({
      ffmpeg: options.ffmpeg,
      ffprobe: options.ffprobe,
    });
    await preflight(tools);

    const resumed = await resume();
    if (resumed && !isActive(resumed.status)) return wait(resumed.status, resumed.error);
    const spec = resumed?.spec ?? (await claim(tools));

    await enterStage('encoding');
    const bundle = await encode(spec, tools);
    checkAborted();

    await enterStage('uploading');
    for (const { output, file } of filesOf(bundle)) await uploadFile(output, file, false);
    checkAborted();

    const status = await complete(bundle);
    stopBeating();
    return wait(status);
  };

  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  deps.signal?.addEventListener('abort', onDepsSignal, { once: true });
  if (deps.signal?.aborted) onDepsSignal();

  let outcome: Stop;
  try {
    outcome = await execute();
  } catch (error) {
    if (error instanceof Stop) outcome = error;
    else if (abortReason !== undefined) outcome = abortedStop();
    else if (error instanceof HttpError) {
      const message = setupMessage(error);
      if (message) outcome = new Stop(3, 'setup-error', message);
      else if (error.status === 410) outcome = new Stop(1, 'lease-lost', 'the lease was lost');
      else outcome = new Stop(1, 'retryable-error', `${error.message} (HTTP ${error.status})`);
    } else outcome = new Stop(1, 'retryable-error', (error as Error).message);
  } finally {
    stopBeating();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    deps.signal?.removeEventListener('abort', onDepsSignal);
  }

  if (['done', 'partial', 'cancelled'].includes(outcome.status)) await removeDir(dir);

  const message = outcome.message === '' ? undefined : redact(outcome.message);
  const summary: RunEvent = {
    event: 'summary',
    ok: outcome.exitCode === 0,
    exitCode: outcome.exitCode,
    jobId: job,
    status: outcome.status,
    ...(message === undefined ? {} : { message }),
    uploaded,
  };
  io.out.write(json ? `${JSON.stringify(summary)}\n` : `${humanLine(summary)}\n`);
  return outcome.exitCode;
};
