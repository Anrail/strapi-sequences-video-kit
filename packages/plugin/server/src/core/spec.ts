import {
  PROTOCOL,
  type AfOutput,
  type HlsOutput,
  type JobSpec,
  type Output,
  type Probe,
} from 'sequences-video-kit-processor/protocol';

import type { Settings } from './settings';

/** A published revision of one output, as far as the pure modules read it (spec 9.1). */
export interface Variant {
  outputId: string;
  signature: string;
  /** What it was encoded from; variants published by earlier versions have none. */
  output?: Output;
  retiredAt?: string | null;
  /** Set when the master was replaced after this variant was encoded (D22). */
  staleReason?: 'master' | null;
  /** The common frame rate it was encoded at: `af` and `mp4` outputs, recorded from 4.2 on. */
  fps?: number | null;
  /** What the processor reported; older `af` variants carry their frame rate only here. */
  meta?: { fps?: number } | null;
}

/** The fields of an asset row that decide what to encode. */
export interface Asset {
  kind: JobSpec['kind'];
  probe?: Probe | null;
  common?: { fps?: number } | null;
  presetIds?: string[] | null;
  overrides?: {
    /** Integer 1-60. */
    fps?: number;
    /** By output id, including `fallback`. */
    crf?: Record<string, number>;
    posterTime?: number;
    /** By preset id. */
    codecs?: Record<string, { h264?: boolean; h265?: boolean }>;
    /** By preset id, integer >= 1. */
    gop?: Record<string, number>;
    chunkBytes?: number;
    fallback?: { enabled?: boolean; maxWidth?: number };
    /** Stream only: the rungs this asset uses, by height of `settings.streamLadder`. */
    ladder?: { height: number; crf?: number }[];
    /** Stream only: integer 1-60, replaces `streamMaxFps`. */
    maxFps?: number;
    audio?: boolean;
    mode?: string;
  } | null;
  variants?: Variant[] | null;
}

const CODECS = ['h264', 'h265'] as const;

/** The two WebP posters of a stream or a sequence (spec 4.3): fixed, not settings. */
export const POSTER_MAX_WIDTH = 1920;
export const POSTER_SMALL_WIDTH = 854;
export const POSTER_QUALITY = 80;

/** The HLS segment length: a multiple of the 2-second GOP, so every segment opens on a keyframe. */
export const HLS_SEGMENT_SECONDS = 2;

/** The rungs of a stream, ascending: the chosen heights of the ladder, each with its own CRF. */
const streamRungs = (asset: Asset, settings: Settings): HlsOutput['ladder'] => {
  const chosen = asset.overrides?.ladder;
  const rungs = settings.streamLadder
    .filter((rung) => !chosen || chosen.some((item) => item.height === rung.height))
    .map((rung) => ({
      height: rung.height,
      crf: chosen?.find((item) => item.height === rung.height)?.crf ?? rung.crf,
      maxrateKbps: rung.maxrateKbps,
    }));
  // Every chosen height left the settings: the job still needs a rung.
  const fitting = rungs.length ? rungs : settings.streamLadder;
  return [...fitting].sort((a, b) => a.height - b.height);
};

const sequenceOutputs = (asset: Asset, settings: Settings): AfOutput[] => {
  const { presetIds, overrides, probe } = asset;
  // An asset that names its presets gets exactly those, enabled in the defaults or not.
  const presets = presetIds?.length
    ? settings.sequencePresets.filter((preset) => presetIds.includes(preset.id))
    : settings.sequencePresets.filter((preset) => preset.enabled);
  const outputs: AfOutput[] = presets.flatMap((preset) =>
    CODECS.filter((codec) => overrides?.codecs?.[preset.id]?.[codec] ?? preset[codec].enabled).map(
      (codec) => {
        const id = `${preset.id}-${codec}`;
        return {
          id,
          type: 'af' as const,
          maxWidth: preset.maxWidth,
          codec,
          crf: overrides?.crf?.[id] ?? preset[codec].crf,
          gop: overrides?.gop?.[preset.id] ?? preset.gop,
          chunkBytes: overrides?.chunkBytes ?? settings.chunkBytes,
        };
      }
    )
  );
  if (!probe) return outputs;

  // An output wider than the source duplicates a narrower one, unless its codec has no other.
  const kept = new Set<AfOutput>();
  for (const codec of CODECS) {
    const ofCodec = outputs.filter((output) => output.codec === codec);
    const fitting = ofCodec.filter((output) => output.maxWidth <= probe.width);
    const narrowest = [...ofCodec].sort((a, b) => a.maxWidth - b.maxWidth).slice(0, 1);
    for (const output of fitting.length ? fitting : narrowest) kept.add(output);
  }
  return outputs.filter((output) => kept.has(output));
};

