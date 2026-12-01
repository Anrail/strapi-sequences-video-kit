import {
  PROTOCOL,
  type AfOutput,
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
}

/** The fields of an asset row that decide what to encode. */
export interface Asset {
  kind: JobSpec['kind'];
  probe?: Probe | null;
  common?: { fps?: number } | null;
  presetIds?: string[] | null;
  overrides?: {
    crf?: Record<string, number>;
    posterTime?: number;
    audio?: boolean;
    mode?: string;
  } | null;
  variants?: Variant[] | null;
}

const CODECS = ['h264', 'h265'] as const;

const sequenceOutputs = (asset: Asset, settings: Settings): AfOutput[] => {
  const { presetIds, overrides, probe } = asset;
  const outputs: AfOutput[] = settings.sequencePresets
    .filter((preset) => preset.enabled && (!presetIds?.length || presetIds.includes(preset.id)))
    .flatMap((preset) =>
      CODECS.filter((codec) => preset[codec].enabled).map((codec) => {
        const id = `${preset.id}-${codec}`;
        return {
          id,
          type: 'af' as const,
          maxWidth: preset.maxWidth,
          codec,
          crf: overrides?.crf?.[id] ?? preset[codec].crf,
          gop: preset.gop,
          chunkBytes: settings.chunkBytes,
        };
      })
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
  const poster: Output = { id: 'poster', type: 'poster', time: overrides?.posterTime ?? 0 };

  if (asset.kind === 'stream') {
    const hls: Output = {
      id: 'hls',
      type: 'hls',
      ladder: settings.streamLadder,
      small: settings.streamSmallHeight,
      audio: overrides?.audio ?? false,
      maxFps: settings.streamMaxFps,
    };
    return [hls, poster];
  }

  const fallback: Output = {
    id: 'fallback',
    type: 'mp4',
    maxWidth: settings.fallback.maxWidth,
    crf: overrides?.crf?.fallback ?? settings.fallback.crf,
  };
  return [...sequenceOutputs(asset, settings), poster, fallback];
};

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
