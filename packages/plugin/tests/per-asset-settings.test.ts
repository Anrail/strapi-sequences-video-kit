import { validateJobSpec } from 'sequences-video-kit-processor/protocol';
import { describe, expect, it, vi } from 'vitest';

import sequenceController from '../server/src/controllers/sequence';
import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { signatureOf } from '../server/src/core/signature';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import assetsService from '../server/src/services/assets';
import runnerService from '../server/src/services/runner';
import { makeStrapi, type Row } from './helpers/strapi';

/** A 50 fps master: the default rate cap of 30 applies. */
const PROBE = { width: 1920, height: 1080, fps: 50, duration: 4, frames: 200, hasAudio: false };
const ALL = ['720-h264', '1280-h264', '1920-h264', '1920-h265', 'poster', 'fallback'];

const setup = () => {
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
  return { ...fake, settings, runner, enqueue, service };
};

type Context = ReturnType<typeof setup>;

/** A sequence that has its master and nothing else. */
const draft = (context: Context, patch: Row = {}) => {
  context.tables.assets.push({
    id: 1,
    kind: 'sequence',
    title: 'About',
    slug: 'about',
    status: 'draft',
    folderId: 100,
    sourceFileId: 10,
    presetIds: null,
    overrides: {},
    variants: [],
    probe: PROBE,
    common: { fps: 30 },
    ...patch,
  });
  return context.tables.assets[0];
};

/** One live variant, with its files, for every output the asset wants now. */
const publish = (context: Context, row: Row) => {
  row.variants = desiredOutputs(row as unknown as Asset, context.settings).map((output, index) => {
    const fileId = 200 + index;
    context.tables.files.push({ id: fileId, folder: 100, url: `/uploads/${output.id}.bin` });
    return {
      outputId: output.id,
      rev: 1,
      signature: signatureOf(output, row.common),
      output: structuredClone(output),
      folderId: 100,
      entryFileId: fileId,
      fileIds: [fileId],
      meta: {},
      bytes: 1,
    };
  });
  const fileOf = (outputId: string) =>
    row.variants.find((variant: Row) => variant.outputId === outputId)?.entryFileId;
  row.posterFileId = fileOf('poster');
  row.fallbackFileId = fileOf('fallback');
  return row;
};

const staleOf = async (context: Context) =>
  Object.fromEntries(
    (await context.service.get(1)).diff.stale.map((item) => [item.id, item.changed])
  );

