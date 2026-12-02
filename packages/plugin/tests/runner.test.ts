import { EventEmitter } from 'node:events';
import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import type { Bundle, BundleOutput } from 'sequences-video-kit-processor/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import bootstrap from '../server/src/bootstrap';
import { JOB_UID } from '../server/src/constants';
import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { createStore } from '../server/src/core/upload-store';
import destroy from '../server/src/destroy';
import runnerService from '../server/src/services/runner';
import { makeStrapi, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const START = Date.parse('2026-12-01T12:00:00.000Z');
const SHA = 'a'.repeat(64);

/** Real time passes here even while a test fakes the timers. */
const realTimeout = global.setTimeout;
const settle = () => new Promise((done) => realTimeout(done, 40));

class FakeChild extends EventEmitter {
  pid = 100;
  stdout = new PassThrough();
  stderr = new PassThrough();
  kill = vi.fn((_signal?: string) => true);
  exited = false;

  line(event: Row) {
    this.stdout.write(`${JSON.stringify(event)}\n`);
  }

  progress(percent: number) {
    this.line({ event: 'progress', output: 'poster', stage: 'encode', percent });
  }

  /** Like a ChildProcess: `close` comes after both streams have been read. */
  exit(code: number | null, signal: string | null = null) {
    if (this.exited) return;
    this.exited = true;
    const read = Promise.all([finished(this.stdout), finished(this.stderr)]);
    this.stdout.end();
    this.stderr.end();
    void read.then(() => this.emit('close', code, signal));
  }
}

let workDir: string;
let contexts: ReturnType<typeof setup>[];

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'runner-'));
  contexts = [];
});

afterEach(async () => {
  vi.useRealTimers();
  for (const { runner, children } of contexts) {
    const stopped = runner.stop();
    for (const child of children) child.exit(130);
    await stopped;
  }
  await settle();
  await promises.rm(workDir, { recursive: true, force: true, maxRetries: 3 });
});

const jobDir = (id: number, ...parts: string[]) => join(workDir, 'jobs', String(id), ...parts);

const exists = (path: string) =>
  promises.access(path).then(
    () => true,
    () => false
  );

const setup = ({ maxAttempts = 3 }: { maxAttempts?: number } = {}) => {
  const fake = makeStrapi({
    pluginConfig: {
      workDir,
      processorCommand: ['node', 'svk.js'],
      ffmpegPath: '/opt/ffmpeg',
      ffprobePath: '/opt/ffprobe',
      maxAttempts,
    },
  });
  fake.strapi.dirs = { app: { root: resolve('/srv/app') } };

  // The default of the content type, which the database applies.
  const query = fake.query(JOB_UID);
  const create = query.create.getMockImplementation()!;
  query.create.mockImplementation(async ({ data }) =>
    create({ data: { cancelRequested: false, ...data } })
  );

  const children: FakeChild[] = [];
  const spawn = vi.fn((_file: string, _args: string[], _options: Row) => {
    const child = new FakeChild();
    children.push(child);
    return child;
  });

  const status = vi.fn(async (): Promise<Row> => ({
    protocolOk: true,
    processor: { ok: true, protocol: { min: 1, max: 1 } },
  }));
  /** Publishes every `ok` output and gives the asset a live variant for each. */
  const publish = vi.fn(async ({ asset, bundle }: Row) => {
    const published: string[] = bundle.outputs
      .filter((output: BundleOutput) => output.status === 'ok')
      .map((output: BundleOutput) => output.id);
    const row = fake.tables.assets.find((item) => item.id === asset.id)!;
    row.variants = [...row.variants, ...published.map((outputId) => ({ outputId }))];
    return { published, failed: [] as { id: string; error: string }[] };
  });
  const finaliseMaster = vi.fn(async (_id: number) => {});
  const settings = structuredClone(DEFAULT_SETTINGS);

  fake.services.settings = { get: vi.fn(async () => settings) };
  fake.services.status = { status };
  fake.services.publisher = { publish };
  fake.services.assets = { finaliseMaster };

  const clock = { time: START };
  const runner = runnerService({ strapi: fake.strapi, spawn, now: () => clock.time });
  fake.services.runner = runner;

  /** A queued job with its asset. */
  const addJob = (id: number, data: Row = {}, asset: Row = {}) => {
    const assetId = data.assetId ?? id;
    if (!fake.tables.assets.some((row) => row.id === assetId)) {
      fake.tables.assets.push({
        id: assetId,
        kind: 'sequence',
        status: 'queued',
        error: null,
        variants: [],
        common: { fps: 30 },
        ...asset,
      });
    }
    const job: Row = {
      id,
      assetId,
      kind: 'sequence',
      status: 'queued',
      mode: 'server',
      priority: 0,
      attempts: 0,
      cancelRequested: false,
      createdAt: new Date(START - 100000 + id * 1000),
      spec: {
        protocol: 1,
        jobId: String(id),
        kind: 'sequence',
        source: { url: 'https://cdn.example/master.mov' },
        common: { fps: 30 },
        outputs: [{ id: 'poster', type: 'poster', time: 0 }],
        limits: { threads: 0, nice: 19 },
      },
      ...data,
    };
    fake.tables.jobs.push(job);
    return job;
  };

  const job = (id: number) => fake.tables.jobs.find((row) => row.id === id)!;
  const asset = (id: number) => fake.tables.assets.find((row) => row.id === id)!;

  /** The n-th child, once it has been spawned. */
  const spawned = async (n = 1) => {
    await vi.waitFor(() => expect(children.length).toBeGreaterThanOrEqual(n));
    return children[n - 1];
  };

  /** The job has reached the status and, when it is final, its directory is gone. */
  const reaches = (id: number, expected: string) =>
    vi.waitFor(async () => {
      expect(job(id).status).toBe(expected);
      if (expected !== 'queued') expect(await exists(jobDir(id))).toBe(false);
    });

  const context = {
    ...fake,
    runner,
    children,
    spawn,
    status,
    publish,
    finaliseMaster,
    settings,
    clock,
    addJob,
    job,
    asset,
    spawned,
    reaches,
  };
  contexts.push(context);
  return context;
};

