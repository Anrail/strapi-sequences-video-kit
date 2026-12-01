import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import bootstrap from '../server/src/bootstrap';
import destroy from '../server/src/destroy';
import workerController from '../server/src/controllers/worker';
import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import runnerService from '../server/src/services/runner';
import workerService from '../server/src/services/worker';
import pkg from '../package.json';
import { makeStrapi, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const START = Date.parse('2026-12-02T12:00:00.000Z');
const TOKEN = 'tok-0123456789abcdef';

let workDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'worker-'));
});

afterEach(async () => {
  await promises.rm(workDir, { recursive: true, force: true, maxRetries: 3 });
});

const AF_H264 = { id: '1920-h264', type: 'af', codec: 'h264', maxWidth: 1920, crf: 23, gop: 1 };
const AF_H265 = { ...AF_H264, id: '1920-h265', codec: 'h265' };

const setup = ({ maxAttempts = 3 }: { maxAttempts?: number } = {}) => {
  const fake = makeStrapi({ pluginConfig: { workDir, maxAttempts, leaseSeconds: 120 } });
  const clock = { time: START };
  const sleeps: number[] = [];

  fake.services.settings = { get: vi.fn(async () => structuredClone(DEFAULT_SETTINGS)) };
  const runner = runnerService({ strapi: fake.strapi, now: () => clock.time });
  fake.services.runner = runner;
  const sleep = async (ms: number) => {
    sleeps.push(ms);
    clock.time += ms;
  };
  const worker = workerService({ strapi: fake.strapi, now: () => clock.time, sleep });
  fake.services.worker = worker;
  const controller = workerController({ strapi: fake.strapi });

  const addJob = (id: number, data: Row = {}, asset: Row = {}) => {
    fake.tables.assets.push({
      id,
      kind: 'sequence',
      slug: `asset-${id}`,
      status: 'queued',
      error: null,
      variants: [],
      ...asset,
    });
    fake.tables.jobs.push({
      id,
      assetId: id,
      kind: 'sequence',
      status: 'queued',
      mode: 'local-cli',
      priority: 1,
      attempts: 0,
      cancelRequested: false,
      createdAt: new Date(START),
      spec: { protocol: 1, jobId: String(id), outputs: [AF_H264] },
      ...data,
    });
    return fake.tables.jobs.find((job) => job.id === id)!;
  };

  const call = async (
    action: 'hello' | 'claim' | 'heartbeat' | 'fail',
    {
      params = {},
      body,
      headers = {},
      strategy = 'content-api-token',
    }: { params?: Row; body?: unknown; headers?: Row; strategy?: string } = {}
  ) => {
    const ctx: Row = {
      params,
      status: 404,
      body: undefined,
      state: { auth: { strategy: { name: strategy } } },
      request: {
        body,
        headers: { 'x-svk-protocol': '1', authorization: `Bearer ${TOKEN}`, ...headers },
      },
    };
    await (controller as any)[action](ctx);
    return { status: ctx.status as number, body: ctx.body as any };
  };

  const claim = (jobId: number | undefined, extra: Row = {}) =>
    call('claim', {
      body: { processorId: 'laptop', capabilities: { encoders: ['libx264'] }, jobId, ...extra },
    });

  return { ...fake, clock, sleeps, worker, call, claim, addJob, runner };
};

const job = (ctx: ReturnType<typeof setup>, id: number) =>
  ctx.tables.jobs.find((row) => row.id === id)!;

