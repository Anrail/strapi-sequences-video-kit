import { createHash } from 'node:crypto';
import { createReadStream, promises } from 'node:fs';
import type { IncomingHttpHeaders } from 'node:http';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import type { Core } from '@strapi/strapi';
import { PROTOCOL, validateBundle, type JobSpec } from 'sequences-video-kit-processor/protocol';

import { getConfig } from '../config';
import { ASSET_UID, JOB_UID, PLUGIN_ID, UPLOAD_SESSION_UID } from '../constants';
import { FINAL, transition, type LeaseEvent } from '../core/lease';
import { createStore } from '../core/upload-store';
import { checkWorkDir as defaultCheckWorkDir } from '../core/workdir';
import { isExpired, leaseUntil, newLease, redactToken } from '../core/worker-lease';
import { badRequest, conflict, notFound, PluginError } from '../errors';
import pkg from '../../../package.json';
import { QUEUE_ORDER, type JobRow } from './runner';

const WORKER_MODES = ['local-cli', 'remote'];
const LEASED = ['claimed', 'encoding', 'uploading'];
const STAGES = ['claimed', 'encoding', 'uploading'];
const MAX_WAIT_SECONDS = 25;
const POLL_MS = 1000;
const LAST_WORKER_KEY = 'worker';
/** The name of a bundle file (spec 7.2). */
const FILE_NAME = /^[a-z0-9][a-z0-9._-]*$/;
const SHA256 = /^[0-9a-f]{64}$/;

interface OutputSession {
  id: number;
  bytes: number | string;
  partBytes: number;
  sha256: string;
  status: string;
  jobId: number;
  purpose: string;
}

interface WorkerJobRow extends JobRow {
  mode?: string;
  lease?: string | null;
  leaseUntil?: Date | string | null;
}

/** What a request tells about the worker behind it. */
export interface Caller {
  processor?: string;
  /** The bearer token of the request: it is redacted from stored logs, never stored itself. */
  token?: string;
}

