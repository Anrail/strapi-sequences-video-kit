import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { signatureOf } from '../server/src/core/signature';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import { absoluteUrl } from '../server/src/core/urls';
import services from '../server/src/services';
import assetsService from '../server/src/services/assets';
import runnerService from '../server/src/services/runner';
import { makeStrapi, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const USER = { id: 7 };

let workDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'assets-'));
});

afterEach(async () => {
  await promises.rm(workDir, { recursive: true, force: true });
});

const setup = ({ serverUrl = 'https://api.example.com/' }: { serverUrl?: string } = {}) => {
  const fake = makeStrapi({
    pluginConfig: { workDir, processorCommand: ['node', 'svk.js'] },
    serverUrl,
  });
  const settings = structuredClone(DEFAULT_SETTINGS);
  fake.services.settings = { get: vi.fn(async () => settings) };
  const runner = runnerService({ strapi: fake.strapi });
  const cancel = vi.spyOn(runner, 'cancel');
  fake.services.runner = runner;
  const service = assetsService({ strapi: fake.strapi });
  return { ...fake, settings, service, runner, cancel };
};

const create = (overrides: Record<string, unknown> = {}) => ({
  kind: 'sequence',
  title: 'About Us — v2!',
  ...overrides,
});

const folderPaths = (folders: Row[]) => {
  const pathOf = (folder: Row): string => {
    const parent = folders.find((item) => item.id === folder.parent);
    return parent ? `${pathOf(parent)}/${folder.name}` : folder.name;
  };
  return folders.map(pathOf);
};

const exists = (path: string) =>
  promises.access(path).then(
    () => true,
    () => false
  );

const PROBE = { width: 1920, height: 1080, fps: 50, duration: 7.9, frames: 395, hasAudio: false };

/** A ready sequence with two current variants, a stale one and a retired one. */
const seed = (tables: ReturnType<typeof setup>['tables']) => {
  const base: Asset = { kind: 'sequence', probe: PROBE, common: { fps: 30 } };
  const signature = (id: string) => {
    const output = desiredOutputs(base, DEFAULT_SETTINGS).find((item) => item.id === id)!;
    return signatureOf(output, base.common);
  };
  tables.files.push(
    { id: 10, url: '/uploads/master.mov', size: 6223.13 },
    { id: 11, url: '/uploads/poster.webp' },
    { id: 15, url: '/uploads/poster-small.webp' },
    { id: 12, url: '/uploads/fallback.mp4' },
    { id: 13, url: '/uploads/manifest_720.json' },
    { id: 14, url: 'https://cdn.example/1/2/manifest_old.json' }
  );
  tables.assets.push({
    id: 1,
    ...base,
    title: 'About $& {{slug}}',
    slug: 'about',
    status: 'ready',
    error: null,
    folderId: 3,
    sourceFileId: 10,
    posterFileId: 11,
    fallbackFileId: 12,
    presetIds: null,
    overrides: {},
    createdAt: '2026-11-01T00:00:00.000Z',
    variants: [
      { outputId: '720-h264', signature: signature('720-h264'), entryFileId: 13, bytes: 1000 },
      { outputId: '1280-h264', signature: 'outdated', entryFileId: 99, bytes: 200 },
      {
        outputId: 'poster',
        signature: signature('poster'),
        entryFileId: 11,
        smallEntryFileId: 15,
        bytes: 30,
      },
      {
        outputId: '1920-h264',
        signature: 'old',
        entryFileId: 14,
        bytes: 5000,
        retiredAt: '2026-11-02T00:00:00.000Z',
      },
    ],
  });
};

describe('assets service', () => {
  it('is registered as assets, next to runner', () => {
    expect(services.assets).toBe(assetsService);
    expect(services.runner).toBe(runnerService);
  });
});

describe('absoluteUrl', () => {
  it.each([
    ['https://cdn.example/a.mp4', 'https://api.example.com', 'https://cdn.example/a.mp4'],
    ['HTTP://cdn.example/a.mp4', '', 'HTTP://cdn.example/a.mp4'],
    ['/uploads/a.mp4', 'https://api.example.com', 'https://api.example.com/uploads/a.mp4'],
    ['/uploads/a.mp4', 'https://api.example.com/', 'https://api.example.com/uploads/a.mp4'],
    ['uploads/a.mp4', 'https://x.example/cms', 'https://x.example/cms/uploads/a.mp4'],
    ['/uploads/a.mp4', '', '/uploads/a.mp4'],
  ])('turns %s on %j into %s', (url, serverUrl, expected) => {
    expect(absoluteUrl(url, serverUrl)).toBe(expected);
  });
});

