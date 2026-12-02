import { describe, expect, it } from 'vitest';

import controllers from '../server/src/controllers';
import streamController from '../server/src/controllers/stream';
import { makeStrapi, type Row } from './helpers/strapi';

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

const hls = (extra: Row = {}) =>
  variant('hls', 20, { smallEntryFileId: 21, output: { id: 'hls', type: 'hls' }, ...extra });

const seed = (tables: ReturnType<typeof makeStrapi>['tables'], patch: Row = {}) => {
  tables.files.push(
    { id: 11, url: '/uploads/poster_x.webp' },
    { id: 12, url: '/uploads/poster-small_x.webp' },
    { id: 20, url: `${CDN}/master_x.m3u8` },
    { id: 21, url: `${CDN}/master-small_x.m3u8` }
  );
  tables.assets.push({
    id: 1,
    kind: 'stream',
    title: 'Showreel',
    slug: 'showreel',
    status: 'ready',
    posterFileId: 11,
    probe: { width: 1920, height: 1080, fps: 30, duration: 6, frames: 180, hasAudio: false },
    common: { fps: 30 },
    overrides: {},
    variants: [variant('poster', 11, { smallEntryFileId: 12 }), hls()],
    ...patch,
  });
};

const setup = () => {
  const fake = makeStrapi({ serverUrl: 'https://api.example.com/' });
  const controller = streamController({ strapi: fake.strapi });
  const find = async (slug: string) => {
    const ctx = { params: { slug }, request: {}, status: 404, body: undefined as any };
    await controller.findOne(ctx);
    return ctx;
  };
  return { ...fake, find };
};

const expectNotFound = (ctx: { status: number; body: any }) => {
  expect(ctx.status).toBe(404);
  expect(ctx.body).toMatchObject({
    data: null,
    error: { status: 404, message: 'stream not found' },
  });
};

describe('stream controller', () => {
  it('is registered as stream', () => {
    expect(controllers.stream).toBe(streamController);
  });

  it('returns the neutral shape', async () => {
    const { find, tables } = setup();
    seed(tables);

    const ctx = await find('showreel');

    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({
      hlsUrl: `${CDN}/master_x.m3u8`,
      hlsUrlSmall: `${CDN}/master-small_x.m3u8`,
      posterUrl: 'https://api.example.com/uploads/poster_x.webp',
      posterUrlSmall: 'https://api.example.com/uploads/poster-small_x.webp',
      aspectRatio: '16 / 9',
      mode: 'background',
      duration: 6,
      title: 'Showreel',
    });
  });

  it('reduces the aspect ratio by the greatest common divisor', async () => {
    const { find, tables } = setup();
    seed(tables, {
      probe: { width: 1280, height: 536, fps: 24, duration: 3.5, frames: 84, hasAudio: true },
    });

    const ctx = await find('showreel');

    expect(ctx.body).toMatchObject({ aspectRatio: '160 / 67', duration: 3.5 });
  });

  it('takes the mode of the overrides', async () => {
    const { find, tables } = setup();
    seed(tables, { overrides: { mode: 'player' } });

    expect((await find('showreel')).body.mode).toBe('player');
  });

  it('answers hlsUrl as hlsUrlSmall when the small master has no row', async () => {
    const { find, tables } = setup();
    seed(tables);
    tables.files.splice(
      tables.files.findIndex((file) => file.id === 21),
      1
    );

    expect((await find('showreel')).body).toMatchObject({
      hlsUrl: `${CDN}/master_x.m3u8`,
      hlsUrlSmall: `${CDN}/master_x.m3u8`,
    });
  });

  it('answers hlsUrlSmall as hlsUrl when the variant records no small master', async () => {
    const { find, tables } = setup();
    seed(tables, { variants: [hls({ smallEntryFileId: undefined })] });

    expect((await find('showreel')).body).toMatchObject({
      hlsUrlSmall: `${CDN}/master_x.m3u8`,
    });
  });

  it('answers a null posterUrl and posterUrlSmall when there is no poster', async () => {
    const { find, tables } = setup();
    seed(tables, { posterFileId: null, variants: [hls()] });

    expect((await find('showreel')).body).toMatchObject({ posterUrl: null, posterUrlSmall: null });
  });

  it('answers posterUrl as posterUrlSmall for a poster published without a small one', async () => {
    const { find, tables } = setup();
    seed(tables, { variants: [variant('poster', 11), hls()] });

    expect((await find('showreel')).body).toMatchObject({
      posterUrl: 'https://api.example.com/uploads/poster_x.webp',
      posterUrlSmall: 'https://api.example.com/uploads/poster_x.webp',
    });
  });

  it('answers posterUrl as posterUrlSmall when the small poster has no file row', async () => {
    const { find, tables } = setup();
    seed(tables);
    tables.files.splice(
      tables.files.findIndex((file) => file.id === 12),
      1
    );

    expect((await find('showreel')).body.posterUrlSmall).toBe(
      'https://api.example.com/uploads/poster_x.webp'
    );
  });

  it('ignores a retired revision', async () => {
    const { find, tables } = setup();
    seed(tables, {
      variants: [
        hls({ rev: 1, entryFileId: 99, retiredAt: '2026-11-02T00:00:00.000Z' }),
        hls({ rev: 2 }),
      ],
    });

    expect((await find('showreel')).body.hlsUrl).toBe(`${CDN}/master_x.m3u8`);
  });

  it.each(['unknown', 'Not A Slug', '', '-a'])('answers 404 for the slug %j', async (slug) => {
    const { find, tables } = setup();
    seed(tables);

    expectNotFound(await find(slug));
  });

  it('answers 404 for a sequence', async () => {
    const { find, tables } = setup();
    seed(tables, { kind: 'sequence' });

    expectNotFound(await find('showreel'));
  });

  it('answers 404 for a stream without an hls variant', async () => {
    const { find, tables } = setup();
    seed(tables, { status: 'draft', variants: [variant('poster', 11)] });

    expectNotFound(await find('showreel'));
  });

  it('answers 404 when the only hls variant is retired', async () => {
    const { find, tables } = setup();
    seed(tables, { variants: [hls({ retiredAt: '2026-11-02T00:00:00.000Z' })] });

    expectNotFound(await find('showreel'));
  });

  it('answers 404 when the row of master.m3u8 is missing', async () => {
    const { find, tables } = setup();
    seed(tables);
    tables.files.splice(
      tables.files.findIndex((file) => file.id === 20),
      1
    );

    expectNotFound(await find('showreel'));
  });
});

describe('posterUrlSmallOf', () => {
  it('is the small URL, the full one for an older poster, null without a full poster', async () => {
    const { posterUrlSmallOf } = await import('../server/src/core/poster');
    expect(posterUrlSmallOf('full.webp', 'small.webp')).toBe('small.webp');
    expect(posterUrlSmallOf('poster.jpg', null)).toBe('poster.jpg');
    expect(posterUrlSmallOf(null, 'small.webp')).toBeNull();
    expect(posterUrlSmallOf(undefined, undefined)).toBeNull();
  });
});