describe('start encoding', () => {
  it('queues one job with every desired output and makes the draft queued', async () => {
    const context = setup();
    const row = draft(context);

    const result = await context.service.encode(1, { mode: 'update' });

    expect(context.tables.jobs).toHaveLength(1);
    const [job] = context.tables.jobs;
    expect(result).toEqual({ jobId: job.id });
    expect(job.spec.outputs.map((output: Row) => output.id)).toEqual(ALL);
    expect(job.spec.source.url).toBe('https://api.example.com/uploads/master_0123456789.mov');
    expect(validateJobSpec(job.spec)).toMatchObject({ ok: true });
    expect(row.status).toBe('queued');
  });

  it.each(['all', 'update'])('recomputes the frame rate first (%s)', async (mode) => {
    const context = setup();
    const row = draft(context);
    context.settings.sequenceFps = 24;

    await context.service.encode(1, { mode });

    expect(context.tables.jobs[0].spec.common).toEqual({ fps: 24 });
    expect(row.common).toEqual({ fps: 24 });
    // Every signature follows the rate: the job was built after the write.
    expect(validateJobSpec(context.tables.jobs[0].spec)).toMatchObject({ ok: true });
  });

  it('takes the override of the asset over the default', async () => {
    const context = setup();
    draft(context, { overrides: { fps: 12 } });

    await context.service.encode(1, { mode: 'update' });

    expect(context.tables.jobs[0].spec.common).toEqual({ fps: 12 });
  });

  it('makes a failed asset queued and leaves a ready one as it is', async () => {
    const failed = setup();
    draft(failed, { status: 'failed', error: 'boom' });
    await failed.service.encode(1, { mode: 'update' });
    expect(failed.tables.assets[0].status).toBe('queued');

    const ready = setup();
    const row = publish(ready, draft(ready, { status: 'ready' }));
    row.variants[0].staleReason = 'master';
    await ready.service.encode(1, { mode: 'update' });
    expect(row.status).toBe('ready');
    expect(ready.tables.jobs[0].spec.outputs.map((output: Row) => output.id)).toEqual(['720-h264']);
  });

  it('keeps the locked frame rate when the settings change', async () => {
    const context = setup();
    const row = publish(context, draft(context, { status: 'ready' }));
    row.variants[0].staleReason = 'master';
    context.settings.sequenceFps = 20;

    await context.service.encode(1, { mode: 'update' });

    expect(row.common).toEqual({ fps: 30 });
    expect(context.tables.jobs[0].spec.common).toEqual({ fps: 30 });
  });

  it('leaves a draft queued job cancelled and the asset a draft', async () => {
    const context = setup();
    const row = draft(context);
    const { jobId } = await context.service.encode(1, { mode: 'update' });
    expect(row.status).toBe('queued');

    await context.runner.cancel(jobId);

    expect(context.tables.jobs[0].status).toBe('cancelled');
    expect(row.status).toBe('draft');
  });

  it('leaves the asset a draft when a running first job is stopped', async () => {
    const context = setup();
    const row = draft(context);
    const { jobId } = await context.service.encode(1, { mode: 'update' });
    context.tables.jobs[0].status = 'encoding';

    await context.runner.cancel(jobId);
    expect(context.tables.jobs[0].cancelRequested).toBe(true);

    // What the runner does when the encoder has stopped.
    await context.runner.applyEvent(context.tables.jobs[0] as any, { type: 'cancelled' });
    expect(context.tables.jobs[0].status).toBe('cancelled');
    expect(row.status).toBe('draft');
  });
});

describe('frame rate of an asset', () => {
  it('refuses a new overrides.fps on a locked asset', async () => {
    const context = setup();
    const row = publish(context, draft(context, { status: 'ready' }));

    await expect(context.service.update(1, { overrides: { fps: 24 } })).rejects.toMatchObject({
      status: 409,
      message:
        'the frame rate is locked: asset 1 has published variants; create a new asset to change it',
    });
    expect(row.overrides).toEqual({});
    expect(row.common).toEqual({ fps: 30 });
  });

  it('accepts the same value, or none, on a locked asset', async () => {
    const context = setup();
    const row = publish(context, draft(context, { status: 'ready', overrides: { fps: 30 } }));

    await expect(
      context.service.update(1, { overrides: { fps: 30, gop: { '720': 4 } } })
    ).resolves.toMatchObject({ overrides: { fps: 30, gop: { '720': 4 } } });
    expect(row.common).toEqual({ fps: 30 });

    const other = setup();
    publish(other, draft(other, { status: 'ready' }));
    await expect(
      other.service.update(1, { overrides: { crf: { '720-h264': 20 } } })
    ).resolves.toBeTruthy();
    await expect(other.service.update(1, { title: 'New' })).resolves.toBeTruthy();
  });

  it('refuses a new overrides.fps while a job is queued or running', async () => {
    const context = setup();
    draft(context);
    context.tables.jobs.push({ id: 4, assetId: 1, status: 'encoding' });

    await expect(context.service.update(1, { overrides: { fps: 24 } })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining('while a job is queued or running'),
    });
    // The same value is not a change.
    await expect(context.service.update(1, { overrides: {} })).resolves.toBeTruthy();
  });

  it('sets the frame rate of a draft at once and queues nothing', async () => {
    const context = setup();
    const row = draft(context);

    await context.service.update(1, { overrides: { fps: 24 } });

    expect(row.overrides).toEqual({ fps: 24 });
    expect(row.common).toEqual({ fps: 24 });
    expect(context.enqueue).not.toHaveBeenCalled();
    expect(context.tables.jobs).toEqual([]);

    // Not above the master's.
    await context.service.update(1, { overrides: { fps: 60 } });
    expect(row.common).toEqual({ fps: 50 });
  });

  it('is allowed again while only the poster and the fallback are live', async () => {
    const context = setup();
    const row = draft(context, {
      status: 'ready',
      variants: [
        { outputId: 'poster', signature: 's' },
        { outputId: 'fallback', signature: 's' },
      ],
    });

    await context.service.update(1, { overrides: { fps: 24 } });

    expect(row.common).toEqual({ fps: 24 });
  });
});

