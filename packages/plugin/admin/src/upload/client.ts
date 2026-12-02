/** The resumable chunked upload of a master (spec 10.2). No React and no Strapi imports. */

export interface UploadSource {
  name: string;
  size: number;
  type: string;
  lastModified: number;
  slice(start: number, end: number): Blob;
}

/** `POST /uploads`. */
export interface OpenedUpload {
  uploadId: number;
  partBytes: number;
  parts: number;
}

/** `GET /uploads/:id`. */
export interface UploadState {
  status: string;
  bytes: number;
  partBytes: number;
  receivedParts: number[];
}

export interface UploadApi {
  open(input: {
    assetId: number;
    filename: string;
    bytes: number;
    mime: string;
  }): Promise<OpenedUpload>;
  /** Rejects with an error of `status: 404` for an unknown id. */
  status(uploadId: number): Promise<UploadState>;
  complete(uploadId: number): Promise<void>;
}

export interface UploadProgress {
  sentBytes: number;
  totalBytes: number;
  percent: number;
}

export interface UploadOptions {
  file: UploadSource;
  assetId: number;
  api: UploadApi;
  /** Rejects with an error that carries the HTTP `status`. */
  putPart(uploadId: number, n: number, blob: Blob, signal: AbortSignal): Promise<void>;
  storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
  /** Renews the access token after a part was answered with 401. */
  refresh?: (uploadId: number) => Promise<unknown>;
  onProgress?: (progress: UploadProgress) => void;
  /** Aborting it pauses the upload: calling again with the same file resumes. */
  signal?: AbortSignal;
  concurrency?: number;
  retries?: number;
  backoffMs?: (attempt: number) => number;
  sleep?: (ms: number) => Promise<void>;
}

export const storageKey = ({ name, size, lastModified }: UploadSource): string =>
  `svk-upload:${name}:${size}:${lastModified}`;

const abortError = () => new DOMException('The upload was aborted', 'AbortError');

const statusOf = (error: unknown) => (error as { status?: number } | null)?.status;

/** The stored session; null when there is none or it cannot be read. */
const parseStored = (text: string | null): { uploadId: number; assetId: number } | null => {
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
};

export const uploadFile = async ({
  file,
  assetId,
  api,
  putPart,
  storage,
  refresh,
  onProgress,
  signal,
  concurrency = 3,
  retries = 5,
  backoffMs = (attempt) => 500 * 2 ** attempt,
  sleep = (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
}: UploadOptions): Promise<{ uploadId: number }> => {
  const key = storageKey(file);
  /** Stops the parts: aborted by the caller's signal, or by a part that failed for good. */
  const stop = new AbortController();
  const forward = () => stop.abort();
  const checkAbort = () => {
    if (signal?.aborted) throw abortError();
  };

  /** The open session of this file and asset, or a new one. */
  const findSession = async () => {
    const stored = parseStored(storage.getItem(key));
    if (stored?.assetId === assetId) {
      const { uploadId } = stored;
      try {
        const { status, partBytes, receivedParts } = await api.status(uploadId);
        if (status === 'open') return { uploadId, partBytes, receivedParts };
      } catch (error) {
        if (statusOf(error) !== 404) throw error;
      }
      storage.removeItem(key);
    }
    checkAbort();
    const { uploadId, partBytes } = await api.open({
      assetId,
      filename: file.name,
      bytes: file.size,
      mime: file.type,
    });
    storage.setItem(key, JSON.stringify({ uploadId, assetId }));
    return { uploadId, partBytes, receivedParts: [] as number[] };
  };

  /** `sleep` that an abort cuts short. */
  const wait = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (stop.signal.aborted) {
        reject(abortError());
        return;
      }
      const onAbort = () => reject(abortError());
      stop.signal.addEventListener('abort', onAbort, { once: true });
      sleep(ms)
        .then(resolve, reject)
        .finally(() => stop.signal.removeEventListener('abort', onAbort));
    });

  const run = async () => {
    checkAbort();
    const { uploadId, partBytes, receivedParts } = await findSession();
    checkAbort();

    const startOf = (n: number) => n * partBytes;
    const endOf = (n: number) => Math.min(startOf(n) + partBytes, file.size);
    const received = new Set(receivedParts);
    const parts = Array.from({ length: Math.ceil(file.size / partBytes) }, (_, n) => n);
    const pending = parts.filter((n) => !received.has(n));
    // What the server already has counts as sent.
    let sentBytes = parts
      .filter((n) => received.has(n))
      .reduce((sum, n) => sum + endOf(n) - startOf(n), 0);
    const report = () =>
      onProgress?.({
        sentBytes,
        totalBytes: file.size,
        percent: Math.floor((sentBytes / file.size) * 100),
      });

    const send = async (n: number) => {
      const blob = file.slice(startOf(n), endOf(n));
      let refreshed = false;
      for (let attempt = 0; ; attempt += 1) {
        try {
          await putPart(uploadId, n, blob, stop.signal);
          return;
        } catch (error) {
          if (stop.signal.aborted || attempt >= retries) throw error;
          if (refresh && !refreshed && statusOf(error) === 401) {
            refreshed = true;
            // A failed refresh shows up as the failure of the next attempt.
            await refresh(uploadId).catch(() => {});
          }
          await wait(backoffMs(attempt));
        }
      }
    };

    let failure: { error: unknown } | undefined;
    const work = async () => {
      while (!stop.signal.aborted) {
        const n = pending.shift();
        if (n === undefined) return;
        try {
          await send(n);
        } catch (error) {
          // The first failure is the cause; the others follow from stopping.
          failure ??= { error };
          stop.abort();
          return;
        }
        sentBytes += endOf(n) - startOf(n);
        report();
      }
    };

    report();
    // Every worker ends before this does, so a resume never overlaps an earlier request.
    await Promise.all(Array.from({ length: concurrency }, work));
    checkAbort();
    if (failure) throw failure.error;

    await api.complete(uploadId);
    storage.removeItem(key);
    return { uploadId };
  };

  signal?.addEventListener('abort', forward, { once: true });
  try {
    return await run();
  } catch (error) {
    if (signal?.aborted) throw abortError();
    throw error;
  } finally {
    signal?.removeEventListener('abort', forward);
  }
};

/**
 * `POST /uploads/:id/complete` answers before the server has probed and stored the master
 * (spec 10.3): resolves once the session is `done`, so that what is shown next has the new master.
 */
export const waitStored = async ({
  status,
  uploadId,
  sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  intervalMs = 1000,
  limitMs = 10 * 60 * 1000,
}: {
  status: UploadApi['status'];
  uploadId: number;
  sleep?: (ms: number) => Promise<void>;
  intervalMs?: number;
  limitMs?: number;
}): Promise<void> => {
  let state = '';
  for (let waited = 0; waited < limitMs; waited += intervalMs) {
    if (waited > 0) await sleep(intervalMs);
    ({ status: state } = await status(uploadId));
    if (state === 'done') return;
    if (state === 'failed' || state === 'expired' || state === 'aborted') {
      throw new Error(`upload is ${state}`);
    }
  }
  throw new Error(`upload is still ${state}`);
};
