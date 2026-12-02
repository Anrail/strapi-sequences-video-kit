import { existsSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { describeFile, writeBundle } from '../src/bundle';
import { main, type Deps } from '../src/cli';
import { CancelledError, SvkError } from '../src/errors';
import type { Tools } from '../src/ffmpeg/probe';
import type { Bundle, JobSpec } from '../src/protocol';
import { HEARTBEAT_MS, POLL_MS } from '../src/worker/run';
import { runDirOf } from '../src/worker/state';
import { FakeWorker, TOKEN } from './fake-worker';

const TMP = join(__dirname, '..', '.tmp');

const TOOLS: Tools = {
  ffmpeg: { ok: true, path: 'ffmpeg', version: '7.1' },
  ffprobe: { ok: true, path: 'ffprobe', version: '7.1' },
  encoders: { libx264: true, libx265: false, libwebp: true, aac: true },
};

const SPEC: JobSpec = {
  protocol: 1,
  jobId: '7',
  kind: 'sequence',
  source: {},
  outputs: [
    { id: 'poster', type: 'poster', maxWidth: 1920, smallWidth: 854, quality: 80 },
    { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 },
    {
      id: '2560-h264',
      type: 'af',
      maxWidth: 2560,
      codec: 'h264',
      crf: 23,
      gop: 12,
      chunkBytes: 262144,
    },
  ],
};

type EncodeJob = NonNullable<Deps['encodeJob']>;

/** Writes a small real bundle: poster 250 bytes (3 parts), fallback 120 bytes (2 parts). */
const fakeEncode = (): EncodeJob & ReturnType<typeof vi.fn> =>
  vi.fn(async ({ spec, outDir, emit, sourcePath }) => {
    emit?.({
      event: 'start',
      jobId: spec.jobId,
      outputs: ['poster'],
      processor: '0',
      ffmpeg: '7.1',
    });
    for (const [id, name, size] of [
      ['poster', 'poster.jpg', 250],
      ['fallback', 'fallback.mp4', 120],
    ] as const) {
      await mkdir(join(outDir, id), { recursive: true });
      await writeFile(join(outDir, id, name), Buffer.alloc(size, id.length));
      emit?.({ event: 'progress', output: id, stage: 'encode', percent: 50 });
    }
    const bundle: Bundle = {
      protocol: 1,
      jobId: spec.jobId,
      processor: '0.1.0',
      ffmpeg: '7.1',
      probe: { width: 1920, height: 1080, fps: 30, duration: 2, frames: 60, hasAudio: false },
      outputs: [
        {
          id: 'poster',
          type: 'poster',
          status: 'ok',
          files: [await describeFile(join(outDir, 'poster'), 'poster.jpg', 'poster')],
        },
        {
          id: 'fallback',
          type: 'mp4',
          status: 'ok',
          files: [await describeFile(join(outDir, 'fallback'), 'fallback.mp4', 'fallback')],
        },
        { id: '2560-h264', type: 'af', status: 'skipped', reason: 'wider than the source' },
      ],
    };
    const bundlePath = await writeBundle(outDir, bundle);
    void sourcePath;
    emit?.({ event: 'done', status: 'ok', bundle: bundlePath });
    return { bundle, bundlePath, status: 'ok' as const };
  });

const capture = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { out: { write: (s: string) => out.push(s) }, err: { write: (s: string) => err.push(s) } },
    out,
    err,
  };
};

const filesOf = async (dir: string): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesOf(path)));
    else found.push(path);
  }
  return found;
};

const treeText = async (dir: string): Promise<string> =>
  (await Promise.all((await filesOf(dir)).map((file) => readFile(file, 'latin1')))).join('\n');

let fake: FakeWorker;
let work: string;
const delays: number[] = [];

