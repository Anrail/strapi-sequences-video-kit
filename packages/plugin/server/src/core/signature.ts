import { createHash } from 'node:crypto';
import { RECIPE_VERSION, type Output } from 'sequences-video-kit-processor/protocol';

import type { Settings } from './settings';
import { desiredOutputs, type Asset, type Variant } from './spec';

const sortKeys = (_key: string, value: unknown): unknown => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return value;
  const fields = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(fields)
      .sort()
      .map((key) => [key, fields[key]])
  );
};

/** JSON with the keys of every object sorted; arrays keep their order. */
export const canonicalJson = (value: unknown): string => JSON.stringify(value, sortKeys);

/**
 * Whether the common frame rate shapes the output: the frames of a sequence and the fallback MP4.
 * A poster is one frame, and an `hls` output carries its own `maxFps`.
 */
export const usesFrameRate = (output: Output): boolean =>
  output.type === 'af' || output.type === 'mp4';

/** What a variant was encoded from: a different signature means it is stale (spec 11). */
export const signatureOf = (
  output: Output,
  common: Asset['common'],
  recipe: number = RECIPE_VERSION
): string =>
  createHash('sha256')
    .update(
      canonicalJson({
        output,
        fps: usesFrameRate(output) ? (common?.fps ?? null) : null,
        recipe,
      })
    )
    .digest('hex');

export interface StaleOutput {
  id: string;
  /** The keys of the output that changed, or `unknown`. */
  changed: string[];
}

/** The keys of a desired output whose values differ from what a variant was encoded from. */
const changedKeys = (desired: Output, variant: Variant): string[] => {
  const before = variant.output as unknown as Record<string, unknown> | undefined;
  const keys = before
    ? Object.entries(desired)
        .filter(([key, value]) => canonicalJson(value) !== canonicalJson(before[key]))
        .map(([key]) => key)
    : [];
  if (keys.length) return keys;
  // Same output: only the frame rate can explain the difference, if the variant was signed at it.
  const fps = variant.fps ?? variant.meta?.fps;
  if (
    before &&
    usesFrameRate(desired) &&
    typeof fps === 'number' &&
    variant.signature === signatureOf(variant.output as Output, { fps })
  ) {
    return ['fps'];
  }
  // Nothing was recorded, or the recipe version differs.
  return ['unknown'];
};

/** Compares the desired outputs of an asset with its live (not retired) variants. */
export const diffVariants = (
  asset: Asset,
  settings: Settings
): { missing: Output[]; stale: StaleOutput[]; obsolete: string[] } => {
  const live = new Map(
    (asset.variants ?? [])
      .filter((variant) => !variant.retiredAt)
      .map((variant) => [variant.outputId, variant])
  );
  const desired = desiredOutputs(asset, settings);
  const desiredIds = new Set(desired.map((output) => output.id));

  return {
    missing: desired.filter((output) => !live.has(output.id)),
    stale: desired.flatMap((output) => {
      const variant = live.get(output.id);
      if (!variant) return [];
      // The master was replaced after it was encoded, whatever its signature says.
      if (variant.staleReason === 'master') return [{ id: output.id, changed: ['master'] }];
      if (variant.signature === signatureOf(output, asset.common)) return [];
      return [{ id: output.id, changed: changedKeys(output, variant) }];
    }),
    obsolete: [...live.keys()].filter((outputId) => !desiredIds.has(outputId)),
  };
};
