import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { signatureOf } from '../server/src/core/signature';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import assetsService from '../server/src/services/assets';
import { makeStrapi } from './helpers/strapi';

const PROBE = { width: 1920, height: 1080, fps: 30, duration: 4, frames: 120, hasAudio: false };

/** An asset with one live variant per desired output, as the publisher records them. */
const encoded = (id: number, presetIds: string[] | null) => {
  const base: Asset = { kind: 'sequence', probe: PROBE, common: { fps: 30 }, presetIds };
  return {
    id,
    ...base,
    title: `t${id}`,
    slug: `s${id}`,
    status: 'ready',
    sourceFileId: 10,
    createdAt: `2026-11-0${id}T00:00:00.000Z`,
    variants: desiredOutputs(base, DEFAULT_SETTINGS).map((output) => ({
      outputId: output.id,
      rev: 1,
      signature: signatureOf(output, base.common),
      output: structuredClone(output),
      bytes: 1,
    })),
  };
};

/** Three assets: 720 only, 720 and 1280, and every enabled preset. */
const setup = () => {
  const fake = makeStrapi();
  const settings = structuredClone(DEFAULT_SETTINGS);
  fake.services.settings = { get: vi.fn(async () => settings) };
  const enqueue = vi.fn();
  fake.services.runner = { enqueue };
  fake.tables.assets.push(encoded(1, ['720']), encoded(2, ['720', '1280']), encoded(3, null));
  const service = assetsService({ strapi: fake.strapi });

  /** `[id, outdated, staleCount, missingCount, obsoleteCount]` per row, by id. */
  const summary = async () =>
    (await service.list({})).results
      .map((row) => [row.id, row.outdated, row.staleCount, row.missingCount, row.obsoleteCount])
      .sort(([a], [b]) => Number(a) - Number(b));

  const expectNoJob = () => {
    expect(enqueue).not.toHaveBeenCalled();
    expect(fake.tables.jobs).toEqual([]);
  };

  return { ...fake, settings, service, summary, expectNoJob };
};

const presetOf = (settings: typeof DEFAULT_SETTINGS, id: string) =>
  settings.sequencePresets.find((preset) => preset.id === id)!;

const idsOf = (result: { results: { id: number }[] }) => result.results.map(({ id }) => id);

describe('outdated detection', () => {
  it('finds nothing to do while the settings are unchanged', async () => {
    const { service, summary, expectNoJob } = setup();

    expect(await summary()).toEqual([
      [1, false, 0, 0, 0],
      [2, false, 0, 0, 0],
      [3, false, 0, 0, 0],
    ]);
    await expect(service.list({ outdated: 'true' })).resolves.toMatchObject({
      results: [],
      pagination: { total: 0 },
    });
    expectNoJob();
  });

  it('marks exactly the assets that have the output whose crf changed', async () => {
    const { service, settings, summary, expectNoJob } = setup();
    presetOf(settings, '1280').h264.crf = 20;

    expect(await summary()).toEqual([
      [1, false, 0, 0, 0],
      [2, true, 1, 0, 0],
      [3, true, 1, 0, 0],
    ]);
    await expect(service.get(1)).resolves.toMatchObject({
      outdated: false,
      diff: { missing: [], stale: [], obsolete: [] },
    });
    for (const id of [2, 3]) {
      const asset = await service.get(id);
      expect(asset.outdated).toBe(true);
      expect(asset.diff).toEqual({
        missing: [],
        stale: [{ id: '1280-h264', changed: ['crf'] }],
        obsolete: [],
      });
    }
    expectNoJob();
  });

  it('cannot name the change of a variant without a recorded output', async () => {
    const { service, settings, tables, expectNoJob } = setup();
    for (const variant of tables.assets[1].variants) delete variant.output;
    presetOf(settings, '1280').h264.crf = 20;

    await expect(service.get(2)).resolves.toMatchObject({
      diff: { stale: [{ id: '1280-h264', changed: ['unknown'] }] },
    });
    expectNoJob();
  });

  it('marks the variants of a disabled preset obsolete without making the asset outdated', async () => {
    const { service, settings, summary, expectNoJob } = setup();
    presetOf(settings, '1280').enabled = false;

    expect(await summary()).toEqual([
      [1, false, 0, 0, 0],
      // Asset 2 names the preset itself: it keeps it, enabled in the defaults or not (D22).
      [2, false, 0, 0, 0],
      [3, false, 0, 0, 1],
    ]);
    await expect(service.get(3)).resolves.toMatchObject({
      outdated: false,
      diff: { missing: [], stale: [], obsolete: ['1280-h264'] },
    });
    expect(idsOf(await service.list({ outdated: 'true' }))).toEqual([]);
    expectNoJob();
  });

  it('reports a new preset as missing for the assets whose presetIds include it', async () => {
    const { service, settings, tables, summary, expectNoJob } = setup();
    tables.assets[1].presetIds = ['720', '1280', '1600'];
    settings.sequencePresets.push({ ...presetOf(settings, '1280'), id: '1600', maxWidth: 1600 });

    expect(await summary()).toEqual([
      [1, false, 0, 0, 0],
      [2, true, 0, 1, 0],
      // Without presetIds every enabled preset is wanted.
      [3, true, 0, 1, 0],
    ]);
    await expect(service.get(2)).resolves.toMatchObject({
      outdated: true,
      diff: { missing: ['1600-h264'], stale: [], obsolete: [] },
    });
    expectNoJob();
  });
});

describe('list with outdated', () => {
  it('returns only the outdated assets and pages the filtered list', async () => {
    const { service, settings, tables, expectNoJob } = setup();
    tables.assets.push(
      encoded(4, ['720']),
      encoded(5, ['1280']),
      // Differs as well, but without a master there is nothing to encode again.
      { ...encoded(6, ['1280']), sourceFileId: null as unknown as number, status: 'draft' }
    );
    presetOf(settings, '1280').h264.crf = 20;

    const all = await service.list({ outdated: 'true' });
    expect(idsOf(all)).toEqual([5, 3, 2]);
    expect(all.pagination).toEqual({ page: 1, pageSize: 24, total: 3 });
    expect(all.results.every((row) => row.outdated)).toBe(true);

    const first = await service.list({ outdated: 'true', pageSize: '2' });
    expect(idsOf(first)).toEqual([5, 3]);
    expect(first.pagination).toEqual({ page: 1, pageSize: 2, total: 3 });

    const second = await service.list({ outdated: 'true', page: '2', pageSize: '2' });
    expect(idsOf(second)).toEqual([2]);
    expect(second.pagination).toEqual({ page: 2, pageSize: 2, total: 3 });

    expectNoJob();
  });

  it('combines with the other filters', async () => {
    const { service, settings, tables } = setup();
    tables.assets[1].status = 'failed';
    presetOf(settings, '1280').h264.crf = 20;

    expect(idsOf(await service.list({ outdated: 'true', status: 'ready' }))).toEqual([3]);
    expect(idsOf(await service.list({ outdated: 'true', kind: 'stream' }))).toEqual([]);
  });

  it('does not filter for false', async () => {
    const { service, settings } = setup();
    presetOf(settings, '1280').h264.crf = 20;

    const result = await service.list({ outdated: 'false' });

    expect(idsOf(result)).toEqual([3, 2, 1]);
    expect(result.pagination.total).toBe(3);
  });

  it.each(['yes', '', ['true'], { $eq: 'true' }])('rejects outdated=%j with 400', async (value) => {
    const { service } = setup();

    await expect(service.list({ outdated: value })).rejects.toMatchObject({ status: 400 });
  });
});
