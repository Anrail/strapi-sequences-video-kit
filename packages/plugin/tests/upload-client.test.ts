import { describe, expect, it, vi } from 'vitest';

import {
  uploadFile,
  waitStored,
  type UploadApi,
  type UploadOptions,
  type UploadProgress,
  type UploadState,
} from '../admin/src/upload/client';

const PART = 4;
/** Five parts: four full ones and a last one of two bytes. */
const SIZE = 18;
const KEY = 'svk-upload:master.mp4:18:1700000000000';

const content = Uint8Array.from({ length: SIZE }, (_, i) => i);

const fakeFile = () => ({
  name: 'master.mp4',
  size: SIZE,
  type: 'video/mp4',
  lastModified: 1700000000000,
  slice: vi.fn((start: number, end: number) => new Blob([content.slice(start, end)])),
});

const bytesOf = async (blob: Blob) => Array.from(new Uint8Array(await blob.arrayBuffer()));

const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

const openState = (receivedParts: number[] = [], status = 'open'): UploadState => ({
  status,
  bytes: SIZE,
  partBytes: PART,
  receivedParts,
});

const memoryStorage = (entries: Record<string, string> = {}) => {
  const items = new Map(Object.entries(entries));
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  };
};

const stored = (uploadId: number, assetId = 3) => ({
  [KEY]: JSON.stringify({ uploadId, assetId }),
});

const fakeApi = (status: UploadApi['status'] = async () => openState()) => ({
  open: vi.fn<UploadApi['open']>(async () => ({ uploadId: 7, partBytes: PART, parts: 5 })),
  status: vi.fn<UploadApi['status']>(status),
  complete: vi.fn<UploadApi['complete']>(async () => {}),
});

type PutPart = UploadOptions['putPart'];

const setup = (overrides: Partial<UploadOptions> = {}) => {
  const file = fakeFile();
  const api = fakeApi();
  const putPart = vi.fn<PutPart>(async () => {});
  const storage = memoryStorage();
  const progress: UploadProgress[] = [];
  const sleep = vi.fn(async (_ms: number) => {});
  const options: UploadOptions = {
    file,
    assetId: 3,
    api,
    putPart,
    storage,
    onProgress: (value) => progress.push(value),
    sleep,
    ...overrides,
  };
  return { file, api, putPart, storage, progress, sleep, options };
};

const sentParts = (putPart: { mock: { calls: Parameters<PutPart>[] } }) =>
  putPart.mock.calls.map(([, n]) => n).sort((a, b) => a - b);

/** Lets every pending promise callback run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A `putPart` whose calls stay open until the test settles them or the signal aborts them. */
const heldParts = () => {
  const calls: {
    n: number;
    signal: AbortSignal;
    resolve: () => void;
    reject: (e: Error) => void;
  }[] = [];
  const putPart = vi.fn<PutPart>(
    (_uploadId, n, _blob, signal) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ n, signal, resolve, reject });
        signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })
  );
  return { calls, putPart };
};

