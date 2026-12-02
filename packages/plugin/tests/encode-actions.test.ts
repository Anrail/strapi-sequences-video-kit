import { describe, expect, it, vi } from 'vitest';

import type { JobStatus } from '../admin/src/api';
import { assetControls, assetStatus, galleryControls } from '../admin/src/utils/encodeControls';
import { ACTION_MANAGE, ACTION_SETTINGS } from '../server/src/constants';
import adminController from '../server/src/controllers/admin';
import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { signatureOf } from '../server/src/core/signature';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import { registerMediaDeleteListener } from '../server/src/events';
import adminRoutes from '../server/src/routes/admin';
import assetsService from '../server/src/services/assets';
import runnerService from '../server/src/services/runner';
import settingsService from '../server/src/services/settings';
import { makeStrapi, type Row } from './helpers/strapi';

const PROBE = { width: 1920, height: 1080, fps: 30, duration: 4, frames: 120, hasAudio: false };
/** Every output of the default settings for this master. */
const ALL = ['720-h264', '1280-h264', '1920-h264', '1920-h265', 'poster', 'fallback'];
const ACTIVE = ['queued', 'claimed', 'encoding', 'uploading', 'publishing'];
const MODES = ['update', 'all', 'prune'] as const;

/** The folder of the asset `id`, and of the revision of one of its outputs. */
const assetFolder = (id: number) => id * 100;
const revisionFolder = (id: number, outputId: string) =>
  assetFolder(id) + ALL.indexOf(outputId) + 1;

/** An asset with one live variant per desired output, each with its folder and files. */
const encoded = (id: number) => {
  const base: Asset = { kind: 'sequence', probe: PROBE, common: { fps: 30 }, presetIds: null };
  return {
    id,
    ...base,
    title: `t${id}`,
    slug: `s${id}`,
    status: 'ready',
    folderId: assetFolder(id),
    sourceFileId: 10 as number | null,
    variants: desiredOutputs(base, DEFAULT_SETTINGS).map((output) => ({
      outputId: output.id,
      rev: 1,
      signature: signatureOf(output, base.common),
      output: structuredClone(output),
      folderId: output.type === 'af' ? revisionFolder(id, output.id) : assetFolder(id),
      entryFileId: revisionFolder(id, output.id) * 10,
      fileIds: [revisionFolder(id, output.id) * 10],
    })) as Row[],
  };
};

const setup = ({ assets = 1 }: { assets?: number } = {}) => {
  const fake = makeStrapi({ serverUrl: 'https://api.example.com/' });
  const settings = structuredClone(DEFAULT_SETTINGS);
  fake.services.settings = { get: vi.fn(async () => settings) };
  const runner = runnerService({ strapi: fake.strapi });
  const enqueue = vi.spyOn(runner, 'enqueue');
  const service = assetsService({ strapi: fake.strapi });
  Object.assign(fake.services, { runner, assets: service });

  fake.tables.files.push({
    id: 10,
    name: 'master.mov',
    url: '/uploads/master_0123456789.mov',
    size: 1234.567,
  });
  for (let id = 1; id <= assets; id += 1) {
    const asset = encoded(id);
    fake.tables.assets.push(asset);
    fake.tables.folders.push({ id: asset.folderId, name: asset.slug, parent: null });
    for (const variant of asset.variants) {
      if (variant.folderId !== asset.folderId) {
        fake.tables.folders.push({ id: variant.folderId, parent: asset.folderId });
      }
      fake.tables.files.push({ id: variant.entryFileId, folder: variant.folderId, url: '/x' });
    }
  }

  const variantsOf = (id: number): Row[] =>
    fake.tables.assets.find((asset) => asset.id === id)!.variants;
  const variantIds = (id: number) => variantsOf(id).map((variant) => variant.outputId);
  const folderIds = () => fake.tables.folders.map((folder) => folder.id).sort((a, b) => a - b);
  /** What a job row says about its work. */
  const queued = () =>
    fake.tables.jobs
      .filter((job) => job.spec)
      .map((job) => ({
        assetId: job.assetId,
        priority: job.priority,
        status: job.status,
        outputs: job.spec.outputs.map((output: Row) => output.id),
      }));
  const expectUntouched = () => {
    expect(enqueue).not.toHaveBeenCalled();
    expect(fake.media.folder.deleteByIds).not.toHaveBeenCalled();
  };

  return {
    ...fake,
    settings,
    runner,
    enqueue,
    service,
    variantsOf,
    variantIds,
    folderIds,
    queued,
    expectUntouched,
  };
};

