import type { SvkSequenceManifest } from '../../front/types';

/** Cache Storage reduced to what the module uses. */
export class FakeCache {
  entries = new Map<string, Response>();
  deleted: string[] = [];

  async match(url: string) {
    return this.entries.get(url)?.clone();
  }

  async put(url: string, response: Response) {
    this.entries.set(url, response);
  }

  async delete(url: string) {
    this.deleted.push(url);
    return this.entries.delete(url);
  }
}

export const fakeCaches = () => {
  const cache = new FakeCache();
  const names: string[] = [];
  return {
    cache,
    names,
    storage: {
      open: async (name: string) => {
        names.push(name);
        return cache;
      },
    },
  };
};

/** A manifest of 1-byte frames: a keyframe every `gop` frames, `perChunk` frames per chunk. */
export const manifestOf = (
  files: string[],
  { perChunk = 24, gop = 12 }: { perChunk?: number; gop?: number } = {}
): SvkSequenceManifest => ({
  codec: 'avc1.640028',
  width: 1280,
  height: 720,
  fps: 30,
  description: btoa('avcC'),
  totalFrames: files.length * perChunk,
  chunks: files.map((file) => ({ file, size: perChunk })),
  frames: Array.from({ length: files.length * perChunk }, (_, i) => ({
    c: Math.floor(i / perChunk),
    o: i % perChunk,
    l: 1,
    t: i * 33333,
    ty: i % gop === 0 ? ('key' as const) : ('delta' as const),
  })),
});
