import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { promises } from 'node:fs';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { Core } from '@strapi/strapi';
import {
  PROTOCOL,
  validateBundle,
  type Bundle,
  type JobSpec,
  type Output,
} from 'sequences-video-kit-processor/protocol';

import { getConfig, type ResolvedConfig } from '../config';
import { ASSET_UID, JOB_UID, PLUGIN_ID, UPLOAD_SESSION_UID } from '../constants';
import { processorEnv } from '../core/exec';
import { ACTIVE, FINAL, transition, type LeaseEvent } from '../core/lease';
import { createLineSplitter, parseEvent } from '../core/ndjson';
import { purgeReason, requestPurge } from '../core/purge-request';
import { buildJobSpec, type Variant } from '../core/spec';
import { createStore } from '../core/upload-store';
import { conflict, notFound } from '../errors';
import type { PublishResult } from './publisher';
import type { Status } from './status';

const POLL_MS = 2000;
const STOP_TIMEOUT_MS = 5000;
const PROGRESS_INTERVAL_MS = 1000;
const LOG_TAIL_BYTES = 8 * 1024;
/** Priority, then creation time (spec 11). */
export const QUEUE_ORDER = [
  { priority: 'asc' as const },
  { createdAt: 'asc' as const },
  { id: 'asc' as const },
];
const WORKER_MODES = ['local-cli', 'remote'];
const INTERRUPTED_STORING = 'Interrupted while storing; upload the master again';

export interface EnqueueInput {
  assetId: number;
  outputs: Output[];
  /** 0 new, 1 editor, 2 bulk. */
  priority: number;
  sourceUrl?: string;
  sourceBytes?: number;
  sourceName?: string;
}

/** What the runner uses of a ChildProcess. */
export interface Child extends EventEmitter {
  stdout: Readable | null;
  stderr: Readable | null;
  kill(signal?: NodeJS.Signals): boolean;
}

export type Spawn = (file: string, args: string[], options: SpawnOptions) => Child;

export interface JobRow {
  id: number;
  assetId: number;
  status: string;
  attempts?: number | null;
  spec: JobSpec;
  error?: string | null;
  cancelRequested?: boolean | null;
}

/** The job this process is working on. */
interface Current {
  jobId: number;
  cancelled: boolean;
  child?: Child;
  /** Settles when the child has ended. */
  exited?: Promise<unknown>;
}

/** How an encode ended, as the exit codes of `svk` (spec 6). */
type Result = { code: 0 } | { code: 130 } | { code: 1 | 2; error: string };

interface Progress {
  output: string;
  stage: string;
  percent: number;
}

const isFinal = (status: string) => (FINAL as readonly string[]).includes(status);

const messageOf = (error: unknown) => (error as Error).message;

const fileExists = (path: string) =>
  promises.stat(path).then(
    (stats) => stats.isFile(),
    () => false
  );

/** The last `limit` bytes of what is pushed. */
const createTail = (limit: number) => {
  let kept = Buffer.alloc(0);
  return {
    push(chunk: string | Buffer): void {
      kept = Buffer.concat([kept, Buffer.from(chunk)]).subarray(-limit);
    },
    text(): string {
      // The cut may fall inside a character: its remaining bytes are dropped.
      let start = 0;
      while (start < kept.length && (kept[start] & 0xc0) === 0x80) start += 1;
      return kept.toString('utf8', start);
    },
  };
};

/** The bundle of a directory, or why there is no usable one. */
const readBundle = async (dir: string): Promise<{ bundle: Bundle } | { error: string }> => {
  let input: unknown;
  try {
    input = JSON.parse(await promises.readFile(join(dir, 'bundle.json'), 'utf8'));
  } catch (error) {
    return { error: `the bundle cannot be read: ${messageOf(error)}` };
  }
  const result = validateBundle(input);
  return 'errors' in result
    ? { error: `the bundle is invalid: ${result.errors.join('; ')}` }
    : { bundle: result.bundle };
};

const protocolError = ({ protocol, error }: Status['processor']) => {
  const range = protocol ? `${protocol.min}..${protocol.max}` : 'unknown';
  const reason = !protocol && error ? ` (${error})` : '';
  return (
    `processor protocol ${range} does not overlap the plugin's ` +
    `${PROTOCOL.min}..${PROTOCOL.max}${reason}`
  );
};

interface Dependencies {
  strapi: Core.Strapi;
  spawn?: Spawn;
  now?: () => number;
}