describe('guards', () => {
  const REQUESTS = [
    ['hello', {}],
    ['claim', { body: { processorId: 'p', capabilities: { encoders: [] } } }],
    ['heartbeat', { params: { id: '1' }, body: { lease: 'x' } }],
    ['fail', { params: { id: '1' }, body: { lease: 'x', error: 'e', retryable: true } }],
  ] as const;

  it.each(REQUESTS)('%s answers 426 without the protocol header', async (action, request) => {
    const ctx = setup();
    const { status, body } = await ctx.call(action, {
      ...request,
      headers: { 'x-svk-protocol': undefined },
    });

    expect(status).toBe(426);
    expect(body.error.details).toEqual({ protocol: { min: 1, max: 1 } });
    expect(body.error.message).toContain('sequences-video-kit-processor');
  });

  it.each(REQUESTS)('%s answers 426 outside the range', async (action, request) => {
    const ctx = setup();
    const newer = await ctx.call(action, { ...request, headers: { 'x-svk-protocol': '2' } });
    const older = await ctx.call(action, { ...request, headers: { 'x-svk-protocol': '0' } });

    expect(newer.status).toBe(426);
    expect(newer.body.error.message).toContain('strapi-sequences-video-kit');
    expect(newer.body.error.details.protocol).toEqual({ min: 1, max: 1 });
    expect(older.status).toBe(426);
    expect(older.body.error.message).toContain('sequences-video-kit-processor');
  });

  it.each(REQUESTS)('%s answers 403 for another auth strategy', async (action, request) => {
    const ctx = setup();
    for (const strategy of ['users-permissions', 'admin']) {
      const { status } = await ctx.call(action, { ...request, strategy });
      expect(status).toBe(403);
    }
  });

  it('accepts the api-token strategy name of earlier Strapi 5 releases', async () => {
    const ctx = setup();
    const { status } = await ctx.call('hello', { strategy: 'api-token' });
    expect(status).toBe(200);
  });

  it('checks the protocol before the strategy', async () => {
    const ctx = setup();
    const { status } = await ctx.call('hello', {
      strategy: 'users-permissions',
      headers: { 'x-svk-protocol': undefined },
    });

    expect(status).toBe(426);
  });

  it.each(['0', '-1', 'abc', '1.5', ''])('refuses the job id %j with 400', async (id) => {
    const ctx = setup();
    const { status, body } = await ctx.call('heartbeat', { params: { id }, body: { lease: 'x' } });

    expect(status).toBe(400);
    expect(body.error.message).toContain('id');
  });
});

describe('hello', () => {
  it('answers the plugin version, protocol and config, and records the worker', async () => {
    const ctx = setup();
    const { status, body } = await ctx.call('hello', {
      headers: { 'x-svk-processor': 'svk 0.1.0', 'x-svk-processor-id': 'laptop' },
    });

    expect(status).toBe(200);
    expect(body).toEqual({
      plugin: pkg.version,
      protocol: { min: 1, max: 1 },
      partBytes: 33554432,
      leaseSeconds: 120,
    });
    expect(ctx.storeValues.get('worker')).toEqual({
      processorId: 'laptop',
      processor: 'svk 0.1.0',
      at: new Date(START).toISOString(),
    });
  });

  it('records unknown without the headers', async () => {
    const ctx = setup();
    await ctx.call('hello');

    expect(ctx.storeValues.get('worker')).toMatchObject({
      processorId: 'unknown',
      processor: 'unknown',
    });
  });
});

