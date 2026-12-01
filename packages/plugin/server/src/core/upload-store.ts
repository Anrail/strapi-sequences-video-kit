import { createHash } from 'node:crypto';
import { createWriteStream, promises } from 'node:fs';
import { join } from 'node:path';
import { finished, Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { badRequest, notFound, payloadTooLarge } from '../errors';

/** Keeps an id a single path segment (spec 16). */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

interface Meta {
  bytes: number;
  partBytes: number;
}

const isPositiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;

const countParts = ({ bytes, partBytes }: Meta) => Math.ceil(bytes / partBytes);

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

/** `fallback` stands in for something that is not on disk. */
const ifMissing =
  <T>(fallback: T) =>
  (error: unknown): T => {
    if (isMissing(error)) return fallback;
    throw error;
  };

/**
 * Chunked uploads on disk (spec 10.2): `<dir>/<id>/data` receives every part at its offset, and
 * `<dir>/<id>/parts/<n>` marks a verified part. There is no assembly step.
 */
export const createStore = (dir: string) => {
  const entry = (id: string) => {
    if (!ID_PATTERN.test(id)) throw badRequest('invalid upload id');
    return join(dir, id);
  };
  const dataPath = (id: string) => join(entry(id), 'data');
  const partsDir = (id: string) => join(entry(id), 'parts');
  const metaPath = (id: string) => join(entry(id), 'meta.json');

  const readMeta = async (id: string): Promise<Meta> => {
    const text = await promises.readFile(metaPath(id), 'utf8').catch(ifMissing(null));
    if (text === null) throw notFound(`no data for upload ${id}`);
    return JSON.parse(text);
  };

  const received = async (id: string): Promise<number[]> => {
    const names = await promises.readdir(partsDir(id)).catch(ifMissing<string[]>([]));
    return names.map(Number).sort((a, b) => a - b);
  };

  const missing = async (id: string): Promise<number[]> => {
    const parts = countParts(await readMeta(id));
    const present = new Set(await received(id));
    return Array.from({ length: parts }, (_, n) => n).filter((n) => !present.has(n));
  };

  return {
    dataPath,
    received,
    missing,

    async create(id: string, bytes: number, partBytes: number): Promise<{ parts: number }> {
      if (!isPositiveInteger(bytes)) throw badRequest('bytes must be a positive integer');
      if (!isPositiveInteger(partBytes)) throw badRequest('partBytes must be a positive integer');

      // A row id can be used again: the markers of an earlier entry must not count.
      await promises.rm(entry(id), { recursive: true, force: true });
      await promises.mkdir(partsDir(id), { recursive: true });
      const data = await promises.open(dataPath(id), 'w');
      try {
        await data.truncate(bytes);
      } finally {
        await data.close();
      }
      await promises.writeFile(metaPath(id), JSON.stringify({ bytes, partBytes }));
      return { parts: countParts({ bytes, partBytes }) };
    },

    async writePart(
      id: string,
      n: number,
      stream: Readable,
      opts: { sha256?: string } = {}
    ): Promise<void> {
      const meta = await readMeta(id);
      const parts = countParts(meta);
      if (!Number.isInteger(n) || n < 0 || n >= parts) {
        throw badRequest(`the part number must be an integer from 0 to ${parts - 1}`);
      }
      const start = n * meta.partBytes;
      const expected = Math.min(meta.partBytes, meta.bytes - start);

      const marker = join(partsDir(id), String(n));
      // The old marker goes first: a failed resend may already have overwritten the data.
      await promises.rm(marker, { force: true });

      const hash = createHash('sha256');
      let length = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          length += chunk.length;
          // Nothing of this chunk is passed on, so the next part cannot be overwritten.
          if (length > expected) {
            callback(payloadTooLarge(`part ${n} is longer than ${expected} bytes`));
            return;
          }
          hash.update(chunk);
          callback(null, chunk);
        },
      });
      // The source is not a stage of the pipeline: a failing pipeline would destroy it, and a
      // request destroyed with its body unread stalls the next one on a kept-alive connection.
      finished(stream, (error) => {
        if (error) counter.destroy(error);
      });
      stream.pipe(counter);
      try {
        await pipeline(counter, createWriteStream(dataPath(id), { flags: 'r+', start }));
      } catch (error) {
        // Reads the rest away.
        stream.unpipe(counter);
        stream.resume();
        throw error;
      }

      if (length < expected) {
        throw badRequest(`part ${n} has ${length} bytes instead of ${expected}`);
      }
      const digest = hash.digest('hex');
      if (opts.sha256 !== undefined && opts.sha256.toLowerCase() !== digest) {
        throw badRequest(`the sha256 of part ${n} does not match`);
      }
      await promises.writeFile(marker, digest);
    },

    async isComplete(id: string): Promise<boolean> {
      return (await missing(id)).length === 0;
    },

    async remove(id: string): Promise<void> {
      await promises.rm(entry(id), { recursive: true, force: true });
    },

    async exists(id: string): Promise<boolean> {
      const stats = await promises.stat(entry(id)).catch(ifMissing(null));
      return stats?.isDirectory() ?? false;
    },

    /** The ids present on disk, for the cleanup. */
    async list(): Promise<string[]> {
      const entries = await promises.readdir(dir, { withFileTypes: true }).catch(ifMissing([]));
      return entries
        .filter((item) => item.isDirectory() && ID_PATTERN.test(item.name))
        .map((item) => item.name);
    },
  };
};
