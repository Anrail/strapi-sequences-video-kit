import { createHash, randomBytes } from 'node:crypto';
import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createStore } from '../server/src/core/upload-store';

const TMP = resolve(__dirname, '..', '.tmp');
const PART = 1024 * 1024;
const BYTES = PART * 2.5;
const ID = 'session-1';

const source = randomBytes(BYTES);
const part = (n: number) => source.subarray(n * PART, (n + 1) * PART);
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** A byte stream of small chunks, like a request body. */
const streamOf = (data: Buffer, chunkBytes = 64 * 1024) => {
  const chunks: Buffer[] = [];
  for (let at = 0; at < data.length; at += chunkBytes) {
    chunks.push(data.subarray(at, at + chunkBytes));
  }
  return Readable.from(chunks, { objectMode: false });
};

let dir: string;
let store: ReturnType<typeof createStore>;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  dir = await promises.mkdtemp(join(TMP, 'store-'));
  store = createStore(dir);
});

afterEach(async () => {
  await promises.rm(dir, { recursive: true, force: true });
});

const write = (n: number, data = part(n), opts?: { sha256?: string }) =>
  store.writePart(ID, n, streamOf(data), opts);

const readData = () => promises.readFile(store.dataPath(ID));

const marker = (n: number) => promises.readFile(join(dir, ID, 'parts', String(n)), 'utf8');

describe('create', () => {
  it('lays out a data file of the declared length and the meta file', async () => {
    expect(await store.create(ID, BYTES, PART)).toEqual({ parts: 3 });

    expect(store.dataPath(ID)).toBe(join(dir, ID, 'data'));
    expect((await promises.stat(store.dataPath(ID))).size).toBe(BYTES);
    expect(await promises.readdir(join(dir, ID, 'parts'))).toEqual([]);
    expect(JSON.parse(await promises.readFile(join(dir, ID, 'meta.json'), 'utf8'))).toEqual({
      bytes: BYTES,
      partBytes: PART,
    });
  });

  it('counts the parts of an exact multiple', async () => {
    expect(await store.create(ID, PART * 2, PART)).toEqual({ parts: 2 });
  });

  it.each(['', '..', '../x', 'a/b', 'a\\b', 'a.b', 'x'.repeat(65)])(
    'rejects the id %j',
    async (id) => {
      await expect(store.create(id, BYTES, PART)).rejects.toMatchObject({ status: 400 });
      expect(await promises.readdir(dir)).toEqual([]);
    }
  );

  it.each([
    [0, PART],
    [-1, PART],
    [1.5, PART],
    [Number.NaN, PART],
    [BYTES, 0],
    [BYTES, -1],
    [BYTES, 1.5],
  ])('rejects bytes %s with partBytes %s', async (bytes, partBytes) => {
    await expect(store.create(ID, bytes, partBytes)).rejects.toMatchObject({ status: 400 });
    expect(await promises.readdir(dir)).toEqual([]);
  });
});