const output = (id: string, status: BundleOutput['status'] = 'ok'): BundleOutput =>
  status === 'ok'
    ? {
        id,
        type: 'poster',
        status,
        files: [{ name: 'poster.jpg', role: 'poster', bytes: 1, sha256: SHA }],
      }
    : { id, type: 'poster', status, reason: `${id} broke` };

const bundleOf = (jobId: number, outputs = [output('poster')]): Bundle => ({
  protocol: 1,
  jobId: String(jobId),
  processor: '0.1.0',
  ffmpeg: '7.1',
  probe: { width: 1920, height: 1080, fps: 30, duration: 2, frames: 60, hasAudio: false },
  outputs,
});

const writeBundle = async (jobId: number, content: unknown = bundleOf(jobId)) => {
  await promises.mkdir(jobDir(jobId, 'bundle'), { recursive: true });
  await promises.writeFile(
    jobDir(jobId, 'bundle', 'bundle.json'),
    typeof content === 'string' ? content : JSON.stringify(content)
  );
};

const writeSource = async (jobId: number) => {
  await promises.mkdir(jobDir(jobId), { recursive: true });
  await promises.writeFile(jobDir(jobId, 'source'), 'master');
};

const argv = (id: number, source = false) => [
  'svk.js',
  'encode',
  '--spec',
  jobDir(id, 'spec.json'),
  '--out',
  jobDir(id, 'bundle'),
  ...(source ? ['--source', jobDir(id, 'source')] : []),
  '--progress',
  'ndjson',
];

/** The id of the job a spawned argv belongs to. */
const jobOf = (call: unknown[]) => {
  const args = call[1] as string[];
  return Number(args[args.indexOf('--spec') + 1].split(/[/\\]/).at(-2));
};

