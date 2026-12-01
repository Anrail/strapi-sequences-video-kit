import { describe, expect, it } from 'vitest';

import { buildOverrides, outputIds, validateOverrides } from '../admin/src/utils/createForm';
import { DEFAULT_SETTINGS, type Settings } from '../server/src/core/settings';

const presets = (): Settings['sequencePresets'] =>
  structuredClone(DEFAULT_SETTINGS).sequencePresets;

describe('outputIds', () => {
  it('lists the enabled codecs of the selected presets', () => {
    const all = presets();
    const [first] = all;
    first.h265.enabled = false;
    const ids = outputIds(all, [first.id]);
    expect(ids).toEqual([{ id: `${first.id}-h264`, crf: first.h264.crf }]);
  });

  it('skips presets that are not selected', () => {
    expect(outputIds(presets(), [])).toEqual([]);
  });

  it('names both codecs', () => {
    const all = presets();
    all[0].h264.enabled = true;
    all[0].h265.enabled = true;
    expect(outputIds(all, [all[0].id]).map(({ id }) => id)).toEqual([
      `${all[0].id}-h264`,
      `${all[0].id}-h265`,
    ]);
  });
});

describe('buildOverrides', () => {
  it('contains only the filled fields', () => {
    expect(
      buildOverrides({ crf: { '1920-h265': '30', '1280-h264': ' ' }, posterTime: '' })
    ).toEqual({
      crf: { '1920-h265': 30 },
    });
    expect(buildOverrides({ crf: {}, posterTime: '2.5' })).toEqual({ posterTime: 2.5 });
  });

  it('is undefined when nothing is filled', () => {
    expect(buildOverrides({ crf: { a: '' }, posterTime: ' ' })).toBeUndefined();
  });
});

describe('validateOverrides', () => {
  it('accepts valid values', () => {
    expect(validateOverrides({ crf: { 'a-h264': '0', 'b-h265': '51' }, posterTime: '0' })).toEqual(
      {}
    );
  });

  it.each(['52', '-1', '1.5', 'x'])('rejects crf %s with the field name', (value) => {
    expect(validateOverrides({ crf: { '1920-h265': value }, posterTime: '' })).toEqual({
      'crf.1920-h265': expect.any(String),
    });
  });

  it('rejects a negative poster time', () => {
    expect(validateOverrides({ crf: {}, posterTime: '-1' })).toEqual({
      posterTime: expect.any(String),
    });
  });
});
