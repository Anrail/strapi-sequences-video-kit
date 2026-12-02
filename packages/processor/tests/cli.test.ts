import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main, type Deps } from '../src/cli';
import { CancelledError, ProbeError, SvkError } from '../src/errors';
import type { Tools } from '../src/ffmpeg/probe';

const TMP = join(__dirname, '..', '.tmp');

const TOOLS: Tools = {
  ffmpeg: { ok: true, path: 'ffmpeg', version: '7.1' },
  ffprobe: { ok: true, path: 'ffprobe', version: '7.1' },
  encoders: { libx264: true, libx265: false, libwebp: true, aac: true },
};

const SPEC = {
  protocol: 1,
  jobId: '81',
  kind: 'sequence',
  source: {},
  outputs: [{ id: 'poster', type: 'poster', maxWidth: 1920, smallWidth: 854, quality: 80 }],
};

type EncodeJob = NonNullable<Deps['encodeJob']>;

const resultOf = (status: 'ok' | 'partial' | 'failed'): EncodeJob => {
  return async () => ({
    bundle: null,
    bundlePath: status === 'failed' ? null : 'out/bundle.json',
    status,
  });
};

const throwing = (error: Error): EncodeJob => {
  return async () => {
    throw error;
  };
};

const capture = () => {
  const out: string[] = [];
  const err: string[] = [];
  return {
    io: { out: { write: (s: string) => out.push(s) }, err: { write: (s: string) => err.push(s) } },
    out,
    err,
  };
};

describe('svk cli', () => {
  it('prints the package version', async () => {
    const c = capture();
    expect(await main(['--version'], c.io)).toBe(0);
    expect(c.out.join('')).toBe('0.1.0\n');
  });

  it('exits 2 with usage on an unknown command', async () => {
    const c = capture();
    expect(await main(['nope'], c.io)).toBe(2);
    expect(c.err.join('')).toContain('Usage');
  });

  it.each([
    [['--token', 'x']],
    [['doctor', '--token', 'x']],
    [['encode', '--spec', 'job.json', '--out', 'out', '--token', 'x']],
  ])('rejects --token as an unknown option: %j', async (argv) => {
    const c = capture();
    const encodeJob = vi.fn(resultOf('ok'));
    expect(await main(argv, c.io, { encodeJob })).toBe(2);
    expect(c.err.join('')).toContain("Unknown option '--token'");
    expect(encodeJob).not.toHaveBeenCalled();
  });
});

describe('svk doctor', () => {
  it('prints exactly the documented keys as JSON', async () => {
    const c = capture();
    const detectTools = vi.fn(async () => TOOLS);
    const argv = ['doctor', '--json', '--ffmpeg', '/opt/ffmpeg', '--ffprobe', '/opt/ffprobe'];

    expect(await main(argv, c.io, { detectTools })).toBe(0);
    expect(detectTools).toHaveBeenCalledWith({ ffmpeg: '/opt/ffmpeg', ffprobe: '/opt/ffprobe' });
    const report = JSON.parse(c.out.join(''));
    expect(Object.keys(report)).toEqual([
      'processor',
      'protocol',
      'ffmpeg',
      'ffprobe',
      'encoders',
      'node',
      'ok',
      'problems',
    ]);
    expect(report).toEqual({
      processor: '0.1.0',
      protocol: { min: 1, max: 1 },
      ffmpeg: '7.1',
      ffprobe: '7.1',
      encoders: { libx264: true, libx265: false, libwebp: true, aac: true },
      node: process.versions.node,
      ok: true,
      problems: [],
    });
  });

  it('exits 1 and prints null for a missing ffmpeg', async () => {
    const c = capture();
    const detectTools = async () => ({ ...TOOLS, ffmpeg: { ok: false, path: 'ffmpeg' } });

    expect(await main(['doctor', '--json'], c.io, { detectTools })).toBe(1);
    expect(JSON.parse(c.out.join('')).ffmpeg).toBeNull();
  });

  it('exits 1 without libx264 and prints a summary without --json', async () => {
    const c = capture();
    const detectTools = async () => ({
      ...TOOLS,
      encoders: { libx264: false, libx265: false, libwebp: true, aac: true },
    });

    expect(await main(['doctor'], c.io, { detectTools })).toBe(1);
    expect(c.out.join('')).toContain('ffmpeg');
    expect(c.out.join('')).toContain('libx264');
  });
});