describe('the queue', () => {
  it('runs one job at a time', async () => {
    const { runner, addJob, spawned, spawn } = setup();
    addJob(1);
    addJob(2);

    runner.start();
    const first = await spawned(1);
    runner.wake();
    runner.wake();
    await settle();
    expect(spawn).toHaveBeenCalledTimes(1);

    first.exit(2);
    await spawned(2);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('takes jobs by priority and then by creation time', async () => {
    const { runner, addJob, spawned, spawn } = setup();
    addJob(1, { priority: 2, createdAt: new Date(START - 5000) });
    addJob(2, { priority: 0, createdAt: new Date(START - 1000) });
    addJob(3, { priority: 0, createdAt: new Date(START - 3000) });

    runner.start();
    for (const n of [1, 2, 3]) (await spawned(n)).exit(2);

    expect(spawn.mock.calls.map(jobOf)).toEqual([3, 2, 1]);
  });

  it('leaves jobs of other modes, cancelled ones and finished ones alone', async () => {
    const { runner, addJob, spawn } = setup();
    addJob(1, { mode: 'remote' });
    addJob(2, { mode: 'local-cli' });
    addJob(3, { cancelRequested: true });
    addJob(4, { status: 'done' });

    runner.start();
    await settle();

    expect(spawn).not.toHaveBeenCalled();
  });

  it('polls every 2 s', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { runner, addJob, spawn, spawned } = setup();
    runner.start();
    await settle();
    addJob(1);

    vi.advanceTimersByTime(1999);
    await settle();
    expect(spawn).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await spawned(1);
  });

  it('is woken by enqueue', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { runner, tables, spawn } = setup();
    tables.assets.push({ id: 1, kind: 'sequence', variants: [], common: { fps: 30 } });
    runner.start();
    await settle();

    await runner.enqueue({
      assetId: 1,
      outputs: [{ id: 'poster', type: 'poster' }],
      priority: 0,
      sourceUrl: 'https://cdn.example/master.mov',
    });

    // Polls instead of a fixed pause: the full suite under load can take longer than 40 ms.
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(1), { timeout: 2000 });
  });

  it('does nothing on wake before it was started', async () => {
    const { runner, addJob, spawn } = setup();
    addJob(1);

    runner.wake();
    await settle();

    expect(spawn).not.toHaveBeenCalled();
  });

  it('waits while the master of the asset is still being stored', async () => {
    const { runner, addJob, tables, spawn, spawned } = setup();
    runner.start();
    await settle();
    tables.sessions.push({ id: 5, purpose: 'master', assetId: 1, status: 'storing' });
    addJob(1);
    addJob(2);

    runner.wake();
    const child = await spawned(1);
    expect(jobOf(spawn.mock.calls[0])).toBe(2);
    child.exit(2);
    await settle();
    expect(spawn).toHaveBeenCalledTimes(1);

    tables.sessions[0].status = 'done';
    runner.wake();
    await spawned(2);
    expect(jobOf(spawn.mock.calls[1])).toBe(1);
  });

  it('does not take a job that has no spec yet', async () => {
    const { runner, addJob, spawn } = setup();
    addJob(1, { spec: null });

    runner.start();
    await settle();

    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('the processor run', () => {
  it('writes the spec and spawns svk without a source', async () => {
    const { runner, addJob, spawn, spawned, job, asset } = setup();
    addJob(1);

    runner.start();
    await spawned();

    expect(spawn).toHaveBeenCalledWith(
      'node',
      argv(1),
      expect.objectContaining({
        env: { ...process.env, SVK_FFMPEG: '/opt/ffmpeg', SVK_FFPROBE: '/opt/ffprobe' },
        windowsHide: true,
      })
    );
    expect(spawn.mock.calls[0][2].shell).toBeFalsy();
    const spec = JSON.parse(await promises.readFile(jobDir(1, 'spec.json'), 'utf8'));
    expect(spec).toEqual(job(1).spec);
    expect(job(1)).toMatchObject({ status: 'encoding', startedAt: new Date(START) });
    expect(asset(1).status).toBe('processing');
  });

  it('passes the source of the job when the file exists', async () => {
    const { runner, addJob, spawn, spawned } = setup();
    addJob(1);
    await writeSource(1);

    runner.start();
    await spawned();

    expect(spawn.mock.calls[0][1]).toEqual(argv(1, true));
  });

  it('empties a leftover bundle directory first', async () => {
    const { runner, addJob, spawned } = setup();
    addJob(1);
    await writeBundle(1);

    runner.start();
    await spawned();

    expect(await promises.readdir(jobDir(1, 'bundle'))).toEqual([]);
  });

  it('retries when the processor cannot be spawned', async () => {
    const { runner, addJob, spawn, reaches, job } = setup({ maxAttempts: 1 });
    spawn.mockImplementationOnce(() => {
      throw new Error('spawn EINVAL');
    });
    addJob(1);

    runner.start();
    await reaches(1, 'failed');

    expect(job(1)).toMatchObject({ attempts: 1, error: expect.stringContaining('spawn EINVAL') });
  });

  it('reports a start that failed after the spawn', async () => {
    const { runner, addJob, spawned, reaches, job } = setup({ maxAttempts: 1 });
    addJob(1);

    runner.start();
    const child = await spawned();
    child.emit('error', new Error('spawn node ENOENT'));
    child.exit(-4058);
    await reaches(1, 'failed');

    expect(job(1).error).toContain('spawn node ENOENT');
  });
});

describe('progress and the log tail', () => {
  it('writes the progress at most once per second', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { runner, addJob, spawned, job, query, clock } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();
    const writes = () =>
      query(JOB_UID).update.mock.calls.filter(([{ data }]: any) => data.progress);

    child.progress(10);
    await settle();
    expect(job(1).progress).toEqual({ output: 'poster', stage: 'encode', percent: 10 });

    clock.time += 400;
    child.progress(20);
    child.progress(30);
    await settle();
    expect(job(1).progress.percent).toBe(10);
    expect(writes()).toHaveLength(1);

    // The pending value is written once the second has passed.
    clock.time += 600;
    vi.advanceTimersByTime(600);
    await settle();
    expect(job(1).progress.percent).toBe(30);
    expect(writes()).toHaveLength(2);

    clock.time += 1000;
    child.progress(40);
    await settle();
    expect(job(1).progress.percent).toBe(40);
    expect(writes()).toHaveLength(3);
  });

  it('parses a progress line split across two chunks', async () => {
    const { runner, addJob, spawned, job } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    child.stdout.write('{"event":"progress","output":"poster",');
    await settle();
    child.stdout.write('"stage":"pack","percent":55}\r\n');

    await vi.waitFor(() =>
      expect(job(1).progress).toEqual({ output: 'poster', stage: 'pack', percent: 55 })
    );
  });

  it('writes the log events and stderr with the progress and at the end', async () => {
    const { runner, addJob, spawned, job, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    child.stderr.write('frame=1\n');
    await settle();
    child.line({ event: 'log', level: 'warn', message: 'slow disk' });
    child.progress(10);
    await vi.waitFor(() => expect(job(1).logTail).toBe('frame=1\nwarn: slow disk\n'));

    child.stderr.write('frame=2\n');
    child.exit(2);
    await reaches(1, 'failed');

    expect(job(1).logTail).toBe('frame=1\nwarn: slow disk\nframe=2\n');
  });

  it('keeps the last 8 KB of stderr', async () => {
    const { runner, addJob, spawned, job, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    child.stderr.write('a'.repeat(6000));
    child.stderr.write('b'.repeat(6000));
    child.stderr.write('the end');
    child.exit(2);
    await reaches(1, 'failed');

    expect(job(1).logTail).toBe(`${'a'.repeat(2185)}${'b'.repeat(6000)}the end`);
    expect(Buffer.byteLength(job(1).logTail)).toBe(8192);
  });

  it('does not start the tail in the middle of a character', async () => {
    const { runner, addJob, spawned, job, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    child.stderr.write(`é${'x'.repeat(8191)}`);
    child.exit(2);
    await reaches(1, 'failed');

    expect(job(1).logTail).toBe('x'.repeat(8191));
  });
});

describe('the end of a job', () => {
  it('publishes the bundle after exit 0 and finishes as done', async () => {
    const { runner, addJob, spawned, publish, job, asset, reaches } = setup();
    addJob(1, {}, { error: 'an earlier failure' });
    await writeSource(1);
    const during: string[] = [];
    const implementation = publish.getMockImplementation()!;
    publish.mockImplementationOnce(async (input) => {
      during.push(job(1).status);
      return implementation(input);
    });
    runner.start();
    const child = await spawned();

    await writeBundle(1);
    child.exit(0);
    await reaches(1, 'done');

    expect(during).toEqual(['publishing']);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith({
      asset: expect.objectContaining({ id: 1 }),
      job: expect.objectContaining({ id: 1, spec: job(1).spec }),
      bundleDir: jobDir(1, 'bundle'),
      bundle: bundleOf(1),
    });
    expect(job(1)).toMatchObject({ error: null, finishedAt: new Date(START) });
    expect(asset(1)).toMatchObject({ status: 'ready', error: null });
  });

  it('asks for a frontend purge when a job switched what the site serves', async () => {
    const { runner, addJob, spawned, reaches, strapi } = setup();
    addJob(1, {}, { slug: 'about' });
    runner.start();
    const child = await spawned();

    await writeBundle(1);
    child.exit(0);
    await reaches(1, 'done');

    await vi.waitFor(() =>
      expect(strapi.eventHub.emit).toHaveBeenCalledWith('cloudflare-purge.content-changed', {
        source: 'sequences-video-kit',
        reason: 'sequence.publish',
        slug: 'about',
      })
    );
  });

  it('names the kind of the asset in the purge request of a stream', async () => {
    const { runner, addJob, spawned, reaches, strapi } = setup();
    addJob(1, {}, { slug: 'about', kind: 'stream' });
    runner.start();
    const child = await spawned();

    await writeBundle(1);
    child.exit(0);
    await reaches(1, 'done');

    await vi.waitFor(() =>
      expect(strapi.eventHub.emit).toHaveBeenCalledWith('cloudflare-purge.content-changed', {
        source: 'sequences-video-kit',
        reason: 'stream.publish',
        slug: 'about',
      })
    );
  });

  it('finishes as partial when an output of the bundle failed', async () => {
    const { runner, addJob, spawned, job, asset, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    await writeBundle(1, bundleOf(1, [output('poster'), output('fallback', 'failed')]));
    child.exit(0);
    await reaches(1, 'partial');

    expect(job(1).error).toBe('fallback: fallback broke');
    expect(asset(1)).toMatchObject({ status: 'ready', error: null });
  });

  it('finishes as partial when an output was not published', async () => {
    const { runner, addJob, spawned, publish, job, asset, reaches } = setup();
    addJob(1);
    publish.mockImplementationOnce(async () => {
      asset(1).variants = [{ outputId: 'poster' }];
      return { published: ['poster'], failed: [{ id: 'fallback', error: 'bucket full' }] };
    });
    runner.start();
    const child = await spawned();

    await writeBundle(1, bundleOf(1, [output('poster'), output('fallback')]));
    child.exit(0);
    await reaches(1, 'partial');

    expect(job(1).error).toBe('fallback: bucket full');
    expect(asset(1).status).toBe('ready');
  });

  it('counts a skipped output as no failure', async () => {
    const { runner, addJob, spawned, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    await writeBundle(1, bundleOf(1, [output('poster'), output('fallback', 'skipped')]));
    child.exit(0);

    await reaches(1, 'done');
  });

  it('fails the job when nothing was published', async () => {
    const { runner, addJob, spawned, publish, job, asset, reaches } = setup();
    addJob(1);
    publish.mockResolvedValueOnce({
      published: [],
      failed: [{ id: 'poster', error: 'bucket unreachable' }],
    });
    runner.start();
    const child = await spawned();

    await writeBundle(1);
    child.exit(0);
    await reaches(1, 'failed');

    expect(job(1).error).toBe('poster: bucket unreachable');
    expect(asset(1)).toMatchObject({ status: 'failed', error: 'poster: bucket unreachable' });
  });

  it('asks for no purge when nothing was published', async () => {
    const { runner, addJob, spawned, publish, reaches, strapi } = setup();
    addJob(1, {}, { slug: 'about' });
    publish.mockResolvedValueOnce({ published: [], failed: [{ id: 'poster', error: 'down' }] });
    runner.start();
    const child = await spawned();

    await writeBundle(1);
    child.exit(0);
    await reaches(1, 'failed');

    expect(strapi.eventHub.emit).not.toHaveBeenCalled();
  });

  it('retries when the publisher throws', async () => {
    const { runner, addJob, spawned, publish, job } = setup();
    addJob(1);
    publish.mockRejectedValueOnce(new Error('disk full'));
    runner.start();
    const child = await spawned();

    await writeBundle(1);
    child.exit(0);
    await spawned(2);

    expect(job(1)).toMatchObject({ attempts: 1, error: 'disk full' });
  });

  it.each([
    ['no bundle', undefined],
    ['a bundle that is not JSON', 'oops'],
    ['an invalid bundle', { protocol: 1 }],
  ])('fails at once on exit 0 with %s', async (_case, content) => {
    const { runner, addJob, spawned, publish, job, asset, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    if (content !== undefined) await writeBundle(1, content);
    child.exit(0);
    await reaches(1, 'failed');

    expect(publish).not.toHaveBeenCalled();
    expect(job(1)).toMatchObject({ attempts: 0, error: expect.stringContaining('bundle') });
    expect(asset(1).status).toBe('failed');
  });

  it('queues the job again on exit 1 until maxAttempts', async () => {
    const { runner, addJob, spawn, spawned, job, asset, reaches } = setup();
    addJob(1);
    await writeSource(1);
    runner.start();

    for (const attempt of [1, 2, 3]) {
      const child = await spawned(attempt);
      expect(spawn.mock.calls[attempt - 1][1]).toEqual(argv(1, true));
      expect(job(1).attempts).toBe(attempt - 1);
      child.line({ event: 'error', message: `crash ${attempt}`, retryable: true });
      child.exit(1);
    }
    await reaches(1, 'failed');
    await settle();

    expect(spawn).toHaveBeenCalledTimes(3);
    expect(job(1)).toMatchObject({ attempts: 3, error: 'crash 3' });
    expect(asset(1)).toMatchObject({ status: 'failed', error: 'crash 3' });
  });

  it('keeps the job directory of a job that is queued again', async () => {
    const { runner, addJob, spawned, status, job, reaches } = setup();
    addJob(1);
    await writeSource(1);
    runner.start();
    const child = await spawned();
    // Holds the second attempt back.
    let release!: (value: Row) => void;
    status.mockImplementationOnce(() => new Promise((done) => (release = done)));

    child.exit(1);
    await vi.waitFor(() => expect(status).toHaveBeenCalledTimes(2));

    expect(job(1).attempts).toBe(1);
    expect(await exists(jobDir(1, 'source'))).toBe(true);
    release({ protocolOk: false, processor: {} });
    await reaches(1, 'failed');
  });

  it('fails at once on exit 2', async () => {
    const { runner, addJob, spawn, spawned, job, asset, reaches } = setup();
    addJob(1);
    await writeSource(1);
    runner.start();
    const child = await spawned();

    child.exit(2);
    await reaches(1, 'failed');
    await settle();

    expect(spawn).toHaveBeenCalledTimes(1);
    const error = 'the processor exited with code 2';
    expect(job(1)).toMatchObject({ attempts: 0, error, finishedAt: new Date(START) });
    expect(asset(1)).toMatchObject({ status: 'failed', error });
  });

  it('retries a child that a signal ended without a cancel', async () => {
    const { runner, addJob, spawned, job } = setup();
    addJob(1);
    runner.start();

    (await spawned()).exit(null, 'SIGKILL');
    await spawned(2);

    expect(job(1)).toMatchObject({ attempts: 1, error: expect.stringContaining('SIGKILL') });
  });

  it('leaves an asset with a live variant ready after a failure', async () => {
    const { runner, addJob, spawned, asset, reaches } = setup();
    addJob(1, {}, { variants: [{ outputId: 'poster' }] });
    runner.start();

    (await spawned()).exit(2);
    await reaches(1, 'failed');

    expect(asset(1)).toMatchObject({ status: 'ready', error: null });
  });

  it('ignores retired variants', async () => {
    const { runner, addJob, spawned, asset, reaches } = setup();
    addJob(1, {}, { variants: [{ outputId: 'poster', retiredAt: '2026-11-01T00:00:00.000Z' }] });
    runner.start();

    (await spawned()).exit(2);
    await reaches(1, 'failed');

    expect(asset(1).status).toBe('failed');
  });

  it('re-queues the job on exit 130 without a cancel (killed from outside)', async () => {
    const { runner, addJob, spawned, job } = setup();
    addJob(1);
    runner.start();

    (await spawned()).exit(130);
    // Re-queued and picked up again: a second child runs the same job.
    await spawned(2);

    expect(job(1)).toMatchObject({ status: 'encoding', attempts: 1 });
  });

  it('fails the job without spawning when the protocols do not overlap', async () => {
    const { runner, addJob, spawn, status, job, asset, reaches } = setup();
    status.mockResolvedValue({
      protocolOk: false,
      processor: { ok: true, protocol: { min: 2, max: 3 } },
    });
    addJob(1);

    runner.start();
    await reaches(1, 'failed');

    const error = "processor protocol 2..3 does not overlap the plugin's 1..1";
    expect(spawn).not.toHaveBeenCalled();
    expect(job(1)).toMatchObject({ attempts: 0, error });
    expect(asset(1)).toMatchObject({ status: 'failed', error });
  });

  it('names the reason when the processor did not report a protocol', async () => {
    const { runner, addJob, spawn, status, job, reaches } = setup();
    status.mockResolvedValue({
      protocolOk: false,
      processor: { ok: false, error: 'svk doctor timed out after 15 s' },
    });
    addJob(1);

    runner.start();
    await reaches(1, 'failed');

    expect(spawn).not.toHaveBeenCalled();
    expect(job(1).error).toBe(
      "processor protocol unknown does not overlap the plugin's 1..1 " +
        '(svk doctor timed out after 15 s)'
    );
  });
});

describe('cancel', () => {
  it('sends SIGTERM to the running job and ends it as cancelled', async () => {
    const { runner, addJob, spawned, job, asset, publish, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    await runner.cancel(1);

    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(job(1)).toMatchObject({ status: 'encoding', cancelRequested: true });
    child.exit(130);
    await reaches(1, 'cancelled');
    expect(job(1).finishedAt).toEqual(new Date(START));
    expect(asset(1).status).toBe('draft');
    expect(publish).not.toHaveBeenCalled();
  });

  it.each([
    [0, null],
    [1, null],
    [null, 'SIGTERM'],
  ])('ends a cancelled job as cancelled after exit %s %s', async (code, signal) => {
    const { runner, addJob, spawned, publish, job, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();

    await runner.cancel(1);
    if (code === 0) await writeBundle(1);
    child.exit(code, signal);
    await reaches(1, 'cancelled');

    expect(job(1).attempts).toBe(0);
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not spawn a job that is cancelled while it is prepared', async () => {
    const { runner, addJob, spawn, status, reaches } = setup();
    let release!: (value: Row) => void;
    status.mockImplementationOnce(() => new Promise((done) => (release = done)));
    addJob(1);
    runner.start();
    await vi.waitFor(() => expect(status).toHaveBeenCalled());

    await runner.cancel(1);
    release({ protocolOk: true, processor: {} });
    await reaches(1, 'cancelled');

    expect(spawn).not.toHaveBeenCalled();
  });

  it('does not leave a job queued when a cancel meets its re-queueing', async () => {
    const { runner, addJob, spawn, spawned, query, job, reaches } = setup();
    addJob(1);
    runner.start();
    const child = await spawned();
    const { update } = query(JOB_UID);
    const implementation = update.getMockImplementation()!;
    // The cancel request is stored just before the job is written as queued.
    update.mockImplementationOnce(async (input) => {
      job(1).cancelRequested = true;
      return implementation(input);
    });

    child.exit(1);
    await reaches(1, 'cancelled');
    await settle();

    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('cancels a queued job at once', async () => {
    const { runner, addJob, spawn, job, asset } = setup();
    addJob(1);
    await writeSource(1);

    await runner.cancel(1);

    expect(job(1)).toMatchObject({ status: 'cancelled', finishedAt: new Date(START) });
    expect(asset(1).status).toBe('draft');
    expect(await exists(jobDir(1))).toBe(false);
    runner.start();
    await settle();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('leaves the asset ready when it has a live variant', async () => {
    const { runner, addJob, asset } = setup();
    addJob(1, {}, { variants: [{ outputId: 'poster' }] });

    await runner.cancel(1);

    expect(asset(1).status).toBe('ready');
  });

  it('only marks an active job that this process does not run', async () => {
    const { runner, addJob, job } = setup();
    addJob(1, { status: 'encoding', mode: 'remote' });

    await runner.cancel(1);

    expect(job(1)).toMatchObject({ status: 'encoding', cancelRequested: true });
  });

  it('leaves a finished job and an unknown one alone', async () => {
    const { runner, addJob, job } = setup();
    addJob(1, { status: 'done' });

    await runner.cancel(1);
    await runner.cancel(9);

    expect(job(1)).toMatchObject({ status: 'done', cancelRequested: false });
  });
});

describe('retry', () => {
  const finishedJob = (status: string) => ({
    status,
    attempts: 3,
    error: 'crashed',
    cancelRequested: true,
    finishedAt: new Date(START),
  });

  it.each(['failed', 'cancelled'])('queues a %s job again', async (status) => {
    const { runner, addJob, job } = setup();
    addJob(1, finishedJob(status));

    await runner.retry(1);

    expect(job(1)).toMatchObject({
      status: 'queued',
      attempts: 0,
      error: null,
      cancelRequested: false,
      finishedAt: null,
    });
  });

  it('wakes the runner', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { runner, addJob, spawn } = setup();
    runner.start();
    await settle();
    addJob(1, finishedJob('failed'));

    await runner.retry(1);
    await settle();

    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it.each(['queued', 'encoding', 'done', 'partial'])('refuses a job that is %s', async (status) => {
    const { runner, addJob, job } = setup();
    addJob(1, { status });

    await expect(runner.retry(1)).rejects.toMatchObject({ status: 409 });
    expect(job(1).status).toBe(status);
  });

  it('rejects an unknown job with 404', async () => {
    const { runner } = setup();

    await expect(runner.retry(9)).rejects.toMatchObject({ status: 404 });
  });
});

describe('recover', () => {
  it.each(['claimed', 'encoding', 'uploading', 'publishing'])(
    'queues a job left %s again',
    async (status) => {
      const { runner, addJob, job, publish } = setup();
      addJob(1, { status, attempts: 1 });
      await writeSource(1);

      await runner.recover();

      expect(job(1)).toMatchObject({ status: 'queued', attempts: 2 });
      expect(await exists(jobDir(1, 'source'))).toBe(true);
      expect(publish).not.toHaveBeenCalled();
    }
  );

  it('fails a lost job at maxAttempts', async () => {
    const { runner, addJob, job, asset } = setup();
    addJob(1, { status: 'encoding', attempts: 2 });
    await writeSource(1);

    await runner.recover();

    expect(job(1)).toMatchObject({ status: 'failed', attempts: 3 });
    expect(asset(1)).toMatchObject({ status: 'failed', error: job(1).error });
    expect(await exists(jobDir(1))).toBe(false);
  });

  it.each(['encoding', 'publishing'])(
    'resumes a job left %s at publishing when its bundle is complete',
    async (status) => {
      const { runner, addJob, job, asset, publish, spawn } = setup();
      addJob(1, { status, attempts: 1 });
      await writeBundle(1);
      const during: string[] = [];
      const implementation = publish.getMockImplementation()!;
      publish.mockImplementationOnce(async (input) => {
        during.push(job(1).status);
        expect(await exists(jobDir(1, 'bundle', 'bundle.json'))).toBe(true);
        return implementation(input);
      });

      await runner.recover();

      expect(during).toEqual(['publishing']);
      expect(job(1)).toMatchObject({ status: 'done', attempts: 1 });
      expect(asset(1).status).toBe('ready');
      expect(await exists(jobDir(1))).toBe(false);
      expect(spawn).not.toHaveBeenCalled();
    }
  );

  it('does not resume from an invalid bundle', async () => {
    const { runner, addJob, job, publish } = setup();
    addJob(1, { status: 'encoding' });
    await writeBundle(1, { protocol: 1 });

    await runner.recover();

    expect(job(1)).toMatchObject({ status: 'queued', attempts: 1 });
    expect(publish).not.toHaveBeenCalled();
  });

  it('cancels a job that was to be cancelled', async () => {
    const { runner, addJob, job, publish } = setup();
    addJob(1, { status: 'encoding', cancelRequested: true });
    await writeBundle(1);

    await runner.recover();

    expect(job(1).status).toBe('cancelled');
    expect(publish).not.toHaveBeenCalled();
  });

  it('takes a cancel of a job that waits for its recovery', async () => {
    const { runner, addJob, job, publish } = setup();
    addJob(1, { status: 'publishing' });
    addJob(2, { status: 'publishing' });
    await writeBundle(1);
    await writeBundle(2);
    const implementation = publish.getMockImplementation()!;
    publish.mockImplementationOnce(async (input) => {
      await runner.cancel(2);
      return implementation(input);
    });

    await runner.recover();

    expect(job(1).status).toBe('done');
    expect(job(2).status).toBe('cancelled');
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('leaves jobs of other modes and jobs that are not active alone', async () => {
    const { runner, addJob, job } = setup();
    addJob(1, { status: 'encoding', mode: 'remote' });
    addJob(2, { status: 'queued' });
    addJob(3, { status: 'failed' });

    await runner.recover();

    expect([1, 2, 3].map((id) => job(id).status)).toEqual(['encoding', 'queued', 'failed']);
  });

  it('goes on when one job cannot be recovered', async () => {
    const { runner, addJob, job, query, strapi } = setup();
    addJob(1, { status: 'encoding' });
    addJob(2, { status: 'encoding' });
    query(JOB_UID).update.mockRejectedValueOnce(new Error('database busy'));

    await runner.recover();

    expect(job(2).status).toBe('queued');
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('database busy'));
  });

  it('finalises an assembled master in the background', async () => {
    const { runner, tables, finaliseMaster } = setup();
    finaliseMaster.mockImplementation(() => new Promise<void>(() => {}));
    tables.sessions.push(
      { id: 5, purpose: 'master', assetId: 1, status: 'assembled' },
      { id: 6, purpose: 'job-output', assetId: 1, status: 'assembled' },
      { id: 7, purpose: 'master', assetId: 2, status: 'open' }
    );

    await runner.recover();

    expect(finaliseMaster.mock.calls).toEqual([[5]]);
  });

  it('fails a master whose storing was interrupted', async () => {
    const { runner, tables, finaliseMaster } = setup();
    const store = createStore(join(workDir, 'uploads'));
    await store.create('5', 10, 10);
    tables.sessions.push({ id: 5, purpose: 'master', assetId: 1, status: 'storing' });
    tables.assets.push({ id: 1, status: 'uploading', variants: [] });

    await runner.recover();

    const failed = {
      status: 'failed',
      error: 'Interrupted while storing; upload the master again',
    };
    expect(tables.sessions[0]).toMatchObject(failed);
    expect(tables.assets[0]).toMatchObject(failed);
    expect(await store.exists('5')).toBe(false);
    expect(finaliseMaster).not.toHaveBeenCalled();
  });
});

describe('start and stop', () => {
  it('recovers once', async () => {
    const { runner, addJob, job, spawned } = setup();
    addJob(1, { status: 'encoding' });

    runner.start();
    runner.start();
    await spawned();
    runner.start();
    await settle();

    expect(job(1)).toMatchObject({ status: 'encoding', attempts: 1 });
  });

  it('spawns nothing while recover is publishing', async () => {
    const { runner, addJob, publish, spawn, spawned } = setup();
    addJob(1, { status: 'publishing' });
    addJob(2);
    await writeBundle(1);
    let release!: () => void;
    const implementation = publish.getMockImplementation()!;
    publish.mockImplementationOnce(async (input) => {
      await new Promise<void>((done) => (release = done));
      return implementation(input);
    });

    runner.start();
    await vi.waitFor(() => expect(publish).toHaveBeenCalled());
    runner.wake();
    await settle();
    expect(spawn).not.toHaveBeenCalled();

    release();
    await spawned();
    expect(jobOf(spawn.mock.calls[0])).toBe(2);
  });

  it('stops the running child and keeps its job for the next start', async () => {
    const { runner, addJob, spawned, spawn, job, asset } = setup();
    addJob(1);
    addJob(2);
    await writeSource(1);
    runner.start();
    const child = await spawned();
    let stopped = false;

    const stopping = runner.stop().then(() => {
      stopped = true;
    });
    await settle();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(stopped).toBe(false);

    child.exit(130);
    await stopping;
    runner.wake();
    await settle();

    expect(job(1)).toMatchObject({ status: 'encoding', attempts: 0 });
    expect(asset(1).status).toBe('processing');
    expect(await exists(jobDir(1, 'source'))).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('gives up waiting for the child after 5 s', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { runner, addJob, spawned } = setup();
    addJob(1);
    runner.start();
    await spawned();
    let stopped = false;

    void runner.stop().then(() => {
      stopped = true;
    });
    await vi.advanceTimersByTimeAsync(4999);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(stopped).toBe(true);
  });

  it('stops at once when nothing runs', async () => {
    const { runner, addJob, spawn } = setup();
    runner.start();

    await runner.stop();
    addJob(1);
    runner.wake();
    await settle();

    expect(spawn).not.toHaveBeenCalled();
  });

  it('does not spawn a job that was being prepared', async () => {
    const { runner, addJob, spawn, status, job } = setup();
    let release!: (value: Row) => void;
    status.mockImplementationOnce(() => new Promise((done) => (release = done)));
    addJob(1);
    runner.start();
    await vi.waitFor(() => expect(status).toHaveBeenCalled());

    await runner.stop();
    release({ protocolOk: true, processor: {} });
    await settle();

    expect(spawn).not.toHaveBeenCalled();
    expect(job(1).status).toBe('encoding');
  });
});

describe('worker jobs', () => {
  it.each(['local-cli', 'remote'])(
    'recovers a %s job left publishing with its bundle',
    async (mode) => {
      const { runner, addJob, job, asset, publish, spawn } = setup();
      addJob(1, { status: 'publishing', mode });
      await writeBundle(1);

      await runner.recover();

      expect(publish).toHaveBeenCalledTimes(1);
      expect(job(1).status).toBe('done');
      expect(asset(1).status).toBe('ready');
      expect(await exists(jobDir(1))).toBe(false);
      expect(spawn).not.toHaveBeenCalled();
    }
  );

  it('queues a worker job left publishing without a bundle again, as lost', async () => {
    const { runner, addJob, job, publish } = setup();
    addJob(1, { status: 'publishing', mode: 'local-cli', attempts: 1 });

    await runner.recover();

    expect(job(1)).toMatchObject({ status: 'queued', attempts: 2 });
    expect(publish).not.toHaveBeenCalled();
  });

  it.each(['claimed', 'encoding', 'uploading'])(
    'leaves a worker job in %s to the lease sweep',
    async (status) => {
      const { runner, addJob, job, publish } = setup();
      addJob(1, { status, mode: 'remote', attempts: 1 });

      await runner.recover();

      expect(job(1)).toMatchObject({ status, attempts: 1 });
      expect(publish).not.toHaveBeenCalled();
    }
  );

  it('publishes a publishing worker job without taking the server slot', async () => {
    const { runner, addJob, job, asset, publish, strapi, spawned } = setup();
    addJob(2);
    runner.start();
    const child = await spawned();
    addJob(1, { status: 'publishing', mode: 'local-cli' });
    await writeBundle(1);

    await runner.publishWorkerJob(1);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(job(1).status).toBe('done');
    expect(asset(1).status).toBe('ready');
    expect(strapi.eventHub.emit).toHaveBeenCalledTimes(1);
    expect(await exists(jobDir(1))).toBe(false);
    // The slot still belongs to the server job: a cancel reaches its child.
    await runner.cancel(2);
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('does not publish a job that is not publishing, and never throws', async () => {
    const { runner, addJob, job, publish } = setup();
    addJob(1, { status: 'encoding', mode: 'local-cli' });

    await expect(runner.publishWorkerJob(1)).resolves.toBeUndefined();
    await expect(runner.publishWorkerJob(99)).resolves.toBeUndefined();

    expect(job(1).status).toBe('encoding');
    expect(publish).not.toHaveBeenCalled();
  });

  it('releases the lease of a worker job that the publish queued again', async () => {
    const { runner, addJob, job, publish } = setup();
    addJob(1, {
      status: 'publishing',
      mode: 'local-cli',
      attempts: 0,
      lease: 'held',
      leaseUntil: new Date(START),
      claimedBy: 'laptop',
    });
    await writeBundle(1);
    publish.mockRejectedValueOnce(new Error('disk full'));

    await runner.publishWorkerJob(1);

    expect(job(1)).toMatchObject({ status: 'queued', attempts: 1, lease: null, claimedBy: null });
  });

  it('logs a failure of the publish instead of throwing', async () => {
    const { runner, addJob, job, publish } = setup();
    addJob(1, { status: 'publishing', mode: 'local-cli', attempts: 2 });
    await writeBundle(1);
    publish.mockRejectedValueOnce(new Error('disk full'));

    await expect(runner.publishWorkerJob(1)).resolves.toBeUndefined();

    expect(job(1).status).toBe('failed');
  });
});

describe('bootstrap and destroy', () => {
  const boot = (mode = 'server') => {
    const context = setup();
    context.settings.processorMode = mode as typeof context.settings.processorMode;
    const runner = { start: vi.fn(), stop: vi.fn(async () => {}) };
    context.services.runner = runner;
    return { ...context, fakeRunner: runner };
  };

  it('starts the runner in server mode', async () => {
    const { strapi, fakeRunner } = boot();

    await bootstrap({ strapi });

    expect(fakeRunner.start).toHaveBeenCalledTimes(1);
  });

  it.each(['local-cli', 'remote'])('starts it in %s mode too', async (mode) => {
    const { strapi, fakeRunner } = boot(mode);

    await bootstrap({ strapi });

    expect(fakeRunner.start).toHaveBeenCalledTimes(1);
  });

  it('does not start it without a usable work dir', async () => {
    const { strapi, fakeRunner } = boot();
    strapi.dirs.app.root = resolve(workDir, '..');

    await bootstrap({ strapi });

    expect(fakeRunner.start).not.toHaveBeenCalled();
  });

  it('logs a start that fails and goes on', async () => {
    const { strapi, fakeRunner } = boot();
    fakeRunner.start.mockImplementation(() => {
      throw new Error('boom');
    });

    await expect(bootstrap({ strapi })).resolves.toBeUndefined();

    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('boom'));
  });

  it('stops the runner on destroy', async () => {
    const { strapi, fakeRunner } = boot();

    await destroy({ strapi });

    expect(fakeRunner.stop).toHaveBeenCalledTimes(1);
  });
});
