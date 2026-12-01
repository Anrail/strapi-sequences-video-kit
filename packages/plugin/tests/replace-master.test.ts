import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ExecFile } from '../server/src/core/exec';
import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import assetsService from '../server/src/services/assets';
import runnerService from '../server/src/services/runner';
import uploadsService from '../server/src/services/uploads';
import { makeStrapi } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const CONTENT = '0123456789';
const REPORT = {
  width: 1920,
  height: 1080,
  fps: 50,
  duration: 7.9,
  frames: 395,
  videoCodec: 'h264',
  hasAudio: false,
  bytes: 10,
};
const VARIANTS = [{ outputId: 'webm-720', entryFileId: 70, fileIds: [70] }];

let workDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'replace-'));
});

afterEach(async () => {
  await promises.rm(workDir, { recursive: true, force: true });
});

const setup = (report: Record<string, unknown> = REPORT) => {
  const fake = makeStrapi({
    pluginConfig: { workDir, partBytes: 4, processorCommand: ['node', 'svk.js'] },
    serverUrl: 'https://api.example.com',
    upload: { provider: 'uni-storage' },
  });
  fake.strapi.dirs = { app: { root: resolve('/srv/app') }, static: { public: '/srv/app/public' } };
  const settings = structuredClone(DEFAULT_SETTINGS);
  fake.services.settings = { get: vi.fn(async () => settings) };
  fake.services.runner = runnerService({ strapi: fake.strapi });
  const execFile = vi.fn<ExecFile>((_file, _args, _options, callback) => {
    callback(null, JSON.stringify(report), '');
  });
  const assets = assetsService({ strapi: fake.strapi, execFile });
  fake.services.assets = assets;
  const uploads = uploadsService({
    strapi: fake.strapi,
    checkWorkDir: async () => ({ ok: true, freeBytes: 1e12 }),
  });
  // The old master is a file row of the asset.
  fake.tables.files.push({
    id: 9,
    name: 'old.mov',
    url: '/uploads/old.mov',
    mime: 'video/mp4',
    size: 0.01,
    folder: 33,
  });
  fake.tables.assets.push({
    id: 1,
    kind: 'sequence',
    title: 'About',
    slug: 'about',
    status: 'ready',
    folderId: 33,
    presetIds: null,
    overrides: {},
    variants: structuredClone(VARIANTS),
    common: { fps: 30 },
    sourceFileId: 9,
    probe: { width: 1280, height: 720, fps: 30, duration: 5, frames: 150, hasAudio: false },
  });
  return { ...fake, settings, assets, uploads };
};

const body = (text: string) => Readable.from([Buffer.from(text)], { objectMode: false });

/** Opens a replacement, sends the file and completes it. */
const upload = async (context: ReturnType<typeof setup>) => {
  const { uploadId } = await context.uploads.open({
    assetId: 1,
    filename: 'new.mov',
    bytes: CONTENT.length,
    mime: 'video/quicktime',
    user: { id: 7 },
  });
  await context.uploads.putPart(uploadId, 0, body('0123'), {});
  await context.uploads.putPart(uploadId, 1, body('4567'), {});
  await context.uploads.putPart(uploadId, 2, body('89'), {});
  return uploadId;
};

describe('replace master', () => {
  it('keeps the status and the variants while the replacement is uploading', async () => {
    const context = setup();

    const id = await upload(context);

    expect(context.tables.sessions[0]).toMatchObject({ id, purpose: 'master', status: 'open' });
    expect(context.tables.assets[0]).toMatchObject({
      status: 'ready',
      sourceFileId: 9,
      variants: VARIANTS,
    });
  });

  it('stores the new master, then removes the old one, and queues every output', async () => {
    const context = setup();
    const id = await upload(context);
    const order: string[] = [];
    const store = context.media.upload.upload.getMockImplementation()!;
    context.media.upload.upload.mockImplementation(async (input) => {
      const result = await store(input);
      order.push('stored');
      return result;
    });
    context.media.upload.remove.mockImplementation(async (file) => {
      order.push(`removed ${file.id}`);
      return context.query('plugin::upload.file').delete({ where: { id: file.id } });
    });

    await context.uploads.complete(id);
    await vi.waitFor(() => expect(context.tables.sessions[0].status).toBe('done'));

    expect(order).toEqual(['stored', 'removed 9']);
    const asset = context.tables.assets[0];
    expect(asset.sourceFileId).not.toBe(9);
    expect(asset.sourceFileId).toBe(context.tables.files.at(-1)!.id);
    expect(asset).toMatchObject({ common: { fps: 30 }, status: 'queued', error: null });
    expect(asset.probe).toMatchObject({ width: 1920, height: 1080 });
    expect(context.tables.jobs).toHaveLength(1);
    expect(context.tables.jobs[0].spec.outputs).toEqual(
      desiredOutputs(asset as unknown as Asset, context.settings)
    );
    expect(context.strapi.log.error).not.toHaveBeenCalled();
  });

  it('keeps a Media Library video that was picked as the master', async () => {
    const context = setup();
    // Picked from the library: the file lives outside the asset folder.
    context.tables.files[0].folder = 5;
    const id = await upload(context);

    await context.uploads.complete(id);
    await vi.waitFor(() => expect(context.tables.sessions[0].status).toBe('done'));

    expect(context.media.upload.remove).not.toHaveBeenCalled();
    expect(context.tables.files.some((file) => file.id === 9)).toBe(true);
    expect(context.tables.assets[0].sourceFileId).not.toBe(9);
  });

  it('fails the session and leaves the asset alone when the frame rate would change', async () => {
    const context = setup({ ...REPORT, fps: 24 });
    const id = await upload(context);

    await context.uploads.complete(id);
    await vi.waitFor(() => expect(context.tables.sessions[0].status).toBe('failed'));

    expect(context.tables.sessions[0].error).toBe(
      'The new master has a different frame rate (30 → 24); create a new asset instead'
    );
    expect(context.tables.assets[0]).toMatchObject({
      status: 'ready',
      sourceFileId: 9,
      common: { fps: 30 },
      variants: VARIANTS,
    });
    expect(context.tables.assets[0].error).toBeUndefined();
    expect(context.tables.jobs).toEqual([]);
    expect(context.media.upload.upload).not.toHaveBeenCalled();
    expect(context.media.upload.remove).not.toHaveBeenCalled();
  });

  it('restores the previous status when the replacement is aborted', async () => {
    const context = setup();
    const id = await upload(context);

    await context.uploads.abort(id);

    expect(context.tables.sessions[0].status).toBe('aborted');
    expect(context.tables.assets[0]).toMatchObject({ status: 'ready', sourceFileId: 9 });
  });
  it('refuses a replacement while a job of the asset is queued or running', async () => {
    const context = setup();
    context.tables.jobs.push({ id: 4, assetId: 1, status: 'encoding' });

    await expect(
      context.uploads.open({
        assetId: 1,
        filename: 'new.mov',
        bytes: CONTENT.length,
        mime: 'video/quicktime',
        user: { id: 7 },
      })
    ).rejects.toMatchObject({ status: 409 });
    expect(context.tables.sessions).toEqual([]);
  });

  it('keeps the asset when a restart interrupts the storing of a replacement', async () => {
    const context = setup();
    context.tables.sessions.push({ id: 5, purpose: 'master', assetId: 1, status: 'storing' });

    await context.services.runner.recover();

    expect(context.tables.sessions[0]).toMatchObject({ status: 'failed' });
    expect(context.tables.assets[0]).toMatchObject({ status: 'ready', sourceFileId: 9 });
    expect(context.tables.assets[0].error).toBeUndefined();
  });
});