describe('create', () => {
  it('derives a unique slug and creates the missing parent folders only once', async () => {
    const { service, tables, media } = setup();

    const first = await service.create(create(), USER);
    const second = await service.create(create(), USER);

    expect(first.slug).toBe('about-us-v2');
    expect(second.slug).toBe('about-us-v2-2');
    expect(folderPaths(tables.folders)).toEqual([
      'Video Kit',
      'Video Kit/Sequences',
      'Video Kit/Sequences/about-us-v2',
      'Video Kit/Sequences/about-us-v2-2',
    ]);
    expect(media.folder.create).toHaveBeenCalledTimes(4);
    expect(media.folder.create).toHaveBeenNthCalledWith(
      1,
      { name: 'Video Kit', parent: null },
      { user: USER }
    );
    expect(first.folderId).toBe(tables.folders[2].id);
    expect(second.folderId).toBe(tables.folders[3].id);
    expect(tables.assets[0]).toEqual({
      id: first.id,
      kind: 'sequence',
      title: 'About Us — v2!',
      slug: 'about-us-v2',
      status: 'draft',
      folderId: tables.folders[2].id,
      presetIds: null,
      overrides: {},
      variants: [],
      common: {},
    });
    expect(tables.jobs).toEqual([]);
  });

  it('stores the given slug, presets and overrides', async () => {
    const { service } = setup();

    const asset = await service.create(
      create({ slug: 'hero', presetIds: ['720'], overrides: { posterTime: 2 } }),
      USER
    );

    expect(asset).toMatchObject({
      slug: 'hero',
      presetIds: ['720'],
      overrides: { posterTime: 2 },
    });
  });

  it('puts a stream under Video Kit/Streams, next to Sequences', async () => {
    const { service, tables } = setup();
    await service.create(create({ title: 'a' }), USER);

    await service.create(create({ kind: 'stream', title: 'b' }), USER);

    expect(folderPaths(tables.folders)).toEqual([
      'Video Kit',
      'Video Kit/Sequences',
      'Video Kit/Sequences/a',
      'Video Kit/Streams',
      'Video Kit/Streams/b',
    ]);
  });

  it('creates each shared folder once for parallel calls', async () => {
    const { service, tables } = setup();

    await Promise.all([
      service.create(create({ title: 'a' }), USER),
      service.create(create({ title: 'b' }), USER),
    ]);

    expect(folderPaths(tables.folders).sort()).toEqual([
      'Video Kit',
      'Video Kit/Sequences',
      'Video Kit/Sequences/a',
      'Video Kit/Sequences/b',
    ]);
  });

  it('gives parallel creates with the same title distinct slugs and folders', async () => {
    const { service, tables } = setup();

    const [first, second] = await Promise.all([
      service.create(create({ title: 'Same' }), USER),
      service.create(create({ title: 'Same' }), USER),
    ]);

    expect([first.slug, second.slug].sort()).toEqual(['same', 'same-2']);
    expect(folderPaths(tables.folders).sort()).toEqual([
      'Video Kit',
      'Video Kit/Sequences',
      'Video Kit/Sequences/same',
      'Video Kit/Sequences/same-2',
    ]);
  });

  it('goes on creating folders after a failed creation', async () => {
    const { service, tables, media } = setup();
    media.folder.create.mockRejectedValueOnce(new Error('database gone'));

    const [first, second] = await Promise.allSettled([
      service.create(create({ title: 'a' }), USER),
      service.create(create({ title: 'b' }), USER),
    ]);

    expect(first).toMatchObject({ status: 'rejected', reason: { message: 'database gone' } });
    expect(second.status).toBe('fulfilled');
    expect(folderPaths(tables.folders)).toEqual([
      'Video Kit',
      'Video Kit/Sequences',
      'Video Kit/Sequences/b',
    ]);
  });

  it('ignores a folder of the same name elsewhere', async () => {
    const { service, tables } = setup();
    tables.folders.push({ id: 1, name: 'Other', parent: null });
    tables.folders.push({ id: 2, name: 'Video Kit', parent: 1 });

    await service.create(create({ title: 'a' }), USER);

    expect(folderPaths(tables.folders)).toContain('Video Kit/Sequences/a');
  });

  it.each(['sequence', 'stream'])('rejects a %s with a used slug with 409', async (kind) => {
    const { service, tables, media } = setup();
    await service.create(create({ slug: 'hero' }), USER);
    media.folder.create.mockClear();

    await expect(service.create(create({ kind, slug: 'hero' }), USER)).rejects.toMatchObject({
      status: 409,
    });
    expect(tables.assets).toHaveLength(1);
    expect(media.folder.create).not.toHaveBeenCalled();
  });

  it.each([
    ['an invalid slug', { slug: 'Not a slug' }],
    ['an empty slug', { slug: '' }],
    ['a slug of 65 characters', { slug: 'x'.repeat(65) }],
    ['a numeric slug', { slug: 5 }],
    ['no kind', { kind: undefined }],
    ['an unknown kind', { kind: 'gif' }],
    ['no title', { title: undefined }],
    ['an empty title', { title: '' }],
    ['a title of 201 characters', { title: 'x'.repeat(201) }],
    ['presetIds that are no array', { presetIds: '720' }],
    ['presetIds with a number', { presetIds: [720] }],
    ['overrides that are an array', { overrides: [] }],
    ['overrides that are null', { overrides: null }],
    ['a sourceFileId that is no id', { sourceFileId: { $in: [1] } }],
  ])('rejects %s with 400', async (_case, overrides) => {
    const { service, tables, media } = setup();

    await expect(service.create(create(overrides), USER)).rejects.toMatchObject({ status: 400 });
    expect(tables.assets).toEqual([]);
    expect(media.folder.create).not.toHaveBeenCalled();
  });

  it('accepts a title of 200 characters', async () => {
    const { service } = setup();

    await expect(service.create(create({ title: 'x'.repeat(200) }), USER)).resolves.toMatchObject({
      slug: 'x'.repeat(60),
    });
  });
});

