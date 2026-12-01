import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createClient, HttpError, NetworkError } from '../src/worker/client';
import { PROCESSOR_VERSION } from '../src/version';
import { hostname } from 'node:os';

const TOKEN = 'test-token-SECRET';

let server: Server;
let url: string;
let seen: { method: string; path: string; headers: IncomingHttpHeaders; body: string }[];
/** One reply per request; the last one repeats. */
let replies: { status: number; body?: unknown }[];

beforeEach(async () => {
  seen = [];
  replies = [{ status: 200, body: { ok: true } }];
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      seen.push({
        method: req.method ?? '',
        path: req.url ?? '',
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const reply = replies[Math.min(seen.length, replies.length) - 1]!;
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const delays: number[] = [];
const retryDelay = async (ms: number) => {
  delays.push(ms);
};
const make = (server = url) => {
  delays.length = 0;
  return createClient({ server, token: TOKEN, retryDelay });
};

describe('worker client', () => {
  it('sends the headers on every request and the token only as Authorization', async () => {
    const client = make(`${url}/`);
    await client.hello();
    await client.claim({ processorId: 'p', capabilities: { encoders: [] }, jobId: '7' });
    await client.putPart('7', 3, 2, Buffer.from('abc'), 'lease-1');

    expect(seen.map((r) => `${r.method} ${r.path}`)).toEqual([
      'GET /api/sequences-video-kit/worker/hello',
      'POST /api/sequences-video-kit/worker/jobs/claim',
      'PUT /api/sequences-video-kit/worker/jobs/7/files/3/parts/2',
    ]);
    for (const request of seen) {
      expect(request.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(request.headers['x-svk-protocol']).toBe('1');
      expect(request.headers['x-svk-processor']).toBe(PROCESSOR_VERSION);
      expect(request.headers['x-svk-processor-id']).toBe(hostname());
      const elsewhere = [
        request.path,
        request.body,
        ...Object.entries(request.headers)
          .filter(([name]) => name !== 'authorization')
          .map(([, value]) => String(value)),
      ];
      expect(elsewhere.join('\n')).not.toContain(TOKEN);
    }
    expect(seen[1]!.headers['content-type']).toContain('application/json');
    expect(seen[2]!.headers['content-type']).toBe('application/octet-stream');
    expect(seen[2]!.headers['x-svk-lease']).toBe('lease-1');
    expect(seen[2]!.body).toBe('abc');
  });

  it('retries a 503 with the backoff and then succeeds', async () => {
    replies = [{ status: 503 }, { status: 503 }, { status: 200, body: { plugin: '1' } }];
    const client = make();
    expect(await client.hello()).toEqual({ plugin: '1' });
    expect(seen).toHaveLength(3);
    expect(delays).toEqual([1000, 2000]);
  });

  it('gives up after 5 retries with the last HttpError', async () => {
    replies = [{ status: 429, body: { error: { message: 'slow down' } } }];
    await expect(make().hello()).rejects.toMatchObject({ status: 429, message: 'slow down' });
    expect(seen).toHaveLength(6);
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000]);
  });

  it('retries a network error and then raises a NetworkError', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const dead = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise((resolve) => closed.close(resolve));

    const client = make(dead);
    await expect(client.hello()).rejects.toBeInstanceOf(NetworkError);
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000]);
  });

  it('does not retry a 409 and carries the message and details of the envelope', async () => {
    replies = [
      {
        status: 409,
        body: { data: null, error: { status: 409, message: 'job 7 is done', details: { a: 1 } } },
      },
    ];
    const client = make();
    const error = await client.claim({ processorId: 'p', capabilities: { encoders: [] } }).catch((e) => e);
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({ status: 409, message: 'job 7 is done', details: { a: 1 } });
    expect(seen).toHaveLength(1);
    expect(delays).toEqual([]);
  });

  it('falls back to a generic message when there is no envelope', async () => {
    replies = [{ status: 404 }];
    const error = await make().hello().catch((e) => e);
    expect(error).toMatchObject({ status: 404 });
    expect(error.message).toContain('404');
  });
});
