import { createHash } from 'node:crypto';
import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PluginConfig } from '../server/src/config';
import { ASSET_UID, UPLOAD_SESSION_UID } from '../server/src/constants';
import type { WorkDirCheck } from '../server/src/core/workdir';
import services from '../server/src/services';
import uploadsService from '../server/src/services/uploads';
import { makeStrapi, useRows, type FakeOptions, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const GIB = 1024 * 1024 * 1024;
const APP_ROOT = '/srv/app';
const USER = { id: 7 };

let workDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'uploads-'));
});

afterEach(async () => {
  await promises.rm(workDir, { recursive: true, force: true });
});

interface Setup {
  pluginConfig?: Partial<PluginConfig>;
  upload?: FakeOptions['upload'];
  workDirCheck?: WorkDirCheck;
  assets?: Row[];
  sessions?: Row[];
}

const setup = (options: Setup = {}) => {
  const {
    pluginConfig,
    workDirCheck = { ok: true, freeBytes: 100 * GIB },
    assets = [
      { id: 1, status: 'draft' },
      { id: 2, status: 'draft' },
    ],
    sessions = [],
  } = options;
  const { strapi, query } = makeStrapi({
    pluginConfig: { workDir, partBytes: 4, ...pluginConfig },
    // An explicit `upload: undefined` stands for a project without any upload config.
    upload: 'upload' in options ? options.upload : { provider: 'uni-storage' },
  });
  strapi.dirs = { app: { root: APP_ROOT } };
  const assetRows = useRows(query(ASSET_UID), assets);
  const sessionRows = useRows(query(UPLOAD_SESSION_UID), sessions);
  const checkWorkDir = vi.fn(async () => workDirCheck);
  const service = uploadsService({ strapi, checkWorkDir });
  return { service, checkWorkDir, assetRows, sessionRows, query };
};

const request = (overrides: Record<string, unknown> = {}) => ({
  assetId: 1,
  filename: 'master.mov',
  bytes: 10,
  mime: 'video/quicktime',
  user: USER,
  ...overrides,
});

const body = (text: string) => Readable.from([Buffer.from(text)], { objectMode: false });

const entry = (id: number) => join(workDir, 'uploads', String(id));

const exists = (path: string) =>
  promises.access(path).then(
    () => true,
    () => false
  );

describe('uploads service', () => {
  it('is registered as uploads', () => {
    expect(services.uploads).toBe(uploadsService);
  });
});