describe('generateSlug', () => {
  it('derives a free slug from the title', async () => {
    const { service } = setup();

    expect(await service.generateSlug({ title: 'About Us — v2!' })).toEqual({
      slug: 'about-us-v2',
    });
    await service.create(create(), USER);
    await service.create(create(), USER);
    expect(await service.generateSlug({ title: 'About Us — v2!' })).toEqual({
      slug: 'about-us-v2-3',
    });
  });

  it('creates nothing', async () => {
    const { service, tables, media } = setup();

    await service.generateSlug({ title: 'About' });

    expect(tables.assets).toEqual([]);
    expect(media.folder.create).not.toHaveBeenCalled();
  });

  it.each([undefined, null, '', 5, ['a'], { $ne: '' }])(
    'rejects the title %j with 400',
    async (title) => {
      const { service } = setup();

      await expect(service.generateSlug({ title })).rejects.toMatchObject({ status: 400 });
    }
  );
});

describe('checkSlug', () => {
  it('answers that a free slug is available, without a suggestion', async () => {
    const { service } = setup();

    expect(await service.checkSlug({ slug: 'hero' })).toEqual({
      isAvailable: true,
      suggestion: null,
    });
  });

  it('suggests the first free numbered slug for a taken one', async () => {
    const { service } = setup();
    await service.create(create({ slug: 'hero' }), USER);

    expect(await service.checkSlug({ slug: 'hero' })).toEqual({
      isAvailable: false,
      suggestion: 'hero-2',
    });
    await service.create(create({ slug: 'hero-2' }), USER);
    expect(await service.checkSlug({ slug: 'hero' })).toEqual({
      isAvailable: false,
      suggestion: 'hero-3',
    });
  });

  it('suggests a slug that is itself valid for a taken slug of 64 characters', async () => {
    const { service } = setup();
    const slug = 'x'.repeat(64);
    await service.create(create({ slug }), USER);

    const { isAvailable, suggestion } = await service.checkSlug({ slug });

    expect(isAvailable).toBe(false);
    expect(suggestion).toBe(`${'x'.repeat(62)}-2`);
  });

  it.each([undefined, null, '', 5, 'Not a slug', '-a', 'x'.repeat(65), { $ne: '' }])(
    'rejects the slug %j with 400 and the slug rule',
    async (slug) => {
      const { service } = setup();

      await expect(service.checkSlug({ slug })).rejects.toMatchObject({
        status: 400,
        message:
          'slug must be lowercase letters, digits and dashes, start with a letter or digit ' +
          'and have at most 64 characters',
      });
    }
  );
});

const INVALID_JOB_INPUT: [string, string, Record<string, unknown>][] = [
  ['overrides.crf', 'crf that is no object', { overrides: { crf: 20 } }],
  ['overrides.crf', 'crf that is an array', { overrides: { crf: [20] } }],
  ['overrides.crf.720-h264', 'a crf of 52', { overrides: { crf: { '720-h264': 52 } } }],
  ['overrides.crf.720-h264', 'a negative crf', { overrides: { crf: { '720-h264': -1 } } }],
  ['overrides.crf.fallback', 'a fractional crf', { overrides: { crf: { fallback: 20.5 } } }],
  ['overrides.crf.fallback', 'a crf as text', { overrides: { crf: { fallback: '20' } } }],
  ['overrides.crf.fallback', 'a crf of null', { overrides: { crf: { fallback: null } } }],
  ['overrides.posterTime', 'a negative posterTime', { overrides: { posterTime: -1 } }],
  ['overrides.posterTime', 'a posterTime as text', { overrides: { posterTime: '1' } }],
  ['overrides.posterTime', 'a posterTime of null', { overrides: { posterTime: null } }],
  ['overrides.posterTime', 'an endless posterTime', { overrides: { posterTime: Infinity } }],
  ['overrides.audio', 'audio as text', { overrides: { audio: 'yes' } }],
  ['overrides.mode', 'a numeric mode', { overrides: { mode: 1 } }],
  ['presetIds', 'an unknown preset id', { presetIds: ['720', '999'] }],
];

