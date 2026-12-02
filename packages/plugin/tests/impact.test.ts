import { describe, expect, it, vi } from 'vitest';

import { ACTION_SETTINGS } from '../server/src/constants';
import adminController from '../server/src/controllers/admin';
import { DEFAULT_SETTINGS, type Settings } from '../server/src/core/settings';
import { signatureOf } from '../server/src/core/signature';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import adminRoutes from '../server/src/routes/admin';
import settingsService from '../server/src/services/settings';
import { makeStrapi, type Row } from './helpers/strapi';

const PROBE = { width: 1920, height: 1080, fps: 30, duration: 4, frames: 120, hasAudio: false };
const START = Date.parse('2026-11-20T10:00:00.000Z');

/** An asset with one live variant per desired output, as the publisher records them. */
const encoded = (id: number, presetIds: string[] | null) => {
  const base: Asset = { kind: 'sequence', probe: PROBE, common: { fps: 30 }, presetIds };
  return {
    id,
    ...base,
    sourceFileId: 10 as number | null,
    variants: desiredOutputs(base, DEFAULT_SETTINGS).map((output) => ({
      outputId: output.id,
      rev: 1,
      signature: signatureOf(output, base.common),
      output: structuredClone(output),
    })),
  };
};

/** Three assets: 720 only, 720 and 1280, and every enabled preset. */
const setup = () => {
  const fake = makeStrapi();
  const store = { get: vi.fn(async () => null), set: vi.fn(async () => {}) };
  fake.strapi.store = vi.fn(() => store);
  const enqueue = vi.fn();
  const service = settingsService({ strapi: fake.strapi });
  Object.assign(fake.services, { settings: service, runner: { enqueue } });
  fake.tables.files.push({ id: 10, url: '/uploads/master.mov' });
  fake.tables.assets.push(encoded(1, ['720']), encoded(2, ['720', '1280']), encoded(3, null));
  return { ...fake, store, enqueue, service, controller: adminController({ strapi: fake.strapi }) };
};

/** The defaults with one change. */
const proposed = (change: (settings: Settings) => void = () => {}): Settings => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  change(settings);
  return settings;
};

const presetOf = (settings: Settings, id: string) =>
  settings.sequencePresets.find((preset) => preset.id === id)!;

/** A job that ran for `seconds` on outputs of these types. */
const job = (id: number, types: string[], seconds: number, status = 'done'): Row => ({
  id,
  assetId: 1,
  status,
  spec: { outputs: types.map((type, index) => ({ id: `${type}-${index}`, type })) },
  startedAt: new Date(START).toISOString(),
  finishedAt: new Date(START + seconds * 1000).toISOString(),
});

const makeContext = (body?: unknown) => ({
  params: {},
  query: {},
  request: { body },
  state: { user: { id: 7 } },
  status: 404,
  body: undefined as any,
});

