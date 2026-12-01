/** The HTTP client of the worker routes of the plugin (D21). */
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { PROTOCOL } from '../protocol';
import { PROCESSOR_VERSION } from '../version';

/** An answer with an error status; `message` is the one of the plugin's error envelope. */
export class HttpError extends Error {
  status: number;
  details?: unknown;

  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.details = details;
  }
}

/** The server could not be reached, also after the retries. */
export class NetworkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkError';
  }
}

/** Waits before retry 1 to 5. */
export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16000];

export interface Hello {
  plugin: string;
  protocol: { min: number; max: number };
  partBytes: number;
  leaseSeconds: number;
}

export interface ClaimResponse {
  job: unknown;
  lease: string;
  leaseSeconds: number;
}

export interface HeartbeatResponse {
  cancel: boolean;
  leaseSeconds: number;
  status?: string;
  /** Set on a final job: which outputs failed, or why the job failed. */
  error?: string;
}

export interface FileSession {
  uploadId: number;
  partBytes: number;
  receivedParts: number[];
  done: boolean;
}

export interface ClientOptions {
  /** Base URL of Strapi, without a trailing slash. */
  server: string;
  token: string;
  /** Waits before a retry; replaced by tests. It rejects when `signal` aborts. */
  retryDelay?: (ms: number, signal?: AbortSignal) => Promise<void>;
  signal?: AbortSignal;
  /** Retries after the first attempt; default: every step of RETRY_DELAYS_MS. */
  retries?: number;
}

const defaultDelay = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const retryable = (status: number) => status === 429 || status >= 500;

interface Request {
  method: 'GET' | 'POST' | 'PUT';
  path: string;
  json?: unknown;
  data?: Buffer;
  headers?: Record<string, string>;
}

export const createClient = ({
  server,
  token,
  retryDelay = defaultDelay,
  signal,
  retries = RETRY_DELAYS_MS.length,
}: ClientOptions) => {
  const base = `${server.replace(/\/+$/, '')}/api/sequences-video-kit/worker`;
  const processorId = hostname();

  const once = async ({ method, path, json, data, headers = {} }: Request): Promise<unknown> => {
    let response: Response;
    try {
      response = await fetch(`${base}${path}`, {
        method,
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'X-SVK-Protocol': String(PROTOCOL.max),
          'X-SVK-Processor': PROCESSOR_VERSION,
          'X-SVK-Processor-Id': processorId,
          ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(data === undefined ? {} : { 'Content-Type': 'application/octet-stream' }),
          ...headers,
        },
        body: json === undefined ? data : JSON.stringify(json),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      const cause = (error as { cause?: { message?: string } }).cause?.message;
      throw new NetworkError(`cannot reach ${server}: ${cause ?? (error as Error).message}`);
    }
    const text = await response.text();
    let body: unknown;
    try {
      body = text === '' ? undefined : JSON.parse(text);
    } catch {
      body = undefined;
    }
    if (!response.ok) {
      const envelope = (body as { error?: { message?: unknown; details?: unknown } } | undefined)
        ?.error;
      const message =
        typeof envelope?.message === 'string' ? envelope.message : `HTTP ${response.status}`;
      throw new HttpError(response.status, message, envelope?.details);
    }
    return body;
  };

  /** One request; network errors, 429 and 5xx are retried with the backoff. */
  const request = async (input: Request): Promise<unknown> => {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await once(input);
      } catch (error) {
        const again =
          error instanceof NetworkError || (error instanceof HttpError && retryable(error.status));
        if (!again || attempt >= retries) throw error;
        await retryDelay(RETRY_DELAYS_MS[attempt]!, signal);
        if (signal?.aborted) throw signal.reason ?? error;
      }
    }
  };

  const job = (id: string | number) => `/jobs/${id}`;

  return {
    hello: () => request({ method: 'GET', path: '/hello' }) as Promise<Hello>,
    claim: (body: {
      processorId: string;
      capabilities: { encoders: string[] };
      jobId?: string;
    }) => request({ method: 'POST', path: '/jobs/claim', json: body }) as Promise<ClaimResponse>,
    heartbeat: (id: string | number, body: Record<string, unknown>) =>
      request({
        method: 'POST',
        path: `${job(id)}/heartbeat`,
        json: body,
      }) as Promise<HeartbeatResponse>,
    fail: (id: string | number, body: Record<string, unknown>) =>
      request({ method: 'POST', path: `${job(id)}/fail`, json: body }),
    files: (id: string | number, body: Record<string, unknown>) =>
      request({ method: 'POST', path: `${job(id)}/files`, json: body }) as Promise<FileSession>,
    putPart: (
      id: string | number,
      uploadId: number,
      n: number,
      data: Buffer,
      lease: string
    ) =>
      request({
        method: 'PUT',
        path: `${job(id)}/files/${uploadId}/parts/${n}`,
        data,
        headers: {
          'X-SVK-Lease': lease,
          'X-Part-Sha256': createHash('sha256').update(data).digest('hex'),
        },
      }),
    completeFile: (id: string | number, uploadId: number, lease: string) =>
      request({
        method: 'POST',
        path: `${job(id)}/files/${uploadId}/complete`,
        json: { lease },
      }),
    complete: (id: string | number, body: Record<string, unknown>) =>
      request({ method: 'POST', path: `${job(id)}/complete`, json: body }) as Promise<{
        status: string;
      }>,
  };
};

export type WorkerClient = ReturnType<typeof createClient>;