describe('claim', () => {
  it('claims a queued job and answers its spec and a lease', async () => {
    const ctx = setup();
    const row = ctx.addJob(1);

    const { status, body } = await ctx.claim(1);

    expect(status).toBe(200);
    expect(body.job).toEqual(row.spec);
    expect(body.lease).toMatch(/^[0-9a-f]{64}$/);
    expect(body.leaseSeconds).toBe(120);
    expect(row).toMatchObject({
      status: 'claimed',
      claimedBy: 'laptop',
      lease: body.lease,
      leaseUntil: new Date(START + 120_000),
      startedAt: new Date(START),
      progress: null,
    });
    expect(ctx.storeValues.get('worker')).toMatchObject({ processorId: 'laptop' });
    expect(ctx.tables.assets[0].status).toBe('processing');
  });

  it('accepts a jobId given as digits', async () => {
    const ctx = setup();
    ctx.addJob(1);

    expect((await ctx.claim('1' as any)).status).toBe(200);
  });

  it('answers 409 for a second claim of the same job', async () => {
    const ctx = setup();
    ctx.addJob(1);
    await ctx.claim(1);

    const second = await ctx.claim(1);

    expect(second.status).toBe(409);
    expect(second.body.error.message).toContain('claimed');
  });

  it('answers 404 for an unknown job', async () => {
    expect((await setup().claim(9)).status).toBe(404);
  });

  it.each([
    ['a server job', { mode: 'server' }],
    ['a cancelled one', { cancelRequested: true }],
    ['one without spec', { spec: null }],
    ['a final one', { status: 'failed' }],
  ])('answers 409 for %s', async (_name, data) => {
    const ctx = setup();
    ctx.addJob(1, data);

    expect((await ctx.claim(1)).status).toBe(409);
    expect(job(ctx, 1).status).not.toBe('claimed');
  });

  it('answers 409 while the master of the asset is storing', async () => {
    const ctx = setup();
    ctx.addJob(1);
    ctx.tables.sessions.push({ id: 1, assetId: 1, purpose: 'master', status: 'storing' });

    const { status, body } = await ctx.claim(1);

    expect(status).toBe(409);
    expect(body.error.message).toContain('stored');
  });

  it('answers 409 for an h265 job without libx265', async () => {
    const ctx = setup();
    ctx.addJob(1, { spec: { protocol: 1, jobId: '1', outputs: [AF_H264, AF_H265] } });

    const { status, body } = await ctx.claim(1);

    expect(status).toBe(409);
    expect(body.error.message).toContain('libx265');
    const ok = await ctx.claim(1, { capabilities: { encoders: ['libx264', 'libx265'] } });
    expect(ok.status).toBe(200);
  });

  it.each([
    ['processorId missing', { processorId: undefined }, 'processorId'],
    ['processorId too long', { processorId: 'p'.repeat(129) }, 'processorId'],
    ['capabilities missing', { capabilities: undefined }, 'capabilities'],
    ['encoders not strings', { capabilities: { encoders: [1] } }, 'encoders'],
    ['jobId malformed', { jobId: 'x1' }, 'jobId'],
    ['jobId zero', { jobId: 0 }, 'jobId'],
    ['waitSeconds negative', { waitSeconds: -1 }, 'waitSeconds'],
    ['waitSeconds text', { waitSeconds: '5' }, 'waitSeconds'],
  ])('answers 400 naming the field: %s', async (_name, change, field) => {
    const ctx = setup();
    const { status, body } = await ctx.call('claim', {
      body: { processorId: 'p', capabilities: { encoders: [] }, ...change },
    });

    expect(status).toBe(400);
    expect(body.error.message).toContain(field);
  });

  it('answers 400 for a body that is not an object', async () => {
    expect((await setup().call('claim', { body: 'x' })).status).toBe(400);
  });

  it('sweeps expired leases before it claims', async () => {
    const ctx = setup();
    const old = ctx.addJob(1, {
      status: 'encoding',
      lease: 'old',
      leaseUntil: new Date(START - 1000),
      claimedBy: 'other',
    });

    const { status } = await ctx.claim(1);

    expect(status).toBe(200);
    expect(old.attempts).toBe(1);
    expect(old.lease).not.toBe('old');
    expect(old.claimedBy).toBe('laptop');
  });

  describe('without a jobId', () => {
    it('takes the next remote job in queue order, skipping the others', async () => {
      const ctx = setup();
      ctx.addJob(1, { mode: 'local-cli' });
      ctx.addJob(2, { mode: 'remote', priority: 2 });
      ctx.addJob(3, { mode: 'remote', priority: 1, createdAt: new Date(START + 10) });
      ctx.addJob(4, { mode: 'remote', priority: 1, createdAt: new Date(START) });
      ctx.addJob(5, { mode: 'remote', priority: 0, spec: null });

      const { status, body } = await ctx.claim(undefined);

      expect(status).toBe(200);
      expect(body.job.jobId).toBe('4');
      expect(job(ctx, 4).status).toBe('claimed');
      expect(job(ctx, 3).status).toBe('queued');
    });

    it('skips a job it cannot encode', async () => {
      const ctx = setup();
      ctx.addJob(1, { mode: 'remote', spec: { protocol: 1, jobId: '1', outputs: [AF_H265] } });
      ctx.addJob(2, { mode: 'remote' });

      expect((await ctx.claim(undefined)).body.job.jobId).toBe('2');
    });

    it('answers 204 at once without waitSeconds', async () => {
      const ctx = setup();
      ctx.addJob(1, { mode: 'local-cli' });

      const { status, body } = await ctx.claim(undefined);

      expect(status).toBe(204);
      expect(body).toBeUndefined();
      expect(ctx.sleeps).toEqual([]);
    });

    it('polls once a second up to waitSeconds, capped at 25', async () => {
      const ctx = setup();

      const short = await ctx.claim(undefined, { waitSeconds: 3 });
      expect(short.status).toBe(204);
      expect(ctx.sleeps).toEqual([1000, 1000, 1000]);

      ctx.sleeps.length = 0;
      const long = await ctx.claim(undefined, { waitSeconds: 600 });
      expect(long.status).toBe(204);
      expect(ctx.sleeps).toHaveLength(25);
    });

    it('claims a job that arrives while it waits', async () => {
      const ctx = setup();
      const sleep = async (ms: number) => {
        ctx.clock.time += ms;
        // The first poll found nothing: the job is queued before the second.
        if (!ctx.tables.jobs.length) ctx.addJob(1, { mode: 'remote' });
      };
      const worker = workerService({ strapi: ctx.strapi, now: () => ctx.clock.time, sleep });

      const claimed = await worker.claim(
        { processorId: 'p', capabilities: { encoders: [] }, waitSeconds: 5 },
        {}
      );

      expect(claimed?.job.jobId).toBe('1');
      expect(ctx.clock.time).toBe(START + 1000);
    });
  });
});

