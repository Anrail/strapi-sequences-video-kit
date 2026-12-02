import { createHash } from 'node:crypto';
import { RECIPE_VERSION, type Output } from 'sequences-video-kit-processor/protocol';

import type { Settings } from './settings';
import { desiredOutputs, type Asset } from './spec';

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

/** What a variant was encoded from: a different signature means it is stale (spec 11). */
export const signatureOf = (
  output: Output,
  common: Asset['common'],
  recipe: number = RECIPE_VERSION
): string =>
  createHash('sha256')
    .update(canonicalJson({ output, fps: common?.fps ?? null, recipe }))
    .digest('hex');

export interface StaleOutput {
  id: string;
  /** The keys of the output that changed, or `unknown`. */
  changed: string[];
}

/** The keys of a desired output whose values differ from what a variant was encoded from. */
const changedKeys = (desired: Output, recorded: Output | undefined): string[] => {
  const before = recorded as unknown as Record<string, unknown> | undefined;
  const keys = before
    ? Object.entries(desired)
        .filter(([key, value]) => canonicalJson(value) !== canonicalJson(before[key]))
        .map(([key]) => key)
    : [];
  // Nothing was recorded, or the difference is outside the output (frame rate, recipe version).
  return keys.length ? keys : ['unknown'];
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
      return [{ id: output.id, changed: changedKeys(output, variant.output) }];
    }),
    obsolete: [...live.keys()].filter((outputId) => !desiredIds.has(outputId)),
  };
};
