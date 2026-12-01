import type { Core } from '@strapi/strapi';
import { PROTOCOL, type JobSpec } from 'sequences-video-kit-processor/protocol';

import { getConfig } from '../config';
import { JOB_UID, PLUGIN_ID, UPLOAD_SESSION_UID } from '../constants';
import { FINAL, transition, type LeaseEvent } from '../core/lease';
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
    return count === 1 ? { job: job.spec as JobSpec, lease, leaseSeconds } : undefined;
  };

  /** A worker's job when its lease is the one in the row. */
  const leased = async (id: number, lease: string): Promise<WorkerJobRow> => {
    const job: WorkerJobRow | null = await jobs().findOne({ where: { id } });
    if (!job) throw notFound(`job ${id} not found`);
    if (!job.lease || job.lease !== lease) throw gone();
    return job;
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
        return { cancel: false, leaseSeconds, status: job.status };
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
