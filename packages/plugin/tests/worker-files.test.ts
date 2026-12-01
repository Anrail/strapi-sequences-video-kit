import { createHash } from 'node:crypto';
import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { Bundle } from 'sequences-video-kit-processor/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import workerController from '../server/src/controllers/worker';
import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import runnerService from '../server/src/services/runner';
import workerService from '../server/src/services/worker';
import { makeStrapi, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const START = Date.parse('2026-12-02T12:00:00.000Z');
const TOKEN = 'tok-0123456789abcdef';
const LEASE = 'lease-1';
const PART_BYTES = 4;

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');

let workDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'worker-files-'));
});

afterEach(async () => {
  await promises.rm(workDir, { recursive: true, force: true, maxRetries: 3 });
});

const exists = (path: string) =>
  promises.access(path).then(
    () => true,
    () => false
  );

const path = (...parts: string[]) => join(workDir, ...parts);

const AF = { id: '1920-h264', type: 'af', codec: 'h264', maxWidth: 1920, crf: 23, gop: 1 };
const POSTER = { id: 'poster', type: 'poster', time: 0 };
const CONTENT = Buffer.from('0123456789');

const setup = (pluginConfig: Row = {}) => {
  const fake = makeStrapi({
    pluginConfig: { workDir, partBytes: PART_BYTES, leaseSeconds: 120, ...pluginConfig },
  });
  fake.strapi.dirs = { app: { root: join(TMP, 'app') } };
  const clock = { time: START };

  const publish = vi.fn(async ({ asset, bundle }: Row) => {
    const published: string[] = bundle.outputs
      .filter((output: Row) => output.status === 'ok')
      .map((output: Row) => output.id);
    const row = fake.tables.assets.find((item) => item.id === asset.id)!;
    row.variants = [...row.variants, ...published.map((outputId) => ({ outputId }))];
    return { published, failed: [] as { id: string; error: string }[] };
  });
  fake.services.settings = { get: vi.fn(async () => structuredClone(DEFAULT_SETTINGS)) };
  fake.services.publisher = { publish };
  fake.services.status = { status: vi.fn() };
  fake.services.runner = runnerService({ strapi: fake.strapi, now: () => clock.time });
  fake.services.worker = workerService({ strapi: fake.strapi, now: () => clock.time });
  const controller = workerController({ strapi: fake.strapi });

  fake.tables.assets.push({
    id: 1,
    kind: 'sequence',
    slug: 'asset-1',
    status: 'processing',
    error: null,
    variants: [],
  });
  const row = {
    id: 1,
    assetId: 1,
    kind: 'sequence',
    status: 'uploading',
    mode: 'local-cli',
    priority: 1,
    attempts: 0,
    cancelRequested: false,
    lease: LEASE,
    leaseUntil: new Date(START + 120_000),
    createdAt: new Date(START),
    spec: { protocol: 1, jobId: '1', outputs: [AF, POSTER] },
  };
  fake.tables.jobs.push(row);

  const call = async (
    action: 'files' | 'filePart' | 'fileComplete' | 'complete',
    {
      params = { id: '1' },
      body,
      headers = {},
      data,
      type = 'application/octet-stream',
    }: { params?: Row; body?: unknown; headers?: Row; data?: Buffer; type?: string } = {}
  ) => {
    const ctx: Row = {
      params,
      status: 404,
      body: undefined,
      state: { auth: { strategy: { name: 'content-api-token' } } },
      req: Readable.from(data ? [data] : []),
      request: {
        body,
        type,
        headers: { 'x-svk-protocol': '1', authorization: `Bearer ${TOKEN}`, ...headers },
      },
    };
    await (controller as any)[action](ctx);
    return { status: ctx.status as number, body: ctx.body as any };
  };

  const open = (extra: Row = {}) =>
    call('files', {
      body: {
        lease: LEASE,
        output: 'poster',
        name: 'poster.jpg',
        bytes: CONTENT.length,
        sha256: sha256(CONTENT),
        ...extra,
      },
    });

  const part = (uploadId: number, n: number, data: Buffer, headers: Row = {}) =>
    call('filePart', {
      params: { id: '1', uploadId: String(uploadId), n: String(n) },
      headers: { 'x-svk-lease': LEASE, ...headers },
      data,
    });

  const finish = (uploadId: number, lease = LEASE) =>
    call('fileComplete', {
      params: { id: '1', uploadId: String(uploadId) },
      body: { lease },
    });

  /** Sends a whole file through the three routes and answers the session id. */
  const send = async (content: Buffer, extra: Row = {}) => {
    const { body } = await open({ bytes: content.length, sha256: sha256(content), ...extra });
    for (let n = 0; n * PART_BYTES < content.length; n += 1) {
      await part(body.uploadId, n, content.subarray(n * PART_BYTES, (n + 1) * PART_BYTES));
    }
    expect((await finish(body.uploadId)).status).toBe(200);
    return body.uploadId as number;
  };

  const bundleOf = (outputs: Row[], jobId = '1'): Bundle =>
    ({
      protocol: 1,
      jobId,
      processor: '0.1.0',
      ffmpeg: '7.1',
      probe: { width: 1920, height: 1080, fps: 30, duration: 2, frames: 60, hasAudio: false },
      outputs,
    }) as Bundle;

  const posterOutput = (content = CONTENT) => ({
    id: 'poster',
    type: 'poster',
    status: 'ok',
    files: [{ name: 'poster.jpg', role: 'poster', bytes: content.length, sha256: sha256(content) }],
  });

  const complete = (bundle: unknown, lease = LEASE, params: Row = { id: '1' }) =>
    call('complete', { params, body: { lease, bundle } });

  return { ...fake, clock, row, publish, call, open, part, finish, send, bundleOf, posterOutput, complete };
};