describe('overrides', () => {
  const bad: [string, Row, string][] = [
    ['fps 0', { fps: 0 }, 'overrides.fps must be an integer from 1 to 60'],
    ['fps 61', { fps: 61 }, 'overrides.fps must be an integer from 1 to 60'],
    ['fps 29.5', { fps: 29.5 }, 'overrides.fps must be an integer from 1 to 60'],
    ['fps text', { fps: '30' }, 'overrides.fps must be an integer from 1 to 60'],
    [
      'unknown preset in codecs',
      { codecs: { x: { h265: true } } },
      'overrides.codecs names unknown presets: x',
    ],
    ['unknown preset in gop', { gop: { y: 3 } }, 'overrides.gop names unknown presets: y'],
    [
      'codec not a boolean',
      { codecs: { '720': { h265: 1 } } },
      'overrides.codecs.720.h265 must be a boolean',
    ],
    ['codecs not an object', { codecs: [] }, 'overrides.codecs must be an object'],
    ['gop 0', { gop: { '720': 0 } }, 'overrides.gop.720 must be an integer of at least 1'],
    ['gop 1.5', { gop: { '720': 1.5 } }, 'overrides.gop.720 must be an integer of at least 1'],
    [
      'small chunkBytes',
      { chunkBytes: 1000 },
      'overrides.chunkBytes must be an integer from 262144 to 16777216',
    ],
    [
      'large chunkBytes',
      { chunkBytes: 16777217 },
      'overrides.chunkBytes must be an integer from 262144 to 16777216',
    ],
    ['fallback not an object', { fallback: true }, 'overrides.fallback must be an object'],
    [
      'fallback.enabled',
      { fallback: { enabled: 'no' } },
      'overrides.fallback.enabled must be a boolean',
    ],
    [
      'odd maxWidth',
      { fallback: { maxWidth: 721 } },
      'overrides.fallback.maxWidth must be an even integer from 320 to 3840',
    ],
    [
      'small maxWidth',
      { fallback: { maxWidth: 200 } },
      'overrides.fallback.maxWidth must be an even integer from 320 to 3840',
    ],
  ];

  it.each(bad)('rejects %s with 400', async (_name, overrides, message) => {
    const context = setup();
    const row = draft(context);

    await expect(context.service.update(1, { overrides })).rejects.toMatchObject({
      status: 400,
      message,
    });
    await expect(
      context.service.create({ kind: 'sequence', title: 'X', overrides })
    ).rejects.toMatchObject({ status: 400, message });
    expect(row.overrides).toEqual({});
    expect(context.tables.assets).toHaveLength(1);
  });

  it('rejects an override set that leaves no sequence output', async () => {
    const context = setup();
    const row = draft(context, { presetIds: ['720'] });
    const message = 'the asset would have no sequence output';

    await expect(
      context.service.update(1, { overrides: { codecs: { '720': { h264: false } } } })
    ).rejects.toMatchObject({ status: 400, message });
    expect(row.overrides).toEqual({});

    // Stored overrides count when only the presets change.
    row.overrides = { codecs: { '1920': { h264: false, h265: false } } };
    await expect(context.service.update(1, { presetIds: ['1920'] })).rejects.toMatchObject({
      status: 400,
      message,
    });
    expect(row.presetIds).toEqual(['720']);
  });

  it('judges the outputs without the probe filter', async () => {
    const context = setup();
    draft(context, { probe: { ...PROBE, width: 640 } });

    await expect(
      context.service.update(1, {
        presetIds: ['1920'],
        overrides: { codecs: { '1920': { h265: false } } },
      })
    ).resolves.toMatchObject({ presetIds: ['1920'] });
  });

  it('stores what it is given in place of the old overrides and queues nothing', async () => {
    const context = setup();
    const row = draft(context, { overrides: { posterTime: 1, crf: { fallback: 30 } } });
    const overrides = {
      fps: 24,
      crf: { '720-h264': 20 },
      posterTime: 2,
      codecs: { '1280': { h265: true } },
      gop: { '1280': 1 },
      chunkBytes: 524288,
      fallback: { enabled: false, maxWidth: 1280 },
    };

    await context.service.update(1, { overrides });

    expect(row.overrides).toEqual(overrides);
    expect(context.enqueue).not.toHaveBeenCalled();
  });

  it('takes a disabled default preset and null for the default presets', async () => {
    const context = setup();
    const row = draft(context);

    await context.service.update(1, { presetIds: ['2560'] });
    expect(row.presetIds).toEqual(['2560']);
    expect(desiredOutputs(row as unknown as Asset, context.settings).map(({ id }) => id)).toContain(
      '2560-h264'
    );

    await context.service.update(1, { presetIds: null });
    expect(row.presetIds).toBeNull();
  });

  it('ignores the keys of a preset that disappeared after the save', async () => {
    const context = setup();
    const row = draft(context);
    await context.service.update(1, {
      overrides: { gop: { '1280': 3 }, codecs: { '1280': { h265: true } } },
    });
    context.settings.sequencePresets = context.settings.sequencePresets.filter(
      ({ id }) => id !== '1280'
    );

    const outputs = (await context.service.get(1)).diff;

    expect(outputs.missing).toEqual(['720-h264', '1920-h264', '1920-h265', 'poster', 'fallback']);
    expect(row.overrides.gop).toEqual({ '1280': 3 });
  });
});

