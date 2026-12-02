import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Sample, SampleSource } from '../src/af/samples';
import { encodeJob } from '../src/encode';
import { CancelledError, FfmpegError } from '../src/errors';
import { ndjsonEmitter } from '../src/events';
import type { ProbeResult } from '../src/ffmpeg/probe';
import type { runFfmpeg } from '../src/ffmpeg/run';
import { validateBundle, type JobSpec, type NdjsonEvent } from '../src/protocol';
import { PROCESSOR_VERSION } from '../src/version';

const TMP = join(__dirname, '..', '.tmp');
const TOOLS = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', ffmpegVersion: '7.1' };

const SPEC: JobSpec = {
  protocol: 1,
  jobId: '81',
  kind: 'sequence',
  source: {},
  outputs: [
    {
      id: '1920-h264',
      type: 'af',
      maxWidth: 1920,
      codec: 'h264',
      crf: 23,
      gop: 12,
      chunkBytes: 262144,
    },
    {
      id: '2560-h264',
      type: 'af',
      maxWidth: 2560,
      codec: 'h264',
      crf: 23,
      gop: 12,
      chunkBytes: 262144,
    },
    { id: 'poster', type: 'poster', time: 0, maxWidth: 1920, smallWidth: 854, quality: 80 },
    { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 },
  ],
};

const PROBE: ProbeResult = {
  width: 1920,
  height: 1080,
  fps: 30,
  duration: 2,
  frames: 60,
  hasAudio: false,
  videoCodec: 'h264',
  bytes: 1000,
};

type Run = typeof runFfmpeg;

/** Writes a small file for the target of the arguments, which is the last one. */
const fakeRun: Run = async ({ args, onProgress }) => {
  const files = args.filter((arg) => arg.endsWith('.webp'));
  for (const file of files.length > 0 ? files : [args[args.length - 1]!]) {
    await writeFile(file, `fake ${basename(file)}`);
  }
  onProgress?.(50);
  onProgress?.(100);
};

const isPoster = (args: string[]) => args.includes('-frames:v');

/** 60 samples of 40000 bytes with a key frame every 12, so five chunks of 262144 bytes or more. */
const fakeRead = async (mp4Path: string): Promise<SampleSource> => {
  await stat(mp4Path);
  async function* samples(): AsyncGenerator<Sample> {
    for (let i = 0; i < 60; i += 1) {
      yield {
        data: new Uint8Array(40000).fill(i),
        t: Math.round((i / 30) * 1e6),
        key: i % 12 === 0,
      };
    }
  }
  return {
    codec: 'avc1.640028',
    width: 1920,
    height: 1080,
    description: 'AWQAKA==',
    measuredFps: 29.97,
    count: 60,
    samples: samples(),
  };
};

const sha256 = async (path: string) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex');