beforeEach(async () => {
  await mkdir(TMP, { recursive: true });
  work = await mkdtemp(join(TMP, 'run-'));
  fake = new FakeWorker(SPEC);
  await fake.start();
  vi.stubEnv('SVK_TOKEN', TOKEN);
  vi.stubEnv('SVK_SERVER', '');
  delays.length = 0;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fake.stop();
  await rm(work, { recursive: true, force: true });
});

interface RunOptions {
  args?: string[];
  deps?: Deps;
  json?: boolean;
}

const run = async ({ args = [], deps = {}, json = true }: RunOptions = {}) => {
  const c = capture();
  const argv = [
    'run',
    '--job',
    '7',
    '--server',
    fake.url,
    '--work-dir',
    work,
    ...(json ? ['--json'] : []),
    ...args,
  ];
  const code = await main(argv, c.io, {
    detectTools: async () => TOOLS,
    encodeJob: fakeEncode(),
    ...deps,
    worker: {
      retryDelay: async (ms) => void delays.push(ms),
      heartbeatMs: 20,
      pollMs: 5,
      ...deps.worker,
    },
  });
  const events = c.out
    .join('')
    .split('\n')
    .filter(Boolean)
    .map((line) => (json ? JSON.parse(line) : line));
  return { code, c, events, out: c.out.join(''), err: c.err.join('') };
};

const summaryOf = (events: Record<string, unknown>[]) => events[events.length - 1]!;
const runDir = () => runDirOf(work, fake.url, '7');

