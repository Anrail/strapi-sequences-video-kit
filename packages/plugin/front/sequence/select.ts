import type { SvkSequenceManifest, SvkSequenceVariant } from '../types';
import { decoderConfig, loadManifest } from './manifest';

export const MAX_DPR = 2;

/** The width in device pixels a box of `cssWidth` is drawn at, with the pixel ratio capped. */
export const targetWidth = (cssWidth: number, dpr: number) =>
  Math.round(cssWidth * Math.min(dpr || 1, MAX_DPR));

/** The narrowest variant at least `target` wide, else the widest. */
export const pickByWidth = (variants: SvkSequenceVariant[], target: number) => {
  const ascending = [...variants].sort((a, b) => a.width - b.width);
  return ascending.find((variant) => variant.width >= target) ?? ascending.at(-1);
};

const isSupported = async (manifest: SvkSequenceManifest) => {
  if (typeof VideoDecoder === 'undefined') return false;
  try {
    return Boolean((await VideoDecoder.isConfigSupported(decoderConfig(manifest))).supported);
  } catch {
    return false;
  }
};

export interface SelectOptions {
  cssWidth: number;
  dpr: number;
  loadManifest?: (url: string) => Promise<SvkSequenceManifest>;
}

export interface SelectedVariant {
  variant: SvkSequenceVariant;
  /** Set when the choice already had to load it. */
  manifest?: SvkSequenceManifest;
}

/**
 * The variant this browser should play: H.265 when the decoder accepts the description in its
 * manifest, else H.264; of that codec, the width that fits the box.
 */
export const selectVariant = async (
  variants: SvkSequenceVariant[],
  { cssWidth, dpr, loadManifest: load = loadManifest }: SelectOptions
): Promise<SelectedVariant | null> => {
  const target = targetWidth(cssWidth, dpr);
  const ofCodec = (codec: SvkSequenceVariant['codec']) =>
    pickByWidth(
      variants.filter((variant) => variant.codec === codec),
      target
    );

  const h265 = ofCodec('h265');
  if (h265 && typeof VideoDecoder !== 'undefined') {
    const manifest = await load(h265.manifestUrl).catch(() => null);
    if (manifest && (await isSupported(manifest))) return { variant: h265, manifest };
  }

  const h264 = ofCodec('h264');
  return h264 ? { variant: h264 } : null;
};
