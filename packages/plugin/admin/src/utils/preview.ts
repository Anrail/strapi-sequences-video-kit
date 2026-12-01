import type { Variant } from '../api';

export interface PreviewOption {
  id: string;
  codec: 'h264' | 'h265';
  /** The codec string of the manifest, such as `avc1.640028`. */
  codecString: string;
  /** The pixels of the encoded frames; 0 when the processor did not report them. */
  width: number;
  height: number;
  totalFrames: number;
  /** The weight of the variant's files; null when unknown. */
  bytes: number | null;
  manifestUrl: string;
}

/** The codec family of a manifest's codec string; null for anything that is not a sequence. */
const codecOf = (codec: unknown): PreviewOption['codec'] | null => {
  if (typeof codec !== 'string') return null;
  if (codec.startsWith('avc1')) return 'h264';
  if (codec.startsWith('hvc1') || codec.startsWith('hev1')) return 'h265';
  return null;
};

/** The variants the scrub preview can play: live, with a manifest; by width, then codec. */
export const previewOptions = (variants: Variant[]): PreviewOption[] =>
  variants
    .flatMap((variant): PreviewOption[] => {
      // Preset ids are free text: width and codec come from what the processor reported.
      const { width, height, totalFrames, codec } = variant.meta ?? {};
      const family = codecOf(codec);
      if (variant.retiredAt || !variant.entryUrl || !family) return [];
      return [
        {
          id: variant.outputId,
          codec: family,
          codecString: String(codec),
          width: Number(width ?? 0),
          height: Number(height ?? 0),
          totalFrames: Number(totalFrames ?? 0),
          bytes: variant.bytes ?? null,
          manifestUrl: variant.entryUrl,
        },
      ];
    })
    .sort((a, b) => a.width - b.width || a.codec.localeCompare(b.codec));