type Context = ReturnType<typeof setup>;

const presetOf = (settings: typeof DEFAULT_SETTINGS, id: string) =>
  settings.sequencePresets.find((preset) => preset.id === id)!;

/** One output of the asset is missing and one is stale. */
const makeOutdated = ({ settings, tables }: Context, id = 1) => {
  const asset = tables.assets.find((item) => item.id === id)!;
  asset.variants = asset.variants.filter((variant: Row) => variant.outputId !== '720-h264');
  presetOf(settings, '1280').h264.crf = 20;
};

const makeContext = (params: Record<string, string>, body?: unknown) => ({
  params,
  query: {},
  request: { body },
  state: { user: { id: 7 } },
  status: 404,
  body: undefined as any,
});

describe('encode update', () => {
  it('queues exactly the missing and the stale outputs with priority 1', async () => {
    const context = setup();
    makeOutdated(context);

    const result = await context.service.encode(1, { mode: 'update' });

    expect(context.queued()).toEqual([
      { assetId: 1, priority: 1, status: 'queued', outputs: ['720-h264', '1280-h264'] },
    ]);
    expect(result).toEqual({ jobId: context.tables.jobs[0].id });
    expect(context.tables.jobs[0].spec.outputs[1]).toMatchObject({ crf: 20 });
    expect(context.media.folder.deleteByIds).not.toHaveBeenCalled();
  });

  it('gives the job the master to download', async () => {
    const context = setup();
    makeOutdated(context);

    await context.service.encode(1, { mode: 'update' });

    expect(context.tables.jobs[0].spec).toMatchObject({
      source: {
        url: 'https://api.example.com/uploads/master_0123456789.mov',
        name: 'master.mov',
      },
      common: { fps: 30 },
    });
    // files.size is in kB rounded to 0.01: a byte count from it would fail a worker's size check.
    expect(context.tables.jobs[0].spec.source).not.toHaveProperty('bytes');
  });

  it('uses the absolute URL of the server when server.url is empty', async () => {
    const context = setup();
    makeOutdated(context);
    const configured = context.strapi.config.get.getMockImplementation();
    context.strapi.config.get.mockImplementation((path: string) => {
      if (path === 'server.url') return '';
      if (path === 'server.absoluteUrl') return 'http://localhost:1337';
      return configured(path);
    });

    await context.service.encode(1, { mode: 'update' });

    expect(context.tables.jobs[0].spec.source.url).toBe(
      'http://localhost:1337/uploads/master_0123456789.mov'
    );
  });

  it('answers 400 when there is nothing to do', async () => {
    const context = setup();
    // Obsolete variants alone are nothing to encode.
    presetOf(context.settings, '1280').enabled = false;

    await expect(context.service.encode(1, { mode: 'update' })).rejects.toMatchObject({
      status: 400,
    });
    context.expectUntouched();
  });
});

describe('encode all', () => {
  it('queues every desired output with priority 1', async () => {
    const context = setup();
    presetOf(context.settings, '1280').enabled = false;

    await context.service.encode(1, { mode: 'all' });

    expect(context.queued()).toEqual([
      {
        assetId: 1,
        priority: 1,
        status: 'queued',
        outputs: ALL.filter((id) => id !== '1280-h264'),
      },
    ]);
    expect(context.media.folder.deleteByIds).not.toHaveBeenCalled();
    expect(context.variantIds(1)).toEqual(ALL);
  });
});