describe('POST /jobs/:id/files', () => {
  it('opens a job-output session', async () => {
    const ctx = setup();

    const { status, body } = await ctx.open();

    expect(status).toBe(200);
    expect(body).toEqual({ uploadId: 1, partBytes: PART_BYTES, receivedParts: [], done: false });
    expect(ctx.tables.sessions[0]).toMatchObject({
      purpose: 'job-output',
      assetId: 1,
      jobId: 1,
      output: 'poster',
      filename: 'poster.jpg',
      mime: 'application/octet-stream',
      bytes: CONTENT.length,
      partBytes: PART_BYTES,
      sha256: sha256(CONTENT),
      status: 'open',
      touchedAt: expect.any(Date),
    });
    expect(await exists(path('uploads', '1', 'meta.json'))).toBe(true);
  });

  it('answers the same session with its received parts for the same four values', async () => {
    const ctx = setup();
    const first = await ctx.open();
    await ctx.part(first.body.uploadId, 1, CONTENT.subarray(4, 8));

    const again = await ctx.open();

    expect(again.status).toBe(200);
    expect(again.body).toEqual({
      uploadId: first.body.uploadId,
      partBytes: PART_BYTES,
      receivedParts: [1],
      done: false,
    });
    expect(ctx.tables.sessions).toHaveLength(1);
  });

  it('opens another session for another name, output or sha256', async () => {
    const ctx = setup();
    await ctx.open();
    await ctx.open({ name: 'other.jpg' });
    await ctx.open({ output: '1920-h264' });
    await ctx.open({ sha256: sha256('other') });

    expect(ctx.tables.sessions).toHaveLength(4);
  });

  it('answers a done session with every part when its file is in place', async () => {
    const ctx = setup();
    const uploadId = await ctx.send(CONTENT);

    const { status, body } = await ctx.open();

    expect(status).toBe(200);
    expect(body).toEqual({ uploadId, partBytes: PART_BYTES, receivedParts: [0, 1, 2], done: true });
    expect(ctx.tables.sessions).toHaveLength(1);
  });

  it('does not reuse a done session whose file was deleted', async () => {
    const ctx = setup();
    const uploadId = await ctx.send(CONTENT);
    await promises.rm(path('jobs', '1', 'bundle', 'poster', 'poster.jpg'));

    const { body } = await ctx.open();

    expect(body.uploadId).not.toBe(uploadId);
    expect(body).toMatchObject({ receivedParts: [], done: false });
    expect(ctx.tables.sessions).toHaveLength(2);
  });

  it('does not reuse a done session whose file has another size', async () => {
    const ctx = setup();
    const uploadId = await ctx.send(CONTENT);
    await promises.writeFile(path('jobs', '1', 'bundle', 'poster', 'poster.jpg'), 'short');

    const { body } = await ctx.open();

    expect(body.uploadId).not.toBe(uploadId);
    expect(body.done).toBe(false);
  });

  it.each(['failed', 'expired', 'aborted'])('does not reuse a %s session', async (status) => {
    const ctx = setup();
    const first = await ctx.open();
    ctx.tables.sessions[0].status = status;

    const { body } = await ctx.open();

    expect(body.uploadId).not.toBe(first.body.uploadId);
    expect(body.done).toBe(false);
  });

  it.each<[string, Row]>([
    ['a name with a capital', { name: 'Poster.jpg' }],
    ['a name with a slash', { name: 'a/b.jpg' }],
    ['a name that starts with a dot', { name: '.hidden' }],
    ['a name with a parent segment', { name: '../poster.jpg' }],
    ['no name', { name: undefined }],
    ['an output outside the spec', { output: 'fallback' }],
    ['an output outside the patterns', { output: '../x' }],
    ['no output', { output: undefined }],
    ['no bytes', { bytes: undefined }],
    ['0 bytes', { bytes: 0 }],
    ['a fractional size', { bytes: 1.5 }],
    ['a size above maxMasterBytes', { bytes: 4294967297 }],
    ['an uppercase sha256', { sha256: 'A'.repeat(64) }],
    ['a short sha256', { sha256: 'a'.repeat(63) }],
  ])('answers 400 naming the field for %s', async (_label, extra) => {
    const ctx = setup();

    const { status, body } = await ctx.open(extra);

    expect(status).toBe(400);
    const field = Object.keys(extra)[0];
    expect(body.error.message).toContain(field);
    expect(ctx.tables.sessions).toHaveLength(0);
  });

  it('answers 410 for a wrong lease and for a job without one', async () => {
    const ctx = setup();
    expect((await ctx.open({ lease: 'other' })).status).toBe(410);

    ctx.row.status = 'queued';
    (ctx.row as Row).lease = null;
    expect((await ctx.open({ lease: 'lease-1' })).status).toBe(410);
  });

  it.each(['queued', 'publishing', 'done', 'failed'])('answers 410 for a %s job', async (status) => {
    const ctx = setup();
    ctx.row.status = status;

    expect((await ctx.open()).status).toBe(410);
  });

  it('answers 404 for an unknown job', async () => {
    const ctx = setup();
    const { status } = await ctx.call('files', {
      params: { id: '9' },
      body: { lease: LEASE },
    });

    expect(status).toBe(404);
  });

  it('answers 409 with the reason when the workDir fails its check', async () => {
    const ctx = setup({ workDir: path('missing') });

    const { status, body } = await ctx.open();

    expect(status).toBe(409);
    expect(body.error.message).toContain('does not exist');
    expect(ctx.tables.sessions).toHaveLength(0);
  });

  it('deletes the row when the store cannot create the entry', async () => {
    const ctx = setup();
    // A file where the uploads directory belongs.
    await promises.writeFile(path('uploads'), 'x');

    const result = await ctx.call('files', {
      body: { lease: LEASE, output: 'poster', name: 'p.jpg', bytes: 4, sha256: sha256('x') },
    }).catch((error) => error);

    expect(result).toBeInstanceOf(Error);
    expect(ctx.tables.sessions).toHaveLength(0);
  });

  it('checks the protocol and the token like the other worker routes', async () => {
    const ctx = setup();

    const old = await ctx.call('files', { headers: { 'x-svk-protocol': '2' }, body: {} });

    expect(old.status).toBe(426);
  });
});

