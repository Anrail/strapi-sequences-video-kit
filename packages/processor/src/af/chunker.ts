/**
 * Cuts samples into chunk files and describes them in the ActiveFrame manifest (spec section 4.2,
 * from the legacy `pack-sequence.mjs`).
 */
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sample } from './samples';

export interface Chunk {
  file: string;
  size: number;
}

export interface Frame {
  /** Chunk index. */
  c: number;
  /** Offset inside that chunk. */
  o: number;
  l: number;
  t: number;
  ty: 'key' | 'delta';
}

export interface Manifest {
  codec: string;
  width: number;
  height: number;
  fps: number;
  description: string;
  totalFrames: number;
  chunks: Chunk[];
  frames: Frame[];
}

const chunkName = (index: number) => `c${String(index).padStart(3, '0')}.bin`;

/**
 * A chunk starts at the first sample, and at a key sample once the current chunk has reached
 * `chunkBytes`. Only the current chunk is held in memory; `dir` must exist.
 */
export const createChunker = ({
  chunkBytes,
  dir,
  nameOf = chunkName,
}: {
  chunkBytes: number;
  dir: string;
  nameOf?: (index: number) => string;
}) => {
  const chunks: Chunk[] = [];
  const frames: Frame[] = [];
  let parts: Uint8Array[] = [];
  let size = 0;

  const close = async () => {
    const file = nameOf(chunks.length);
    const data = Buffer.concat(parts, size);
    chunks.push({ file, size });
    parts = [];
    size = 0;
    await writeFile(join(dir, file), data);
  };

  return {
    async push(sample: Sample): Promise<void> {
      if (frames.length === 0 && !sample.key) {
        throw new Error('the first sample is not a key frame');
      }
      if (parts.length > 0 && sample.key && size >= chunkBytes) await close();

      const length = sample.data.length;
      frames.push({
        c: chunks.length,
        o: size,
        l: length,
        t: sample.t,
        ty: sample.key ? 'key' : 'delta',
      });
      parts.push(sample.data);
      size += length;
    },

    async finish(): Promise<{ chunks: Chunk[]; frames: Frame[] }> {
      if (parts.length > 0) await close();
      return { chunks, frames };
    },
  };
};

/** The manifest as `engine.ts` reads it, with the keys in the order of the legacy script. */
export const buildManifest = ({
  codec,
  width,
  height,
  fps,
  description,
  chunks,
  frames,
}: Omit<Manifest, 'totalFrames'>): Manifest => ({
  codec,
  width,
  height,
  fps,
  description,
  totalFrames: frames.length,
  chunks,
  frames,
});
