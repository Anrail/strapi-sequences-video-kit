import type { Variant } from '../api';

/** What plays an HLS stream in this browser. */
export type HlsEngine = 'native' | 'hls.js';

/** One rung of a loaded master playlist. */
export interface StreamLevel {
  height: number;
  /** Bits per second, the peak the master declares. */
  bitrate: number;
}

/** What a card says of a stream that the list of assets does not. */
export interface StreamFacts {
  /** The heights that were encoded, ascending. */
  rungs: number[];
  audio: boolean;
}

/** What the preview of a stream plays. */
export interface StreamSource {
  /** `master.m3u8`. */
  hlsUrl: string;
  /** `master-small.m3u8`; null when the variant has none. */
  smallUrl: string | null;
  /** The heights that were encoded, ascending. */
  rungs: number[];
}

/** `720` as `720p`. */
export const rungLabel = (height: number): string => `${height}p`;

/** `850 kbit/s`, `2.8 Mbit/s`. */
export const formatBitrate = (bitsPerSecond: number): string =>
  bitsPerSecond >= 1e6
    ? `${(bitsPerSecond / 1e6).toFixed(1)} Mbit/s`
    : `${Math.round(bitsPerSecond / 1000)} kbit/s`;

/** `480p · 1.2 Mbit/s`. */
export const levelLabel = ({ height, bitrate }: StreamLevel): string =>
  `${rungLabel(height)} · ${formatBitrate(bitrate)}`;

/**
 * hls.js wherever Media Source Extensions exist; native HLS only without them, where
 * `video.canPlayType('application/vnd.apple.mpegurl')` answers (iPhone Safari). Newer Chrome
 * answers canPlayType too, but its built-in player does not play byte-range fMP4 (D28).
 */
export const hlsEngine = (hasMse: boolean, canPlayType: string): HlsEngine =>
  !hasMse && canPlayType ? 'native' : 'hls.js';

const rungsOf = (variant: Variant): number[] => {
  const rungs = variant.meta?.rungs;
  return Array.isArray(rungs) ? rungs.filter((rung) => typeof rung === 'number') : [];
};

/** The newest live `hls` variant, as the content API picks it. */
const liveHls = (variants: Variant[]): Variant | undefined =>
  variants.filter((variant) => !variant.retiredAt && variant.outputId === 'hls').at(-1);

/** What the preview plays; null until the stream is encoded. */
export const streamSource = (variants: Variant[]): StreamSource | null => {
  const hls = liveHls(variants);
  if (!hls?.entryUrl) return null;
  return { hlsUrl: hls.entryUrl, smallUrl: hls.smallEntryUrl ?? null, rungs: rungsOf(hls) };
};