/** Every output the asset should have under these settings (spec 11). */
export const desiredOutputs = (asset: Asset, settings: Settings): Output[] => {
  const { overrides } = asset;
  const poster: Output = {
    id: 'poster',
    type: 'poster',
    time: overrides?.posterTime ?? 0,
    maxWidth: POSTER_MAX_WIDTH,
    smallWidth: POSTER_SMALL_WIDTH,
    quality: POSTER_QUALITY,
  };

  if (asset.kind === 'stream') {
    const hls: Output = {
      id: 'hls',
      type: 'hls',
      ladder: streamRungs(asset, settings),
      small: settings.streamSmallHeight,
      audio: overrides?.audio ?? false,
      maxFps: overrides?.maxFps ?? settings.streamMaxFps,
      segmentSeconds: HLS_SEGMENT_SECONDS,
    };
    return [hls, poster];
  }

  const fallback: Output[] =
    overrides?.fallback?.enabled === false
      ? []
      : [
          {
            id: 'fallback',
            type: 'mp4',
            maxWidth: overrides?.fallback?.maxWidth ?? settings.fallback.maxWidth,
            crf: overrides?.crf?.fallback ?? settings.fallback.crf,
          },
        ];
  return [...sequenceOutputs(asset, settings), poster, ...fallback];
};

/**
 * The frame rate a sequence is re-timed to: the master's, capped by the asset's override or the
 * default (a stream: by `maxFps` or `streamMaxFps`). Undefined until the master is probed.
 */
export const sequenceFpsOf = (asset: Asset, settings: Settings): number | undefined => {
  const { probe, overrides } = asset;
  if (!probe) return undefined;
  const cap =
    asset.kind === 'stream'
      ? (overrides?.maxFps ?? settings.streamMaxFps)
      : (overrides?.fps ?? settings.sequenceFps);
  return Math.min(probe.fps, cap);
};

/**
 * Whether a live sequence variant fixes the frame rate (D22). A stream never does: HLS has no
 * frame-count contract with the frontend.
 */
export const isFpsLocked = (asset: Asset): boolean =>
  (asset.variants ?? []).some(
    (variant) =>
      !variant.retiredAt &&
      (variant.output ? variant.output.type === 'af' : /-h26[45]$/.test(variant.outputId))
  );

export interface JobSpecInput {
  asset: Asset;
  jobId: string | number;
  outputs: Output[];
  sourceUrl?: string;
  sourceBytes?: number;
  sourceName?: string;
  limits: { threads: number; nice: number };
}

export const buildJobSpec = ({
  asset,
  jobId,
  outputs,
  sourceUrl,
  sourceBytes,
  sourceName,
  limits,
}: JobSpecInput): JobSpec => ({
  protocol: PROTOCOL.max,
  jobId: String(jobId),
  kind: asset.kind,
  source: {
    ...(sourceUrl !== undefined && { url: sourceUrl }),
    ...(sourceBytes !== undefined && { bytes: sourceBytes }),
    ...(sourceName !== undefined && { name: sourceName }),
  },
  common: asset.common ?? {},
  outputs,
  limits: { threads: limits.threads, nice: limits.nice },
});
