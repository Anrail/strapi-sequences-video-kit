import { describe, expect, it, vi } from 'vitest';

import { ASSET_UID } from '../server/src/constants';
import { slugify } from '../server/src/core/slug';
import { PluginError, badRequest } from '../server/src/errors';
import services from '../server/src/services';
import conversionService from '../server/src/services/conversion';

const FILE_UID = 'plugin::upload.file';
const PAGE = 'api::page.page';
const HERO = 'sections.hero';
const USER = { id: 7 };

const STREAM = { type: 'string', customField: 'plugin::sequences-video-kit.stream' };
const SEQUENCE = { type: 'string', customField: 'plugin::sequences-video-kit.sequence' };

type Row = Record<string, any>;

const contentTypes = {
  [PAGE]: {
    kind: 'collectionType',
    info: { displayName: 'Page' },
    attributes: {
      title: { type: 'string' },
      video: { type: 'media', multiple: false, allowedTypes: ['videos', 'images'] },
      anyFile: { type: 'media' },
      photo: { type: 'media', allowedTypes: ['images'] },
      reel: { type: 'media', multiple: true, allowedTypes: ['videos'] },
      stream: STREAM,
      otherStream: STREAM,
      scroll: SEQUENCE,
      colour: { type: 'string', customField: 'plugin::color-picker.color' },
    },
  },
  'api::home.home': {
    kind: 'singleType',
    info: { displayName: 'Home' },
    attributes: { scroll: SEQUENCE },
  },
  'api::tag.tag': {
    kind: 'collectionType',
    info: { displayName: 'Tag' },
    attributes: { name: { type: 'string' }, photo: { type: 'media', allowedTypes: ['images'] } },
  },
  'plugin::users-permissions.user': {
    kind: 'collectionType',
    info: { displayName: 'User' },
    attributes: { avatar: { type: 'media' } },
  },
};

const components = {
  [HERO]: {
    info: { displayName: 'Hero' },
    attributes: { video: { type: 'media', allowedTypes: ['videos'] }, stream: STREAM },
  },
  'sections.text': { info: { displayName: 'Text' }, attributes: { body: { type: 'text' } } },
};

const file = (id: number, name = `clip-${id}.mp4`, mime = 'video/mp4') => ({ id, name, mime });

const matches = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([key, value]) =>
    value?.$gt !== undefined ? row[key] > value.$gt : row[key] === value
  );

/** Rows in memory; a media field comes back only when it is populated. */
const makeQuery = (rows: Row[], media: string[] = []) => ({
  findOne: vi.fn(async ({ where }: Row) => rows.find((row) => matches(row, where)) ?? null),
  findMany: vi.fn(async ({ where, populate = {}, limit }: Row = {}) =>
    rows
      .filter((row) => matches(row, where))
      .sort((a, b) => a.id - b.id)
      .slice(0, limit)
      .map((row) =>
        Object.fromEntries(
          Object.entries(row).filter(([key]) => !media.includes(key) || populate[key])
        )
      )
  ),
  update: vi.fn(async ({ where, data }: Row) => {
    Object.assign(
      rows.find((row) => matches(row, where))!,
      data
    );
  }),
  create: vi.fn(),
  delete: vi.fn(),
  updateMany: vi.fn(),
  deleteMany: vi.fn(),
});

const setup = ({
  rows = [] as Row[],
  assets = [] as Row[],
  files = [] as Row[],
  uid = PAGE,
} = {}) => {
  const queries: Record<string, ReturnType<typeof makeQuery>> = {
    [uid]: makeQuery(rows, ['video', 'anyFile']),
    [ASSET_UID]: makeQuery(assets),
    [FILE_UID]: makeQuery(files),
  };
  const service = {
    create: vi.fn(async (input: Row) => {
      const asset = {
        id: assets.length + 1,
        kind: input.kind,
        slug: slugify(input.title),
        sourceFileId: input.sourceFileId,
      };
      assets.push(asset);
      return asset;
    }),
    encode: vi.fn(async () => ({ jobId: 1 })),
  };
  const log = { error: vi.fn() };
  const strapi = {
    contentTypes,
    components,
    log,
    db: { query: (name: string) => queries[name] },
    plugin: () => ({ service: () => service }),
  };
  const conversion = conversionService({ strapi: strapi as never });
  return { conversion, rows, assets, queries, query: queries[uid], service, log };
};

