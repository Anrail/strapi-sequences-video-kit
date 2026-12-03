import type { SvkSequenceManifest } from '../types';
import { chunkUrls, fetchChunk, openChunkCache, updateChunkIndex } from './cache';
import { loadManifest } from './manifest';

/** Fetches every chunk of one variant into the cache, in order, without decoding anything. */
export const cacheSequence = async ({
  manifestUrl,
  manifest,
  cacheKey,
}: {
  manifestUrl: string;
  manifest?: SvkSequenceManifest;
  cacheKey: string;
}) => {
  const cache = await openChunkCache();
  if (!cache) return;
  const urls = chunkUrls(manifest ?? (await loadManifest(manifestUrl)), manifestUrl);
  await updateChunkIndex(cache, cacheKey, urls);
  for (const url of urls) {
    if (!(await cache.match(url))) await fetchChunk(cache, url, { priority: 'low' });
  }
};