/** Every override at the edge of its range, and a preset that is switched off. */
const VALID_JOB_INPUT = {
  presetIds: ['720', '2560'],
  overrides: {
    crf: { '720-h264': 0, fallback: 51 },
    posterTime: 0,
  },
};

describe('the input of a job', () => {
  it.each(INVALID_JOB_INPUT)('create names %s for %s', async (field, _case, input) => {
    const { service, tables, media } = setup();

    await expect(service.create(create(input), USER)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining(field),
    });
    expect(tables.assets).toEqual([]);
    expect(media.folder.create).not.toHaveBeenCalled();
  });

  it.each(INVALID_JOB_INPUT)('update names %s for %s', async (field, _case, input) => {
    const { service, tables } = setup();
    seed(tables);
    const before = { ...tables.assets[0] };

    await expect(service.update(1, { title: 'New', ...input })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining(field),
    });
    expect(tables.assets[0]).toEqual(before);
  });

  it('accepts valid presets and overrides', async () => {
    const { service } = setup();

    const asset = await service.create(create(VALID_JOB_INPUT), USER);

    expect(asset).toMatchObject(VALID_JOB_INPUT);
    await expect(service.update(asset.id, VALID_JOB_INPUT)).resolves.toMatchObject(VALID_JOB_INPUT);
  });

  it('follows the presets of the current settings', async () => {
    const { service, settings } = setup();
    settings.sequencePresets[0].id = 'small';

    await expect(service.create(create({ presetIds: ['small'] }), USER)).resolves.toMatchObject({
      presetIds: ['small'],
    });
    await expect(service.create(create({ presetIds: ['720'] }), USER)).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('list', () => {
  it('computes the sizes, the bytes, outdated and the active job', async () => {
    const { service, tables } = setup();
    seed(tables);
    tables.jobs.push(
      { id: 1, assetId: 1, status: 'encoding', progress: { percent: 10 } },
      { id: 2, assetId: 1, status: 'queued', progress: null, lease: 'secret' },
      { id: 3, assetId: 1, status: 'done' },
      { id: 4, assetId: 2, status: 'queued' }
    );

    const result = await service.list({});

    expect(result.pagination).toEqual({ page: 1, pageSize: 24, total: 1 });
    expect(result.results).toEqual([
      {
        id: 1,
        kind: 'sequence',
        title: 'About $& {{slug}}',
        slug: 'about',
        status: 'ready',
        error: null,
        posterUrl: '/uploads/poster.webp',
        posterUrlSmall: '/uploads/poster-small.webp',
        hasMaster: true,
        width: 1920,
        height: 1080,
        fps: 30,
        duration: 7.9,
        frames: 237,
        bytes: 1230,
        variantIds: ['720-h264', '1280-h264', 'poster'],
        outdated: true,
        staleCount: 1,
        missingCount: 3,
        obsoleteCount: 0,
        job: { id: 2, status: 'queued', progress: null },
        stream: null,
      },
    ]);
  });

  it('falls back to posterUrl for posterUrlSmall in the list and the asset', async () => {
    const { service, tables } = setup();
    tables.files.push({ id: 11, url: '/uploads/poster.webp' });
    tables.assets.push({
      id: 3,
      kind: 'stream',
      title: 'c',
      slug: 'c',
      status: 'ready',
      posterFileId: 11,
      variants: [{ outputId: 'poster', signature: 'x', entryFileId: 11 }],
    });
    tables.assets.push({ id: 4, kind: 'stream', title: 'd', slug: 'd', status: 'draft' });

    const { results } = await service.list({});
    const byId = (id: number) => results.find((row) => row.id === id);

    expect(byId(3)).toMatchObject({
      posterUrl: '/uploads/poster.webp',
      posterUrlSmall: '/uploads/poster.webp',
    });
    expect(byId(4)).toMatchObject({ posterUrl: null, posterUrlSmall: null });
    expect(await service.get(3)).toMatchObject({ posterUrlSmall: '/uploads/poster.webp' });
    expect(await service.get(4)).toMatchObject({ posterUrlSmall: null });
  });

  it('reports a draft without a master and a finished asset without a job', async () => {
    const { service, tables } = setup();
    const common = { fps: 30 };
    const variants = desiredOutputs({ kind: 'stream', common }, DEFAULT_SETTINGS).map((output) => ({
      outputId: output.id,
      signature: signatureOf(output, common),
      bytes: 1,
    }));
    tables.assets.push(
      { id: 1, kind: 'stream', title: 'a', slug: 'a', status: 'ready', common, variants },
      { id: 2, kind: 'sequence', title: 'b', slug: 'b', status: 'draft', common: {} }
    );
    tables.jobs.push({ id: 1, assetId: 1, status: 'failed' });

    const [draft, ready] = (await service.list({})).results;

    expect(draft).toMatchObject({
      id: 2,
      posterUrl: null,
      width: null,
      height: null,
      fps: null,
      duration: null,
      frames: null,
      bytes: 0,
      variantIds: [],
      job: null,
    });
    expect(ready).toMatchObject({ id: 1, outdated: false, bytes: 2, job: null });
  });

  it('gives a stream the rungs, the sound and the frame rate of its live hls variant', async () => {
    const { service, tables } = setup();
    const hls = (
      rev: number,
      fps: number,
      rungs: number[],
      audio: boolean,
      retiredAt?: string
    ) => ({
      outputId: 'hls',
      rev,
      signature: 'x',
      output: {
        id: 'hls',
        type: 'hls',
        ladder: [],
        small: 480,
        audio,
        maxFps: 30,
        segmentSeconds: 2,
      },
      meta: { fps, rungs },
      retiredAt: retiredAt ?? null,
    });
    tables.assets.push(
      {
        id: 1,
        kind: 'stream',
        title: 'a',
        slug: 'a',
        status: 'ready',
        // Re-timed by a max fps change after the encode: the live variant still plays 30.
        common: { fps: 25 },
        overrides: { maxFps: 25, audio: false },
        variants: [hls(1, 24, [480], false, '2026-01-01'), hls(2, 30, [480, 720], true)],
      },
      { id: 2, kind: 'stream', title: 'b', slug: 'b', status: 'draft', common: {} },
      { id: 3, kind: 'sequence', title: 'c', slug: 'c', status: 'draft', common: { fps: 30 } }
    );

    const rows = (await service.list({})).results;
    const byId = (id: number) => rows.find((row) => row.id === id);

    expect(byId(1)).toMatchObject({ fps: 30, stream: { rungs: [480, 720], audio: true } });
    expect(byId(2)).toMatchObject({ fps: null, stream: { rungs: [], audio: false } });
    expect(byId(3)).toMatchObject({ fps: 30, stream: null });
  });

  it('reports outdated only for an asset with a master and a live variant', async () => {
    const { service, tables } = setup();
    const row = (id: number, sourceFileId: number | null, variants: Row[] = []) => ({
      id,
      kind: 'sequence',
      title: `t${id}`,
      slug: `s${id}`,
      status: 'draft',
      sourceFileId,
      probe: sourceFileId ? PROBE : null,
      common: sourceFileId ? { fps: 30 } : {},
      variants,
    });
    tables.assets.push(
      row(1, null),
      row(2, 10, [{ outputId: 'poster', signature: 'x' }]),
      // Ready to encode, not outdated (D22).
      row(3, 10)
    );

    const { results } = await service.list({});

    expect(results.map(({ id, outdated }) => [id, outdated])).toEqual([
      [3, false],
      [2, true],
      [1, false],
    ]);
    const draft = await service.get(1);
    expect(draft.outdated).toBe(false);
    // What would be encoded is still listed.
    expect(draft.diff.missing).not.toEqual([]);
    await expect(service.get(2)).resolves.toMatchObject({ outdated: true });
  });

  it('filters by kind and status and pages, newest first', async () => {
    const { service, tables } = setup();
    const row = (id: number, kind: string, status: string, createdAt: string) => ({
      id,
      kind,
      status,
      title: `t${id}`,
      slug: `s${id}`,
      createdAt,
    });
    tables.assets.push(
      row(1, 'sequence', 'draft', '2026-11-03'),
      row(2, 'sequence', 'ready', '2026-11-01'),
      row(3, 'stream', 'ready', '2026-11-02'),
      row(4, 'sequence', 'ready', '2026-11-04')
    );
    const idsOf = (result: { results: { id: number }[] }) => result.results.map(({ id }) => id);

    expect(idsOf(await service.list({}))).toEqual([4, 1, 3, 2]);
    expect(idsOf(await service.list({ kind: 'sequence', status: 'ready' }))).toEqual([4, 2]);

    // Query strings arrive as text.
    const second = await service.list({ page: '2', pageSize: '3' });
    expect(idsOf(second)).toEqual([2]);
    expect(second.pagination).toEqual({ page: 2, pageSize: 3, total: 4 });
  });

  it.each([
    { kind: 'gif' },
    { kind: { $in: ['stream'] } },
    { status: 'gone' },
    { page: 0 },
    { page: 'x' },
    { pageSize: -1 },
  ])('rejects %j with 400', async (query) => {
    const { service } = setup();

    await expect(service.list(query)).rejects.toMatchObject({ status: 400 });
  });
});

describe('get', () => {
  it('returns the asset with its variants, diff, urls, jobs and copy values', async () => {
    const { service, tables } = setup();
    seed(tables);
    for (let id = 1; id <= 12; id += 1) {
      tables.jobs.push({ id, assetId: 1, status: 'done', logTail: `log ${id}`, lease: 'secret' });
    }
    tables.jobs.push({ id: 13, assetId: 2, status: 'done' });

    const asset = await service.get(1);

    expect(asset).toMatchObject({
      id: 1,
      slug: 'about',
      folderId: 3,
      outdated: true,
      noMaster: false,
      posterUrl: '/uploads/poster.webp',
      posterUrlSmall: '/uploads/poster-small.webp',
      fallbackUrl: '/uploads/fallback.mp4',
      sourceUrl: '/uploads/master.mov',
      // files.size is in kB: shown, never used as an exact byte count.
      sourceSize: 6223130,
      diff: {
        missing: ['1920-h264', '1920-h265', 'fallback'],
        stale: [{ id: '1280-h264', changed: ['unknown'] }],
        obsolete: [],
      },
    });
    expect(asset.variants.map(({ outputId, entryUrl }) => [outputId, entryUrl])).toEqual([
      ['720-h264', '/uploads/manifest_720.json'],
      ['1280-h264', null],
      ['poster', '/uploads/poster.webp'],
      ['1920-h264', 'https://cdn.example/1/2/manifest_old.json'],
    ]);
    expect(asset.jobs.map(({ id }) => id)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    expect(asset.jobs[0]).toMatchObject({ logTail: 'log 12' });
    // A lease is the credential of a worker.
    expect(asset.jobs[0]).not.toHaveProperty('lease');
    expect(asset.copy).toEqual({
      slug: 'about',
      apiUrl: 'https://api.example.com/api/sequences-video-kit/sequences/about',
      entries: [{ id: '720-h264', url: 'https://api.example.com/uploads/manifest_720.json' }],
      snippet: '<CommonVideoScroller slug="about" section=".your-section" />',
    });
  });

  it('renders every placeholder of the snippet, once', async () => {
    const { service, tables, settings } = setup({ serverUrl: '' });
    seed(tables);
    settings.snippets.sequence = '{{slug}} {{apiUrl}} {{title}} {{slug}} {{other}}';

    const { copy } = await service.get(1);

    expect(copy.apiUrl).toBe('/api/sequences-video-kit/sequences/about');
    expect(copy.snippet).toBe(
      'about /api/sequences-video-kit/sequences/about About $& {{slug}} about {{other}}'
    );
  });

  it('gives an hls variant the URL of its small master, next to the full one', async () => {
    const { service, tables } = setup();
    tables.files.push(
      { id: 21, name: 'master_1.m3u8', url: '/uploads/master_1.m3u8', size: 1 },
      { id: 22, name: 'master-small_1.m3u8', url: '/uploads/master-small_1.m3u8', size: 1 }
    );
    tables.assets.push({
      id: 1,
      kind: 'stream',
      title: 'Reel',
      slug: 'reel',
      status: 'ready',
      variants: [
        { outputId: 'hls', signature: 's', rev: 1, entryFileId: 21, smallEntryFileId: 22 },
        { outputId: 'hls', signature: 's', rev: 2, entryFileId: 21, smallEntryFileId: 99 },
        { outputId: 'poster', signature: 'p', rev: 1, entryFileId: 21 },
      ],
    });

    const { variants } = await service.get(1);

    expect(variants[0]).toMatchObject({
      entryUrl: '/uploads/master_1.m3u8',
      smallEntryUrl: '/uploads/master-small_1.m3u8',
    });
    // The row of the file is gone.
    expect(variants[1]).toMatchObject({ smallEntryUrl: null });
    expect(variants[2]).not.toHaveProperty('smallEntryUrl');
  });

  it('points a stream at the streams route', async () => {
    const { service } = setup();
    const created = await service.create(create({ kind: 'stream', title: 'Reel' }), USER);

    const asset = await service.get(created.id);

    expect(asset.copy).toEqual({
      slug: 'reel',
      apiUrl: 'https://api.example.com/api/sequences-video-kit/streams/reel',
      entries: [],
      snippet: `<StreamVideo :source="await useStreamVideo('reel')" />`,
    });
    expect(asset).toMatchObject({
      noMaster: true,
      sourceUrl: null,
      posterUrl: null,
      fallbackUrl: null,
      jobs: [],
    });
  });

  it('reports noMaster when the file row of the master is gone', async () => {
    const { service, tables } = setup();
    seed(tables);
    tables.files.splice(0, 1);

    await expect(service.get(1)).resolves.toMatchObject({ noMaster: true, sourceUrl: null });
  });

  it.each([[9], [undefined], [{ $in: [1] }]])('rejects the id %j with 404', async (id) => {
    const { service, tables } = setup();
    seed(tables);

    await expect(service.get(id as number)).rejects.toMatchObject({ status: 404 });
  });
});

describe('get: runCommand', () => {
  const jobsOf = async (rows: Record<string, unknown>[], origin?: string, serverUrl?: string) => {
    const { service, tables } = setup(serverUrl === undefined ? {} : { serverUrl });
    seed(tables);
    tables.jobs.push(...rows.map((row, i) => ({ id: i + 1, assetId: 1, ...row })));
    const asset = await service.get(1, origin);
    return new Map(asset.jobs.map((job: any) => [job.id, job]));
  };

  it('gives a queued and an active local-cli job the command, exactly', async () => {
    const jobs = await jobsOf([
      { status: 'queued', mode: 'local-cli' },
      { status: 'encoding', mode: 'local-cli' },
    ]);

    expect(jobs.get(1)!.runCommand).toBe('svk run --server https://api.example.com --job 1 --json');
    expect(jobs.get(2)!.runCommand).toBe('svk run --server https://api.example.com --job 2 --json');
  });

  it('gives no command to a server job or to a finished one', async () => {
    const jobs = await jobsOf([
      { status: 'queued', mode: 'server' },
      { status: 'done', mode: 'local-cli' },
    ]);

    expect(jobs.get(1)).not.toHaveProperty('runCommand');
    expect(jobs.get(2)).not.toHaveProperty('runCommand');
  });

  it('uses the origin when server.url is empty, without a trailing slash', async () => {
    const jobs = await jobsOf(
      [{ status: 'queued', mode: 'local-cli' }],
      'http://localhost:1337/',
      ''
    );

    expect(jobs.get(1)!.runCommand).toBe('svk run --server http://localhost:1337 --job 1 --json');
  });
});

describe('update', () => {
  it('changes the title, the presets and the overrides', async () => {
    const { service, tables } = setup();
    seed(tables);

    const asset = await service.update(1, {
      title: 'New',
      presetIds: ['720'],
      overrides: { posterTime: 1 },
      slug: 'about',
      kind: 'sequence',
    });

    expect(asset).toMatchObject({ title: 'New', presetIds: ['720'], slug: 'about' });
    expect(tables.assets[0]).toMatchObject({
      title: 'New',
      presetIds: ['720'],
      overrides: { posterTime: 1 },
    });
  });

  it('asks for a frontend purge when the title changes, not for other fields', async () => {
    const { service, tables, strapi } = setup();
    seed(tables);

    await service.update(1, { presetIds: ['720'] });
    expect(strapi.eventHub.emit).not.toHaveBeenCalled();

    await service.update(1, { title: 'New' });
    expect(strapi.eventHub.emit).toHaveBeenCalledWith('cloudflare-purge.content-changed', {
      source: 'sequences-video-kit',
      reason: 'sequence.update',
      slug: tables.assets[0].slug,
    });
  });

  it('keeps what is not sent', async () => {
    const { service, tables } = setup();
    seed(tables);

    await service.update(1, { title: 'New' });

    expect(tables.assets[0]).toMatchObject({ title: 'New', presetIds: null, overrides: {} });
  });

  it.each([
    ['a slug change', { slug: 'other' }],
    ['a kind change', { kind: 'stream' }],
    ['an empty title', { title: '' }],
    ['presetIds that are no array', { presetIds: {} }],
    ['overrides that are a string', { overrides: 'x' }],
  ])('refuses %s with 400', async (_case, input) => {
    const { service, tables } = setup();
    seed(tables);
    const before = { ...tables.assets[0] };

    await expect(service.update(1, { title: 'New', ...input })).rejects.toMatchObject({
      status: 400,
    });
    expect(tables.assets[0]).toEqual(before);
  });

  it('rejects an unknown asset with 404', async () => {
    const { service } = setup();

    await expect(service.update(9, { title: 'x' })).rejects.toMatchObject({ status: 404 });
  });
});

describe('remove', () => {
  const entry = (...parts: string[]) => join(workDir, ...parts);

  const prepare = async () => {
    const context = setup();
    const asset = await context.service.create(create({ title: 'a' }), USER);
    const other = await context.service.create(create({ title: 'b' }), USER);
    context.tables.jobs.push(
      { id: 1, assetId: asset.id, status: 'done' },
      { id: 2, assetId: other.id, status: 'queued' }
    );
    context.tables.sessions.push(
      { id: 1, assetId: asset.id, status: 'failed' },
      { id: 2, assetId: other.id, status: 'open' }
    );
    for (const path of ['uploads/1', 'uploads/2', 'jobs/1', 'jobs/2']) {
      await promises.mkdir(entry(path), { recursive: true });
    }
    return { ...context, asset, other };
  };

  it('deletes the folder, the rows and the files in the work dir', async () => {
    const { service, tables, media, cancel, asset, other } = await prepare();
    const during: boolean[] = [];
    media.folder.deleteByIds.mockImplementationOnce(async () => {
      during.push(service.isDeleting(asset.id), service.isDeleting(other.id));
    });
    expect(service.isDeleting(asset.id)).toBe(false);

    await service.remove(asset.id);

    expect(media.folder.deleteByIds).toHaveBeenCalledWith([asset.folderId]);
    expect(during).toEqual([true, false]);
    expect(service.isDeleting(asset.id)).toBe(false);
    expect(tables.assets.map(({ id }) => id)).toEqual([other.id]);
    expect(tables.jobs.map(({ id }) => id)).toEqual([2]);
    expect(tables.sessions.map(({ id }) => id)).toEqual([2]);
    expect(await exists(entry('uploads', '1'))).toBe(false);
    expect(await exists(entry('jobs', '1'))).toBe(false);
    expect(await exists(entry('uploads', '2'))).toBe(true);
    expect(await exists(entry('jobs', '2'))).toBe(true);
    expect(cancel).not.toHaveBeenCalled();
  });

  it.each(['queued', 'claimed', 'encoding', 'uploading', 'publishing'])(
    'cancels a job that is %s before it deletes anything',
    async (status) => {
      const { service, tables, media, cancel, asset } = await prepare();
      tables.jobs.push({ id: 3, assetId: asset.id, status });

      await service.remove(asset.id);

      expect(cancel).toHaveBeenCalledTimes(1);
      expect(cancel).toHaveBeenCalledWith(3);
      expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(
        media.folder.deleteByIds.mock.invocationCallOrder[0]
      );
    }
  );

  it('asks for a frontend purge after the delete', async () => {
    const { service, strapi, asset } = await prepare();

    await service.remove(asset.id);

    expect(strapi.eventHub.emit).toHaveBeenCalledWith('cloudflare-purge.content-changed', {
      source: 'sequences-video-kit',
      reason: 'sequence.delete',
      slug: asset.slug,
    });
  });

  it('deletes even when the purge request fails', async () => {
    const { service, strapi, tables, asset } = await prepare();
    strapi.eventHub.emit.mockRejectedValueOnce(new Error('listener broke'));

    await expect(service.remove(asset.id)).resolves.toBeUndefined();
    expect(tables.assets.some(({ id }) => id === asset.id)).toBe(false);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('listener broke'));
  });

  it('clears the mark and keeps the rows when the folder cannot be deleted', async () => {
    const { service, tables, media, asset } = await prepare();
    media.folder.deleteByIds.mockRejectedValueOnce(new Error('provider down'));

    await expect(service.remove(asset.id)).rejects.toThrow('provider down');

    expect(service.isDeleting(asset.id)).toBe(false);
    expect(tables.assets).toHaveLength(2);
    expect(tables.jobs).toHaveLength(2);
  });

  it('rejects an unknown asset with 404', async () => {
    const { service, media } = setup();

    await expect(service.remove(9)).rejects.toMatchObject({ status: 404 });
    expect(media.folder.deleteByIds).not.toHaveBeenCalled();
  });
});

describe('runner', () => {
  it('queues a job with the spec of the asset', async () => {
    const { tables, runner } = setup();
    seed(tables);
    const outputs = desiredOutputs(tables.assets[0] as unknown as Asset, DEFAULT_SETTINGS);

    const job = await runner.enqueue({
      assetId: 1,
      outputs,
      priority: 1,
      sourceUrl: 'https://cdn.example/master.mov',
      sourceBytes: 100,
      sourceName: 'master.mov',
    });

    expect(tables.jobs).toEqual([job]);
    expect(job).toEqual({
      id: 1,
      assetId: 1,
      kind: 'sequence',
      status: 'queued',
      mode: 'server',
      priority: 1,
      attempts: 0,
      spec: {
        protocol: 1,
        jobId: '1',
        kind: 'sequence',
        source: { url: 'https://cdn.example/master.mov', bytes: 100, name: 'master.mov' },
        common: { fps: 30 },
        outputs,
        limits: { threads: 0, nice: 19 },
      },
    });
  });

  it('marks a job to be cancelled', async () => {
    const { tables, runner } = setup();
    tables.jobs.push({ id: 4, assetId: 1, status: 'encoding' });

    await runner.cancel(4);

    expect(tables.jobs[0]).toEqual({
      id: 4,
      assetId: 1,
      status: 'encoding',
      cancelRequested: true,
    });
  });
});
