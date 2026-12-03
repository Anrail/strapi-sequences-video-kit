import type { SvkSequenceManifest } from '../types';

export const CACHE_NAME = 'svk-sequences-v1';
/** Synthetic origin of the per-key indexes; nothing is ever requested from it. */
const INDEX_PREFIX = 'https://svk-sequences.index/';

export const chunkCacheKey = (slug: string, variantId: string) => `${slug}:${variantId}`;

export const chunkUrls = (manifest: SvkSequenceManifest, manifestUrl: string) =>
  manifest.chunks.map((chunk) => new URL(chunk.file, manifestUrl).href);

/** `null` where Cache Storage is missing or refused (insecure context, private mode). */
export const openChunkCache = async () => {
  try {
    return 'caches' in globalThis ? await caches.open(CACHE_NAME) : null;
  } catch {
    return null;
  }
};

/**
 * Keeps one index of chunk URLs per cache key (spec 13.4): deletes the URLs the previous index of
 * this key lists and `urls` does not, then writes the new index. Other keys are never touched.
 */
export const updateChunkIndex = async (cache: Cache, cacheKey: string, urls: string[]) => {
  const indexUrl = INDEX_PREFIX + encodeURIComponent(cacheKey);
  try {
    const previous = await cache.match(indexUrl);
    const listed: string[] = previous ? await previous.json() : [];
    const keep = new Set(urls);
    for (const url of listed) {
      if (!keep.has(url)) await cache.delete(url);
    }
    await cache.put(
      indexUrl,
      new Response(JSON.stringify(urls), { headers: { 'Content-Type': 'application/json' } })
    );
  } catch {
    // Best effort: a cache that cannot be tidied still serves its chunks.
  }
};

/** One chunk, from the cache or from the network (and then into the cache). */
export const fetchChunk = async (
  cache: Cache | null,
  url: string,
  { signal, priority }: { signal?: AbortSignal; priority?: 'high' | 'low' } = {}
) => {
  const cached = await cache?.match(url).catch(() => undefined);
  if (cached) return cached.arrayBuffer();

  // With our own cache the HTTP cache would only keep a second copy.
  const response = await fetch(url, { signal, priority, cache: cache ? 'no-store' : 'default' });
  if (!response.ok) throw new Error(`Chunk request failed: ${response.status}`);
  const buffer = await response.arrayBuffer();
  await cache
    ?.put(url, new Response(buffer, { headers: { 'Content-Type': 'application/octet-stream' } }))
    .catch(() => {});
  return buffer;
};