const toAsset = (extra: Row = {}) => ({
  uid: PAGE,
  from: 'video',
  to: 'stream',
  direction: 'media-to-asset',
  dryRun: false,
  ...extra,
});

const toMedia = (extra: Row = {}) => ({
  uid: PAGE,
  from: 'stream',
  to: 'video',
  direction: 'asset-to-media',
  dryRun: false,
  ...extra,
});

describe('the service barrel', () => {
  it('has the conversion service', () => {
    expect(services.conversion).toBe(conversionService);
  });
});

describe('fields', () => {
  it('lists api content types and components with their single video media and asset fields', () => {
    expect(setup().conversion.fields()).toEqual([
      {
        uid: PAGE,
        displayName: 'Page',
        kind: 'collectionType',
        media: ['video', 'anyFile'],
        stream: ['stream', 'otherStream'],
        sequence: ['scroll'],
      },
      {
        uid: 'api::home.home',
        displayName: 'Home',
        kind: 'singleType',
        media: [],
        stream: [],
        sequence: ['scroll'],
      },
      {
        uid: HERO,
        displayName: 'Hero',
        kind: 'component',
        media: ['video'],
        stream: ['stream'],
        sequence: [],
      },
    ]);
  });
});

describe('validation', () => {
  it.each([
    ['no body', undefined, /body/],
    ['an unknown uid', toAsset({ uid: 'api::nope.nope' }), /uid/],
    ['a plugin content type', toAsset({ uid: 'plugin::users-permissions.user' }), /uid/],
    ['a prototype key as uid', toAsset({ uid: 'toString' }), /uid/],
    ['an unknown direction', toAsset({ direction: 'sideways' }), /direction/],
    ['no dryRun', toAsset({ dryRun: undefined }), /dryRun/],
    ['a non-boolean encode', toAsset({ encode: 'yes' }), /encode/],
    ['the same field twice', toAsset({ to: 'video' }), /differ/],
    ['an unknown source', toAsset({ from: 'nope' }), /from/],
    ['a multiple media source', toAsset({ from: 'reel' }), /from/],
    ['an images-only source', toAsset({ from: 'photo' }), /from/],
    ['an asset source towards assets', toAsset({ from: 'otherStream' }), /from/],
    ['a text target', toAsset({ to: 'title' }), /to/],
    ['a foreign custom field target', toAsset({ to: 'colour' }), /to/],
    ['a media source towards media', toMedia({ from: 'anyFile' }), /from/],
    ['a multiple media target', toMedia({ to: 'reel' }), /to/],
    ['an asset target towards media', toMedia({ to: 'otherStream' }), /to/],
  ])('refuses %s with a 400', async (_name, body, message) => {
    const { conversion, query } = setup({ rows: [{ id: 1, video: file(5) }] });

    const error = await conversion.run(body as never).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(PluginError);
    expect((error as PluginError).status).toBe(400);
    expect((error as PluginError).message).toMatch(message);
    expect(query.findMany).not.toHaveBeenCalled();
  });
});