describe('svk run: a full run', () => {
  it('claims, downloads, encodes, uploads, completes, polls and prints the summary', async () => {
    const encodeJob = fakeEncode();
    const result = await run({ deps: { encodeJob } });
    expect(result.code).toBe(0);
    const names = result.events.map((e) => e.event);
    expect(names[0]).toBe('claim');
    expect(result.events[0]).toEqual({
      event: 'claim',
      jobId: '7',
      server: fake.url,
      resumed: false,
    });
    expect(names).toEqual(
      expect.arrayContaining(['start', 'progress', 'done', 'upload', 'publish'])
    );
    expect(result.events.filter((e) => e.event === 'upload')).toEqual([
      {
        event: 'upload',
        output: 'poster',
        name: 'poster.jpg',
        sentParts: 3,
        skippedParts: 0,
        totalParts: 3,
      },
      {
        event: 'upload',
        output: 'fallback',
        name: 'fallback.mp4',
        sentParts: 2,
        skippedParts: 0,
        totalParts: 2,
      },
    ]);
    expect(result.events.filter((e) => e.event === 'publish')).toEqual([
      { event: 'publish', status: 'publishing' },
      { event: 'publish', status: 'done' },
    ]);
    expect(summaryOf(result.events)).toEqual({
      event: 'summary',
      ok: true,
      exitCode: 0,
      jobId: '7',
      status: 'done',
      uploaded: { files: 2, sentParts: 5, skippedParts: 0 },
    });
    // The master came from source.url, without credentials, and the encode used the local copy.
    const sourceRequests = fake.calls(/master\.mp4/);
    expect(sourceRequests).toHaveLength(1);
    expect(sourceRequests[0]!.headers.authorization).toBeUndefined();
    expect(encodeJob.mock.calls[0]![0].sourcePath).toBe(join(runDir(), 'source'));
    expect(fake.calls(/\/files\/\d+\/complete/)).toHaveLength(2);
    // Final: the run directory is gone.
    expect(existsSync(runDir())).toBe(false);
    expect(delays).toEqual([]);
  });

  it('uses --source and downloads nothing', async () => {
    const source = join(work, 'master.mp4');
    await writeFile(source, 'local');
    const encodeJob = fakeEncode();
    const result = await run({ args: ['--source', source], deps: { encodeJob } });

    expect(result.code).toBe(0);
    expect(fake.calls(/master\.mp4/)).toHaveLength(0);
    expect(encodeJob.mock.calls[0]![0].sourcePath).toBe(source);
  });

  it('prints human lines on stderr and one summary line on stdout without --json', async () => {
    const result = await run({ json: false });
    expect(result.code).toBe(0);
    expect(result.out.trim().split('\n')).toHaveLength(1);
    expect(result.out).toMatch(/^job 7: done/);
    expect(result.err).toContain('uploaded poster/poster.jpg');
    expect(result.err).not.toContain('{');
  });

  it('keeps the summary as the last stdout line and only NDJSON on stdout', async () => {
    const result = await run();
    for (const line of result.out.trim().split('\n')) expect(() => JSON.parse(line)).not.toThrow();
    expect(summaryOf(result.events).event).toBe('summary');
    expect(result.events.filter((e) => e.event === 'summary')).toHaveLength(1);
  });

  it('exits 0 on partial and 2 when the publish ends failed', async () => {
    fake.finalStatus = 'partial';
    fake.finalError = '1920-h265: not stored';
    const partial = await run();
    expect(partial.code).toBe(0);
    expect(summaryOf(partial.events)).toMatchObject({
      ok: true,
      status: 'partial',
      message: 'some outputs failed: 1920-h265: not stored',
    });
    expect(existsSync(runDir())).toBe(false);

    await fake.stop();
    fake = new FakeWorker(SPEC);
    await fake.start();
    fake.finalStatus = 'failed';
    fake.finalError = 'the bundle holds no output to publish';
    const failed = await run();
    expect(failed.code).toBe(2);
    expect(summaryOf(failed.events)).toMatchObject({
      ok: false,
      exitCode: 2,
      status: 'failed',
      message: 'the job failed on the server: the bundle holds no output to publish',
    });
    expect(existsSync(runDir())).toBe(true);
  });

  it('writes lease.json with mode 0600 and spec.json while the job runs', async () => {
    let lease: { lease: string; jobId: string; server: string } | undefined;
    let mode = 0;
    const encodeJob = vi.fn(async (input: Parameters<EncodeJob>[0]) => {
      lease = JSON.parse(await readFile(join(runDir(), 'lease.json'), 'utf8'));
      mode = statSync(join(runDir(), 'lease.json')).mode & 0o777;
      expect(JSON.parse(await readFile(join(runDir(), 'spec.json'), 'utf8')).jobId).toBe('7');
      return fakeEncode()(input);
    });
    expect((await run({ deps: { encodeJob } })).code).toBe(0);
    expect(lease).toEqual({ lease: 'lease-0123456789abcdef', jobId: '7', server: fake.url });
    if (process.platform !== 'win32') expect(mode).toBe(0o600);
  });

  it('sends heartbeats with stage, progress and a log tail, every 10 s by default', async () => {
    expect(HEARTBEAT_MS).toBe(10_000);
    expect(POLL_MS).toBe(2_000);
    const encodeJob = vi.fn(async (input: Parameters<EncodeJob>[0]) => {
      const result = await fakeEncode()(input);
      await new Promise((resolve) => setTimeout(resolve, 120));
      return result;
    });
    await run({ deps: { encodeJob } });

    const beats = fake.json(/\/heartbeat/);
    const encoding = beats.filter((b) => b.stage === 'encoding');
    expect(encoding.length).toBeGreaterThanOrEqual(3);
    const last = encoding[encoding.length - 1]!;
    expect(last.lease).toBe('lease-0123456789abcdef');
    expect(last.progress).toEqual({ output: 'fallback', percent: 50 });
    expect(String(last.logTail)).toContain('fallback encode 50%');
    expect(String(last.logTail).length).toBeLessThanOrEqual(8192);
    expect(beats.filter((b) => b.stage === 'publishing').length).toBeGreaterThanOrEqual(3);
  });
});