describe('uploadFile', () => {
  it('opens a session for the file and slices the parts at partBytes', async () => {
    const { file, api, putPart, options } = setup();

    await expect(uploadFile(options)).resolves.toEqual({ uploadId: 7 });

    expect(api.open).toHaveBeenCalledWith({
      assetId: 3,
      filename: 'master.mp4',
      bytes: SIZE,
      mime: 'video/mp4',
    });
    expect(file.slice.mock.calls.sort(([a], [b]) => a - b)).toEqual([
      [0, 4],
      [4, 8],
      [8, 12],
      [12, 16],
      [16, 18],
    ]);
    expect(sentParts(putPart)).toEqual([0, 1, 2, 3, 4]);
    for (const [uploadId, n, blob] of putPart.mock.calls) {
      expect(uploadId).toBe(7);
      expect(await bytesOf(blob)).toEqual(
        Array.from(content.slice(n * PART, Math.min((n + 1) * PART, SIZE)))
      );
    }
  });

  it('never has more than 3 parts in flight', async () => {
    const { calls, putPart } = heldParts();
    const { api, options } = setup({ putPart });
    let settled = 0;
    let most = 0;
    const upload = uploadFile(options);

    for (;;) {
      await flush();
      most = Math.max(most, calls.length - settled);
      if (settled === calls.length) break;
      calls[settled].resolve();
      settled += 1;
    }

    await upload;
    expect(most).toBe(3);
    expect(settled).toBe(5);
    expect(api.complete).toHaveBeenCalledTimes(1);
  });

  it('retries a part that fails twice, with backoff', async () => {
    let failures = 2;
    const putPart = vi.fn<PutPart>(async (_uploadId, n) => {
      if (n === 1 && failures-- > 0) throw httpError(500);
    });
    const { api, sleep, options } = setup({ putPart });

    await uploadFile(options);

    expect(putPart.mock.calls.filter(([, n]) => n === 1)).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[500], [1000]]);
    expect(api.complete).toHaveBeenCalledTimes(1);
  });

  it('fails the upload when a part fails 6 times and keeps the storage entry', async () => {
    const putPart = vi.fn<PutPart>(async (_uploadId, n) => {
      if (n === 1) throw httpError(500);
    });
    const { api, storage, sleep, options } = setup({ putPart });

    await expect(uploadFile(options)).rejects.toThrow('HTTP 500');

    expect(putPart.mock.calls.filter(([, n]) => n === 1)).toHaveLength(6);
    expect(sleep.mock.calls).toEqual([[500], [1000], [2000], [4000], [8000]]);
    expect(api.complete).not.toHaveBeenCalled();
    expect(JSON.parse(storage.items.get(KEY)!)).toEqual({ uploadId: 7, assetId: 3 });
  });

  it('aborts the other parts and starts no new ones once a part has failed for good', async () => {
    const { calls, putPart } = heldParts();
    const { options } = setup({ putPart, retries: 0 });
    const upload = uploadFile(options);
    await flush();

    calls[0].reject(httpError(500));

    await expect(upload).rejects.toThrow('HTTP 500');
    expect(putPart).toHaveBeenCalledTimes(3);
    expect(calls.every((call) => call.signal.aborted)).toBe(true);
  });

  it('refreshes once after a 401 and counts the retry as an attempt', async () => {
    const putPart = vi.fn<PutPart>(async (_uploadId, n) => {
      if (n === 0) throw httpError(401);
    });
    const refresh = vi.fn(async () => {});
    const { options } = setup({ putPart, refresh });

    await expect(uploadFile(options)).rejects.toThrow('HTTP 401');

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledWith(7);
    expect(putPart.mock.calls.filter(([, n]) => n === 0)).toHaveLength(6);
  });

  it('retries a part after the refresh', async () => {
    let expired = true;
    const putPart = vi.fn<PutPart>(async () => {
      if (expired) throw httpError(401);
    });
    const refresh = vi.fn(async () => {
      expired = false;
    });
    const { api, options } = setup({ putPart, refresh, concurrency: 1 });

    await uploadFile(options);

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(putPart).toHaveBeenCalledTimes(6);
    expect(api.complete).toHaveBeenCalledTimes(1);
  });

  it('sends only the missing parts of a stored session', async () => {
    const api = fakeApi(async () => openState([0, 2]));
    const { putPart, progress, options } = setup({ api, storage: memoryStorage(stored(5)) });

    await expect(uploadFile(options)).resolves.toEqual({ uploadId: 5 });

    expect(api.status).toHaveBeenCalledWith(5);
    expect(api.open).not.toHaveBeenCalled();
    expect(sentParts(putPart)).toEqual([1, 3, 4]);
    expect(progress[0]).toEqual({ sentBytes: 8, totalBytes: SIZE, percent: 44 });
    expect(progress.at(-1)).toEqual({ sentBytes: SIZE, totalBytes: SIZE, percent: 100 });
    expect(api.complete).toHaveBeenCalledWith(5);
  });

  it('counts a received last part by its own size', async () => {
    const api = fakeApi(async () => openState([4]));
    const { progress, options } = setup({ api, storage: memoryStorage(stored(5)) });

    await uploadFile(options);

    expect(progress[0].sentBytes).toBe(2);
    expect(progress.at(-1)!.sentBytes).toBe(SIZE);
  });

  it.each([
    [
      'answers 404',
      async (): Promise<UploadState> => {
        throw httpError(404);
      },
    ],
    ['is expired', async () => openState([0, 1], 'expired')],
  ])('opens a new session when the stored one %s', async (_name, status) => {
    const api = fakeApi(status);
    const storage = memoryStorage(stored(5));
    const putPart = vi.fn<PutPart>(async () => {
      expect(JSON.parse(storage.items.get(KEY)!)).toEqual({ uploadId: 7, assetId: 3 });
    });
    const { options } = setup({ api, storage, putPart });

    await expect(uploadFile(options)).resolves.toEqual({ uploadId: 7 });

    expect(api.open).toHaveBeenCalledTimes(1);
    expect(sentParts(putPart)).toEqual([0, 1, 2, 3, 4]);
  });

  it('opens a new session when the stored one belongs to another asset', async () => {
    const { api, options } = setup({ storage: memoryStorage(stored(5, 99)) });

    await expect(uploadFile(options)).resolves.toEqual({ uploadId: 7 });

    expect(api.status).not.toHaveBeenCalled();
    expect(api.open).toHaveBeenCalledTimes(1);
  });

  it('keeps the stored session when its status cannot be read', async () => {
    const api = fakeApi(async () => {
      throw httpError(500);
    });
    const storage = memoryStorage(stored(5));
    const { options } = setup({ api, storage });

    await expect(uploadFile(options)).rejects.toThrow('HTTP 500');

    expect(api.open).not.toHaveBeenCalled();
    expect(storage.items.has(KEY)).toBe(true);
  });

  it('completes once, after every part', async () => {
    const { api, putPart, options } = setup();
    api.complete.mockImplementation(async () => {
      expect(putPart).toHaveBeenCalledTimes(5);
    });

    await uploadFile(options);

    expect(api.complete).toHaveBeenCalledTimes(1);
    expect(api.complete).toHaveBeenCalledWith(7);
  });

  it('stops new parts, aborts those in flight and rejects with an AbortError', async () => {
    const { calls, putPart } = heldParts();
    const controller = new AbortController();
    const { api, storage, options } = setup({ putPart, signal: controller.signal });
    const upload = uploadFile(options);
    await flush();

    controller.abort();

    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(putPart).toHaveBeenCalledTimes(3);
    expect(calls.every((call) => call.signal.aborted)).toBe(true);
    expect(api.complete).not.toHaveBeenCalled();
    expect(storage.items.has(KEY)).toBe(true);
  });

  it('rejects at once when aborted during a backoff', async () => {
    const putPart = vi.fn<PutPart>(async () => {
      throw httpError(500);
    });
    const controller = new AbortController();
    const sleep = () => new Promise<void>(() => {});
    const { options } = setup({ putPart, sleep, signal: controller.signal });
    const upload = uploadFile(options);
    await flush();

    controller.abort();

    await expect(upload).rejects.toMatchObject({ name: 'AbortError' });
    expect(putPart).toHaveBeenCalledTimes(3);
  });

  it('does nothing when the signal is already aborted', async () => {
    const { api, putPart, options } = setup({ signal: AbortSignal.abort() });

    await expect(uploadFile(options)).rejects.toMatchObject({ name: 'AbortError' });

    expect(api.open).not.toHaveBeenCalled();
    expect(putPart).not.toHaveBeenCalled();
  });

  it('keeps a session that was opened while it was being aborted', async () => {
    const controller = new AbortController();
    const { api, putPart, storage, options } = setup({ signal: controller.signal });
    api.open.mockImplementation(async () => {
      controller.abort();
      return { uploadId: 7, partBytes: PART, parts: 5 };
    });

    await expect(uploadFile(options)).rejects.toMatchObject({ name: 'AbortError' });

    expect(putPart).not.toHaveBeenCalled();
    expect(storage.items.has(KEY)).toBe(true);
  });

  it('stores the session under name, size and lastModified, and clears it on success', async () => {
    const { storage, options } = setup();
    const setItem = vi.spyOn(storage, 'setItem');
    const removeItem = vi.spyOn(storage, 'removeItem');

    await uploadFile(options);

    expect(setItem).toHaveBeenCalledWith(KEY, JSON.stringify({ uploadId: 7, assetId: 3 }));
    expect(removeItem).toHaveBeenCalledWith(KEY);
    expect(storage.items.size).toBe(0);
  });

  it('keeps the storage entry when complete fails', async () => {
    const { api, storage, options } = setup();
    api.complete.mockRejectedValue(httpError(409));

    await expect(uploadFile(options)).rejects.toThrow('HTTP 409');

    expect(api.complete).toHaveBeenCalledTimes(1);
    expect(storage.items.has(KEY)).toBe(true);
  });

  it('reports progress from 0 to 100', async () => {
    const { progress, options } = setup({ concurrency: 1 });

    await uploadFile(options);

    expect(progress.map((value) => value.sentBytes)).toEqual([0, 4, 8, 12, 16, 18]);
    expect(progress.map((value) => value.percent)).toEqual([0, 22, 44, 66, 88, 100]);
  });
});

describe('waitStored', () => {
  const states = (...statuses: string[]) => {
    const queue = [...statuses];
    return vi.fn<UploadApi['status']>(async () => openState([], queue.shift() ?? 'storing'));
  };

  it('resolves once the server has stored the master', async () => {
    const status = states('assembled', 'storing', 'done');
    const sleep = vi.fn(async () => {});
    await waitStored({ status, uploadId: 7, sleep });
    expect(status).toHaveBeenCalledTimes(3);
    expect(status).toHaveBeenCalledWith(7);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it.each(['failed', 'expired', 'aborted'])('rejects when the session is %s', async (end) => {
    const status = states('storing', end);
    await expect(waitStored({ status, uploadId: 7, sleep: async () => {} })).rejects.toThrow(
      `upload is ${end}`
    );
  });

  it('gives up after the time limit', async () => {
    const status = states();
    await expect(
      waitStored({ status, uploadId: 7, sleep: async () => {}, intervalMs: 1000, limitMs: 3000 })
    ).rejects.toThrow('upload is still storing');
    expect(status).toHaveBeenCalledTimes(3);
  });
});