describe('heartbeat', () => {
  const claimed = async (ctx: ReturnType<typeof setup>, id = 1) => {
    const row = ctx.addJob(id);
    const { body } = await ctx.claim(id);
    return { row, lease: body.lease as string };
  };
  const beat = (ctx: ReturnType<typeof setup>, lease: string, body: Row = {}, id = 1) =>
    ctx.call('heartbeat', { params: { id: String(id) }, body: { lease, ...body } });

  it('extends the lease and answers cancel false with the status', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);
    ctx.clock.time += 60_000;

    const { status, body } = await beat(ctx, lease);

    expect(status).toBe(200);
    expect(body).toEqual({ cancel: false, leaseSeconds: 120, status: 'claimed' });
    expect(row.leaseUntil).toEqual(new Date(START + 180_000));
  });

  it('applies a later stage and ignores the same, an earlier and publishing', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);

    expect((await beat(ctx, lease, { stage: 'encoding' })).body.status).toBe('encoding');
    expect((await beat(ctx, lease, { stage: 'encoding' })).body.status).toBe('encoding');
    expect((await beat(ctx, lease, { stage: 'uploading' })).body.status).toBe('uploading');
    expect((await beat(ctx, lease, { stage: 'encoding' })).body.status).toBe('uploading');
    expect((await beat(ctx, lease, { stage: 'publishing' })).body.status).toBe('uploading');
    expect(row.status).toBe('uploading');
  });

  it('stores the progress and a log tail cut to 8 KB with the token replaced', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);
    const logTail = `${'x'.repeat(9000)} using ${TOKEN} and ${TOKEN}`;

    await beat(ctx, lease, {
      stage: 'encoding',
      progress: { output: '1920-h264', percent: 42 },
      logTail,
    });

    expect(row.progress).toEqual({ output: '1920-h264', stage: 'encoding', percent: 42 });
    expect(Buffer.byteLength(row.logTail)).toBeLessThanOrEqual(8192);
    expect(row.logTail).toContain('using [redacted] and [redacted]');
    expect(row.logTail).not.toContain(TOKEN);
  });

  it('never writes the token anywhere', async () => {
    const ctx = setup();
    const { lease } = await claimed(ctx);
    const { body } = await beat(ctx, lease, { logTail: TOKEN });

    expect(JSON.stringify([ctx.tables, body, ctx.storeValues])).not.toContain(TOKEN);
    expect(JSON.stringify(ctx.strapi.log)).not.toContain(TOKEN);
  });

  it.each([
    ['stage', { stage: 'done' }],
    ['progress', { progress: { output: 'a', percent: 'x' } }],
    ['logTail', { logTail: 5 }],
  ])('answers 400 naming %s', async (field, extra) => {
    const ctx = setup();
    const { lease } = await claimed(ctx);

    const { status, body } = await beat(ctx, lease, extra);

    expect(status).toBe(400);
    expect(body.error.message).toContain(field);
  });

  it('answers 400 without a lease', async () => {
    const ctx = setup();
    await claimed(ctx);

    const { status, body } = await ctx.call('heartbeat', { params: { id: '1' }, body: {} });

    expect(status).toBe(400);
    expect(body.error.message).toContain('lease');
  });

  it('answers 410 for a wrong lease and 404 for an unknown job', async () => {
    const ctx = setup();
    const { row } = await claimed(ctx);
    const before = { ...row };

    expect((await beat(ctx, 'wrong')).status).toBe(410);
    expect((await beat(ctx, 'wrong', {}, 9)).status).toBe(404);
    expect(row).toEqual(before);
  });

  it('records a cancel request as cancelled and answers cancel true', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);
    row.cancelRequested = true;

    const { status, body } = await beat(ctx, lease);

    expect(status).toBe(200);
    expect(body).toEqual({ cancel: true, leaseSeconds: 120, status: 'cancelled' });
    expect(row.status).toBe('cancelled');
    expect(ctx.tables.assets[0].status).toBe('draft');
  });

  it('cancels a claimed job through the runner', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);

    await ctx.runner.cancel(1);
    expect(row.cancelRequested).toBe(true);

    expect((await beat(ctx, lease)).body).toMatchObject({ cancel: true, status: 'cancelled' });
  });

  it('answers 200 with the final status and changes nothing once the job is final', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);
    Object.assign(row, { status: 'done', finishedAt: new Date(START) });
    const before = { ...row };

    const { status, body } = await beat(ctx, lease, {
      stage: 'uploading',
      logTail: 'x',
      progress: { output: 'a', percent: 1 },
    });

    expect(status).toBe(200);
    expect(body).toEqual({ cancel: false, leaseSeconds: 120, status: 'done' });
    expect(row).toEqual(before);
  });

  it('gives the error of a final job, so the worker can say which outputs failed', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);
    Object.assign(row, { status: 'partial', error: '1920-h265: not stored' });

    const { body } = await beat(ctx, lease, {});

    expect(body).toEqual({
      cancel: false,
      leaseSeconds: 120,
      status: 'partial',
      error: '1920-h265: not stored',
    });
  });

  it('does not extend the lease of a publishing job', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);
    row.status = 'publishing';
    const until = row.leaseUntil;
    ctx.clock.time += 30_000;

    expect((await beat(ctx, lease)).body.status).toBe('publishing');
    expect(row.leaseUntil).toBe(until);
  });

  it('gives 410 to the old lease once the job is queued again', async () => {
    const ctx = setup();
    const { row, lease } = await claimed(ctx);
    ctx.clock.time += 121_000;
    await ctx.worker.sweep();

    expect(row).toMatchObject({ status: 'queued', lease: null, claimedBy: null });
    expect((await beat(ctx, lease)).status).toBe(410);
  });
});