describe('encodeJob', () => {
  let dir: string;
  let outDir: string;
  let source: string;
  let lines: string[];

  beforeEach(async () => {
    await mkdir(TMP, { recursive: true });
    dir = await mkdtemp(join(TMP, 'encode-'));
    outDir = join(dir, 'out');
    source = join(dir, 'master.mp4');
    await writeFile(source, 'master');
    lines = [];
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const events = () => lines.map((line) => JSON.parse(line) as NdjsonEvent);

  const encode = ({
    spec = SPEC,
    run = fakeRun,
    signal,
  }: { spec?: JobSpec; run?: Run; signal?: AbortSignal } = {}) =>
    encodeJob({
      spec,
      outDir,
      sourcePath: source,
      tools: TOOLS,
      emit: ndjsonEmitter((line) => lines.push(line)),
      signal,
      deps: { run, read: fakeRead, probe: async () => PROBE },
    });

  it('writes a bundle that describes every file on disk', async () => {
    const result = await encode();

    expect(result.status).toBe('ok');
    expect(result.bundlePath).toBe(join(outDir, 'bundle.json'));
    const bundle = JSON.parse(await readFile(result.bundlePath!, 'utf8'));
    expect(bundle).toEqual(result.bundle);
    expect(validateBundle(bundle).ok).toBe(true);
    expect(bundle).toMatchObject({
      protocol: 1,
      jobId: '81',
      processor: PROCESSOR_VERSION,
      ffmpeg: '7.1',
    });
    expect(bundle.probe).toEqual({
      width: 1920,
      height: 1080,
      fps: 30,
      duration: 2,
      frames: 60,
      hasAudio: false,
    });

    const [af, wide, poster, fallback] = result.bundle!.outputs;
    expect(wide).toEqual({
      id: '2560-h264',
      type: 'af',
      status: 'skipped',
      reason: 'wider than the source',
    });
    expect(existsSync(join(outDir, '2560-h264'))).toBe(false);

    for (const output of [af!, poster!, fallback!]) {
      expect(output.status).toBe('ok');
      for (const file of output.files!) {
        const path = join(outDir, output.id, file.name);
        expect(file.bytes).toBe((await stat(path)).size);
        expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(file.sha256).toBe(await sha256(path));
      }
    }

    const chunkNames = ['c000.bin', 'c001.bin', 'c002.bin', 'c003.bin', 'c004.bin'];
    expect(af!.files!.map((file) => [file.name, file.role])).toEqual([
      ...chunkNames.map((name) => [name, 'chunk']),
      ['manifest.json', 'af-manifest'],
    ]);
    expect(af!.files![5]!.refs).toEqual(chunkNames);
    expect(af!.meta).toEqual({
      width: 1920,
      height: 1080,
      codec: 'avc1.640028',
      fps: 30,
      totalFrames: 60,
      bytes: af!.files!.reduce((sum, file) => sum + file.bytes, 0),
    });
    const manifest = JSON.parse(await readFile(join(outDir, '1920-h264', 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({ codec: 'avc1.640028', fps: 30, totalFrames: 60 });
    expect(manifest.chunks.map((chunk: { file: string }) => chunk.file)).toEqual(chunkNames);

    expect(poster!.files!.map((file) => [file.name, file.role])).toEqual([
      ['poster.webp', 'poster'],
      ['poster-small.webp', 'poster'],
    ]);
    expect(poster!.meta).toEqual({ width: 1920, height: 1080 });
    expect(fallback!.files!.map((file) => [file.name, file.role])).toEqual([
      ['fallback.mp4', 'fallback'],
    ]);
  });

  it('emits start, probe, progress, one output event per output in order, then done', async () => {
    const result = await encode();
    const all = events();

    expect(all[0]).toEqual({
      event: 'start',
      jobId: '81',
      outputs: ['1920-h264', '2560-h264', 'poster', 'fallback'],
      processor: PROCESSOR_VERSION,
      ffmpeg: '7.1',
    });
    expect(all[1]).toEqual({ event: 'probe', ...PROBE });
    expect(all[all.length - 1]).toEqual({
      event: 'done',
      status: 'ok',
      bundle: result.bundlePath,
    });

    const steps = all.slice(2, -1).map((event) => {
      if (event.event === 'progress') return `progress ${event.output} ${event.stage}`;
      if (event.event === 'output') return `output ${event.output} ${event.status}`;
      return event.event;
    });
    expect(steps.filter((step, i) => step !== steps[i - 1])).toEqual([
      'progress 1920-h264 encode',
      'progress 1920-h264 pack',
      'output 1920-h264 ok',
      'output 2560-h264 skipped',
      'progress poster encode',
      'output poster ok',
      'progress fallback encode',
      'output fallback ok',
    ]);
    expect(all).toContainEqual({
      event: 'progress',
      output: '1920-h264',
      stage: 'pack',
      percent: 100,
    });
  });

  it('re-times to common.fps: ffmpeg arguments, progress frames and the manifest rate', async () => {
    const calls: { args: string[]; totalFrames: number }[] = [];
    const result = await encode({
      spec: { ...SPEC, common: { fps: 25 }, limits: { threads: 2, nice: 10 } },
      run: async (options) => {
        calls.push(options);
        expect(options.nice).toBe(10);
        await fakeRun(options);
      },
    });

    expect(calls.map((call) => call.totalFrames)).toEqual([50, 50, 50]);
    expect(calls[0]!.args).toEqual(expect.arrayContaining(['-r', '25', '-threads', '2']));
    expect(calls[2]!.args).toEqual(expect.arrayContaining(['-r', '25']));
    expect(result.bundle!.outputs[0]!.meta!.fps).toBe(25);
  });

  it('reports partial and removes the directory of a failed output', async () => {
    const result = await encode({
      run: async (options) => {
        await fakeRun(options);
        if (isPoster(options.args)) {
          throw new FfmpegError('ffmpeg exited with code 1', {
            retryable: true,
            code: 1,
            stderrTail: '',
          });
        }
      },
    });

    expect(result.status).toBe('partial');
    expect(result.bundle!.outputs.map((output) => output.status)).toEqual([
      'ok',
      'skipped',
      'failed',
      'ok',
    ]);
    expect(result.bundle!.outputs[2]!.reason).toBe('ffmpeg exited with code 1');
    expect(existsSync(join(outDir, 'poster'))).toBe(false);
    expect(events()).toContainEqual({
      event: 'output',
      output: 'poster',
      status: 'failed',
      reason: 'ffmpeg exited with code 1',
    });
    expect(events().at(-1)).toMatchObject({ event: 'done', status: 'partial' });
  });

  it('fails an hls output whose ffmpeg run fails and removes its folder', async () => {
    const result = await encode({
      run: async (options) => {
        await fakeRun(options);
        if (options.args.includes('hls')) {
          throw new FfmpegError('ffmpeg exited with code 1', {
            retryable: true,
            code: 1,
            stderrTail: '',
          });
        }
      },
      spec: {
        ...SPEC,
        kind: 'stream',
        outputs: [
          {
            id: 'hls',
            type: 'hls',
            ladder: [{ height: 480, crf: 23, maxrateKbps: 1000 }],
            small: 480,
            audio: false,
            maxFps: 30,
            segmentSeconds: 2,
          },
          { id: 'poster', type: 'poster', maxWidth: 1920, smallWidth: 854, quality: 80 },
        ],
      },
    });

    expect(result.status).toBe('partial');
    expect(result.bundle!.outputs[0]).toEqual({
      id: 'hls',
      type: 'hls',
      status: 'failed',
      reason: 'ffmpeg exited with code 1',
    });
    expect(existsSync(join(outDir, 'hls'))).toBe(false);
  });

  it('emits error and writes no bundle when every output fails', async () => {
    const result = await encode({
      run: async () => {
        throw new FfmpegError('boom', { retryable: true, code: 1, stderrTail: '' });
      },
    });

    expect(result).toEqual({ bundle: null, bundlePath: null, status: 'failed' });
    expect(existsSync(join(outDir, 'bundle.json'))).toBe(false);
    expect(events().at(-1)).toMatchObject({ event: 'error', retryable: true });
    expect(events().some((event) => event.event === 'done')).toBe(false);
    expect(await readdir(outDir)).toEqual([]);
  });

  it('removes the temporary directory', async () => {
    const targets: string[] = [];
    await encode({
      run: async (options) => {
        targets.push(options.args[options.args.length - 1]!);
        await fakeRun(options);
      },
    });

    expect(dirname(targets[0]!)).toBe(join(outDir, '.tmp'));
    expect(existsSync(join(outDir, '.tmp'))).toBe(false);
    expect((await readdir(outDir)).sort()).toEqual([
      '1920-h264',
      'bundle.json',
      'fallback',
      'poster',
    ]);
  });

  it('rejects with CancelledError and empties the out dir when aborted mid-run', async () => {
    const controller = new AbortController();
    let calls = 0;
    const promise = encode({
      signal: controller.signal,
      run: async (options) => {
        calls += 1;
        await fakeRun(options);
        if (isPoster(options.args)) {
          controller.abort();
          throw new CancelledError();
        }
      },
    });

    await expect(promise).rejects.toBeInstanceOf(CancelledError);
    expect(calls).toBe(2);
    expect(await readdir(outDir)).toEqual([]);
    expect(events().some((event) => ['done', 'error'].includes(event.event))).toBe(false);
  });

  it('emits a permanent error for a source that is neither a file nor an http url', async () => {
    const promise = encodeJob({
      spec: { ...SPEC, source: { url: 'file:///etc/passwd' } },
      outDir,
      tools: TOOLS,
      emit: ndjsonEmitter((line) => lines.push(line)),
      deps: {
        run: fakeRun,
        read: fakeRead,
        probe: async () => PROBE,
        download: async () => {
          throw new Error('must not be called');
        },
      },
    });

    await expect(promise).rejects.toMatchObject({ name: 'SvkError', retryable: false });
    expect(events().at(-1)).toMatchObject({ event: 'error', retryable: false });
    expect(await readdir(outDir)).toEqual([]);
  });

  it('downloads an http source into the temporary directory and deletes it', async () => {
    const probed: string[] = [];
    const result = await encodeJob({
      spec: { ...SPEC, source: { url: 'https://cdn.example/about.mov' } },
      outDir,
      tools: TOOLS,
      deps: {
        run: fakeRun,
        read: fakeRead,
        probe: async ({ file }) => {
          probed.push(await readFile(file, 'utf8'), file);
          return PROBE;
        },
        download: async (url, file) => writeFile(file, url),
      },
    });

    expect(result.status).toBe('ok');
    expect(probed).toEqual(['https://cdn.example/about.mov', join(outDir, '.tmp', 'source')]);
    expect(existsSync(join(outDir, '.tmp'))).toBe(false);
  });
});
