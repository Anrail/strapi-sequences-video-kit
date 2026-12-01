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

/** Compares the desired outputs of an asset with its live (not retired) variants. */
export const diffVariants = (
  asset: Asset,
  settings: Settings
): { missing: Output[]; stale: Output[]; obsolete: string[] } => {
  const live = new Map(
    (asset.variants ?? [])
      .filter((variant) => !variant.retiredAt)
      .map((variant) => [variant.outputId, variant.signature])
  );
  const desired = desiredOutputs(asset, settings);
  const desiredIds = new Set(desired.map((output) => output.id));

  return {
    missing: desired.filter((output) => !live.has(output.id)),
    stale: desired.filter(
      (output) => live.has(output.id) && live.get(output.id) !== signatureOf(output, asset.common)
    ),
    obsolete: [...live.keys()].filter((outputId) => !desiredIds.has(outputId)),
  };
};