describe('encode prune', () => {
  it('deletes the folders of the obsolete variants and keeps the live ones', async () => {
    const context = setup();
    presetOf(context.settings, '1280').enabled = false;
    presetOf(context.settings, '1920').h265.enabled = false;
    // A stale variant is still wanted.
    presetOf(context.settings, '720').h264.crf = 20;
    const retired = {
      outputId: '1280-h264',
      rev: 0,
      folderId: 150,
      retiredAt: '2026-11-30T00:00:00.000Z',
    };
    context.variantsOf(1).push(retired);
    context.tables.folders.push({ id: 150, parent: 100 });
    const gone = [revisionFolder(1, '1280-h264'), revisionFolder(1, '1920-h265')];
    const kept = context.folderIds().filter((id) => !gone.includes(id));

    const result = await context.service.encode(1, { mode: 'prune' });

    expect(result).toEqual({ removed: ['1280-h264', '1920-h265'] });
    expect(context.media.folder.deleteByIds).toHaveBeenCalledTimes(1);
    expect(context.media.folder.deleteByIds).toHaveBeenCalledWith(gone);
    expect(context.folderIds()).toEqual(kept);
    expect(context.variantIds(1)).toEqual([
      '720-h264',
      '1920-h264',
      'poster',
      'fallback',
      '1280-h264',
    ]);
    // The retired revision is left to the cleanup.
    expect(context.variantsOf(1).at(-1)).toEqual(retired);
    expect(context.enqueue).not.toHaveBeenCalled();
    expect(context.tables.jobs).toEqual([]);
  });

  it('asks for a frontend purge when it removed variants, and only then', async () => {
    const context = setup();
    await context.service.encode(1, { mode: 'prune' });
    expect(context.strapi.eventHub.emit).not.toHaveBeenCalled();

    presetOf(context.settings, '1280').enabled = false;
    await context.service.encode(1, { mode: 'prune' });
    expect(context.strapi.eventHub.emit).toHaveBeenCalledWith('cloudflare-purge.content-changed', {
      source: 'sequences-video-kit',
      reason: 'sequence.prune',
      slug: 's1',
    });
  });

  it('does not mark the asset broken for the files it deletes', async () => {
    const context = setup();
    presetOf(context.settings, '1280').enabled = false;
    let listener: (payload: unknown) => Promise<void> = async () => {};
    context.strapi.eventHub = {
      on: vi.fn((_name: string, handler: typeof listener) => {
        listener = handler;
      }),
    };
    registerMediaDeleteListener(context.strapi);
    const remove = context.media.folder.deleteByIds.getMockImplementation()!;
    context.media.folder.deleteByIds.mockImplementation(async (ids) => {
      await listener({ media: { id: revisionFolder(1, '1280-h264') * 10 } });
      await remove(ids);
    });

    await context.service.encode(1, { mode: 'prune' });

    expect(context.tables.assets[0].status).toBe('ready');
    expect(context.service.isDeleting(1)).toBe(false);
  });

  it('keeps the variants when their folders cannot be deleted', async () => {
    const context = setup();
    presetOf(context.settings, '1280').enabled = false;
    context.media.folder.deleteByIds.mockRejectedValueOnce(new Error('storage is down'));

    await expect(context.service.encode(1, { mode: 'prune' })).rejects.toThrow('storage is down');

    expect(context.variantIds(1)).toEqual(ALL);
    expect(context.service.isDeleting(1)).toBe(false);
  });

  it('removes nothing when nothing is obsolete', async () => {
    const context = setup();

    await expect(context.service.encode(1, { mode: 'prune' })).resolves.toEqual({ removed: [] });
    context.expectUntouched();
  });
});

