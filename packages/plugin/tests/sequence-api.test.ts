import { describe, expect, it } from 'vitest';

import controllers from '../server/src/controllers';
import sequenceController from '../server/src/controllers/sequence';
import { makeStrapi, type Row } from './helpers/strapi';

const RETIRED_AT = '2026-11-02T00:00:00.000Z';
const CDN = 'https://cdn.example/1/2';

const variant = (outputId: string, entryFileId: number, extra: Row = {}) => ({
  outputId,
  rev: 1,
  folderId: 4,
  entryFileId,
  fileIds: [entryFileId],
  meta: {},
  bytes: 100,
  ...extra,
});

const af = (outputId: string, entryFileId: number, width: number, extra: Row = {}) =>
  variant(outputId, entryFileId, {
    meta: {
      width,
      height: (width * 9) / 16,
      codec: outputId.endsWith('h265') ? 'hvc1.1.6.L120.90' : 'avc1.640028',
      fps: 30,
      totalFrames: 239,
    },
    bytes: width * 1000,
    ...extra,
  });

const seed = (tables: ReturnType<typeof makeStrapi>['tables'], overrides: Row = {}) => {
  tables.files.push(
    { id: 11, url: '/uploads/poster_x.webp' },
    { id: 12, url: `${CDN}/fallback_x.mp4` },
    { id: 13, url: '/uploads/poster-small_x.webp' },
    { id: 20, url: '/uploads/manifest_720.json' },
    { id: 21, url: `${CDN}/manifest_1920_h264.json` },
    { id: 22, url: `${CDN}/manifest_1920_h265.json` },
    { id: 23, url: '/uploads/manifest_old.json' }
  );
  tables.assets.push({
    id: 1,
    kind: 'sequence',
    title: 'About',
    slug: 'about',
    status: 'ready',
    posterFileId: 11,
    fallbackFileId: 12,
    probe: { width: 3840, height: 2160, fps: 50, duration: 7.97, frames: 398, hasAudio: false },
    common: { fps: 30 },
    variants: [
      af('1920-h265', 22, 1920),
      variant('poster', 11, { smallEntryFileId: 13 }),
      af('720-h264', 23, 640, { retiredAt: RETIRED_AT }),
      af('1920-h264', 21, 1920),
      variant('fallback', 12),
      af('720-h264', 20, 720, { rev: 2 }),
    ],
    ...overrides,
  });
};

const setup = ({ serverUrl = 'https://api.example.com/' }: { serverUrl?: string } = {}) => {
  const fake = makeStrapi({ serverUrl });
  const controller = sequenceController({ strapi: fake.strapi });
  const find = async (slug: string, origin?: string) => {
    const ctx = {
      params: { slug },
      request: { origin },
      status: 404,
      body: undefined as any,
    };
    await controller.findOne(ctx);
    return ctx;
  };
  return { ...fake, find };
};

const expectNotFound = (ctx: { status: number; body: any }) => {
  expect(ctx.status).toBe(404);
  expect(ctx.body).toMatchObject({ data: null, error: { status: 404 } });
};