describe('fail', () => {
  const failing = async (ctx: ReturnType<typeof setup>, body: Row, maxJob = 1) => {
    const row = ctx.addJob(maxJob);
    const claimed = (await ctx.claim(maxJob)).body;
    const result = await ctx.call('fail', {
      params: { id: String(maxJob) },
      body: { lease: claimed.lease, error: 'ffmpeg crashed', ...body },
    });
    return { row, result, lease: claimed.lease as string };
  };

  it('queues a retryable failure again with an attempt consumed and no lease', async () => {
    const ctx = setup();
    const { row, result, lease } = await failing(ctx, { retryable: true });

    expect(result).toEqual({ status: 200, body: { status: 'queued' } });
    expect(row).toMatchObject({
      status: 'queued',
      attempts: 1,
      error: 'ffmpeg crashed',
      lease: null,
      leaseUntil: null,
      claimedBy: null,
    });
    const again = await ctx.call('fail', {
      params: { id: '1' },
      body: { lease, error: 'x', retryable: true },
    });
    expect(again.status).toBe(410);
  });

  it('fails a permanent failure and keeps the lease for the final heartbeat', async () => {
    const ctx = setup();
    const { row, result, lease } = await failing(ctx, { retryable: false, logTail: TOKEN });

    expect(result.body).toEqual({ status: 'failed' });
    expect(row).toMatchObject({ status: 'failed', error: 'ffmpeg crashed', lease });
    expect(row.logTail).toBe('[redacted]');
    expect(ctx.tables.assets[0]).toMatchObject({ status: 'failed', error: 'ffmpeg crashed' });
    const beat = await ctx.call('heartbeat', { params: { id: '1' }, body: { lease } });
    expect(beat.body).toMatchObject({ cancel: false, status: 'failed' });
  });

  it('fails a retryable failure at maxAttempts', async () => {
    const ctx = setup({ maxAttempts: 1 });
    const { result } = await failing(ctx, { retryable: true });

    expect(result.body).toEqual({ status: 'failed' });
  });

  it('answers 409 for a job that is not active', async () => {
    const ctx = setup();
    const { row, lease } = await failing(ctx, { retryable: false });
    expect(row.status).toBe('failed');

    const again = await ctx.call('fail', {
      params: { id: '1' },
      body: { lease, error: 'x', retryable: false },
    });

    expect(again.status).toBe(409);
  });

  it('answers 410 for a wrong lease', async () => {
    const ctx = setup();
    ctx.addJob(1);
    await ctx.claim(1);

    const { status } = await ctx.call('fail', {
      params: { id: '1' },
      body: { lease: 'wrong', error: 'x', retryable: true },
    });

    expect(status).toBe(410);
    expect(job(ctx, 1).status).toBe('claimed');
  });

  it.each([
    ['error', { error: '' }],
    ['retryable', { retryable: 'yes' }],
    ['logTail', { logTail: 1 }],
  ])('answers 400 naming %s', async (field, change) => {
    const ctx = setup();
    ctx.addJob(1);
    const { body: claimed } = await ctx.claim(1);

    const { status, body } = await ctx.call('fail', {
      params: { id: '1' },
      body: { lease: claimed.lease, error: 'x', retryable: true, ...change },
    });

    expect(status).toBe(400);
    expect(body.error.message).toContain(field);
  });
});