describe('settings impact', () => {
  it('does not count an asset that has a master but no live variant', async () => {
    const { service, tables } = setup();
    const change = proposed((settings) => (presetOf(settings, '1280').h264.crf = 20));
    const before = await service.impact(change);
    tables.assets.push({ ...encoded(4, null), variants: [] });

    await expect(service.impact(change)).resolves.toEqual(before);
    expect(before.assets).toBe(2);
  });

  it('finds nothing to do for the current settings', async () => {
    const { service } = setup();

    await expect(service.impact(proposed())).resolves.toEqual({
      assets: 0,
      toCreate: 0,
      toReencode: 0,
      obsolete: 0,
      estimatedSeconds: 0,
    });
  });

  it('counts the outputs a crf change makes stale', async () => {
    const { service } = setup();
    const change = proposed((settings) => (presetOf(settings, '1280').h264.crf = 20));

    await expect(service.impact(change)).resolves.toEqual({
      assets: 2,
      toCreate: 0,
      toReencode: 2,
      obsolete: 0,
      estimatedSeconds: 20,
    });
  });

  it('counts the outputs a new preset adds', async () => {
    const { service, tables } = setup();
    tables.assets[1].presetIds = ['720', '1280', '1600'];
    const change = proposed((settings) =>
      settings.sequencePresets.push({
        ...presetOf(settings, '1280'),
        id: '1600',
        maxWidth: 1600,
        h265: { enabled: true, crf: 27 },
      })
    );

    // Assets 2 and 3 get both codecs of the new preset; asset 1 does not choose it.
    await expect(service.impact(change)).resolves.toEqual({
      assets: 2,
      toCreate: 4,
      toReencode: 0,
      obsolete: 0,
      estimatedSeconds: 40,
    });
  });

  it('counts the variants a disabled preset leaves obsolete', async () => {
    const { service } = setup();
    const change = proposed((settings) => (presetOf(settings, '1280').enabled = false));

    // Only the asset that follows the defaults: asset 2 names 1280 itself and keeps it (D22).
    await expect(service.impact(change)).resolves.toEqual({
      assets: 0,
      toCreate: 0,
      toReencode: 0,
      obsolete: 1,
      estimatedSeconds: 0,
    });
  });

  it('counts an asset once however many of its outputs are affected', async () => {
    const { service, tables } = setup();
    tables.assets[2].variants = tables.assets[2].variants.filter(
      (variant: Row) => variant.outputId !== 'poster'
    );
    const change = proposed((settings) => {
      presetOf(settings, '1280').h264.crf = 20;
      settings.fallback.crf = 30;
    });

    await expect(service.impact(change)).resolves.toMatchObject({
      assets: 3,
      toCreate: 1,
      toReencode: 5,
    });
  });

  it('leaves out the assets without a master', async () => {
    const { service, tables } = setup();
    tables.assets[0].sourceFileId = null;
    // The file row of this master is gone.
    tables.assets[1].sourceFileId = 99;
    const change = proposed((settings) => (settings.fallback.crf = 30));

    await expect(service.impact(change)).resolves.toMatchObject({ assets: 1, toReencode: 1 });
  });

  it('neither saves the settings nor queues anything', async () => {
    const { service, store, enqueue, tables } = setup();

    await service.impact(proposed((settings) => (settings.fallback.crf = 30)));

    expect(store.set).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    expect(tables.jobs).toEqual([]);
    await expect(service.get()).resolves.toEqual(DEFAULT_SETTINGS);
  });

  it('rejects invalid proposed settings with 400', async () => {
    const { service } = setup();
    const invalid = proposed((settings) => (presetOf(settings, '1280').h264.crf = 60));

    await expect(service.impact(invalid)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('sequencePresets[1].h264.crf'),
    });
    await expect(service.impact(undefined)).rejects.toMatchObject({ status: 400 });
  });
});

describe('the estimate', () => {
  /** Two `af` outputs and three `mp4` outputs become stale. */
  const change = proposed((settings) => {
    presetOf(settings, '1280').h264.crf = 20;
    settings.fallback.crf = 30;
  });

  it('takes the median seconds per output of each type and 10 s without history', async () => {
    const { service, tables } = setup();
    tables.jobs.push(
      // 30, 10 and 20 seconds per output.
      job(1, ['af', 'af'], 60),
      job(2, ['af'], 10, 'partial'),
      job(3, ['af'], 20)
    );

    // 2 x 20 for `af`, 3 x 10 for `mp4`.
    await expect(service.impact(change)).resolves.toMatchObject({ estimatedSeconds: 70 });
  });

  it('counts a job of several types for each of them', async () => {
    const { service, tables } = setup();
    // 4 seconds per output for `af` and `mp4`; then 6 for `mp4` alone, so its median is 5.
    tables.jobs.push(job(1, ['af', 'poster', 'mp4'], 12), job(2, ['mp4'], 6));

    await expect(service.impact(change)).resolves.toMatchObject({ estimatedSeconds: 23 });
  });

  it('ignores the jobs that did not finish their work', async () => {
    const { service, tables } = setup();
    tables.jobs.push(
      job(1, ['af'], 500, 'failed'),
      job(2, ['af'], 500, 'cancelled'),
      { ...job(3, ['af'], 500, 'queued'), finishedAt: null },
      { ...job(4, ['af'], 500), startedAt: null }
    );

    await expect(service.impact(change)).resolves.toMatchObject({ estimatedSeconds: 50 });
  });
});

describe('POST /settings/impact', () => {
  it('needs the settings action', () => {
    expect(adminRoutes.routes).toContainEqual({
      method: 'POST',
      path: '/settings/impact',
      handler: 'admin.settingsImpact',
      config: {
        policies: [
          'admin::isAuthenticatedAdmin',
          { name: 'admin::hasPermissions', config: { actions: [ACTION_SETTINGS] } },
        ],
      },
    });
  });

  it('answers the numbers for the proposed settings', async () => {
    const { controller } = setup();
    const ctx = makeContext(proposed((settings) => (settings.fallback.crf = 30)));

    await controller.settingsImpact(ctx);

    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({
      data: { assets: 3, toCreate: 0, toReencode: 3, obsolete: 0, estimatedSeconds: 30 },
    });
  });

  it('answers 400 for invalid settings', async () => {
    const { controller } = setup();
    const ctx = makeContext({ chunkBytes: 1 });

    await controller.settingsImpact(ctx);

    expect(ctx.status).toBe(400);
    expect(ctx.body).toMatchObject({
      error: { message: expect.stringContaining('chunkBytes') },
    });
  });
});
