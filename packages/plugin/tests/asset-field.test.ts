import { describe, expect, it, vi } from 'vitest';

import type { AssetList, AssetRow } from '../admin/src/api';
import { filterAssets, kindOfField, optionLabel, readAssets } from '../admin/src/utils/assetField';

const asset = (id: number, title: string, slug: string) => ({ id, title, slug }) as AssetRow;
const ASSETS = [asset(1, 'Show Reel', 'intro'), asset(2, 'About us', 'about')];

describe('kindOfField', () => {
  it('reads the kind from the name of the custom field', () => {
    expect(kindOfField('plugin::sequences-video-kit.stream')).toBe('stream');
    expect(kindOfField('plugin::sequences-video-kit.sequence')).toBe('sequence');
  });
});

describe('filterAssets', () => {
  it.each([
    ['', [1, 2]],
    ['  ', [1, 2]],
    ['reel', [1]],
    ['ABOUT', [2]],
    ['intr', [1]],
    ['nothing', []],
  ])('matches %j against the title or the slug', (query, ids) => {
    expect(filterAssets(ASSETS, query).map((row) => row.id)).toEqual(ids);
  });
});

describe('optionLabel', () => {
  it('names the title and the slug, so that no two options read alike', () => {
    expect(optionLabel(ASSETS[0])).toBe('Show Reel (intro)');
  });
});

describe('readAssets', () => {
  const page = (results: AssetRow[], total: number): AssetList => ({
    results,
    pagination: { page: 1, pageSize: 100, total },
  });

  it('reads one page when it holds every asset', async () => {
    const read = vi.fn(async () => page(ASSETS, 2));

    expect(await readAssets(read)).toEqual(ASSETS);
    expect(read.mock.calls).toEqual([[1]]);
  });

  it('reads on until it has all of them, so that no stored slug reads as missing', async () => {
    const read = vi.fn(async (n: number) => page([ASSETS[n - 1]], 2));

    expect(await readAssets(read)).toEqual(ASSETS);
    expect(read.mock.calls).toEqual([[1], [2]]);
  });

  it('stops at an empty page', async () => {
    const read = vi.fn(async (n: number) => page(n === 1 ? [ASSETS[0]] : [], 5));

    expect(await readAssets(read)).toEqual([ASSETS[0]]);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