interface Dependencies {
  strapi: Core.Strapi;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  checkWorkDir?: typeof defaultCheckWorkDir;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const requireString = (body: Record<string, unknown>, field: string, max?: number): string => {
  const value = body[field];
  if (typeof value !== 'string' || value === '' || (max !== undefined && value.length > max)) {
    throw badRequest(
      `${field} must be a non-empty string${max ? ` of up to ${max} characters` : ''}`
    );
  }
  return value;
};

const optionalString = (body: Record<string, unknown>, field: string): string | undefined => {
  if (body[field] === undefined) return undefined;
  if (typeof body[field] !== 'string') throw badRequest(`${field} must be a string`);
  return body[field] as string;
};

const parseBody = (input: unknown): Record<string, unknown> => {
  if (!isObject(input)) throw badRequest('the body must be a JSON object');
  return input;
};

const parseJobId = (value: unknown): number | undefined => {
  if (value === undefined) return undefined;
  const text = typeof value === 'number' ? String(value) : value;
  if (typeof text !== 'string' || !/^\d+$/.test(text) || !Number.isSafeInteger(Number(text))) {
    throw badRequest('jobId must be a positive integer');
  }
  const id = Number(text);
  if (id < 1) throw badRequest('jobId must be a positive integer');
  return id;
};

const gone = () => new PluginError(410, 'the lease is not held by this worker any more');

const messageOf = (error: unknown) => (error as Error).message;

/** The worker side of the jobs (spec 8): claims, leases, heartbeats and failures. */
const worker = ({
  strapi,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  checkWorkDir = defaultCheckWorkDir,
}: Dependencies) => {
  const jobs = () => strapi.db.query(JOB_UID);
  const sessions = () => strapi.db.query(UPLOAD_SESSION_UID);
  const runner = () => strapi.plugin(PLUGIN_ID).service('runner');

  const date = () => new Date(now());
  const options = () => ({ maxAttempts: getConfig(strapi).maxAttempts, now: date() });

  /** Records an event through the runner; a job that goes back to the queue loses its lease. */
  const applyEvent = async (job: WorkerJobRow, event: LeaseEvent, extra: object = {}) => {
    const requeued = transition(job, event, options()).status === 'queued';
    const cleared = requeued ? { lease: null, leaseUntil: null, claimedBy: null } : {};
    return runner().applyEvent(job, event, { ...cleared, ...extra }) as Promise<WorkerJobRow>;
  };

  const recordWorker = async (processorId: string, processor: string | undefined) => {
    try {
      await strapi.store({ type: 'plugin', name: PLUGIN_ID }).set({
        key: LAST_WORKER_KEY,
        value: { processorId, processor: processor ?? 'unknown', at: date().toISOString() },
      });
    } catch (error) {
      strapi.log.warn(`[${PLUGIN_ID}] the last worker was not recorded: ${messageOf(error)}`);
    }
  };

  /** Why a queued job cannot be claimed by a worker with these encoders, or undefined. */
  const refusal = async (job: WorkerJobRow, encoders: string[]): Promise<string | undefined> => {
    if (job.status !== 'queued')
      return `job ${job.id} is ${job.status}: only a queued job is claimed`;
    if (!job.mode || !WORKER_MODES.includes(job.mode)) {
      return `job ${job.id} runs in ${job.mode ?? 'unknown'} mode, not in a worker mode`;
    }
    if ((job as { cancelRequested?: boolean | null }).cancelRequested) {
      return `job ${job.id} has a cancel request`;
    }
    if (!job.spec) return `job ${job.id} has no spec yet`;
    const storing = await sessions().findOne({
      where: { assetId: job.assetId, purpose: 'master', status: 'storing' },
    });
    if (storing) return `the master of job ${job.id} is still being stored`;
    const spec = job.spec as JobSpec;
    const needsH265 = spec.outputs?.some(
      (output) => output.type === 'af' && output.codec === 'h265'
    );
    if (needsH265 && !encoders.includes('libx265')) {
      return `job ${job.id} has an h265 output and the worker has no libx265`;
    }
    return undefined;
  };

  /** One statement claims the job; undefined when another request or a cancel came first. */
  const tryClaim = async (job: WorkerJobRow, processorId: string) => {
    const { leaseSeconds } = getConfig(strapi);
    const lease = newLease();
    const data = {
      ...transition(job, { type: 'claim' }, options()),
      claimedBy: processorId,
      lease,
      leaseUntil: leaseUntil(date(), leaseSeconds),
      progress: null,
    };
    const { count } = await jobs().updateMany({
      where: { id: job.id, status: 'queued', cancelRequested: false },
      data,
    });
    if (count !== 1) return undefined;
    try {
      await strapi.db
        .query(ASSET_UID)
        .update({ where: { id: job.assetId }, data: { status: 'processing' } });
    } catch (error) {
      strapi.log.warn(
        `[${PLUGIN_ID}] asset ${job.assetId} not set processing: ${messageOf(error)}`
      );
    }
    return { job: job.spec as JobSpec, lease, leaseSeconds };
  };

  /** A worker's job when its lease is the one in the row. */
  const leased = async (id: number, lease: string): Promise<WorkerJobRow> => {
    const job: WorkerJobRow | null = await jobs().findOne({ where: { id } });
    if (!job) throw notFound(`job ${id} not found`);
    if (!job.lease || job.lease !== lease) throw gone();
    return job;
  };

  /** A worker's job when its lease is the one in the row and the job is still being worked on. */
  const working = async (id: number, lease: string): Promise<WorkerJobRow> => {
    const job = await leased(id, lease);
    if (!LEASED.includes(job.status)) throw gone();
    return job;
  };

  const bundleDir = (id: number) => {
    const { workDir } = getConfig(strapi);
    if (!workDir) throw conflict('workDir is not configured (set SVK_WORK_DIR)');
    return join(workDir, 'jobs', String(id), 'bundle');
  };
  const filePath = (id: number, output: string, name: string) => join(bundleDir(id), output, name);

  const uploadStore = () => createStore(join(getConfig(strapi).workDir as string, 'uploads'));

  /** The session of a file of this job: `job-output` and not another job's. */
  const fileSession = async (id: number, uploadId: number): Promise<OutputSession> => {
    const session: OutputSession | null = await sessions().findOne({
      where: { id: uploadId, purpose: 'job-output', jobId: id },
    });
    if (!session) throw notFound(`upload ${uploadId} not found`);
    return session;
  };

  const sizeOf = (path: string) =>
    promises.stat(path).then(
      (stats) => (stats.isFile() ? stats.size : undefined),
      () => undefined
    );

  const sha256Of = async (path: string): Promise<string> => {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
    return hash.digest('hex');
  };

  const sweep = async (): Promise<void> => {
    const expired: WorkerJobRow[] = await jobs().findMany({
      where: {
        mode: { $in: WORKER_MODES },
        status: { $in: LEASED },
        leaseUntil: { $lt: date() },
      },
    });
    for (const { id } of expired) {
      try {
        // Read again: the worker may have sent a heartbeat meanwhile.
        const job: WorkerJobRow | null = await jobs().findOne({ where: { id } });
        if (job && isExpired(job, date())) await applyEvent(job, { type: 'lost' });
      } catch (error) {
        strapi.log.error(`[${PLUGIN_ID}] lease sweep of job ${id}: ${messageOf(error)}`);
      }
    }
  };

  return {
    sweep,

    async hello(caller: Caller & { processorId?: string }) {
      await recordWorker(caller.processorId ?? 'unknown', caller.processor);
      const { partBytes, leaseSeconds } = getConfig(strapi);
      return {
        plugin: pkg.version,
        protocol: { min: PROTOCOL.min, max: PROTOCOL.max },
        partBytes,
        leaseSeconds,
      };
    },

    /** The claim of a job, or undefined for "nothing queued" (204). */
    async claim(input: unknown, caller: Caller) {
      const body = parseBody(input);
      const processorId = requireString(body, 'processorId', 128);
      const capabilities = body.capabilities;
      if (
        !isObject(capabilities) ||
        !Array.isArray(capabilities.encoders) ||
        !capabilities.encoders.every((name) => typeof name === 'string')
      ) {
        throw badRequest('capabilities.encoders must be an array of strings');
      }
      const encoders = capabilities.encoders as string[];
      const jobId = parseJobId(body.jobId);
      const waitSeconds = body.waitSeconds as number | undefined;
      if (
        waitSeconds !== undefined &&
        (typeof waitSeconds !== 'number' || !Number.isFinite(waitSeconds) || waitSeconds < 0)
      ) {
        throw badRequest('waitSeconds must be a number of 0 or more');
      }

      await sweep();
      await recordWorker(processorId, caller.processor);

      if (jobId !== undefined) {
        const job: WorkerJobRow | null = await jobs().findOne({ where: { id: jobId } });
        if (!job) throw notFound(`job ${jobId} not found`);
        const reason = await refusal(job, encoders);
        if (reason) throw conflict(reason);
        const claimed = await tryClaim(job, processorId);
        if (!claimed) throw conflict(`job ${jobId} was taken or cancelled meanwhile`);
        return claimed;
      }

      const deadline = now() + Math.min(waitSeconds ?? 0, MAX_WAIT_SECONDS) * 1000;
      for (;;) {
        const queued: WorkerJobRow[] = await jobs().findMany({
          where: { status: 'queued', mode: 'remote', cancelRequested: false },
          orderBy: QUEUE_ORDER,
        });
        for (const job of queued) {
          if (await refusal(job, encoders)) continue;
          const claimed = await tryClaim(job, processorId);
          if (claimed) return claimed;
        }
        if (now() >= deadline) return undefined;
        await sleep(POLL_MS);
      }
    },

    async heartbeat(id: number, input: unknown, { token = '' }: Caller) {
      const body = parseBody(input);
      const lease = requireString(body, 'lease');
      const stage = optionalString(body, 'stage');
      if (stage !== undefined && !['encoding', 'uploading', 'publishing'].includes(stage)) {
        throw badRequest('stage must be encoding, uploading or publishing');
      }
      const progress = body.progress;
      if (
        progress !== undefined &&
        (!isObject(progress) ||
          typeof progress.output !== 'string' ||
          typeof progress.percent !== 'number' ||
          !Number.isFinite(progress.percent))
      ) {
        throw badRequest('progress must be { output: string, percent: number }');
      }
      const logTail = optionalString(body, 'logTail');
      const { leaseSeconds } = getConfig(strapi);

      const job = await leased(id, lease);
      if ((FINAL as readonly string[]).includes(job.status)) {
        // The error says which outputs failed (partial) or why the job failed.
        const error = (job as { error?: string | null }).error;
        return { cancel: false, leaseSeconds, status: job.status, ...(error ? { error } : {}) };
      }
      // A publishing job belongs to the server's publish, which a cancel here would race.
      if (
        LEASED.includes(job.status) &&
        (job as { cancelRequested?: boolean | null }).cancelRequested
      ) {
        const next = await applyEvent(job, { type: 'cancelled' });
        return { cancel: true, leaseSeconds, status: next.status };
      }

      let data: Record<string, unknown> = {};
      if (LEASED.includes(job.status)) data.leaseUntil = leaseUntil(date(), leaseSeconds);
      // Only a later stage counts; publishing is the server's own.
      if (
        (stage === 'encoding' || stage === 'uploading') &&
        STAGES.indexOf(stage) > STAGES.indexOf(job.status)
      ) {
        data = { ...data, ...transition(job, { type: 'stage', stage }, options()) };
      }
      const status = (data.status as string | undefined) ?? job.status;
      if (progress !== undefined) {
        const { output, percent } = progress as { output: string; percent: number };
        data.progress = { output, stage: status, percent };
      }
      if (logTail !== undefined) data.logTail = redactToken(logTail, token);

      const { count } = await jobs().updateMany({
        where: { id, lease, status: job.status },
        data,
      });
      if (count !== 1) throw gone();
      return { cancel: false, leaseSeconds, status };
    },

    /** Opens or resumes the upload of one bundle file (D21 item 6). */
    async files(id: number, input: unknown) {
      const body = parseBody(input);
      const lease = requireString(body, 'lease');
      const job = await working(id, lease);

      const output = requireString(body, 'output');
      const outputs = (job.spec as JobSpec | undefined)?.outputs ?? [];
      if (!outputs.some((item) => item.id === output)) {
        throw badRequest(`output ${output} is not an output of the spec of job ${id}`);
      }
      const name = requireString(body, 'name');
      if (!FILE_NAME.test(name)) throw badRequest(`name must match ${FILE_NAME.source}`);
      const config = getConfig(strapi);
      const { bytes } = body;
      if (!Number.isSafeInteger(bytes) || (bytes as number) < 1) {
        throw badRequest('bytes must be a positive integer');
      }
      if ((bytes as number) > config.maxMasterBytes) {
        throw badRequest(`bytes must not exceed ${config.maxMasterBytes}`);
      }
      const hash = requireString(body, 'sha256');
      if (!SHA256.test(hash)) throw badRequest('sha256 must be 64 lowercase hex characters');

      const check = await checkWorkDir({
        workDir: config.workDir,
        appRoot: strapi.dirs.app.root,
      });
      if (!check.ok) throw conflict(`Uploads are off: ${check.reason}`);

      const store = uploadStore();
      const existing: OutputSession[] = await sessions().findMany({
        where: { purpose: 'job-output', jobId: id, output, filename: name, sha256: hash },
        orderBy: { id: 'desc' },
      });
      for (const session of existing) {
        const key = String(session.id);
        if (session.status === 'open' && (await store.exists(key))) {
          return {
            uploadId: session.id,
            partBytes: session.partBytes,
            receivedParts: await store.received(key),
            done: false,
          };
        }
        if (session.status === 'done' && (await sizeOf(filePath(id, output, name))) === bytes) {
          const parts = Math.ceil((bytes as number) / session.partBytes);
          return {
            uploadId: session.id,
            partBytes: session.partBytes,
            receivedParts: Array.from({ length: parts }, (_, n) => n),
            done: true,
          };
        }
      }

      const { partBytes } = config;
      const session = await sessions().create({
        data: {
          purpose: 'job-output',
          assetId: job.assetId,
          jobId: id,
          output,
          filename: name,
          mime: 'application/octet-stream',
          bytes,
          partBytes,
          sha256: hash,
          status: 'open',
          touchedAt: date(),
        },
      });
      try {
        await store.create(String(session.id), bytes as number, partBytes);
      } catch (error) {
        await sessions().delete({ where: { id: session.id } });
        throw error;
      }
      return { uploadId: session.id as number, partBytes, receivedParts: [], done: false };
    },

    async filePart(
      id: number,
      uploadId: number,
      n: number,
      stream: Readable,
      headers: IncomingHttpHeaders
    ) {
      const lease = headers['x-svk-lease'];
      if (typeof lease !== 'string' || lease === '') throw gone();
      await working(id, lease);
      const session = await fileSession(id, uploadId);
      if (session.status !== 'open') throw conflict(`upload ${uploadId} is ${session.status}`);

      const sha256 = headers['x-part-sha256'] as string | undefined;
      await uploadStore().writePart(String(uploadId), n, stream, { sha256 });
      await sessions().update({ where: { id: uploadId }, data: { touchedAt: date() } });
    },

    async fileComplete(id: number, uploadId: number, input: unknown) {
      const body = parseBody(input);
      const lease = requireString(body, 'lease');
      await working(id, lease);
      const session = await fileSession(id, uploadId);
      if (session.status === 'done') return { ok: true };
      if (session.status !== 'open') throw conflict(`upload ${uploadId} is ${session.status}`);

      const store = uploadStore();
      const key = String(uploadId);
      const missingParts = await store.missing(key);
      if (missingParts.length > 0) throw conflict('missing parts', { missingParts });
      if ((await sha256Of(store.dataPath(key))) !== session.sha256) {
        throw badRequest('the sha256 of the file does not match; send it again');
      }

      const { output, filename } = session as OutputSession & { output: string; filename: string };
      const target = filePath(id, output, filename);
      await promises.mkdir(dirname(target), { recursive: true });
      await promises.rm(target, { force: true });
      await promises.rename(store.dataPath(key), target);
      await sessions().update({ where: { id: uploadId }, data: { status: 'done' } });
      await store.remove(key);
      return { ok: true };
    },

    /** Validates the bundle and starts its publish (D21 item 6). */
    async complete(id: number, input: unknown, caller: Caller & { processorId?: string }) {
      const body = parseBody(input);
      const lease = requireString(body, 'lease');
      const job = await leased(id, lease);
      if (job.status === 'publishing' || (FINAL as readonly string[]).includes(job.status)) {
        return { status: job.status };
      }
      if (!LEASED.includes(job.status)) throw gone();

      const result = validateBundle(body.bundle);
      if ('errors' in result)
        throw badRequest(`the bundle is invalid: ${result.errors.join('; ')}`);
      const { bundle } = result;
      if (bundle.jobId !== String(id)) {
        throw badRequest(`bundle.jobId ${bundle.jobId} is not the id of job ${id}`);
      }
      const ids = new Set(
        ((job.spec as JobSpec | undefined)?.outputs ?? []).map((item) => item.id)
      );
      const unknown = bundle.outputs.find((item) => !ids.has(item.id));
      if (unknown) throw badRequest(`output ${unknown.id} of the bundle is not in the spec`);

      const missing: { output: string; name: string }[] = [];
      for (const output of bundle.outputs.filter((item) => item.status === 'ok')) {
        for (const file of output.files ?? []) {
          const [session]: OutputSession[] = await sessions().findMany({
            where: {
              purpose: 'job-output',
              jobId: id,
              output: output.id,
              filename: file.name,
              sha256: file.sha256,
              status: 'done',
            },
            orderBy: { id: 'desc' },
            limit: 1,
          });
          const size = session ? await sizeOf(filePath(id, output.id, file.name)) : undefined;
          if (size !== file.bytes) missing.push({ output: output.id, name: file.name });
        }
      }
      if (missing.length > 0) {
        throw new PluginError(422, 'the bundle names files that were not uploaded', { missing });
      }

      // Written first: a restart that finds the job publishing must find its bundle too.
      await promises.mkdir(bundleDir(id), { recursive: true });
      await promises.writeFile(join(bundleDir(id), 'bundle.json'), JSON.stringify(bundle));
      const { count } = await jobs().updateMany({
        where: { id, lease, status: { $in: LEASED } },
        data: transition(job, { type: 'uploaded' }, options()),
      });
      if (count !== 1) throw gone();
      await recordWorker(caller.processorId ?? 'unknown', caller.processor);

      // The publish takes long: the worker polls the heartbeat for its end.
      runner()
        .publishWorkerJob(id)
        .catch((error: Error) =>
          strapi.log.error(`[${PLUGIN_ID}] publish of job ${id}: ${messageOf(error)}`)
        );
      return { status: 'publishing' };
    },

    async fail(id: number, input: unknown, { token = '' }: Caller) {
      const body = parseBody(input);
      const lease = requireString(body, 'lease');
      const error = requireString(body, 'error');
      if (typeof body.retryable !== 'boolean') throw badRequest('retryable must be a boolean');
      const logTail = optionalString(body, 'logTail');

      const job = await leased(id, lease);
      if (job.status === 'queued' || (FINAL as readonly string[]).includes(job.status)) {
        throw conflict(`job ${id} is ${job.status}: only an active job can fail`);
      }
      const next = await applyEvent(
        job,
        { type: 'exit', code: body.retryable ? 1 : 2, error },
        logTail === undefined ? {} : { logTail: redactToken(logTail, token) }
      );
      return { status: next.status };
    },
  };
};

export default worker;