describe('writePart', () => {
  beforeEach(async () => {
    await store.create(ID, BYTES, PART);
  });

  it('reassembles parts written out of order into the exact source', async () => {
    await write(2);
    await write(0);
    await write(1);

    const data = await readData();
    expect(data.length).toBe(BYTES);
    expect(sha256(data)).toBe(sha256(source));
    expect(await marker(0)).toBe(sha256(part(0)));
    expect(await marker(2)).toBe(sha256(part(2)));
  });

  it('writes parts in parallel', async () => {
    await Promise.all([write(0), write(1), write(2)]);

    expect(sha256(await readData())).toBe(sha256(source));
    expect(await store.received(ID)).toEqual([0, 1, 2]);
  });

  it.each([
    ['in small chunks', 64 * 1024],
    ['in one chunk', PART * 2],
  ])(
    'rejects a long part sent %s with 413 and keeps the next part intact',
    async (_case, chunkBytes) => {
      await write(1);
      const long = Buffer.concat([part(0), randomBytes(1000)]);

      await expect(store.writePart(ID, 0, streamOf(long, chunkBytes))).rejects.toMatchObject({
        status: 413,
      });

      expect(await store.received(ID)).toEqual([1]);
      const data = await readData();
      expect(data.length).toBe(BYTES);
      expect(data.subarray(PART, PART * 2).equals(part(1))).toBe(true);
    }
  );

  it('drains the rest of a rejected body instead of destroying its stream', async () => {
    // A destroyed request would stall the next one on a kept-alive connection.
    const stream = streamOf(Buffer.concat([part(0), randomBytes(PART)]));

    await expect(store.writePart(ID, 0, stream)).rejects.toMatchObject({ status: 413 });

    await expect(finished(stream)).resolves.toBeUndefined();
    expect(stream.readableEnded).toBe(true);
  });

  it('rejects a long final part without growing the file', async () => {
    const long = Buffer.concat([part(2), randomBytes(1)]);

    await expect(write(2, long)).rejects.toMatchObject({ status: 413 });

    expect(await store.received(ID)).toEqual([]);
    expect((await readData()).length).toBe(BYTES);
  });

  it.each([
    ['one byte short', PART - 1],
    ['empty', 0],
  ])('rejects a non-final part that is %s with 400', async (_case, length) => {
    await expect(write(0, part(0).subarray(0, length))).rejects.toMatchObject({ status: 400 });

    expect(await store.received(ID)).toEqual([]);
  });

  it('accepts a final part shorter than partBytes, and only of the remaining length', async () => {
    const rest = part(2);
    expect(rest.length).toBe(PART / 2);

    await expect(write(2, rest.subarray(1))).rejects.toMatchObject({ status: 400 });
    expect(await store.received(ID)).toEqual([]);

    await write(2, rest);
    expect(await store.received(ID)).toEqual([2]);
  });

  it('rejects a wrong sha256 and accepts a correct one in either case', async () => {
    for (const wrong of [sha256(part(1)), 'abc', '']) {
      await expect(write(0, part(0), { sha256: wrong })).rejects.toMatchObject({ status: 400 });
    }
    expect(await store.received(ID)).toEqual([]);

    await write(0, part(0), { sha256: sha256(part(0)) });
    await write(1, part(1), { sha256: sha256(part(1)).toUpperCase() });

    expect(await store.received(ID)).toEqual([0, 1]);
  });

  it('accepts a part that is sent again', async () => {
    await write(0);
    await write(0);

    expect(await store.received(ID)).toEqual([0]);
    expect(await marker(0)).toBe(sha256(part(0)));
    expect((await readData()).subarray(0, PART).equals(part(0))).toBe(true);

    const other = randomBytes(PART);
    await write(0, other);

    expect(await marker(0)).toBe(sha256(other));
    expect((await readData()).subarray(0, PART).equals(other)).toBe(true);
  });

  it('removes the marker of a received part when sending it again fails', async () => {
    await write(0);

    await expect(write(0, randomBytes(PART - 1))).rejects.toMatchObject({ status: 400 });

    expect(await store.received(ID)).toEqual([]);
  });

  it('leaves no marker when the stream fails', async () => {
    const broken = new Readable({
      read() {
        this.destroy(new Error('connection lost'));
      },
    });

    await expect(store.writePart(ID, 0, broken)).rejects.toThrow('connection lost');

    expect(await store.received(ID)).toEqual([]);
  });

  it.each([-1, 3, 0.5, Number.NaN])('rejects the part number %s', async (n) => {
    await expect(store.writePart(ID, n, streamOf(part(0)))).rejects.toMatchObject({
      status: 400,
    });
    expect(await store.received(ID)).toEqual([]);
  });

  it('rejects an unknown id with 404 and an invalid one with 400', async () => {
    await expect(store.writePart('nope', 0, streamOf(part(0)))).rejects.toMatchObject({
      status: 404,
    });
    await expect(store.writePart('../x', 0, streamOf(part(0)))).rejects.toMatchObject({
      status: 400,
    });
  });
});

describe('state', () => {
  it('tracks received and missing parts', async () => {
    await store.create(ID, BYTES, PART);

    expect(await store.received(ID)).toEqual([]);
    expect(await store.missing(ID)).toEqual([0, 1, 2]);
    expect(await store.isComplete(ID)).toBe(false);

    await write(2);
    await write(0);

    expect(await store.received(ID)).toEqual([0, 2]);
    expect(await store.missing(ID)).toEqual([1]);
    expect(await store.isComplete(ID)).toBe(false);

    await write(1);

    expect(await store.missing(ID)).toEqual([]);
    expect(await store.isComplete(ID)).toBe(true);
  });

  it('sorts the received parts by number', async () => {
    await store.create(ID, 12, 1);
    for (const n of [10, 2, 11]) {
      await store.writePart(ID, n, streamOf(Buffer.from('x')));
    }

    expect(await store.received(ID)).toEqual([2, 10, 11]);
  });

  it('removes the directory, also when it is already gone', async () => {
    await store.create(ID, BYTES, PART);
    await write(0);
    expect(await store.exists(ID)).toBe(true);

    await store.remove(ID);

    expect(await store.exists(ID)).toBe(false);
    expect(await promises.readdir(dir)).toEqual([]);
    await expect(store.remove(ID)).resolves.toBeUndefined();
    expect(await store.received(ID)).toEqual([]);
    await expect(store.missing(ID)).rejects.toMatchObject({ status: 404 });
  });

  it('refuses to remove anything outside an entry', async () => {
    await store.create(ID, 1, 1);

    for (const id of ['..', '.', '']) {
      await expect(store.remove(id)).rejects.toMatchObject({ status: 400 });
    }
    expect(await store.list()).toEqual([ID]);
  });

  it('lists the ids present on disk', async () => {
    await store.create('b', 1, 1);
    await store.create('a', 1, 1);
    await promises.writeFile(join(dir, 'stray'), '');

    expect((await store.list()).sort()).toEqual(['a', 'b']);
  });

  it('lists nothing before the directory exists', async () => {
    expect(await createStore(join(dir, 'absent')).list()).toEqual([]);
  });
});
