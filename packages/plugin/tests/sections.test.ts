import { describe, expect, it, vi } from 'vitest';

import {
  SECTION_DEFAULTS,
  SECTIONS_KEY,
  overrideCount,
  parseSections,
  readSections,
  toggleSection,
  writeSections,
} from '../admin/src/utils/sections';

const storageWith = (value: string | null) => ({
  getItem: vi.fn((_key: string) => value),
  setItem: vi.fn((_key: string, _value: string) => {}),
});

describe('SECTION_DEFAULTS', () => {
  it('opens every section but the encoding settings', () => {
    expect(SECTION_DEFAULTS).toEqual({
      preview: true,
      encoding: false,
      copy: true,
      variants: true,
      jobs: true,
    });
  });
});

describe('parseSections', () => {
  it.each([null, '', 'not json', 'null', '[]', '"open"', '5'])(
    'falls back to the defaults for %j',
    (raw) => {
      expect(parseSections(raw)).toEqual(SECTION_DEFAULTS);
    }
  );

  it('merges the stored sections over the defaults', () => {
    expect(parseSections('{"encoding":true,"jobs":false}')).toEqual({
      ...SECTION_DEFAULTS,
      encoding: true,
      jobs: false,
    });
  });

  it('ignores unknown sections and values that are no booleans', () => {
    expect(parseSections('{"other":false,"variants":"no","preview":0,"copy":false}')).toEqual({
      ...SECTION_DEFAULTS,
      copy: false,
    });
  });
});

describe('readSections', () => {
  it('reads the one key of the plugin', () => {
    const storage = storageWith('{"variants":false}');

    expect(readSections(storage)).toEqual({ ...SECTION_DEFAULTS, variants: false });
    expect(storage.getItem).toHaveBeenCalledWith('strapi-sequences-video-kit:asset-sections');
    expect(SECTIONS_KEY).toBe('strapi-sequences-video-kit:asset-sections');
  });

  it('falls back to the defaults when the storage cannot be read', () => {
    const storage = {
      getItem: () => {
        throw new Error('denied');
      },
    };

    expect(readSections(storage)).toEqual(SECTION_DEFAULTS);
  });
});

describe('writeSections', () => {
  it('stores every section under the key', () => {
    const storage = storageWith(null);
    const sections = { ...SECTION_DEFAULTS, encoding: true };

    writeSections(storage, sections);

    expect(storage.setItem).toHaveBeenCalledWith(SECTIONS_KEY, JSON.stringify(sections));
    expect(parseSections(storage.setItem.mock.calls[0][1])).toEqual(sections);
  });

  it('does not throw when the storage cannot be written', () => {
    const storage = {
      setItem: () => {
        throw new Error('full');
      },
    };

    expect(() => writeSections(storage, SECTION_DEFAULTS)).not.toThrow();
  });
});

describe('toggleSection', () => {
  it('flips one section and leaves the given state as it was', () => {
    const before = { ...SECTION_DEFAULTS };

    expect(toggleSection(before, 'encoding')).toEqual({ ...SECTION_DEFAULTS, encoding: true });
    expect(toggleSection(before, 'jobs')).toEqual({ ...SECTION_DEFAULTS, jobs: false });
    expect(before).toEqual(SECTION_DEFAULTS);
  });
});

describe('overrideCount', () => {
  it.each([
    [{ presetIds: null, overrides: null }, 0],
    [{ presetIds: null, overrides: {} }, 0],
    [{ presetIds: ['720'], overrides: {} }, 1],
    [{ presetIds: null, overrides: { fps: 24 } }, 1],
    [{ presetIds: ['720'], overrides: { fps: 24, crf: { '720-h264': 20 }, posterTime: 0 } }, 4],
    [{ presetIds: null, overrides: { audio: false, fallback: { enabled: false } } }, 2],
  ])('counts the overridden keys of %j as %d', (asset, count) => {
    expect(overrideCount(asset)).toBe(count);
  });

  it('skips a key that holds nothing', () => {
    expect(overrideCount({ presetIds: null, overrides: { crf: {}, fps: undefined } })).toBe(0);
  });
});
