/** A fake worker API on a local http server (D21), with switches for the failures a client meets. */
import { createHash } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { JobSpec } from '../src/protocol';

export const TOKEN = 'test-token-SECRET';

export interface Recorded {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: string;
}

interface Session {
  id: number;
  output: string;
  name: string;
  sha256: string;
  bytes: number;
  parts: Map<number, Buffer>;
  done: boolean;
}

export type FinalStatus = 'done' | 'partial' | 'failed';

export class FakeWorker {
  server: Server;
  url = '';
  requests: Recorded[] = [];
  sourceBody = Buffer.from('fake master video');
  partBytes = 100;
  lease: string | null = null;
  status = 'queued';
  finalStatus: FinalStatus = 'done';
  /** The job's error the final heartbeat reports. */
  finalError: string | null = null;
  /** Heartbeats of the publishing status before the final one. */
  publishingBeats = 2;
  sessions: Session[] = [];
  private nextId = 1;
  private beatsPublishing = 0;
  private partsSeen = 0;

  // Switches.
  helloStatus = 200;
  claimStatus = 200;
  /** The next heartbeat answers 410. */
  heartbeat410 = false;
  /** Every heartbeat after this many answers cancel: true; null for never. */
  cancelAfterBeats: number | null = null;
  /** The part request after this many received parts never gets an answer. */
  stallAfterParts: number | null = null;
  stalled: Promise<void>;
  private markStalled: () => void = () => {};
  /** Answers 400 to this many file completions. */
  badFileCompletes = 0;
  /** Answers 422 to this many job completions, listing every file. */
  missingCompletes = 0;
  failedCall: Record<string, unknown> | null = null;
  beats = 0;