describe('media to asset', () => {
  it('writes nothing and creates nothing on a dry run', async () => {
    const { conversion, query, service } = setup({
      rows: [
        { id: 1, locale: 'en', video: file(5, 'Show Reel.mp4') },
        { id: 2, locale: 'de', video: file(5, 'Show Reel.mp4') },
        { id: 3, video: file(6, 'show-reel.mov') },
        { id: 4, video: file(7) },
      ],
      assets: [{ id: 1, kind: 'stream', slug: 'existing', sourceFileId: 7 }],
    });

    const result = await conversion.run(toAsset({ dryRun: true, encode: true }));

    expect(result).toEqual({
      rows: 4,
      changed: 4,
      created: 2,
      reused: 1,
      skipped: [],
      items: [
        { id: 1, locale: 'en', from: 'Show Reel.mp4', to: 'show-reel' },
        { id: 2, locale: 'de', from: 'Show Reel.mp4', to: 'show-reel' },
        { id: 3, from: 'show-reel.mov', to: 'show-reel-2' },
        { id: 4, from: 'clip-7.mp4', to: 'existing' },
      ],
    });
    expect(query.update).not.toHaveBeenCalled();
    expect(service.create).not.toHaveBeenCalled();
    expect(service.encode).not.toHaveBeenCalled();
  });

  it('creates one asset per file and writes its slug at row level', async () => {
    const { conversion, query, service, rows } = setup({
      rows: [
        { id: 1, publishedAt: null, video: file(5, 'intro.mp4') },
        { id: 2, publishedAt: 'then', video: file(5, 'intro.mp4') },
      ],
    });

    const result = await conversion.run(toAsset(), USER);

    expect(service.create).toHaveBeenCalledTimes(1);
    expect(service.create).toHaveBeenCalledWith(
      { kind: 'stream', title: 'intro', sourceFileId: 5 },
      USER
    );
    expect(query.update.mock.calls.map(([params]) => params)).toEqual([
      { where: { id: 1 }, data: { stream: 'intro' } },
      { where: { id: 2 }, data: { stream: 'intro' } },
    ]);
    expect(rows.map((row) => row.publishedAt)).toEqual([null, 'then']);
    expect(result).toMatchObject({ rows: 2, changed: 2, created: 1, reused: 0, skipped: [] });
    expect(service.encode).not.toHaveBeenCalled();
  });

  it('gives a written row back its updatedAt, so draft and published states keep their meaning', async () => {
    const { conversion, query } = setup({
      rows: [
        { id: 1, updatedAt: '2026-01-02T00:00:00.000Z', video: file(5, 'intro.mp4') },
        { id: 2, video: file(5, 'intro.mp4') },
      ],
    });

    await conversion.run(toAsset());

    // A component row has no timestamps: nothing to give back.
    expect(query.updateMany.mock.calls.map(([params]) => params)).toEqual([
      { where: { id: 1 }, data: { updatedAt: '2026-01-02T00:00:00.000Z' } },
    ]);
    expect(Math.min(...query.updateMany.mock.invocationCallOrder)).toBeGreaterThan(
      query.update.mock.invocationCallOrder[0]
    );
  });

  it('takes the kind of the asset from the target field', async () => {
    const { conversion, service } = setup({ rows: [{ id: 1, video: file(5) }] });

    await conversion.run(toAsset({ to: 'scroll' }));

    expect(service.create.mock.calls[0][0]).toMatchObject({ kind: 'sequence' });
  });

  it('reuses the asset of that kind whose master the file is', async () => {
    const { conversion, service, rows } = setup({
      rows: [
        { id: 1, video: file(5) },
        { id: 2, video: file(5) },
      ],
      assets: [
        { id: 1, kind: 'sequence', slug: 'a-sequence', sourceFileId: 5 },
        { id: 2, kind: 'stream', slug: 'a-stream', sourceFileId: 5 },
      ],
    });

    const result = await conversion.run(toAsset({ encode: true }));

    expect(rows.map((row) => row.stream)).toEqual(['a-stream', 'a-stream']);
    expect(result).toMatchObject({ changed: 2, created: 0, reused: 1 });
    expect(service.create).not.toHaveBeenCalled();
    expect(service.encode).not.toHaveBeenCalled();
  });

  it('skips a set target and a file that is not a video, and ignores an empty source', async () => {
    const { conversion, query, service } = setup({
      rows: [
        { id: 1, video: file(5), stream: 'typed-before' },
        { id: 2, video: file(6, 'photo.jpg', 'image/jpeg') },
        { id: 3, video: null },
        { id: 4, video: file(7), stream: '' },
      ],
    });

    const result = await conversion.run(toAsset());

    expect(result).toMatchObject({
      rows: 4,
      changed: 1,
      created: 1,
      skipped: [
        { id: 1, reason: 'target set' },
        { id: 2, reason: 'not a video' },
      ],
    });
    expect(query.update).toHaveBeenCalledTimes(1);
    expect(service.create).toHaveBeenCalledTimes(1);
  });

  it('skips the rows of a file the asset service refuses, and tries it once', async () => {
    const { conversion, service, rows } = setup({
      rows: [
        { id: 1, video: file(5) },
        { id: 2, video: file(5) },
        { id: 3, video: file(6) },
      ],
    });
    service.create.mockRejectedValueOnce(badRequest('Not a playable video'));

    const result = await conversion.run(toAsset());

    expect(service.create).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      changed: 1,
      created: 1,
      skipped: [
        { id: 1, reason: 'Not a playable video' },
        { id: 2, reason: 'Not a playable video' },
      ],
    });
    expect(rows[2].stream).toBe('clip-6');
  });

  it('keeps the title within the limit of an asset', async () => {
    const { conversion, service } = setup({
      rows: [{ id: 1, video: file(5, `${'x'.repeat(250)}.mp4`) }],
    });

    await conversion.run(toAsset());

    expect(service.create.mock.calls[0][0].title).toBe('x'.repeat(200));
  });

  it('starts encoding the new assets only, after every row is written', async () => {
    const { conversion, query, service } = setup({
      rows: [
        { id: 1, video: file(5) },
        { id: 2, video: file(6) },
        { id: 3, video: file(7) },
      ],
      assets: [{ id: 1, kind: 'stream', slug: 'old', sourceFileId: 5 }],
    });

    await conversion.run(toAsset({ encode: true }));

    expect(service.encode.mock.calls).toEqual([
      [2, { mode: 'update' }],
      [3, { mode: 'update' }],
    ]);
    expect(Math.min(...service.encode.mock.invocationCallOrder)).toBeGreaterThan(
      Math.max(...query.update.mock.invocationCallOrder)
    );
  });

  it('logs an encode that cannot start and still answers', async () => {
    const { conversion, service, log } = setup({
      rows: [
        { id: 1, video: file(5) },
        { id: 2, video: file(6) },
      ],
    });
    service.encode.mockRejectedValueOnce(new Error('no runner'));

    const result = await conversion.run(toAsset({ encode: true }));

    expect(result).toMatchObject({ changed: 2, created: 2 });
    expect(service.encode).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith(expect.stringContaining('no runner'));
  });

  it('reads every row in batches of 100 by id, and lists at most 200 items', async () => {
    const { conversion, query } = setup({
      rows: Array.from({ length: 250 }, (_, index) => ({ id: index + 1, video: file(5) })),
    });

    const result = await conversion.run(toAsset());

    expect(result).toMatchObject({ rows: 250, changed: 250, created: 1 });
    expect(result.items).toHaveLength(200);
    expect(query.findMany).toHaveBeenCalledTimes(3);
    expect(query.findMany.mock.calls[0][0]).toMatchObject({
      orderBy: { id: 'asc' },
      limit: 100,
      populate: { video: true },
    });
  });

  it('converts the rows of a component', async () => {
    const { conversion, rows } = setup({ uid: HERO, rows: [{ id: 1, video: file(5) }] });

    await conversion.run(toAsset({ uid: HERO }));

    expect(rows[0].stream).toBe('clip-5');
  });
});

