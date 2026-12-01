/** Needs a real ffmpeg: run with `SVK_FFMPEG=<path to ffmpeg>`. */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSamples, type Sample, type SampleSource } from '../src/af/samples';
import { afArgs } from '../src/ffmpeg/args';
import { runFfmpeg } from '../src/ffmpeg/run';

const TMP = join(__dirname, '..', '.tmp');

describe.skipIf(!process.env.SVK_FFMPEG)('readSamples', () => {
  let dir: string | undefined;
  let source: SampleSource;
  const samples: Sample[] = [];

  beforeAll(async () => {
    const bin = process.env.SVK_FFMPEG!;
    await mkdir(TMP, { recursive: true });
    dir = await mkdtemp(join(TMP, 'samples-'));
    const master = join(dir, 'master.mp4');
    const encoded = join(dir, 'encoded.mp4');
    await runFfmpeg({
      bin,
      args: ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '2', '-y', master],
      totalFrames: 60,
    });
    await runFfmpeg({
      bin,
      args: afArgs({
        input: master,
        output: {
          id: '1280-h264',
          type: 'af',
          maxWidth: 1280,
          codec: 'h264',
          crf: 23,
          gop: 12,
          chunkBytes: 1048576,
        },
        size: { width: 1280, height: 720 },
        threads: 0,
        tmpFile: encoded,
      }),
      totalFrames: 60,
    });
    source = await readSamples(encoded);
    for await (const sample of source.samples) samples.push(sample);
  }, 120_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it('describes the track', () => {
    expect(source.codec.startsWith('avc1.')).toBe(true);
    expect(source.width).toBe(1280);
    expect(source.height).toBe(720);
    expect(source.measuredFps).toBeCloseTo(30, 3);
    expect(source.count).toBe(60);
  });

  it('gives the codec configuration without the box header', () => {
    const description = Buffer.from(source.description, 'base64');
    expect(description.length).toBeGreaterThan(0);
    // An AVCDecoderConfigurationRecord starts with its version, 1.
    expect(description[0]).toBe(1);
  });

  it('reads every sample with key frames at the GOP boundaries', () => {
    expect(samples).toHaveLength(60);
    expect(samples.flatMap((sample, i) => (sample.key ? [i] : []))).toEqual([0, 12, 24, 36, 48]);
    expect(samples.every((sample) => sample.data.length > 0)).toBe(true);
  });

  it('gives strictly increasing times in microseconds', () => {
    expect(samples.every((sample, i) => i === 0 || sample.t > samples[i - 1]!.t)).toBe(true);
    expect(samples[59]!.t - samples[0]!.t).toBeCloseTo((59 / 30) * 1e6, -1);
  });
});