describe('PUT /jobs/:id/files/:uploadId/parts/:n', () => {
  it('writes the part at its offset and answers 204', async () => {
    const ctx = setup();
    const { body } = await ctx.open();

    const first = await ctx.part(body.uploadId, 1, CONTENT.subarray(4, 8));

    expect(first.status).toBe(204);
    const data = await promises.readFile(path('uploads', '1', 'data'));
    expect(data.subarray(4, 8).toString()).toBe('4567');
    expect(ctx.tables.sessions[0].touchedAt).toEqual(expect.any(Date));
  });

  it('touches the session', async () => {
    const ctx = setup();
    const { body } = await ctx.open();
    ctx.tables.sessions[0].touchedAt = new Date(0);

    await ctx.part(body.uploadId, 0, CONTENT.subarray(0, 4));

    expect(ctx.tables.sessions[0].touchedAt.getTime()).toBeGreaterThan(0);
  });

  it('checks X-Part-Sha256', async () => {
    const ctx = setup();
    const { body } = await ctx.open();
    const part = CONTENT.subarray(0, 4);

    const bad = await ctx.part(body.uploadId, 0, part, { 'x-part-sha256': sha256('nope') });
    const good = await ctx.part(body.uploadId, 0, part, { 'x-part-sha256': sha256(part) });

    expect(bad.status).toBe(400);
    expect(good.status).toBe(204);
  });

  it('answers 410 without the lease header or with another lease', async () => {
    const ctx = setup();
    const { body } = await ctx.open();

    const missing = await ctx.part(body.uploadId, 0, CONTENT.subarray(0, 4), {
      'x-svk-lease': undefined,
    });
    const wrong = await ctx.part(body.uploadId, 0, CONTENT.subarray(0, 4), {
      'x-svk-lease': 'other',
    });

    expect(missing.status).toBe(410);
    expect(wrong.status).toBe(410);
    expect(await ctx.tables.sessions[0].status).toBe('open');
  });

  it('answers 415 for another content type', async () => {
    const ctx = setup();
    const { body } = await ctx.open();

    const { status } = await ctx.call('filePart', {
      params: { id: '1', uploadId: String(body.uploadId), n: '0' },
      headers: { 'x-svk-lease': LEASE },
      type: 'application/json',
      data: CONTENT.subarray(0, 4),
    });

    expect(status).toBe(415);
  });

  it('answers 404 for a session of another job, a master session or an unknown one', async () => {
    const ctx = setup();
    await ctx.open();
    ctx.tables.sessions.push(
      { id: 5, purpose: 'job-output', jobId: 2, status: 'open', assetId: 2 },
      { id: 6, purpose: 'master', assetId: 1, status: 'open' }
    );

    for (const id of [5, 6, 99]) {
      expect((await ctx.part(id, 0, CONTENT.subarray(0, 4))).status).toBe(404);
    }
  });

  it('answers 409 for a session that is not open', async () => {
    const ctx = setup();
    const uploadId = await ctx.send(CONTENT);

    const { status } = await ctx.part(uploadId, 0, CONTENT.subarray(0, 4));

    expect(status).toBe(409);
  });

  it('answers 400 for a part number outside the file', async () => {
    const ctx = setup();
    const { body } = await ctx.open();

    expect((await ctx.part(body.uploadId, 3, CONTENT.subarray(0, 4))).status).toBe(400);
  });
});