describe('svk run: the token', () => {
  it('appears nowhere but in the Authorization header', async () => {
    let seenInEncode = '';
    const encodeJob = vi.fn(async (input: Parameters<EncodeJob>[0]) => {
      seenInEncode = await treeText(runDir());
      input.emit?.({ event: 'log', level: 'info', message: `token ${TOKEN} leaked` });
      return fakeEncode()(input);
    });
    const result = await run({ deps: { encodeJob } });

    expect(result.code).toBe(0);
    expect(result.out).not.toContain(TOKEN);
    expect(result.err).not.toContain(TOKEN);
    expect(seenInEncode).not.toContain(TOKEN);
    for (const request of fake.requests.filter((r) => !/master\.mp4/.test(r.path))) {
      expect(request.body).not.toContain(TOKEN);
      expect(request.path).not.toContain(TOKEN);
    }
  });

  it('is absent from the kept run directory after a failure', async () => {
    const encodeJob = vi.fn(async () => {
      throw new SvkError(`boom ${TOKEN}`, { retryable: true });
    });
    const result = await run({ deps: { encodeJob } });
    expect(result.code).toBe(1);
    expect(result.out + result.err).not.toContain(TOKEN);
    expect(JSON.stringify(fake.failedCall)).not.toContain(TOKEN);
    expect(await treeText(runDir())).not.toContain(TOKEN);
  });

  it('is read from --token-file, trimmed', async () => {
    vi.stubEnv('SVK_TOKEN', '');
    const file = join(work, 'token.txt');
    await writeFile(file, `${TOKEN}\n`, { mode: 0o600 });
    const result = await run({ args: ['--token-file', file] });
    expect(result.code).toBe(0);
  });

  it.skipIf(process.platform === 'win32')('refuses a token file that others can read', async () => {
    const file = join(work, 'token.txt');
    await writeFile(file, TOKEN, { mode: 0o644 });
    const result = await run({ args: ['--token-file', file] });
    expect(result.code).toBe(3);
    expect(summaryOf(result.events)).toMatchObject({ status: 'setup-error' });
    expect(fake.requests).toHaveLength(0);
  });

  it('exits 3 naming SVK_TOKEN when there is none', async () => {
    vi.stubEnv('SVK_TOKEN', '');
    const result = await run();
    expect(result.code).toBe(3);
    expect(String(summaryOf(result.events).message)).toContain('SVK_TOKEN');
    expect(fake.requests).toHaveLength(0);
  });
});

describe('svk run: setup and claim failures', () => {
  it.each([401, 403, 426])('exits 3 when hello answers %i', async (status) => {
    fake.helloStatus = status;
    const result = await run();
    expect(result.code).toBe(3);
    expect(summaryOf(result.events)).toMatchObject({
      ok: false,
      exitCode: 3,
      status: 'setup-error',
    });
    expect(fake.calls(/claim/)).toHaveLength(0);
  });

  it('exits 3 when libx264 is missing', async () => {
    const detectTools = async () => ({ ...TOOLS, encoders: { ...TOOLS.encoders, libx264: false } });
    const result = await run({ deps: { detectTools } });
    expect(result.code).toBe(3);
    expect(fake.requests).toHaveLength(0);
  });

  it('exits 3 before encoding when libwebp is missing and the job has a poster', async () => {
    const detectTools = async () => ({ ...TOOLS, encoders: { ...TOOLS.encoders, libwebp: false } });
    const encodeJob = fakeEncode();
    const result = await run({ deps: { detectTools, encodeJob } });
    expect(result.code).toBe(3);
    expect(summaryOf(result.events)).toMatchObject({ status: 'setup-error' });
    expect(summaryOf(result.events).message).toContain('libwebp');
    expect(encodeJob).not.toHaveBeenCalled();
  });

  it('exits 3 when ffmpeg is missing', async () => {
    const detectTools = async () => ({ ...TOOLS, ffmpeg: { ok: false, path: 'ffmpeg' } });
    expect((await run({ deps: { detectTools } })).code).toBe(3);
  });

  it.each([409, 404])('exits 4 when the claim answers %i', async (status) => {
    fake.claimStatus = status;
    const result = await run();
    expect(result.code).toBe(4);
    expect(summaryOf(result.events)).toMatchObject({ exitCode: 4, status: 'not-claimable' });
  });

  it('retries a 5xx five times and exits 1', async () => {
    fake.helloStatus = 503;
    const result = await run();
    expect(result.code).toBe(1);
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16000]);
    expect(summaryOf(result.events)).toMatchObject({ exitCode: 1, status: 'retryable-error' });
  });

  it('exits 1 on a network error', async () => {
    const dead = fake.url;
    await fake.stop();
    const c = capture();
    const code = await main(
      ['run', '--job', '7', '--server', dead, '--work-dir', work, '--json'],
      c.io,
      {
        detectTools: async () => TOOLS,
        worker: { retryDelay: async (ms) => void delays.push(ms) },
      }
    );
    expect(code).toBe(1);
    expect(delays).toHaveLength(5);
    fake = new FakeWorker(SPEC);
    await fake.start();
  });
});