describe('sequence controller', () => {
  it('is registered as sequence', () => {
    expect(controllers.sequence).toBe(sequenceController);
  });

  it('returns the bare object of the content API, by width and then codec', async () => {
    const { find, tables } = setup();
    seed(tables);

    const ctx = await find('about');

    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({
      slug: 'about',
      title: 'About',
      fps: 30,
      totalFrames: 239,
      duration: 7.97,
      width: 3840,
      height: 2160,
      posterUrl: 'https://api.example.com/uploads/poster_x.webp',
      posterUrlSmall: 'https://api.example.com/uploads/poster-small_x.webp',
      fallbackUrl: `${CDN}/fallback_x.mp4`,
      variants: [
        {
          id: '720-h264',
          width: 720,
          height: 405,
          codec: 'h264',
          codecString: 'avc1.640028',
          bytes: 720000,
          manifestUrl: 'https://api.example.com/uploads/manifest_720.json',
        },
        {
          id: '1920-h264',
          width: 1920,
          height: 1080,
          codec: 'h264',
          codecString: 'avc1.640028',
          bytes: 1920000,
          manifestUrl: `${CDN}/manifest_1920_h264.json`,
        },
        {
          id: '1920-h265',
          width: 1920,
          height: 1080,
          codec: 'h265',
          codecString: 'hvc1.1.6.L120.90',
          bytes: 1920000,
          manifestUrl: `${CDN}/manifest_1920_h265.json`,
        },
      ],
    });
  });

  it('resolves relative URLs against the request origin without a server.url', async () => {
    const { find, tables } = setup({ serverUrl: '' });
    seed(tables);

    const { body } = await find('about', 'http://127.0.0.1:1337');

    expect(body.posterUrl).toBe('http://127.0.0.1:1337/uploads/poster_x.webp');
    expect(body.variants[0].manifestUrl).toBe('http://127.0.0.1:1337/uploads/manifest_720.json');
  });

  it('leaves relative URLs as they are without a server.url or an origin', async () => {
    const { find, tables } = setup({ serverUrl: '' });
    seed(tables);

    const { body } = await find('about');

    expect(body.posterUrl).toBe('/uploads/poster_x.webp');
  });

  it('omits retired variants', async () => {
    const { find, tables } = setup();
    seed(tables);

    const { body } = await find('about');

    expect(body.variants).toHaveLength(3);
    expect(JSON.stringify(body)).not.toContain('manifest_old');
  });

  it('reports a missing poster and fallback as null', async () => {
    const { find, tables } = setup();
    seed(tables, { posterFileId: null, fallbackFileId: 999 });

    const { body } = await find('about');

    expect(body).toMatchObject({ posterUrl: null, fallbackUrl: null });
  });

  it('answers posterUrl as posterUrlSmall for a poster published without a small one', async () => {
    const { find, tables } = setup();
    seed(tables);
    tables.assets[0].variants = tables.assets[0].variants.map((item: Row) =>
      item.outputId === 'poster' ? variant('poster', 11) : item
    );

    const { body } = await find('about');

    expect(body.posterUrl).toBe('https://api.example.com/uploads/poster_x.webp');
    expect(body.posterUrlSmall).toBe(body.posterUrl);
  });

  it('answers a null posterUrlSmall when there is no poster', async () => {
    const { find, tables } = setup();
    seed(tables, { posterFileId: null });
    tables.assets[0].variants = tables.assets[0].variants.filter(
      (item: Row) => item.outputId !== 'poster'
    );

    expect((await find('about')).body).toMatchObject({ posterUrl: null, posterUrlSmall: null });
  });

  it('omits a variant whose manifest has no file row', async () => {
    const { find, tables } = setup();
    seed(tables, { variants: [af('720-h264', 20, 720), af('1920-h264', 999, 1920)] });

    const { body } = await find('about');

    expect(body.variants.map(({ id }: Row) => id)).toEqual(['720-h264']);
  });

  it('answers 404 for an unknown slug', async () => {
    const { find, tables } = setup();
    seed(tables);

    expectNotFound(await find('other'));
  });

  it('does not query for a slug that cannot exist', async () => {
    const { find, query } = setup();

    expectNotFound(await find('Not a slug'));

    expect(query('plugin::sequences-video-kit.asset').findOne).not.toHaveBeenCalled();
  });

  it('answers 404 for a stream', async () => {
    const { find, tables } = setup();
    seed(tables, { kind: 'stream' });

    expectNotFound(await find('about'));
  });

  it.each([
    ['no variants', null],
    ['only a poster and a fallback', [variant('poster', 11), variant('fallback', 12)]],
    ['only a retired af variant', [af('720-h264', 20, 720, { retiredAt: RETIRED_AT })]],
  ])('answers 404 for an asset with %s', async (_case, variants) => {
    const { find, tables } = setup();
    seed(tables, { variants });

    expectNotFound(await find('about'));
  });
});