describe('encode refusals', () => {
  it.each(MODES)('answers 409 for %s without a master', async (mode) => {
    for (const sourceFileId of [null, 99]) {
      const context = setup();
      makeOutdated(context);
      presetOf(context.settings, '1920').enabled = false;
      context.tables.assets[0].sourceFileId = sourceFileId;

      await expect(context.service.encode(1, { mode })).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining('noMaster'),
      });
      context.expectUntouched();
    }
  });

  it.each(ACTIVE)('answers 409 while a job is %s', async (status) => {
    const context = setup();
    makeOutdated(context);
    presetOf(context.settings, '1920').enabled = false;
    context.tables.jobs.push({ id: 1, assetId: 1, status });

    for (const mode of MODES) {
      await expect(context.service.encode(1, { mode })).rejects.toMatchObject({ status: 409 });
    }
    context.expectUntouched();
    expect(context.tables.jobs).toHaveLength(1);
  });

  it('is not held back by finished jobs or the jobs of another asset', async () => {
    const context = setup({ assets: 2 });
    makeOutdated(context);
    context.tables.jobs.push(
      ...['done', 'partial', 'failed', 'cancelled'].map((status, index) => ({
        id: index + 1,
        assetId: 1,
        status,
      })),
      { id: 5, assetId: 2, status: 'encoding' }
    );

    await context.service.encode(1, { mode: 'update' });

    expect(context.enqueue).toHaveBeenCalledTimes(1);
  });

  it('queues one job for two requests at once', async () => {
    const context = setup();
    makeOutdated(context);

    const results = await Promise.allSettled([
      context.service.encode(1, { mode: 'update' }),
      context.service.encode(1, { mode: 'update' }),
    ]);

    expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected']);
    expect(results[1]).toMatchObject({ reason: { status: 409 } });
    expect(context.tables.jobs).toHaveLength(1);
  });

  it.each([undefined, 'new', ['all']])('answers 400 for the mode %j', async (mode) => {
    const context = setup();

    await expect(context.service.encode(1, { mode })).rejects.toMatchObject({ status: 400 });
    context.expectUntouched();
  });

  it('answers 404 for an unknown asset', async () => {
    const context = setup();

    await expect(context.service.encode(9, { mode: 'all' })).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe('bulk encode', () => {
  /**
   * Asset 1 is outdated, 2 has an active job, 3 is up to date, 4 has lost its master file, 5 never
   * had a master and 6 is outdated.
   */
  const seed = () => {
    const context = setup({ assets: 6 });
    for (const id of [1, 2, 4, 5, 6]) {
      const asset = context.tables.assets[id - 1];
      asset.variants = asset.variants.filter((variant: Row) => variant.outputId !== '720-h264');
    }
    context.tables.jobs.push({ id: 1, assetId: 2, status: 'encoding' });
    context.tables.assets[3].sourceFileId = 99;
    context.tables.assets[4].sourceFileId = null;
    return context;
  };

  it('queues the outdated assets with priority 2 and reports the skipped ones', async () => {
    const context = seed();
    presetOf(context.settings, '1280').h264.crf = 20;
    // Every one of them has an obsolete variant too.
    presetOf(context.settings, '1920').h265.enabled = false;
    // Asset 3 is up to date: its variant was encoded with the new settings.
    const output = desiredOutputs(
      context.tables.assets[2] as unknown as Asset,
      context.settings
    ).find((item) => item.id === '1280-h264')!;
    context.variantsOf(3).find((variant) => variant.outputId === '1280-h264')!.signature =
      signatureOf(output, { fps: 30 });

    const result = await context.service.bulkEncode({});

    expect(result).toEqual({ queued: [1, 6], skipped: [2, 4] });
    expect(context.queued()).toEqual(
      [1, 6].map((assetId) => ({
        assetId,
        priority: 2,
        status: 'queued',
        outputs: ['720-h264', '1280-h264'],
      }))
    );
    expect(context.tables.jobs[1].spec.source).toMatchObject({
      url: 'https://api.example.com/uploads/master_0123456789.mov',
    });
    expect(context.media.folder.deleteByIds).not.toHaveBeenCalled();
  });

  it('prunes the obsolete variants of every asset that is free when asked to', async () => {
    const context = seed();
    presetOf(context.settings, '1920').h265.enabled = false;

    const result = await context.service.bulkEncode({ prune: true });

    expect(result).toEqual({ queued: [1, 6], skipped: [2, 4] });
    for (const id of [1, 3, 6]) {
      expect(context.variantIds(id)).not.toContain('1920-h265');
      expect(context.folderIds()).not.toContain(revisionFolder(id, '1920-h265'));
    }
    // With an active job or without a master nothing is removed.
    for (const id of [2, 4, 5]) {
      expect(context.variantIds(id)).toContain('1920-h265');
      expect(context.folderIds()).toContain(revisionFolder(id, '1920-h265'));
    }
    expect(context.queued().map((job) => job.outputs)).toEqual([['720-h264'], ['720-h264']]);
  });

  it('queues nothing a second time', async () => {
    const context = seed();

    await context.service.bulkEncode({});
    const again = await context.service.bulkEncode({});

    expect(again).toEqual({ queued: [], skipped: [1, 2, 4, 6] });
    expect(context.enqueue).toHaveBeenCalledTimes(2);
  });

  it.each(['true', 1, null])('answers 400 for prune %j', async (prune) => {
    const context = seed();

    await expect(context.service.bulkEncode({ prune })).rejects.toMatchObject({ status: 400 });
    context.expectUntouched();
  });
});

describe('saving the settings', () => {
  it('queues nothing', async () => {
    const context = setup({ assets: 2 });
    const store = { get: vi.fn(async () => null), set: vi.fn(async () => {}) };
    context.strapi.store = vi.fn(() => store);
    context.services.settings = settingsService({ strapi: context.strapi });
    const controller = adminController({ strapi: context.strapi });
    const changed = structuredClone(DEFAULT_SETTINGS);
    presetOf(changed, '1280').h264.crf = 20;
    const ctx = makeContext({}, changed);

    await controller.updateSettings(ctx);

    expect(ctx.status).toBe(200);
    expect(store.set).toHaveBeenCalled();
    context.expectUntouched();
    expect(context.tables.jobs).toEqual([]);
  });
});

describe('encode routes', () => {
  it.each([
    ['/assets/:id/encode', 'admin.encodeAsset', ACTION_MANAGE],
    ['/assets/bulk-encode', 'admin.bulkEncode', ACTION_SETTINGS],
  ])('protects POST %s', (path, handler, action) => {
    expect(adminRoutes.routes).toContainEqual({
      method: 'POST',
      path,
      handler,
      config: {
        policies: [
          'admin::isAuthenticatedAdmin',
          { name: 'admin::hasPermissions', config: { actions: [action] } },
        ],
      },
    });
  });

  it('encodes one asset and maps a refusal to its status', async () => {
    const context = setup();
    makeOutdated(context);
    const controller = adminController({ strapi: context.strapi });
    const first = makeContext({ id: '1' }, { mode: 'update' });
    const second = makeContext({ id: '1' }, { mode: 'update' });
    const empty = makeContext({ id: '1' });

    await controller.encodeAsset(first);
    await controller.encodeAsset(second);
    await controller.encodeAsset(empty);

    expect(first).toMatchObject({ status: 200, body: { data: { jobId: 1 } } });
    expect(second.status).toBe(409);
    expect(empty.status).toBe(400);
  });

  it('encodes in bulk, also without a body', async () => {
    const context = setup();
    makeOutdated(context);
    const controller = adminController({ strapi: context.strapi });
    const ctx = makeContext({});

    await controller.bulkEncode(ctx);

    expect(ctx).toMatchObject({ status: 200, body: { data: { queued: [1], skipped: [] } } });
  });
});

describe('encode controls of the admin', () => {
  const row = { hasMaster: true, status: 'draft' as const, outdated: false, job: null };
  const job = { id: 7, status: 'queued', progress: null };

  it('offers Start for a draft with a master and for an outdated asset', () => {
    expect(galleryControls(row)).toEqual({ start: true, stopJobId: null });
    expect(galleryControls({ ...row, status: 'ready', outdated: true })).toEqual({
      start: true,
      stopJobId: null,
    });
  });

  it('offers nothing for a draft without a master or an asset that is up to date', () => {
    expect(galleryControls({ ...row, hasMaster: false })).toEqual({
      start: false,
      stopJobId: null,
    });
    expect(galleryControls({ ...row, status: 'ready' })).toEqual({ start: false, stopJobId: null });
    // A first job that failed leaves no live variant: the asset can be started again.
    expect(galleryControls({ ...row, status: 'failed' })).toEqual({ start: true, stopJobId: null });
  });

  it('offers Stop instead of Start while a job is active', () => {
    expect(galleryControls({ ...row, job })).toEqual({ start: false, stopJobId: 7 });
    expect(galleryControls({ ...row, status: 'ready', outdated: true, job })).toEqual({
      start: false,
      stopJobId: 7,
    });
  });

  const detail = {
    noMaster: false,
    diff: { missing: ['720-h264'], stale: [], obsolete: [] },
    jobs: [{ id: 3, status: 'done' as const }],
  };

  it('enables Start on the asset page when something is missing or stale', () => {
    expect(assetControls(detail)).toEqual({ canStart: true, stopJobId: null, reason: null });
    expect(
      assetControls({
        ...detail,
        diff: { missing: [], stale: [{ id: '720-h264', changed: ['crf'] }], obsolete: [] },
      }).canStart
    ).toBe(true);
  });

  it('explains why Start is disabled', () => {
    const upToDate = { missing: [], stale: [], obsolete: ['2560-h264'] };

    expect(assetControls({ ...detail, diff: upToDate })).toEqual({
      canStart: false,
      stopJobId: null,
      reason: 'upToDate',
    });
    expect(assetControls({ ...detail, noMaster: true })).toEqual({
      canStart: false,
      stopJobId: null,
      reason: 'noMaster',
    });
  });

  it.each(ACTIVE)('offers Stop for the %s job of the asset page', (status) => {
    const jobs = [...detail.jobs, { id: 9, status: status as JobStatus }];

    expect(assetControls({ ...detail, jobs })).toEqual({
      canStart: false,
      stopJobId: 9,
      reason: 'busy',
    });
  });

  it('names a draft with a master "ready to encode"', () => {
    expect(assetStatus('draft', true)).toEqual({ label: 'readyToEncode', tone: 'primary' });
    expect(assetStatus('draft', false)).toEqual({ label: 'draft', tone: 'neutral' });
    expect(assetStatus('ready', true)).toEqual({ label: 'ready', tone: 'success' });
  });
});