describe('svk run: encode failures', () => {
  it('calls fail with retryable false and exits 2 on a permanent error', async () => {
    const encodeJob = vi.fn(async () => {
      throw new SvkError('unreadable source', { retryable: false });
    });
    fake.partBytes = 100;
    const result = await run({ deps: { encodeJob } });

    expect(result.code).toBe(2);
    expect(fake.failedCall).toMatchObject({
      lease: 'lease-0123456789abcdef',
      error: 'unreadable source',
      retryable: false,
    });
    expect(typeof fake.failedCall!.logTail).toBe('string');
    expect(summaryOf(result.events)).toMatchObject({ exitCode: 2, status: 'failed' });
    expect(existsSync(runDir())).toBe(true);
  });

  it('calls fail with retryable true and exits 1 on a retryable error', async () => {
    const encodeJob = vi.fn(async () => {
      throw new SvkError('ffmpeg crashed', { retryable: true });
    });
    const result = await run({ deps: { encodeJob } });
    expect(result.code).toBe(1);
    expect(fake.failedCall).toMatchObject({ retryable: true });
    expect(summaryOf(result.events)).toMatchObject({ exitCode: 1, status: 'retryable-error' });
    expect(existsSync(runDir())).toBe(true);
  });

  it('exits 130 without fail when a heartbeat says cancel and the encode is aborted', async () => {
    fake.cancelAfterBeats = 1;
    let aborted = false;
    const encodeJob = vi.fn(async ({ signal }: Parameters<EncodeJob>[0]) => {
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      aborted = true;
      throw new CancelledError();
    });
    const result = await run({ deps: { encodeJob } });

    expect(aborted).toBe(true);
    expect(result.code).toBe(130);
    expect(fake.failedCall).toBeNull();
    expect(summaryOf(result.events)).toMatchObject({ exitCode: 130, status: 'cancelled' });
    expect(existsSync(runDir())).toBe(false);
  });

  it('exits 1 as lease-lost when a heartbeat answers 410 during the encode', async () => {
    let beats = 0;
    const encodeJob = vi.fn(async ({ signal }: Parameters<EncodeJob>[0]) => {
      fake.heartbeat410 = true;
      beats += 1;
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      throw new CancelledError();
    });
    const result = await run({ deps: { encodeJob } });
    expect(beats).toBe(1);
    expect(result.code).toBe(1);
    expect(fake.failedCall).toBeNull();
    expect(summaryOf(result.events)).toMatchObject({ status: 'lease-lost' });
    expect(existsSync(runDir())).toBe(true);
  });
});