  constructor(public spec: JobSpec) {
    this.stalled = new Promise((resolve) => {
      this.markStalled = resolve;
    });
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        void this.handle(req.method ?? '', req.url ?? '', req.headers, Buffer.concat(chunks), res);
      });
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    this.spec = {
      ...this.spec,
      source: { url: `${this.url}/master.mp4`, bytes: this.sourceBody.length },
    };
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
  }

  calls(path: RegExp): Recorded[] {
    return this.requests.filter((request) => path.test(request.path));
  }

  json(path: RegExp): Record<string, unknown>[] {
    return this.calls(path).map((request) => JSON.parse(request.body || '{}'));
  }

  partsReceived(): number {
    return this.sessions.reduce((sum, session) => sum + session.parts.size, 0);
  }

  private async handle(
    method: string,
    path: string,
    headers: IncomingHttpHeaders,
    body: Buffer,
    res: import('node:http').ServerResponse
  ): Promise<void> {
    this.requests.push({ method, path, headers, body: body.toString('utf8') });
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    const error = (status: number, message: string, details?: unknown) =>
      send(status, { data: null, error: { status, name: 'Error', message, details } });

    if (path === '/master.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      res.end(this.sourceBody);
      return;
    }
    if (headers.authorization !== `Bearer ${TOKEN}`) return error(401, 'Missing or invalid credentials');
    if (headers['x-svk-protocol'] !== '1') return error(426, 'upgrade');

    const route = path.replace('/api/sequences-video-kit/worker', '');
    const input = body.length > 0 && method !== 'PUT' ? JSON.parse(body.toString('utf8')) : {};

    if (method === 'GET' && route === '/hello') {
      if (this.helloStatus !== 200) return error(this.helloStatus, `hello ${this.helloStatus}`);
      return send(200, { plugin: '0.1.0', protocol: { min: 1, max: 1 }, partBytes: this.partBytes, leaseSeconds: 60 });
    }
    if (route === '/jobs/claim') {
      if (this.claimStatus !== 200) return error(this.claimStatus, `claim ${this.claimStatus}`);
      if (this.status !== 'queued') return error(409, `job is ${this.status}`);
      this.lease = 'lease-0123456789abcdef';
      this.status = 'claimed';
      return send(200, { job: this.spec, lease: this.lease, leaseSeconds: 60 });
    }

    const match = /^\/jobs\/(\d+)\/(.+)$/.exec(route);
    if (!match) return error(404, 'not found');
    const rest = match[2]!;
    const lease = (input.lease as string | undefined) ?? (headers['x-svk-lease'] as string);
    if (lease !== this.lease) return error(410, 'the lease is not held by this worker any more');

    if (rest === 'heartbeat') {
      this.beats += 1;
      if (this.heartbeat410) {
        this.heartbeat410 = false;
        this.lease = null;
        this.status = 'queued';
        return error(410, 'the lease is not held by this worker any more');
      }
      if (this.cancelAfterBeats !== null && this.beats > this.cancelAfterBeats) {
        this.status = 'cancelled';
        return send(200, { cancel: true, leaseSeconds: 60, status: 'cancelled' });
      }
      if (['claimed', 'encoding'].includes(this.status) && input.stage === 'encoding') this.status = 'encoding';
      if (['claimed', 'encoding', 'uploading'].includes(this.status) && input.stage === 'uploading') this.status = 'uploading';
      if (this.status === 'publishing') {
        this.beatsPublishing += 1;
        if (this.beatsPublishing > this.publishingBeats) this.status = this.finalStatus;
      }
      const final = ['done', 'partial', 'failed', 'cancelled'].includes(this.status);
      return send(200, {
        cancel: false,
        leaseSeconds: 60,
        status: this.status,
        ...(final && this.finalError ? { error: this.finalError } : {}),
      });
    }
    if (rest === 'fail') {
      this.failedCall = input;
      this.status = input.retryable ? 'queued' : 'failed';
      if (input.retryable) this.lease = null;
      return send(200, { status: this.status });
    }
    if (rest === 'files') {
      let session = this.sessions.find(
        (s) => s.output === input.output && s.name === input.name && s.sha256 === input.sha256
      );
      if (!session) {
        session = {
          id: this.nextId++,
          output: input.output,
          name: input.name,
          sha256: input.sha256,
          bytes: input.bytes,
          parts: new Map(),
          done: false,
        };
        this.sessions.push(session);
      }
      const total = Math.ceil(session.bytes / this.partBytes);
      const receivedParts = session.done
        ? Array.from({ length: total }, (_, n) => n)
        : [...session.parts.keys()].sort((a, b) => a - b);
      return send(200, { uploadId: session.id, partBytes: this.partBytes, receivedParts, done: session.done });
    }
    const part = /^files\/(\d+)\/parts\/(\d+)$/.exec(rest);
    if (part && method === 'PUT') {
      if (this.stallAfterParts !== null && this.partsSeen >= this.stallAfterParts) {
        this.markStalled();
        return; // never answered
      }
      this.partsSeen += 1;
      this.sessions.find((s) => s.id === Number(part[1]))!.parts.set(Number(part[2]), body);
      return send(200, { ok: true });
    }
    const fileComplete = /^files\/(\d+)\/complete$/.exec(rest);
    if (fileComplete) {
      const session = this.sessions.find((s) => s.id === Number(fileComplete[1]))!;
      const total = Math.ceil(session.bytes / this.partBytes);
      const missingParts = Array.from({ length: total }, (_, n) => n).filter((n) => !session.parts.has(n));
      if (missingParts.length > 0) return error(409, 'missing parts', { missingParts });
      const data = Buffer.concat([...session.parts.entries()].sort((a, b) => a[0] - b[0]).map((e) => e[1]));
      if (this.badFileCompletes > 0 || createHash('sha256').update(data).digest('hex') !== session.sha256) {
        this.badFileCompletes = Math.max(0, this.badFileCompletes - 1);
        session.parts.clear();
        return error(400, 'the sha256 of the file does not match; send it again');
      }
      session.done = true;
      return send(200, { ok: true });
    }
    if (rest === 'complete') {
      if (this.missingCompletes > 0) {
        this.missingCompletes -= 1;
        const missing = this.sessions.map((s) => ({ output: s.output, name: s.name }));
        this.sessions = [];
        return error(422, 'the bundle names files that were not uploaded', { missing });
      }
      this.status = 'publishing';
      this.beatsPublishing = 0;
      return send(202, { status: 'publishing' });
    }
    return error(404, 'not found');
  }
}