describe('open', () => {
  it('creates the row and the store entry and marks the asset uploading', async () => {
    const { service, checkWorkDir, assetRows, sessionRows } = setup();
    const before = Date.now();

    const result = await service.open(request());

    expect(result).toEqual({ uploadId: 1, partBytes: 4, parts: 3 });
    expect(checkWorkDir).toHaveBeenCalledWith({ workDir, appRoot: APP_ROOT });
    expect(sessionRows).toEqual([
      {
        id: 1,
        purpose: 'master',
        assetId: 1,
        filename: 'master.mov',
        mime: 'video/quicktime',
        bytes: 10,
        partBytes: 4,
        status: 'open',
        createdBy: 7,
        touchedAt: expect.any(Date),
      },
    ]);
    expect(sessionRows[0].touchedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect((await promises.stat(join(entry(1), 'data'))).size).toBe(10);
    expect(assetRows.map((asset) => asset.status)).toEqual(['uploading', 'draft']);
  });

  it('opens without a user', async () => {
    const { service, sessionRows } = setup();

    await service.open(request({ user: undefined }));

    expect(sessionRows[0].createdBy).toBeUndefined();
  });

  it.each([[99], [undefined], ['1'], [1.5], [{ $in: [1] }]])(
    'rejects the asset id %j with 404',
    async (assetId) => {
      const { service, sessionRows } = setup();

      await expect(service.open(request({ assetId }))).rejects.toMatchObject({ status: 404 });
      expect(sessionRows).toEqual([]);
    }
  );

  it.each([
    ['no filename', { filename: undefined }],
    ['an empty filename', { filename: '' }],
    ['a numeric filename', { filename: 5 }],
    ['a filename of 256 characters', { filename: 'x'.repeat(256) }],
    ['no mime', { mime: undefined }],
    ['a mime that is no video', { mime: 'image/png' }],
    ['no bytes', { bytes: undefined }],
    ['zero bytes', { bytes: 0 }],
    ['negative bytes', { bytes: -1 }],
    ['fractional bytes', { bytes: 1.5 }],
    ['bytes as a string', { bytes: '10' }],
  ])('rejects %s with 400', async (_case, overrides) => {
    const { service, sessionRows } = setup();

    await expect(service.open(request(overrides))).rejects.toMatchObject({ status: 400 });
    expect(sessionRows).toEqual([]);
  });

  it('accepts a filename of 255 characters', async () => {
    const { service } = setup();

    await expect(service.open(request({ filename: 'x'.repeat(255) }))).resolves.toBeDefined();
  });

  it('rejects bytes above the sizeLimit of the upload plugin with 413', async () => {
    const { service, sessionRows } = setup({ upload: { sizeLimit: 1000000000 } });

    await expect(service.open(request({ bytes: 1200000000 }))).rejects.toMatchObject({
      status: 413,
      message:
        "The file is 1.20 GB; the limit is 1.00 GB set by the upload plugin's sizeLimit " +
        '(config/plugins). Raise it to accept larger masters.',
    });
    expect(sessionRows).toEqual([]);
  });

  it('defaults the sizeLimit to 1 GB', async () => {
    const { service } = setup({ upload: undefined });

    await expect(service.open(request({ bytes: 1000000001 }))).rejects.toMatchObject({
      status: 413,
      message: expect.stringContaining('sizeLimit'),
    });
  });

  it('names maxMasterBytes when it is the smaller limit', async () => {
    const { service } = setup({
      pluginConfig: { maxMasterBytes: 2000000000 },
      upload: { sizeLimit: 5000000000 },
    });

    const error = await service.open(request({ bytes: 3000000000 })).catch((thrown) => thrown);

    expect(error).toMatchObject({
      status: 413,
      message:
        'The file is 3.00 GB; the limit is 2.00 GB set by maxMasterBytes of ' +
        'sequences-video-kit (config/plugins). Raise it to accept larger masters.',
    });
    expect(error.message).not.toContain('sizeLimit');
  });

  it('accepts a file of exactly the limit', async () => {
    const { service } = setup({ pluginConfig: { maxMasterBytes: 10 } });

    await expect(service.open(request())).resolves.toMatchObject({ parts: 3 });
  });

  it('rejects an unusable work dir with 409 and its reason', async () => {
    const reason = 'workDir /tmp/svk is a tmpfs (memory); use a directory on disk';
    const { service, sessionRows } = setup({ workDirCheck: { ok: false, reason } });

    await expect(service.open(request())).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(reason),
    });
    expect(sessionRows).toEqual([]);
  });

  const BYTES = 500000000;
  const NEEDED = BYTES + GIB;

  it.each([
    ['uni-storage', { provider: 'uni-storage' }, NEEDED, '1.57 GB'],
    ['local', { provider: 'local' }, NEEDED * 2, '3.15 GB'],
    ['default', {}, NEEDED * 2, '3.15 GB'],
  ])('requires the free space of the %s provider', async (_case, upload, needed, neededText) => {
    const short = setup({ upload, workDirCheck: { ok: true, freeBytes: needed - 1 } });

    const error = await short.service.open(request({ bytes: BYTES })).catch((thrown) => thrown);

    expect(error).toMatchObject({ status: 409 });
    expect(error.message).toContain(`${needed - 1} bytes`);
    expect(error.message).toContain(`${needed} bytes`);
    expect(error.message).toContain(neededText);
    expect(short.sessionRows).toEqual([]);

    const enough = setup({ upload, workDirCheck: { ok: true, freeBytes: needed } });
    // Only the check matters here, not a data file of this size.
    enough.query(UPLOAD_SESSION_UID).create.mockRejectedValue(new Error('reached create'));
    await expect(enough.service.open(request({ bytes: BYTES }))).rejects.toThrow('reached create');
  });

  it.each(['open', 'assembled', 'storing'])(
    'rejects a second session while one is %s',
    async (status) => {
      const { service, sessionRows } = setup({ sessions: [{ id: 5, assetId: 1, status }] });

      await expect(service.open(request())).rejects.toMatchObject({ status: 409 });
      expect(sessionRows).toHaveLength(1);
      await expect(service.open(request({ assetId: 2 }))).resolves.toBeDefined();
    }
  );

  it('rejects a second open of the same asset', async () => {
    const { service } = setup();
    await service.open(request());

    await expect(service.open(request())).rejects.toMatchObject({ status: 409 });
  });

  it.each(['done', 'failed', 'expired', 'aborted'])(
    'ignores a session that is %s',
    async (status) => {
      const { service } = setup({ sessions: [{ id: 5, assetId: 1, status }] });

      await expect(service.open(request())).resolves.toMatchObject({ uploadId: 6 });
    }
  );

  it('deletes the row when the store entry cannot be created', async () => {
    // A file where the store directory belongs.
    await promises.writeFile(join(workDir, 'uploads'), '');
    const { service, assetRows, sessionRows, query } = setup();

    await expect(service.open(request())).rejects.toThrow(/ENOTDIR|EEXIST|ENOENT/);

    expect(query(UPLOAD_SESSION_UID).create).toHaveBeenCalledTimes(1);
    expect(sessionRows).toEqual([]);
    expect(assetRows[0].status).toBe('draft');
  });
});