describe('saving overrides on an encoded asset', () => {
  it('queues nothing and makes exactly the affected output stale', async () => {
    const context = setup();
    publish(context, draft(context, { status: 'ready' }));
    expect(await staleOf(context)).toEqual({});

    await context.service.update(1, { overrides: { gop: { '1280': 1 } } });

    expect(await staleOf(context)).toEqual({ '1280-h264': ['gop'] });
    expect(context.enqueue).not.toHaveBeenCalled();
    expect(context.tables.jobs).toEqual([]);
    expect((await context.service.get(1)).outdated).toBe(true);
  });

  it('follows the other per-asset keys', async () => {
    const context = setup();
    publish(context, draft(context, { status: 'ready' }));

    await context.service.update(1, {
      overrides: {
        chunkBytes: 524288,
        codecs: { '1280': { h265: true } },
        fallback: { maxWidth: 1280 },
      },
    });

    const { diff } = await context.service.get(1);
    expect(diff.missing).toEqual(['1280-h265']);
    expect(diff.stale.map(({ id }) => id).sort()).toEqual(
      ['1280-h264', '1920-h264', '1920-h265', '720-h264', 'fallback'].sort()
    );
  });

  it('makes the fallback obsolete when it is turned off, and prune removes its file', async () => {
    const context = setup();
    const row = publish(context, draft(context, { status: 'ready' }));
    const fallbackFile = row.fallbackFileId;
    const content = sequenceController({ strapi: context.strapi });
    const body = async () => {
      const ctx = {
        params: { slug: 'about' },
        request: { origin: '' },
        status: 404,
        body: undefined as any,
      };
      await content.findOne(ctx as any);
      return ctx;
    };
    expect((await body()).body.fallbackUrl).toMatch(/fallback/);

    await context.service.update(1, { overrides: { fallback: { enabled: false } } });
    const asset = await context.service.get(1);
    expect(asset.diff).toEqual({ missing: [], stale: [], obsolete: ['fallback'] });
    expect(asset.outdated).toBe(false);

    await expect(context.service.encode(1, { mode: 'prune' })).resolves.toEqual({
      removed: ['fallback'],
    });

    expect(context.media.upload.remove).toHaveBeenCalledWith(
      expect.objectContaining({ id: fallbackFile })
    );
    expect(context.tables.files.some((file) => file.id === fallbackFile)).toBe(false);
    expect(row.fallbackFileId).toBeNull();
    expect(row.variants.map((variant: Row) => variant.outputId)).not.toContain('fallback');
    // The asset folder holds the master and the poster: it stays.
    expect(context.media.folder.deleteByIds).not.toHaveBeenCalled();
    expect(row.posterFileId).toBeTruthy();
    const ctx = await body();
    expect(ctx.status).toBe(200);
    expect(ctx.body.fallbackUrl).toBeNull();
    expect(ctx.body.posterUrl).toMatch(/poster/);
  });

  it('prunes the fallback of every free asset in a bulk run', async () => {
    const context = setup();
    const row = publish(context, draft(context, { status: 'ready' }));
    context.tables.assets[0].overrides = { fallback: { enabled: false } };

    const result = await context.service.bulkEncode({ prune: true });

    expect(result).toEqual({ queued: [], skipped: [] });
    expect(row.fallbackFileId).toBeNull();
    expect(context.media.upload.remove).toHaveBeenCalledTimes(1);
  });
});