describe('sweep', () => {
  const expired = (status: string, data: Row = {}) => ({
    status,
    lease: 'l',
    claimedBy: 'laptop',
    leaseUntil: new Date(START - 1),
    attempts: 0,
    ...data,
  });

  it('queues an expired encoding job again with an attempt consumed', async () => {
    const ctx = setup();
    const row = ctx.addJob(1, expired('encoding'));

    await ctx.worker.sweep();

    expect(row).toMatchObject({
      status: 'queued',
      attempts: 1,
      lease: null,
      leaseUntil: null,
      claimedBy: null,
    });
  });

  it.each(['claimed', 'encoding', 'uploading'])('takes an expired %s job', async (status) => {
    const ctx = setup();
    ctx.addJob(1, expired(status, { mode: 'remote' }));

    await ctx.worker.sweep();

    expect(job(ctx, 1).status).toBe('queued');
  });

  it('fails the job at maxAttempts and finishes its asset', async () => {
    const ctx = setup();
    const row = ctx.addJob(1, expired('uploading', { attempts: 2 }));

    await ctx.worker.sweep();

    expect(row).toMatchObject({ status: 'failed', attempts: 3 });
    expect(ctx.tables.assets[0].status).toBe('failed');
  });

  it('leaves publishing, running leases, server jobs and queued jobs alone', async () => {
    const ctx = setup();
    ctx.addJob(1, expired('publishing'));
    ctx.addJob(2, expired('encoding', { leaseUntil: new Date(START + 1000) }));
    ctx.addJob(3, expired('encoding', { mode: 'server' }));
    ctx.addJob(4, { leaseUntil: new Date(START - 1) });
    const before = structuredClone(ctx.tables.jobs);

    await ctx.worker.sweep();

    expect(ctx.tables.jobs).toEqual(before);
  });

  it('queues a job again as cancelled when a cancel was requested', async () => {
    const ctx = setup();
    const row = ctx.addJob(1, expired('encoding', { cancelRequested: true }));

    await ctx.worker.sweep();

    expect(row.status).toBe('cancelled');
  });

  it('is scheduled every 30 seconds and removed on destroy', async () => {
    const ctx = setup();
    const cron = { add: vi.fn((_tasks: Row) => {}), remove: vi.fn((_name: string) => {}) };
    Object.assign(ctx.strapi, {
      cron,
      eventHub: { on: vi.fn(() => vi.fn()) },
      dirs: { app: { root: resolve('/srv/app') } },
    });
    ctx.services.cleanup = { run: vi.fn(async () => {}) };
    ctx.services.runner = { start: vi.fn(), stop: vi.fn(async () => {}) };
    const sweep = vi.spyOn(ctx.worker, 'sweep');
    ctx.services.worker = ctx.worker;

    await bootstrap({ strapi: ctx.strapi });

    const TASK = 'sequences-video-kit-lease-sweep';
    expect(cron.add).toHaveBeenCalledWith({
      [TASK]: { task: expect.any(Function), options: { rule: '*/30 * * * * *' } },
    });
    const added = cron.add.mock.calls.find(([tasks]) => TASK in tasks)![0];
    await added[TASK].task();
    expect(sweep).toHaveBeenCalledTimes(1);

    await destroy({ strapi: ctx.strapi });

    expect(cron.remove).toHaveBeenCalledWith(TASK);
  });
});
