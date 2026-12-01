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
  encoders: { libx264: true, libx265: false, aac: true },
};

const SPEC = {
  protocol: 1,
  jobId: '81',
  kind: 'sequence',
  source: {},
  outputs: [{ id: 'poster', type: 'poster' }],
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
    ]);
    expect(report).toEqual({
      processor: '0.1.0',
      protocol: { min: 1, max: 1 },
      ffmpeg: '7.1',
      ffprobe: '7.1',
      encoders: { libx264: true, libx265: false, aac: true },
      node: process.versions.node,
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
      encoders: { libx264: false, libx265: false, aac: true },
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
