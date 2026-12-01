import { describe, expect, it } from 'vitest';

import { codecOrder, hardwareAccelerationFor, needsSoftwareH264 } from '../admin/src/player/codec';
import { previewOptions } from '../admin/src/utils/preview';
import type { Variant } from '../admin/src/api';

const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130.0';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15';

describe('codec preference', () => {
  it('uses software H.264 only on Windows and Android', () => {
    expect(needsSoftwareH264(WINDOWS)).toBe(true);
    expect(needsSoftwareH264(ANDROID)).toBe(true);
    expect(needsSoftwareH264(MAC)).toBe(false);
    expect(needsSoftwareH264(undefined)).toBe(false);
  });

  it('tries only H.264 on Windows and Android', () => {
    for (const ua of [WINDOWS, ANDROID]) {
      expect(codecOrder(ua)).toEqual([['h264', ['avc1.640028', 'avc1.640033', 'avc1.42c033']]]);
    }
  });

  it('tries H.265 before H.264 elsewhere', () => {
    expect(codecOrder(MAC)).toEqual([
      ['h265', ['hvc1.1.6.L120.90', 'hvc1.1.6.L120.B0', 'hvc1.1.6.L123.90']],
      ['h264', ['avc1.640028', 'avc1.640033']],
    ]);
  });

  it('picks the acceleration hint by user agent', () => {
    expect(hardwareAccelerationFor(WINDOWS)).toBe('prefer-software');
    expect(hardwareAccelerationFor(MAC)).toBe('prefer-hardware');
  });
});

describe('previewOptions', () => {
  const variant = (outputId: string, extra: Partial<Variant> = {}): Variant => ({
    outputId,
    rev: 1,
    signature: 's',
    entryUrl: `https://cdn.test/${outputId}.json`,
    meta: {
      width: Number(outputId.split('-')[0]),
      totalFrames: 90,
      ...(outputId.endsWith('-h264') && { codec: 'avc1.640028' }),
      ...(outputId.endsWith('-h265') && { codec: 'hvc1.1.6.L120.90' }),
    },
    ...extra,
  });

  it('keeps live variants with a manifest, sorted by width then codec', () => {
    const options = previewOptions([
      variant('1920-h264'),
      variant('960-h265'),
      variant('1920-h265'),
      variant('960-h264'),
      variant('1280-h264', { retiredAt: '2026-01-01T00:00:00Z' }),
      variant('640-h264', { entryUrl: null }),
      variant('stream-720'),
    ]);
    expect(options.map(({ id }) => id)).toEqual(['960-h264', '960-h265', '1920-h264', '1920-h265']);
    expect(options[0]).toEqual({
      id: '960-h264',
      codec: 'h264',
      codecString: 'avc1.640028',
      width: 960,
      height: 0,
      totalFrames: 90,
      bytes: null,
      manifestUrl: 'https://cdn.test/960-h264.json',
    });
  });

  it('reads width and codec from the variant, whatever the preset id', () => {
    const options = previewOptions([
      variant('mobile-h264', {
        meta: { width: 720, height: 406, totalFrames: 90, codec: 'avc1.640028' },
        bytes: 2048,
      }),
      variant('poster', { meta: {} }),
    ]);
    expect(options).toEqual([
      {
        id: 'mobile-h264',
        codec: 'h264',
        codecString: 'avc1.640028',
        width: 720,
        height: 406,
        totalFrames: 90,
        bytes: 2048,
        manifestUrl: 'https://cdn.test/mobile-h264.json',
      },
    ]);
  });

  it('is empty without live variants', () => {
    expect(previewOptions([])).toEqual([]);
  });
});