describe('svk run: resume', () => {
  it('resumes after an abort, sends only the missing parts and does not encode again', async () => {
    const encodeJob = fakeEncode();
    const controller = new AbortController();
    fake.stallAfterParts = 4;
    const first = run({ deps: { encodeJob, signal: controller.signal } });
    await fake.stalled;
    controller.abort();
    const interrupted = await first;

    expect(interrupted.code).toBe(130);
    expect(summaryOf(interrupted.events)).toMatchObject({ exitCode: 130, status: 'interrupted' });
    expect(existsSync(join(runDir(), 'lease.json'))).toBe(true);
    expect(fake.failedCall).toBeNull();
    expect(fake.calls(/\/jobs\/7\/complete$/)).toHaveLength(0);
    expect(encodeJob).toHaveBeenCalledTimes(1);
    const partsBefore = fake.partsReceived();
    expect(partsBefore).toBe(4);

    fake.stallAfterParts = null;
    const beatsBefore = fake.beats;
    const sentBefore = fake.calls(/parts\/\d+$/).length;
    const second = await run({ deps: { encodeJob } });

    expect(second.code).toBe(0);
    expect(encodeJob).toHaveBeenCalledTimes(1);
    expect(fake.calls(/\/jobs\/claim/)).toHaveLength(1);
    expect(fake.beats).toBeGreaterThan(beatsBefore);
    expect(second.events[0]).toMatchObject({ event: 'claim', resumed: true });
    expect(fake.calls(/parts\/\d+$/).length - sentBefore).toBe(1 + 0); // part 5 only, 4 stored
    const uploads = second.events.filter((e) => e.event === 'upload');
    expect(uploads.map((u) => u.skippedParts)).toEqual([3, 1]);
    expect(uploads.map((u) => u.sentParts)).toEqual([0, 1]);
    expect(second.events.some((e) => e.event === 'log' && /reus/i.test(String(e.message)))).toBe(
      true
    );
    expect(summaryOf(second.events)).toMatchObject({
      uploaded: { files: 2, sentParts: 1, skippedParts: 4 },
    });
    expect(existsSync(runDir())).toBe(false);
  });

  it('encodes again when a file of the saved bundle changed', async () => {
    const encodeJob = fakeEncode();
    const controller = new AbortController();
    fake.stallAfterParts = 1;
    const first = run({ deps: { encodeJob, signal: controller.signal } });
    await fake.stalled;
    controller.abort();
    await first;

    await writeFile(join(runDir(), 'bundle', 'poster', 'poster.jpg'), 'tampered');
    fake.stallAfterParts = null;
    const second = await run({ deps: { encodeJob } });
    expect(second.code).toBe(0);
    expect(encodeJob).toHaveBeenCalledTimes(2);
  });

  it('claims again when the saved lease is answered 410', async () => {
    await mkdir(runDir(), { recursive: true });
    await writeFile(
      join(runDir(), 'lease.json'),
      JSON.stringify({ lease: 'stale', jobId: '7', server: fake.url })
    );
    const result = await run();

    expect(result.code).toBe(0);
    expect(fake.calls(/\/heartbeat/)[0]!.body).toContain('stale');
    expect(fake.calls(/\/jobs\/claim/)).toHaveLength(1);
    expect(result.events[0]).toMatchObject({ event: 'claim', resumed: false });
  });
});

describe('svk run: upload and complete retries', () => {
  it('sends a file again once after a 400 on its completion', async () => {
    fake.badFileCompletes = 1;
    const result = await run();
    expect(result.code).toBe(0);
    expect(fake.calls(/parts\/\d+$/)).toHaveLength(3 + 3 + 2);
  });

  it('exits 1 after a second 400', async () => {
    fake.badFileCompletes = 2;
    const result = await run();
    expect(result.code).toBe(1);
    expect(summaryOf(result.events)).toMatchObject({ status: 'retryable-error' });
    expect(fake.calls(/\/jobs\/7\/complete$/)).toHaveLength(0);
  });

  it('uploads the files listed by a 422 again and completes once more', async () => {
    fake.missingCompletes = 1;
    const result = await run();
    expect(result.code).toBe(0);
    expect(fake.calls(/\/jobs\/7\/complete$/)).toHaveLength(2);
    expect(fake.calls(/parts\/\d+$/)).toHaveLength(5 + 5);
  });

  it('exits 1 after a second 422', async () => {
    fake.missingCompletes = 2;
    const result = await run();
    expect(result.code).toBe(1);
    expect(fake.calls(/\/jobs\/7\/complete$/)).toHaveLength(2);
  });
});
