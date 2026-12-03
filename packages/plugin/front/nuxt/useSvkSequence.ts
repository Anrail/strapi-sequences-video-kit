import type { AsyncData, NuxtError } from '#app';
import { useFetch } from '#imports';

import { chunkCacheKey } from '../sequence/cache';
import { cacheSequence } from '../sequence/preload';
import { selectVariant } from '../sequence/select';
import type { SvkSequenceResponse } from '../types';
import { svkEndpoint } from './endpoint';

/** One scroll sequence, by slug. */
export const useSvkSequence = (
  slug: string
): AsyncData<SvkSequenceResponse | undefined, NuxtError | undefined> =>
  useFetch<SvkSequenceResponse>(svkEndpoint('sequences', slug), { key: `svk-sequence-${slug}` });

/**
 * Fetches the chunks this browser would play into the cache, for a sequence as wide as the
 * viewport. Does nothing on the server or without WebCodecs; a failure is only logged.
 */
export const preloadSvkSequence = async (slug: string): Promise<void> => {
  if (!import.meta.client) return;
  // Before the first await: the runtime config needs the Nuxt context.
  const url = svkEndpoint('sequences', slug);
  if (typeof VideoDecoder === 'undefined') return;
  try {
    const sequence = await $fetch<SvkSequenceResponse>(url);
    const picked = await selectVariant(sequence.variants, {
      cssWidth: window.innerWidth,
      dpr: window.devicePixelRatio,
    });
    if (!picked) return;
    await cacheSequence({
      manifestUrl: picked.variant.manifestUrl,
      manifest: picked.manifest,
      cacheKey: chunkCacheKey(slug, picked.variant.id),
    });
  } catch (error) {
    console.warn('[svk-sequence] preload', slug, error);
  }
};