describe('an asset that is ready to encode', () => {
  it('is never outdated, and has hasMaster', async () => {
    const context = setup();
    draft(context);
    context.tables.assets.push({
      id: 2,
      kind: 'sequence',
      title: 'Empty',
      slug: 'empty',
      status: 'draft',
      variants: [],
      common: {},
    });

    const { results } = await context.service.list({});
    const byId = Object.fromEntries(results.map((row) => [row.id, row]));
    expect(byId[1]).toMatchObject({ hasMaster: true, outdated: false, status: 'draft' });
    expect(byId[1].missingCount).toBeGreaterThan(0);
    expect(byId[2]).toMatchObject({ hasMaster: false, outdated: false });
    expect(await context.service.get(1)).toMatchObject({ outdated: false });
    expect((await context.service.list({ outdated: 'true' })).results).toEqual([]);
  });

  it('is skipped by bulkEncode', async () => {
    const context = setup();
    draft(context);

    await expect(context.service.bulkEncode({})).resolves.toEqual({ queued: [], skipped: [] });
    await expect(context.service.bulkEncode({ prune: true })).resolves.toEqual({
      queued: [],
      skipped: [],
    });
    expect(context.enqueue).not.toHaveBeenCalled();
    expect(context.tables.assets[0].status).toBe('draft');
  });

  it('is outdated once it has a live variant that is missing outputs', async () => {
    const context = setup();
    draft(context, { status: 'ready', variants: [{ outputId: 'poster', signature: 'x' }] });

    expect((await context.service.get(1)).outdated).toBe(true);
  });
});

describe('get', () => {
  it('tells the frame rate a start would use, the frame count and the defaults', async () => {
    const context = setup();
    draft(context, { common: { fps: 12 } });

    const asset = await context.service.get(1);

    // Not locked: the rate is the one a start would write, not the stored one.
    expect(asset).toMatchObject({ fpsLocked: false, fps: 30, frames: 120 });
    expect(asset.defaults).toEqual({
      fps: 30,
      chunkBytes: 1048576,
      fallback: { maxWidth: 720, crf: 26 },
      presets: context.settings.sequencePresets,
      stream: { ladder: DEFAULT_SETTINGS.streamLadder, smallHeight: 480, maxFps: 30 },
    });

    context.settings.sequenceFps = 20;
    expect(await context.service.get(1)).toMatchObject({ fps: 20, frames: 80 });
  });

  it('answers the stored rate for a locked asset', async () => {
    const context = setup();
    publish(context, draft(context, { status: 'ready', common: { fps: 25 } }));
    context.settings.sequenceFps = 10;

    expect(await context.service.get(1)).toMatchObject({ fpsLocked: true, fps: 25, frames: 100 });
  });

  it('answers null without a probe', async () => {
    const context = setup();
    draft(context, { probe: null, sourceFileId: null, common: {} });

    expect(await context.service.get(1)).toMatchObject({
      fpsLocked: false,
      fps: null,
      frames: null,
    });
  });
});