describe('POST /jobs/:id/files/:uploadId/complete', () => {
  it('answers 409 listing the missing parts', async () => {
    const ctx = setup();
    const { body } = await ctx.open();
    await ctx.part(body.uploadId, 1, CONTENT.subarray(4, 8));

    const { status, body: error } = await ctx.finish(body.uploadId);

    expect(status).toBe(409);
    expect(error.error.details).toEqual({ missingParts: [0, 2] });
    expect(ctx.tables.sessions[0].status).toBe('open');
  });

  it('answers 400 for a wrong sha256 and keeps the session open', async () => {
    const ctx = setup();
    const { body } = await ctx.open({ sha256: sha256('something else') });
    for (let n = 0; n < 3; n += 1) {
      await ctx.part(body.uploadId, n, CONTENT.subarray(n * 4, n * 4 + 4));
    }

    const { status } = await ctx.finish(body.uploadId);

    expect(status).toBe(400);
    expect(ctx.tables.sessions[0].status).toBe('open');
    expect(await exists(path('uploads', '1', 'data'))).toBe(true);
    expect(await exists(path('jobs', '1', 'bundle', 'poster', 'poster.jpg'))).toBe(false);
  });

  it('moves the file into the bundle and answers ok', async () => {
    const ctx = setup();
    const { body } = await ctx.open();
    for (let n = 0; n < 3; n += 1) {
      await ctx.part(body.uploadId, n, CONTENT.subarray(n * 4, n * 4 + 4));
    }

    const { status, body: answer } = await ctx.finish(body.uploadId);

    expect(status).toBe(200);
    expect(answer).toEqual({ ok: true });
    const file = path('jobs', '1', 'bundle', 'poster', 'poster.jpg');
    expect((await promises.readFile(file)).equals(CONTENT)).toBe(true);
    expect(ctx.tables.sessions[0].status).toBe('done');
    expect(await exists(path('uploads', '1'))).toBe(false);
  });

  it('replaces a file that is already there', async () => {
    const ctx = setup();
    await promises.mkdir(path('jobs', '1', 'bundle', 'poster'), { recursive: true });
    await promises.writeFile(path('jobs', '1', 'bundle', 'poster', 'poster.jpg'), 'old file');

    await ctx.send(CONTENT);

    const file = path('jobs', '1', 'bundle', 'poster', 'poster.jpg');
    expect((await promises.readFile(file)).equals(CONTENT)).toBe(true);
  });

  it('answers ok again for a done session', async () => {
    const ctx = setup();
    const uploadId = await ctx.send(CONTENT);

    const again = await ctx.finish(uploadId);

    expect(again).toEqual({ status: 200, body: { ok: true } });
  });

  it('answers 410 for a wrong lease and 404 for a session of another job', async () => {
    const ctx = setup();
    const { body } = await ctx.open();
    ctx.tables.sessions.push({ id: 7, purpose: 'job-output', jobId: 2, status: 'open' });

    expect((await ctx.finish(body.uploadId, 'other')).status).toBe(410);
    expect((await ctx.finish(7)).status).toBe(404);
  });

  it('answers 409 for a failed session', async () => {
    const ctx = setup();
    const { body } = await ctx.open();
    ctx.tables.sessions[0].status = 'expired';

    expect((await ctx.finish(body.uploadId)).status).toBe(409);
  });
});