/** The encode jobs (spec 8.1): their queue, and `server` mode, which runs one at a time. */
const runner = ({ strapi, spawn = nodeSpawn as Spawn, now = Date.now }: Dependencies) => {
  let started = false;
  let stopping = false;
  let busy = false;
  /** A wake that came while busy. */
  let again = false;
  let timer: NodeJS.Timeout | undefined;
  let current: Current | undefined;

  const jobs = () => strapi.db.query(JOB_UID);
  const assets = () => strapi.db.query(ASSET_UID);
  const sessions = () => strapi.db.query(UPLOAD_SESSION_UID);
  const service = (name: string) => strapi.plugin(PLUGIN_ID).service(name);
  const logError = (message: string) => strapi.log.error(`[${PLUGIN_ID}] ${message}`);

  const workDir = () => {
    const { workDir: path } = getConfig(strapi);
    if (!path) throw conflict('workDir is not configured (set SVK_WORK_DIR)');
    return path;
  };
  const jobDir = (id: number) => join(workDir(), 'jobs', String(id));

  const changes = (job: JobRow, event: LeaseEvent) =>
    transition(job, event, {
      maxAttempts: getConfig(strapi).maxAttempts,
      now: new Date(now()),
    });

  const removeJobDir = async (id: number) => {
    if (!getConfig(strapi).workDir) return;
    try {
      await promises.rm(jobDir(id), { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      logError(`could not remove the directory of job ${id}: ${messageOf(error)}`);
    }
  };

  /** What follows a final state: the status of the asset, then the working files go. */
  const finish = async (job: JobRow) => {
    const asset = await assets().findOne({ where: { id: job.assetId } });
    if (asset) {
      const live = ((asset.variants ?? []) as Variant[]).some((variant) => !variant.retiredAt);
      const idle = job.status === 'cancelled' ? 'draft' : 'failed';
      const status = live ? 'ready' : idle;
      await assets().update({
        where: { id: asset.id },
        data: { status, error: status === 'failed' ? (job.error ?? null) : null },
      });
      // done or partial: at least one output switched, so the content API answers differently.
      if (job.status === 'done' || job.status === 'partial') {
        await requestPurge(strapi, purgeReason(asset.kind, 'publish'), asset.slug);
      }
    }
    await removeJobDir(job.id);
  };

  /** Writes what an event changes of a job, and finishes a job that reached a final state. */
  const apply = async (job: JobRow, event: LeaseEvent, extra: object = {}): Promise<JobRow> => {
    const data = { ...changes(job, event), ...extra };
    const stored = await jobs().update({ where: { id: job.id }, data });
    const next: JobRow = { ...job, ...data };
    // A job without a row was deleted together with its asset.
    if (!stored) await removeJobDir(job.id);
    // A cancel that arrived while the job was being queued again.
    else if (next.status === 'queued' && stored.cancelRequested) {
      return apply(next, { type: 'cancelled' });
    } else if (isFinal(next.status)) await finish(next);
    return next;
  };

  /** What a running job reports: the log tail, and its progress at most once per second. */
  const createReporter = (jobId: number) => {
    const tail = createTail(LOG_TAIL_BYTES);
    let pending: Progress | undefined;
    let writtenAt = -Infinity;
    let delayed: NodeJS.Timeout | undefined;
    let writes: Promise<unknown> = Promise.resolve();

    const flush = () => {
      clearTimeout(delayed);
      const wait = writtenAt + PROGRESS_INTERVAL_MS - now();
      if (wait > 0) {
        delayed = setTimeout(flush, wait);
        return;
      }
      const data = { progress: pending, logTail: tail.text() };
      writtenAt = now();
      writes = writes
        .then(() => jobs().update({ where: { id: jobId }, data }))
        .catch((error) => logError(`job ${jobId}: progress not saved: ${messageOf(error)}`));
    };

    return {
      log: tail.push,
      logTail: tail.text,
      progress(value: Progress) {
        pending = value;
        flush();
      },
      /** Drops a value that is still waiting and lets the started writes end. */
      async close() {
        clearTimeout(delayed);
        await writes;
      },
    };
  };

  /** Spawns the CLI and follows it to its end. */
  const runChild = (
    config: ResolvedConfig,
    args: string[],
    active: Current,
    reporter: ReturnType<typeof createReporter>
  ) =>
    new Promise<Result>((resolve) => {
      const [file, ...prefix] = config.processorCommand;
      const child = spawn(file, [...prefix, ...args], {
        env: processorEnv(config),
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      active.child = child;
      active.exited = new Promise((done) => child.once('close', done));

      let reported: string | undefined;
      let failure: string | undefined;
      const lines = createLineSplitter((line) => {
        const event = parseEvent(line);
        if (event?.event === 'progress') {
          const { output, stage, percent } = event;
          reporter.progress({ output, stage, percent });
        } else if (event?.event === 'log') {
          reporter.log(`${event.level}: ${event.message}\n`);
        } else if (event?.event === 'error') {
          reported = event.message;
        }
      });
      child.stdout?.on('data', (chunk: Buffer) => lines.push(chunk));
      child.stderr?.on('data', (chunk: Buffer) => reporter.log(chunk));
      // A failed start is followed by `close` too.
      child.on('error', (error: Error) => {
        failure = `the processor could not run: ${error.message}`;
      });
      child.on('close', (code: number | null, signal: string | null) => {
        lines.end();
        if (code === 0 || code === 130) {
          resolve({ code });
          return;
        }
        const ended = signal
          ? `the processor was ended by ${signal}`
          : `the processor exited with code ${code}`;
        // Anything but the permanent code is worth another attempt, a signal included.
        resolve({ code: code === 2 ? 2 : 1, error: reported ?? failure ?? ended });
      });
    });

  /** Prepares the directory of a claimed job and runs `svk encode` on it. */
  const encode = async (
    job: JobRow,
    active: Current,
    reporter: ReturnType<typeof createReporter>
  ): Promise<Result> => {
    const { protocolOk, processor }: Status = await service('status').status();
    if (!protocolOk) return { code: 2, error: protocolError(processor) };

    const dir = jobDir(job.id);
    const specPath = join(dir, 'spec.json');
    const bundleDir = join(dir, 'bundle');
    const source = join(dir, 'source');
    // A bundle left by an earlier attempt is never trusted.
    await promises.rm(bundleDir, { recursive: true, force: true, maxRetries: 3 });
    await promises.mkdir(bundleDir, { recursive: true });
    await promises.writeFile(specPath, JSON.stringify(job.spec));
    const args = [
      'encode',
      '--spec',
      specPath,
      '--out',
      bundleDir,
      ...((await fileExists(source)) ? ['--source', source] : []),
      '--progress',
      'ndjson',
    ];
    await assets().update({ where: { id: job.assetId }, data: { status: 'processing' } });

    // Nothing is awaited between this check and the spawn.
    if (active.cancelled || stopping) return { code: 130 };
    return runChild(getConfig(strapi), args, active, reporter);
  };

  /** Publishes the bundle of an encoded job and finishes it. */
  const publish = async (job: JobRow, active: Current, extra: object = {}) => {
    // A job resumed at boot counts as encoded, whichever active state it was left in.
    const publishing =
      job.status === 'publishing'
        ? job
        : await apply({ ...job, status: 'encoding' }, { type: 'encoded' }, extra);
    const fail = (code: 1 | 2, error: string) =>
      apply(publishing, { type: 'exit', code, error }, extra);

    const bundleDir = join(jobDir(job.id), 'bundle');
    const read = await readBundle(bundleDir);
    if ('error' in read) return fail(2, read.error);
    const { bundle } = read;
    const asset = await assets().findOne({ where: { id: job.assetId } });
    if (!asset) return fail(2, `asset ${job.assetId} not found`);
    if (active.cancelled) return apply(publishing, { type: 'cancelled' }, extra);

    let result: PublishResult;
    try {
      result = await service('publisher').publish({ asset, job: publishing, bundleDir, bundle });
    } catch (error) {
      if (active.cancelled) return apply(publishing, { type: 'cancelled' }, extra);
      if (stopping) return;
      return fail(1, messageOf(error));
    }
    if (active.cancelled) return apply(publishing, { type: 'cancelled' }, extra);
    // A publish that the shutdown may have broken is done again at the next start.
    if (stopping && result.failed.length > 0) return;

    const failures = [
      ...bundle.outputs
        .filter((output) => output.status === 'failed')
        .map(({ id, reason }) => `${id}: ${reason ?? 'failed'}`),
      ...result.failed.map(({ id, error }) => `${id}: ${error}`),
    ].join('; ');
    if (result.published.length === 0) {
      return fail(2, failures || 'the bundle holds no output to publish');
    }
    return apply(
      publishing,
      { type: 'published', status: failures ? 'partial' : 'done' },
      { ...extra, ...(failures && { error: failures }) }
    );
  };

  /** Claims a queued job and takes it as far as it goes. */
  const run = async (queued: JobRow) => {
    const active: Current = { jobId: queued.id, cancelled: false };
    current = active;
    try {
      const claim = { ...changes(queued, { type: 'start' }), progress: null };
      // One statement, so that a cancel which came first wins.
      const { count } = await jobs().updateMany({
        where: { id: queued.id, status: 'queued', cancelRequested: false },
        data: claim,
      });
      if (count !== 1) return;

      const job: JobRow = { ...queued, ...claim };
      const reporter = createReporter(job.id);
      let result: Result;
      try {
        result = await encode(job, active, reporter);
      } catch (error) {
        result = { code: 1, error: messageOf(error) };
      }
      await reporter.close();
      const extra = { logTail: reporter.logTail() };

      if (!active.cancelled) {
        // The job stays active, so that the next start recovers it.
        if (stopping) return;
        if (result.code === 0) {
          await publish(job, active, extra);
          return;
        }
        if (result.code !== 130) {
          const { code, error } = result;
          await apply(job, { type: 'exit', code, error }, extra);
          return;
        }
        // Signalled from outside without a cancel (for example pm2 killing the process tree on a
        // restart before destroy() runs): re-queue instead of recording a cancel.
        await apply(job, { type: 'lost' }, extra);
        return;
      }
      await apply(job, { type: 'cancelled' }, extra);
    } finally {
      current = undefined;
    }
  };

  const nextJob = async (): Promise<JobRow | undefined> => {
    const queued: JobRow[] = await jobs().findMany({
      where: { status: 'queued', mode: 'server', cancelRequested: false },
      orderBy: QUEUE_ORDER,
    });
    if (queued.length === 0) return undefined;
    // `enqueue` runs before the master's session is done: its source file is not in place yet.
    const storing: { assetId: number }[] = await sessions().findMany({
      where: { purpose: 'master', status: 'storing' },
    });
    const waiting = new Set(storing.map((session) => session.assetId));
    // `enqueue` writes the spec after it has created the row.
    return queued.find((job) => job.spec && !waiting.has(job.assetId));
  };

  const drain = async () => {
    do {
      again = false;
      const job = await nextJob();
      if (job && !stopping) {
        await run(job);
        again = true;
      }
    } while (again && !stopping);
  };

  /** Looks for the next job now, in a runner that was started. */
  const wake = (): void => {
    if (!started || stopping) return;
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    drain()
      .catch((error) => logError(`the job runner failed: ${messageOf(error)}`))
      .finally(() => {
        busy = false;
      });
  };

  /** Master uploads that a restart left between the last part and the first job (spec 10.3). */
  const recoverUploads = async () => {
    // Read first: finalising an assembled session makes it `storing`.
    const interrupted = await sessions().findMany({
      where: { purpose: 'master', status: 'storing' },
    });
    for (const { id, assetId } of interrupted) {
      const data = { status: 'failed', error: INTERRUPTED_STORING };
      await sessions().update({ where: { id }, data });
      // A replacement leaves the asset with its old master: only the session failed.
      const asset = await assets().findOne({ where: { id: assetId } });
      if (asset && !asset.sourceFileId) await assets().update({ where: { id: assetId }, data });
      await createStore(join(workDir(), 'uploads')).remove(String(id));
    }

    const assembled = await sessions().findMany({
      where: { purpose: 'master', status: 'assembled' },
    });
    for (const { id } of assembled) {
      const finalise = async () => service('assets').finaliseMaster(id);
      finalise().catch((error) =>
        logError(`upload ${id} could not be finalised: ${messageOf(error)}`)
      );
    }
  };

  /** A job that the previous process left active (spec 8.1). */
  const recoverJob = async (jobId: number) => {
    const active: Current = { jobId, cancelled: false };
    current = active;
    try {
      // Read now: the recovery of the earlier jobs takes time, and a cancel may have come.
      const job: JobRow | null = await jobs().findOne({ where: { id: jobId } });
      if (!job) return;
      if (job.cancelRequested) {
        await apply(job, { type: 'cancelled' });
        return;
      }
      const read = await readBundle(join(jobDir(job.id), 'bundle'));
      if ('error' in read) await apply(job, { type: 'lost' });
      else await publish(job, active);
    } finally {
      current = undefined;
    }
  };

  /** A worker job that the publish put back in the queue holds no lease any more. */
  const releaseLease = async (jobId: number) => {
    await jobs().updateMany({
      where: { id: jobId, status: 'queued' },
      data: { lease: null, leaseUntil: null, claimedBy: null },
    });
  };

  /** Publishes a worker job that is `publishing`; the slot of the `server` child is not used. */
  const publishWorkerJob = async (jobId: number): Promise<void> => {
    try {
      const job: JobRow | null = await jobs().findOne({ where: { id: jobId } });
      if (!job || job.status !== 'publishing') return;
      await publish(job, { jobId, cancelled: false });
      await releaseLease(jobId);
    } catch (error) {
      logError(`job ${jobId} could not be published: ${messageOf(error)}`);
    }
  };

  const recover = async (): Promise<void> => {
    await recoverUploads().catch((error) =>
      logError(`the uploads could not be recovered: ${messageOf(error)}`)
    );
    const server: JobRow[] = await jobs().findMany({
      where: { status: { $in: [...ACTIVE] }, mode: 'server' },
      orderBy: QUEUE_ORDER,
    });
    // The other active states of a worker job are left to the lease sweep.
    const worker: JobRow[] = await jobs().findMany({
      where: { status: 'publishing', mode: { $in: WORKER_MODES } },
      orderBy: QUEUE_ORDER,
    });
    for (const { id } of [...server, ...worker]) {
      if (stopping) return;
      await recoverJob(id).catch((error) =>
        logError(`job ${id} could not be recovered: ${messageOf(error)}`)
      );
    }
    for (const { id } of worker) {
      await releaseLease(id).catch((error) =>
        logError(`job ${id} could not release its lease: ${messageOf(error)}`)
      );
    }
  };

  const cancel = async (jobId: number): Promise<void> => {
    const job: JobRow | null = await jobs().findOne({ where: { id: jobId } });
    if (!job || isFinal(job.status)) return;
    if (job.status === 'queued') {
      const data = changes(job, { type: 'cancelled' });
      // One statement: the runner may be claiming the job right now.
      const { count } = await jobs().updateMany({ where: { id: jobId, status: 'queued' }, data });
      if (count === 1) {
        await finish({ ...job, ...data });
        return;
      }
    }
    if (current?.jobId === jobId) {
      current.cancelled = true;
      current.child?.kill('SIGTERM');
    }
    const { count } = await jobs().updateMany({
      where: { id: jobId, status: { $in: [...ACTIVE] } },
      data: { cancelRequested: true },
    });
    // It left the active states meanwhile: queued again, or finished.
    if (count === 0) await cancel(jobId);
  };

  return {
    async enqueue({ assetId, outputs, priority, ...source }: EnqueueInput) {
      const asset = await assets().findOne({ where: { id: assetId } });
      if (!asset) throw notFound(`asset ${assetId} not found`);
      const { processorMode } = await service('settings').get();

      const job = await jobs().create({
        data: {
          assetId,
          kind: asset.kind,
          status: 'queued',
          mode: processorMode,
          priority,
          attempts: 0,
        },
      });
      // The spec names its job, so it needs the id of the row.
      const { threads, nice } = getConfig(strapi);
      const spec = buildJobSpec({
        asset,
        jobId: job.id,
        outputs,
        ...source,
        limits: { threads, nice },
      });
      const queued = await jobs().update({ where: { id: job.id }, data: { spec } });
      wake();
      return queued;
    },

    /** Recovers what the previous process left, then works off the queue. */
    start(): void {
      if (started) return;
      started = true;
      busy = true;
      timer = setInterval(wake, POLL_MS);
      recover()
        .catch((error) => logError(`the jobs could not be recovered: ${messageOf(error)}`))
        .finally(() => {
          busy = false;
          wake();
        });
    },

    /** Ends the running child; its job stays active for the next start. */
    async stop(): Promise<void> {
      stopping = true;
      clearInterval(timer);
      if (!current?.child) return;
      const { child, exited } = current;
      child.kill('SIGTERM');
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([
        exited,
        new Promise((done) => {
          timeout = setTimeout(done, STOP_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timeout);
    },

    wake,
    recover,
    publishWorkerJob,
    cancel,
    /** The finishing logic of every mode, for the worker service. */
    applyEvent: apply,

    async retry(jobId: number): Promise<void> {
      const job: JobRow | null = await jobs().findOne({ where: { id: jobId } });
      if (!job) throw notFound(`job ${jobId} not found`);
      if (job.status !== 'failed' && job.status !== 'cancelled') {
        throw conflict(`job ${jobId} is ${job.status}: only a failed or cancelled one is retried`);
      }
      const { count } = await jobs().updateMany({
        where: { id: jobId, status: job.status },
        data: changes(job, { type: 'retry' }),
      });
      if (count !== 1) throw conflict(`job ${jobId} has changed meanwhile`);
      wake();
    },
  };
};

export default runner;