describe('asset to media', () => {
  const assets = () => [
    { id: 1, kind: 'stream', slug: 'intro', sourceFileId: 5 },
    { id: 2, kind: 'stream', slug: 'empty', sourceFileId: null },
    { id: 3, kind: 'stream', slug: 'lost', sourceFileId: 99 },
    { id: 4, kind: 'sequence', slug: 'scroll', sourceFileId: 5 },
  ];
  const rows = () => [
    { id: 1, stream: 'intro' },
    { id: 2, stream: 'unknown' },
    { id: 3, stream: 'empty' },
    { id: 4, stream: 'lost' },
    { id: 5, stream: 'scroll' },
    { id: 6, stream: 'intro', video: file(8) },
    { id: 7, stream: null },
    { id: 8, stream: '' },
  ];

  it('sets the master file and skips what has none', async () => {
    const { conversion, query, service } = setup({
      rows: rows(),
      assets: assets(),
      files: [file(5, 'intro.mp4')],
    });

    const result = await conversion.run(toMedia({ encode: true }));

    expect(query.update.mock.calls.map(([params]) => params)).toEqual([
      { where: { id: 1 }, data: { video: 5 } },
    ]);
    expect(result).toEqual({
      rows: 8,
      changed: 1,
      created: 0,
      reused: 0,
      skipped: [
        { id: 2, reason: 'unknown slug' },
        { id: 3, reason: 'no master' },
        { id: 4, reason: 'no master' },
        { id: 5, reason: 'unknown slug' },
        { id: 6, reason: 'target set' },
      ],
      items: [{ id: 1, from: 'intro', to: 'intro.mp4' }],
    });
    expect(query.findMany.mock.calls[0][0]).toMatchObject({ populate: { video: true } });
    expect(service.create).not.toHaveBeenCalled();
    expect(service.encode).not.toHaveBeenCalled();
  });

  it('writes nothing on a dry run', async () => {
    const { conversion, query } = setup({
      rows: rows(),
      assets: assets(),
      files: [file(5, 'intro.mp4')],
    });

    const result = await conversion.run(toMedia({ dryRun: true }));

    expect(result).toMatchObject({ changed: 1 });
    expect(query.update).not.toHaveBeenCalled();
  });
});