describe('POST /jobs/:id/complete', () => {
  it('answers 422 listing the files that are missing', async () => {
    const ctx = setup();
    const bundle = ctx.bundleOf([
      ctx.posterOutput(),
      {
        id: '1920-h264',
        type: 'af',
        status: 'ok',
        files: [
          { name: 'a.mp4', role: 'chunk', bytes: 3, sha256: sha256('aaa') },
          { name: 'b.mp4', role: 'chunk', bytes: 3, sha256: sha256('bbb') },
        ],
      },
    ]);
    await ctx.send(CONTENT);
    await ctx.send(Buffer.from('aaa'), { output: '1920-h264', name: 'a.mp4' });

    const { status, body } = await ctx.complete(bundle);

    expect(status).toBe(422);
    expect(body.error.details).toEqual({ missing: [{ output: '1920-h264', name: 'b.mp4' }] });
    expect(ctx.row.status).toBe('uploading');
    expect(ctx.publish).not.toHaveBeenCalled();
  });

  it('lists a file whose session has another sha256 or whose file is gone or has another size', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);
    const other = Buffer.from('0123456780');

    const sha = await ctx.complete(ctx.bundleOf([ctx.posterOutput(other)]));
    expect(sha.body.error.details.missing).toEqual([{ output: 'poster', name: 'poster.jpg' }]);

    const size = await ctx.complete(
      ctx.bundleOf([
        {
          ...ctx.posterOutput(),
          files: [{ name: 'poster.jpg', role: 'poster', bytes: 5, sha256: sha256(CONTENT) }],
        },
      ])
    );
    expect(size.status).toBe(422);

    await promises.rm(path('jobs', '1', 'bundle', 'poster', 'poster.jpg'));
    const gone = await ctx.complete(ctx.bundleOf([ctx.posterOutput()]));
    expect(gone.status).toBe(422);
  });

  it('needs a done session: an open one does not count', async () => {
    const ctx = setup();
    await ctx.open();

    const { status } = await ctx.complete(ctx.bundleOf([ctx.posterOutput()]));

    expect(status).toBe(422);
  });

  it('writes bundle.json, answers 202 and publishes the bundle', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);
    const bundle = ctx.bundleOf([
      ctx.posterOutput(),
      { id: '1920-h264', type: 'af', status: 'skipped', reason: 'not wanted' },
    ]);
    const during: string[] = [];
    ctx.publish.mockImplementationOnce(async (input: Row) => {
      during.push(ctx.row.status);
      const written = JSON.parse(
        await promises.readFile(path('jobs', '1', 'bundle', 'bundle.json'), 'utf8')
      );
      expect(written).toEqual(bundle);
      expect(input.bundleDir).toBe(path('jobs', '1', 'bundle'));
      expect(input.bundle).toEqual(bundle);
      ctx.tables.assets[0].variants = [{ outputId: 'poster' }];
      return { published: ['poster'], failed: [] };
    });

    const { status, body } = await ctx.complete(bundle);

    expect(status).toBe(202);
    expect(body).toEqual({ status: 'publishing' });
    await vi.waitFor(() => expect(ctx.row.status).toBe('done'));
    expect(during).toEqual(['publishing']);
    expect(ctx.publish).toHaveBeenCalledTimes(1);
    expect(ctx.tables.assets[0].status).toBe('ready');
    expect(ctx.strapi.eventHub.emit).toHaveBeenCalledTimes(1);
    expect(ctx.strapi.eventHub.emit).toHaveBeenCalledWith('cloudflare-purge.content-changed', {
      source: 'sequences-video-kit',
      reason: 'sequence.publish',
      slug: 'asset-1',
    });
    await vi.waitFor(async () => expect(await exists(path('jobs', '1'))).toBe(false));
  });

  it('records the worker', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);

    await ctx.call('complete', {
      body: { lease: LEASE, bundle: ctx.bundleOf([ctx.posterOutput()]) },
      headers: { 'x-svk-processor': 'svk 0.1.0', 'x-svk-processor-id': 'laptop' },
    });

    expect(ctx.storeValues.get('worker')).toMatchObject({ processor: 'svk 0.1.0' });
  });

  it('answers 202 for a second complete and publishes once', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);
    const bundle = ctx.bundleOf([ctx.posterOutput()]);

    const first = await ctx.complete(bundle);
    const second = await ctx.complete(bundle);
    await vi.waitFor(() => expect(ctx.row.status).toBe('done'));
    const third = await ctx.complete(bundle);

    expect(first).toEqual({ status: 202, body: { status: 'publishing' } });
    expect(second.status).toBe(202);
    expect(third).toEqual({ status: 202, body: { status: 'done' } });
    expect(ctx.publish).toHaveBeenCalledTimes(1);
  });

  it('answers 202 with the status for a job that is already publishing', async () => {
    const ctx = setup();
    ctx.row.status = 'publishing';

    const { status, body } = await ctx.complete({});

    expect(status).toBe(202);
    expect(body).toEqual({ status: 'publishing' });
    expect(ctx.publish).not.toHaveBeenCalled();
  });

  it('answers 400 for a bundle of another job', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);

    const { status, body } = await ctx.complete(ctx.bundleOf([ctx.posterOutput()], '2'));

    expect(status).toBe(400);
    expect(body.error.message).toContain('jobId');
    expect(ctx.row.status).toBe('uploading');
  });

  it('answers 400 for an invalid bundle', async () => {
    const ctx = setup();

    const { status, body } = await ctx.complete({ protocol: 1 });

    expect(status).toBe(400);
    expect(body.error.message).toContain('bundle');
  });

  it('answers 400 for an output that is not in the spec', async () => {
    const ctx = setup();
    const bundle = ctx.bundleOf([
      { id: 'other', type: 'poster', status: 'failed', reason: 'x' },
    ]);

    const { status, body } = await ctx.complete(bundle);

    expect(status).toBe(400);
    expect(body.error.message).toContain('other');
  });

  it('answers 410 for a wrong lease and for a queued job', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);
    const bundle = ctx.bundleOf([ctx.posterOutput()]);

    expect((await ctx.complete(bundle, 'other')).status).toBe(410);

    ctx.row.status = 'queued';
    expect((await ctx.complete(bundle)).status).toBe(410);
    expect(ctx.publish).not.toHaveBeenCalled();
  });

  it('answers 410 when the job left the leased states meanwhile', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);
    // The row changes between the read and the statement.
    const query = ctx.query('plugin::sequences-video-kit.job');
    const real = query.updateMany.getMockImplementation()!;
    query.updateMany.mockImplementationOnce(async (args: Row) => {
      ctx.row.status = 'queued';
      return real(args);
    });

    const { status } = await ctx.complete(ctx.bundleOf([ctx.posterOutput()]));

    expect(status).toBe(410);
    expect(ctx.publish).not.toHaveBeenCalled();
  });

  it('takes the newest done session of a file', async () => {
    const ctx = setup();
    await ctx.send(CONTENT);
    await promises.rm(path('jobs', '1', 'bundle', 'poster', 'poster.jpg'));
    await ctx.send(CONTENT);

    const { status } = await ctx.complete(ctx.bundleOf([ctx.posterOutput()]));

    expect(status).toBe(202);
    await vi.waitFor(() => expect(ctx.row.status).toBe('done'));
  });
});
