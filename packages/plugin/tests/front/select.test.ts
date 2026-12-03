import { afterEach, describe, expect, it, vi } from 'vitest';

import { pickByWidth, selectVariant, targetWidth } from '../../front/sequence/select';
import type { SvkSequenceResponse } from '../../front/types';
import { manifestOf } from './fakes';
import fixture from './fixtures/sequence-about.json';

const { variants } = fixture as SvkSequenceResponse;
const hevc = { ...manifestOf(['c000.bin']), codec: 'hvc1.1.6.L120.90', description: btoa('hvcC') };

const stubDecoder = (supported: boolean) => {
  const isConfigSupported = vi.fn(async (_config: VideoDecoderConfig) => ({ supported }));
  vi.stubGlobal('VideoDecoder', { isConfigSupported });
  return isConfigSupported;
};

afterEach(() => vi.unstubAllGlobals());

describe('codec preference', () => {
  it('takes H.265 when the decoder accepts the manifest description', async () => {
    const isConfigSupported = stubDecoder(true);
    const loadManifest = vi.fn(async () => hevc);
    const picked = await selectVariant(variants, { cssWidth: 1200, dpr: 1, loadManifest });

    expect(picked?.variant.id).toBe('1920-h265');
    expect(picked?.manifest).toBe(hevc);
    expect(loadManifest).toHaveBeenCalledWith(
      variants.find((v) => v.id === '1920-h265')!.manifestUrl
    );
    const config = isConfigSupported.mock.calls[0]![0];
    expect(config.codec).toBe('hvc1.1.6.L120.90');
    expect(new TextDecoder().decode(config.description as Uint8Array)).toBe('hvcC');
  });

  it('takes H.264 when H.265 is not supported', async () => {
    stubDecoder(false);
    const picked = await selectVariant(variants, {
      cssWidth: 1200,
      dpr: 1,
      loadManifest: async () => hevc,
    });
    expect(picked?.variant.id).toBe('1280-h264');
    expect(picked?.manifest).toBeUndefined();
  });

  it('takes H.264 when VideoDecoder is missing', async () => {
    vi.stubGlobal('VideoDecoder', undefined);
    const picked = await selectVariant(variants, {
      cssWidth: 1200,
      dpr: 1,
      loadManifest: async () => hevc,
    });
    expect(picked?.variant.id).toBe('1280-h264');
  });

  it('takes H.264 when the support check throws or the H.265 manifest fails', async () => {
    vi.stubGlobal('VideoDecoder', {
      isConfigSupported: async () => {
        throw new TypeError('bad config');
      },
    });
    const options = { cssWidth: 700, dpr: 1 };
    const thrown = await selectVariant(variants, { ...options, loadManifest: async () => hevc });
    expect(thrown?.variant.id).toBe('720-h264');

    stubDecoder(true);
    const failed = await selectVariant(variants, {
      ...options,
      loadManifest: async () => {
        throw new Error('404');
      },
    });
    expect(failed?.variant.id).toBe('720-h264');
  });

  it('answers null when no variant can be played', async () => {
    stubDecoder(false);
    const only = variants.filter((v) => v.codec === 'h265');
    const options = { cssWidth: 700, dpr: 1, loadManifest: async () => hevc };
    expect(await selectVariant(only, options)).toBeNull();
    expect(await selectVariant([], options)).toBeNull();
  });
});

describe('width choice', () => {
  const h264 = variants.filter((v) => v.codec === 'h264');
  const pick = (css: number, dpr: number) => pickByWidth(h264, targetWidth(css, dpr))?.width;

  it.each([
    [320, 1, 720],
    [720, 1, 720],
    [721, 1, 1280],
    [1280, 1, 1280],
    [1440, 1, 1920],
    [3000, 1, 1920],
    [360, 2, 720],
    [390, 2, 1280],
    [800, 2, 1920],
    [360, 3, 720],
    [390, 3, 1280],
    [640, 3, 1280],
  ])('box %i px at DPR %i takes %i', (css, dpr, width) => {
    expect(pick(css, dpr)).toBe(width);
  });

  it('caps the DPR at 2', () => {
    expect(targetWidth(500, 3)).toBe(1000);
    expect(targetWidth(500, 1.5)).toBe(750);
  });

  it('does not depend on the order of the variants', () => {
    expect(pickByWidth([...h264].reverse(), 800)?.width).toBe(1280);
  });
});