describe('putPart', () => {
  it('writes the part and touches the session', async () => {
    const { service, sessionRows } = setup();
    await service.open(request());
    sessionRows[0].touchedAt = new Date(0);

    await service.putPart(1, 1, body('4567'), {});

    const data = await promises.readFile(join(entry(1), 'data'));
    expect(data.subarray(4, 8).toString()).toBe('4567');
    expect(sessionRows[0].touchedAt.getTime()).toBeGreaterThan(0);
    expect(sessionRows[0].status).toBe('open');
  });

  it('verifies the X-Part-Sha256 header', async () => {
    const { service, sessionRows } = setup();
    await service.open(request());
    sessionRows[0].touchedAt = new Date(0);
    const sha = createHash('sha256').update('0123').digest('hex');

    await expect(
      service.putPart(1, 0, body('0123'), { 'x-part-sha256': 'f'.repeat(64) })
    ).rejects.toMatchObject({ status: 400 });
    expect(sessionRows[0].touchedAt).toEqual(new Date(0));

    await service.putPart(1, 0, body('0123'), { 'x-part-sha256': sha });
    expect((await service.get(1)).receivedParts).toEqual([0]);
  });

  it('rejects an unknown session with 404', async () => {
    const { service } = setup();

    await expect(service.putPart(9, 0, body('0123'), {})).rejects.toMatchObject({ status: 404 });
  });

  it.each(['assembled', 'storing', 'done', 'failed', 'expired', 'aborted'])(
    'rejects a session that is %s with 409',
    async (status) => {
      const { service } = setup({ sessions: [{ id: 5, assetId: 1, status }] });

      await expect(service.putPart(5, 0, body('0123'), {})).rejects.toMatchObject({
        status: 409,
      });
    }
  );
});

describe('get', () => {
  it('reports the state of a session, with bytes as a number', async () => {
    const { service, sessionRows } = setup();
    await service.open(request());
    await service.putPart(1, 2, body('89'), {});
    // A biginteger column comes back as a string.
    sessionRows[0].bytes = '10';

    expect(await service.get(1)).toEqual({
      status: 'open',
      bytes: 10,
      partBytes: 4,
      receivedParts: [2],
    });
  });

  it('rejects an unknown session with 404', async () => {
    const { service } = setup();

    await expect(service.get(9)).rejects.toMatchObject({ status: 404 });
  });
});

describe('complete', () => {
  it('rejects missing parts with 409 and lists them', async () => {
    const { service, sessionRows } = setup();
    await service.open(request());
    await service.putPart(1, 1, body('4567'), {});

    await expect(service.complete(1)).rejects.toMatchObject({
      status: 409,
      message: 'missing parts',
      details: { missingParts: [0, 2] },
    });
    expect(sessionRows[0].status).toBe('open');
  });

  it('marks a session with every part assembled', async () => {
    const { service, sessionRows } = setup();
    await service.open(request());
    await service.putPart(1, 0, body('0123'), {});
    await service.putPart(1, 1, body('4567'), {});
    await service.putPart(1, 2, body('89'), {});

    expect(await service.complete(1)).toEqual({ status: 'assembled' });

    expect(sessionRows[0].status).toBe('assembled');
    expect(await promises.readFile(join(entry(1), 'data'), 'utf8')).toBe('0123456789');
  });

  it('rejects an unknown session with 404', async () => {
    const { service } = setup();

    await expect(service.complete(9)).rejects.toMatchObject({ status: 404 });
  });
});

describe('abort', () => {
  it('removes the store entry, marks the session aborted and resets the asset', async () => {
    const { service, assetRows, sessionRows } = setup();
    await service.open(request());

    await service.abort(1);

    expect(await exists(entry(1))).toBe(false);
    expect(sessionRows[0].status).toBe('aborted');
    expect(assetRows[0].status).toBe('draft');
    await expect(service.open(request())).resolves.toMatchObject({ uploadId: 2 });
  });

  it('keeps the status of an asset that is not uploading', async () => {
    const { service, assetRows, sessionRows } = setup({
      assets: [{ id: 1, status: 'ready' }],
      sessions: [{ id: 5, assetId: 1, status: 'open' }],
    });

    await service.abort(5);

    expect(sessionRows[0].status).toBe('aborted');
    expect(assetRows[0].status).toBe('ready');
  });

  it('aborts a session whose asset is gone', async () => {
    const { service, sessionRows } = setup({
      sessions: [{ id: 5, assetId: 99, status: 'open' }],
    });

    await service.abort(5);

    expect(sessionRows[0].status).toBe('aborted');
  });

  it('rejects an unknown session with 404', async () => {
    const { service } = setup();

    await expect(service.abort(9)).rejects.toMatchObject({ status: 404 });
  });
});