describe('svk probe', () => {
  const result = {
    width: 1920,
    height: 1080,
    fps: 30,
    duration: 2,
    frames: 60,
    hasAudio: false,
    videoCodec: 'h264',
    bytes: 1000,
  };

  it('prints the probe result as JSON', async () => {
    const c = capture();
    const probe = vi.fn(async () => result);

    expect(await main(['probe', 'in.mp4', '--json'], c.io, { probe })).toBe(0);
    expect(probe).toHaveBeenCalledWith(expect.objectContaining({ file: 'in.mp4' }));
    expect(JSON.parse(c.out.join(''))).toEqual(result);
  });

  it('exits 2 on a ProbeError', async () => {
    const c = capture();
    const probe = async () => {
      throw new ProbeError('no video stream in in.mp4');
    };

    expect(await main(['probe', 'in.mp4', '--json'], c.io, { probe })).toBe(2);
    expect(c.err.join('')).toContain('no video stream');
  });
});

describe('svk encode', () => {
  let dir: string;
  let specFile: string;
  let outDir: string;

  beforeEach(async () => {
    await mkdir(TMP, { recursive: true });
    dir = await mkdtemp(join(TMP, 'cli-'));
    specFile = join(dir, 'job.json');
    outDir = join(dir, 'nested', 'out');
    await writeFile(specFile, JSON.stringify(SPEC));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (deps: Deps, extra: string[] = []) => {
    const c = capture();
    const argv = ['encode', '--spec', specFile, '--out', outDir, ...extra];
    const code = await main(argv, c.io, { detectTools: async () => TOOLS, ...deps });
    return { code, out: c.out.join(''), err: c.err.join('') };
  };

  it.each([
    ['not JSON', '{'],
    ['an invalid spec', JSON.stringify({ ...SPEC, protocol: 99 })],
  ])('exits 2 for %s without calling encodeJob', async (_label, content) => {
    await writeFile(specFile, content);
    const encodeJob = vi.fn(resultOf('ok'));
    const detectTools = vi.fn(async () => TOOLS);

    const { code, err } = await run({ encodeJob, detectTools });

    expect(code).toBe(2);
    expect(err).not.toBe('');
    expect(encodeJob).not.toHaveBeenCalled();
    expect(detectTools).not.toHaveBeenCalled();
  });

  it('reports an invalid spec as an error event with --progress ndjson', async () => {
    await writeFile(specFile, '{}');

    const { code, out } = await run({}, ['--progress', 'ndjson']);

    expect(code).toBe(2);
    expect(JSON.parse(out)).toMatchObject({ event: 'error', retryable: false });
  });

  it('exits 2 when the out dir is not empty', async () => {
    await mkdir(outDir, { recursive: true });
    await writeFile(join(outDir, 'keep.txt'), 'keep');
    const encodeJob = vi.fn(resultOf('ok'));

    const { code, err } = await run({ encodeJob });

    expect(code).toBe(2);
    expect(err).toContain('not empty');
    expect(encodeJob).not.toHaveBeenCalled();
    expect(await readdir(outDir)).toEqual(['keep.txt']);
  });

  it('creates the out dir and passes the job on to encodeJob', async () => {
    const encodeJob = vi.fn(resultOf('ok'));

    const { code, out } = await run({ encodeJob }, ['--source', 'in.mp4', '--work-dir', dir]);

    expect(code).toBe(0);
    expect(out).toBe('out/bundle.json\n');
    expect(await readdir(outDir)).toEqual([]);
    expect(encodeJob).toHaveBeenCalledWith(
      expect.objectContaining({
        spec: SPEC,
        outDir,
        sourcePath: 'in.mp4',
        tools: { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', ffmpegVersion: '7.1' },
      })
    );
  });

  it.each([
    ['ok', resultOf('ok'), 0],
    ['partial', resultOf('partial'), 0],
    ['failed', resultOf('failed'), 1],
    ['a retryable SvkError', throwing(new SvkError('disk full', { retryable: true })), 1],
    ['an unexpected error', throwing(new Error('boom')), 1],
    ['a permanent SvkError', throwing(new SvkError('bad source', { retryable: false })), 2],
    ['CancelledError', throwing(new CancelledError()), 130],
  ])('maps %s to its exit code', async (_label, encodeJob, expected) => {
    expect((await run({ encodeJob })).code).toBe(expected);
  });

  it('exits 2 without calling encodeJob when ffmpeg is missing', async () => {
    const encodeJob = vi.fn(resultOf('ok'));
    const detectTools = async () => ({ ...TOOLS, ffmpeg: { ok: false, path: 'ffmpeg' } });

    const { code, err } = await run({ encodeJob, detectTools });

    expect(code).toBe(2);
    expect(err).toContain('ffmpeg');
    expect(encodeJob).not.toHaveBeenCalled();
  });

  it('writes one JSON object per line with --progress ndjson', async () => {
    const encodeJob: EncodeJob = async ({ emit }) => {
      emit?.({ event: 'start', jobId: '81', outputs: ['poster'], processor: '0.1.0', ffmpeg: '7' });
      emit?.({ event: 'progress', output: 'poster', stage: 'encode', percent: 100 });
      emit?.({ event: 'output', output: 'poster', status: 'failed', reason: 'two\nlines' });
      emit?.({ event: 'done', status: 'ok', bundle: 'out/bundle.json' });
      return { bundle: null, bundlePath: 'out/bundle.json', status: 'ok' };
    };

    const { code, out } = await run({ encodeJob }, ['--progress', 'ndjson']);

    expect(code).toBe(0);
    expect(out.endsWith('\n')).toBe(true);
    const events = out
      .slice(0, -1)
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events.map((event) => event.event)).toEqual(['start', 'progress', 'output', 'done']);
  });

  it('reports a thrown error once', async () => {
    const encodeJob: EncodeJob = async ({ emit }) => {
      emit?.({ event: 'error', message: 'boom', retryable: true });
      throw new Error('boom');
    };

    const { out } = await run({ encodeJob }, ['--progress', 'ndjson']);

    expect(out.trim().split('\n')).toHaveLength(1);
  });

  it('writes human progress lines to stderr without --progress', async () => {
    const encodeJob: EncodeJob = async ({ emit }) => {
      emit?.({ event: 'progress', output: 'poster', stage: 'encode', percent: 40 });
      return { bundle: null, bundlePath: 'out/bundle.json', status: 'ok' };
    };

    const { out, err } = await run({ encodeJob });

    expect(err).toContain('poster encode 40%');
    expect(out).toBe('out/bundle.json\n');
  });

  it('aborts the job and removes its signal listeners', async () => {
    const before = [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
    const controller = new AbortController();
    const encodeJob: EncodeJob = async ({ signal }) => {
      expect(process.listenerCount('SIGINT')).toBe(before[0]! + 1);
      expect(process.listenerCount('SIGTERM')).toBe(before[1]! + 1);
      controller.abort();
      expect(signal?.aborted).toBe(true);
      throw new CancelledError();
    };

    expect((await run({ encodeJob, signal: controller.signal })).code).toBe(130);
    expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).toEqual(before);
  });
});

describe('svk run usage', () => {
  it.each([
    [['run', '--server', 'http://x'], '--job'],
    [['run', '--job', '1'], '--server'],
    [['run', '--job', 'abc', '--server', 'http://x'], '--job'],
    [['run', '--job', '1', '--server', 'ftp://x'], '--server'],
    [['run', '--job', '1', '--server', 'http://x', '--out', 'o'], '--out'],
    [['run', 'extra', '--job', '1', '--server', 'http://x'], 'extra'],
  ])('exits 3 with a message: %j', async (argv, mention) => {
    const c = capture();
    expect(await main(argv, c.io)).toBe(3);
    expect(c.err.join('')).toContain(mention);
  });

  it('exits 3 and names SVK_TOKEN when there is no token', async () => {
    vi.stubEnv('SVK_TOKEN', '');
    const c = capture();
    expect(await main(['run', '--job', '1', '--server', 'http://127.0.0.1:1'], c.io)).toBe(3);
    expect(c.err.join('')).toContain('SVK_TOKEN');
    vi.unstubAllEnvs();
  });

  it('rejects --token for run with exit 3', async () => {
    const c = capture();
    expect(await main(['run', '--job', '1', '--token', 'x'], c.io)).toBe(3);
    expect(c.err.join('')).toContain("Unknown option '--token'");
  });

  it('prints one summary line on stdout with --json', async () => {
    vi.stubEnv('SVK_TOKEN', '');
    vi.stubEnv('SVK_SERVER', '');
    const c = capture();
    expect(await main(['run', '--job', '1', '--json'], c.io)).toBe(3);
    const lines = c.out.join('').trim().split('\n');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toMatchObject({
      event: 'summary',
      ok: false,
      exitCode: 3,
      jobId: '1',
      status: 'setup-error',
      uploaded: { files: 0, sentParts: 0, skippedParts: 0 },
    });
    vi.unstubAllEnvs();
  });

  it('keeps exit 2 for the other commands', async () => {
    const c = capture();
    expect(await main(['doctor', '--job', '1'], c.io)).toBe(2);
  });
});

describe('svk help', () => {
  it.each([[['--help']], [['help']], [[]]])('prints the usage for %j', async (argv) => {
    const c = capture();
    const code = await main(argv, c.io);
    expect(code).toBe(argv.length === 0 ? 2 : 0);
    expect(argv.length === 0 ? c.err.join('') : c.out.join('')).toContain('svk run');
  });

  it.each([[['run', '--help']], [['help', 'run']]])(
    'prints the help of run for %j',
    async (argv) => {
      const c = capture();
      expect(await main(argv, c.io)).toBe(0);
      const text = c.out.join('');
      for (const part of [
        'SVK_TOKEN',
        'SVK_SERVER',
        '--token-file',
        '--source',
        '"event":"summary"',
        '130',
        'Exit codes',
      ]) {
        expect(text).toContain(part);
      }
      const examples = text
        .split('\n')
        .filter((line) => line.trim().startsWith('svk run --server'));
      expect(examples.length).toBeGreaterThanOrEqual(2);
      expect(text).toContain('svk doctor --json --server');
      for (const line of text.split('\n')) expect(line.length).toBeLessThan(100);
    }
  );

  it('prints the usage for another command with --help', async () => {
    const c = capture();
    expect(await main(['doctor', '--help'], c.io)).toBe(0);
    expect(c.out.join('')).toContain('Usage');
  });
});

describe('svk doctor --server', () => {
  const TOKEN = 'tok-secret-0123456789';
  let server: Server;
  let url: string;
  let reply: { status: number; body: unknown };
  let seen: { auth?: string; protocol?: string };
  const saved = { token: process.env.SVK_TOKEN, server: process.env.SVK_SERVER };

  beforeEach(async () => {
    reply = {
      status: 200,
      body: { plugin: '0.1.0', protocol: { min: 1, max: 1 }, partBytes: 1, leaseSeconds: 120 },
    };
    seen = {};
    server = createServer((req, res) => {
      seen = {
        auth: req.headers.authorization,
        protocol: req.headers['x-svk-protocol'] as string | undefined,
      };
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    url = `http://127.0.0.1:${port}`;
    process.env.SVK_TOKEN = TOKEN;
    delete process.env.SVK_SERVER;
  });

  afterEach(async () => {
    await new Promise((done) => server.close(done));
    for (const [key, value] of [
      ['SVK_TOKEN', saved.token],
      ['SVK_SERVER', saved.server],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const detectTools = async () => TOOLS;
  const doctorAt = async (argv: string[] = ['--server', url]) => {
    const c = capture();
    const code = await main(['doctor', '--json', ...argv], c.io, { detectTools });
    const text = c.out.join('') + c.err.join('');
    expect(text).not.toContain(TOKEN);
    return { code, report: JSON.parse(c.out.join('')), text };
  };

  it('is ok against a server that answers hello', async () => {
    const { code, report } = await doctorAt();
    expect(code).toBe(0);
    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.server).toEqual({
      ok: true,
      url,
      plugin: '0.1.0',
      protocol: { min: 1, max: 1 },
    });
    expect(seen).toEqual({ auth: `Bearer ${TOKEN}`, protocol: '1' });
  });

  it('reads the server from SVK_SERVER', async () => {
    process.env.SVK_SERVER = url;
    const { code, report } = await doctorAt([]);
    expect(code).toBe(0);
    expect(report.server.ok).toBe(true);
  });

  it('exits 3 and names the token on 401, without printing it', async () => {
    reply = { status: 401, body: { error: { message: `bad token ${TOKEN}` } } };
    const { code, report } = await doctorAt();
    expect(code).toBe(3);
    expect(report.ok).toBe(false);
    expect(report.server.ok).toBe(false);
    expect(report.problems.join('\n')).toMatch(/rejected the token \(401\)/);
  });

  it('exits 3 on 403 and says the worker actions are missing', async () => {
    reply = { status: 403, body: { error: { message: 'Forbidden' } } };
    const { code, report } = await doctorAt();
    expect(code).toBe(3);
    expect(report.problems.join('\n')).toMatch(/worker actions \(403\)/);
  });

  it('exits 3 on 426 and names the package to upgrade', async () => {
    reply = {
      status: 426,
      body: { error: { message: 'upgrade sequences-video-kit-processor', details: {} } },
    };
    const { code, report } = await doctorAt();
    expect(code).toBe(3);
    expect(report.problems.join('\n')).toMatch(/protocol mismatch \(426\): upgrade/);
    expect(report.problems.join('\n')).toContain('sequences-video-kit-processor');
  });

  it('exits 3 when the server cannot be reached', async () => {
    await new Promise((done) => server.close(done));
    const { code, report } = await doctorAt();
    server = createServer();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    expect(code).toBe(3);
    expect(report.server.ok).toBe(false);
    expect(report.problems.join('\n')).toContain(`cannot reach ${url}`);
  });

  it('exits 3 without a token and does not call the server', async () => {
    delete process.env.SVK_TOKEN;
    const { code, report } = await doctorAt();
    expect(code).toBe(3);
    expect(report.problems).toContain('SVK_TOKEN is not set');
    expect(seen).toEqual({});
  });

  it('exits 1 when a tool is missing, before the server check', async () => {
    const c = capture();
    const missing = async () => ({
      ...TOOLS,
      ffmpeg: { ok: false, path: 'ffmpeg' },
      encoders: { libx264: false, libx265: false, libwebp: true, aac: false },
    });
    expect(await main(['doctor', '--json', '--server', url], c.io, { detectTools: missing })).toBe(
      1
    );
    const report = JSON.parse(c.out.join(''));
    expect(report.ok).toBe(false);
    expect(report.problems[0]).toContain('ffmpeg not found');
  });

  it('reports ok false and a problem without --server when libx264 is missing', async () => {
    const c = capture();
    const noX264 = async () => ({
      ...TOOLS,
      encoders: { libx264: false, libx265: false, libwebp: true, aac: true },
    });
    expect(await main(['doctor', '--json'], c.io, { detectTools: noX264 })).toBe(1);
    const report = JSON.parse(c.out.join(''));
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual(['libx264 missing']);
    expect(report).not.toHaveProperty('server');
  });

  it('reports libwebp as a problem and exits 1 when it is missing', async () => {
    const c = capture();
    const noWebp = async () => ({
      ...TOOLS,
      encoders: { libx264: true, libx265: false, libwebp: false, aac: true },
    });
    expect(await main(['doctor', '--json'], c.io, { detectTools: noWebp })).toBe(1);
    const report = JSON.parse(c.out.join(''));
    expect(report.ok).toBe(false);
    expect(report.problems).toEqual(['libwebp missing']);
    expect(report.encoders.libwebp).toBe(false);
  });
});
