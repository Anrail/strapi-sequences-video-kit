import { afterEach, describe, expect, it, vi } from 'vitest';

import { cacheSequence } from '../../front/sequence/preload';
import type { SvkSequenceManifest } from '../../front/types';
import { fakeCaches, manifestOf } from './fakes';

const folder = 'https://cdn.example/uploads/';
const urls = (...names: string[]) => names.map((name) => folder + name);

const setup = () => {
  const fake = fakeCaches();
  const fetched: string[] = [];
  vi.stubGlobal('caches', fake.storage);
  vi.stubGlobal('fetch', async (url: string) => {
    fetched.push(url);
    return new Response(new Uint8Array([1, 2, 3]));
  });
  const load = (cacheKey: string, manifest: SvkSequenceManifest) =>
    cacheSequence({ manifestUrl: `${folder}manifest.json`, manifest, cacheKey });
  const chunks = () =>
    [...fake.cache.entries.keys()].filter((url) => url.startsWith(folder)).sort();
  return { ...fake, fetched, load, chunks };
};

afterEach(() => vi.unstubAllGlobals());

describe('chunk-cache index', () => {
  it('deletes only the URLs the new manifest dropped, and spares other keys', async () => {
    const { cache, names, load, chunks, fetched } = setup();
    await load('about:1920-h264', manifestOf(['a.bin', 'b.bin', 'c.bin']));
    await load('home:1920-h264', manifestOf(['x.bin', 'y.bin']));
    fetched.length = 0;

    await load('about:1920-h264', manifestOf(['a.bin', 'd.bin']));

    expect(cache.deleted).toEqual(urls('b.bin', 'c.bin'));
    expect(chunks()).toEqual(urls('a.bin', 'd.bin', 'x.bin', 'y.bin'));
    expect(fetched).toEqual(urls('d.bin'));
    expect(new Set(names)).toEqual(new Set(['svk-sequences-v1']));
  });

  it('keeps one index per key listing its chunk URLs', async () => {
    const { cache, load } = setup();
    await load('about:720-h264', manifestOf(['a.bin']));
    await load('home:720-h264', manifestOf(['x.bin']));
    const indexes = [...cache.entries.keys()].filter((url) => !url.startsWith(folder));
    expect(indexes).toHaveLength(2);
    const about = indexes.find((url) => url.includes('about'))!;
    expect(await (await cache.match(about))!.json()).toEqual(urls('a.bin'));
  });

  it('fetches the chunks in order', async () => {
    const { load, fetched } = setup();
    await load('about:720-h264', manifestOf(['a.bin', 'b.bin', 'c.bin']));
    expect(fetched).toEqual(urls('a.bin', 'b.bin', 'c.bin'));
  });

  it('does not cache a failed answer', async () => {
    const { load, chunks } = setup();
    vi.stubGlobal('fetch', async () => new Response('no', { status: 404 }));
    await expect(load('about:720-h264', manifestOf(['a.bin']))).rejects.toThrow('404');
    expect(chunks()).toEqual([]);
  });
});
