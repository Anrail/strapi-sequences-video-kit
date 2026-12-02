import { describe, expect, it } from 'vitest';
import {
  isSafeId,
  isSafeJobId,
  isSafeName,
  PROTOCOL,
  RECIPE_VERSION,
  validateBundle,
  validateJobSpec,
} from '../src/protocol';
import * as root from '../src';

/** The example of spec section 7.1. */
const sequenceSpec = (): any => ({
  protocol: 1,
  jobId: '81',
  kind: 'sequence',
  source: {
    url: 'https://cdn.example/1/2/about_ab12cd34ef.mov',
    bytes: 912345678,
    name: 'about.mov',
  },
  common: { fps: 30 },
  outputs: [
    {
      id: '1920-h264',
      type: 'af',
      maxWidth: 1920,
      codec: 'h264',
      crf: 23,
      gop: 12,
      chunkBytes: 1048576,
    },
    {
      id: '1920-h265',
      type: 'af',
      maxWidth: 1920,
      codec: 'h265',
      crf: 27,
      gop: 12,
      chunkBytes: 1048576,
    },
    { id: 'poster', type: 'poster', time: 0, maxWidth: 1920, smallWidth: 854, quality: 80 },
    { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 },
  ],
  limits: { threads: 0, nice: 19 },
});

const streamSpec = (): any => ({
  protocol: 1,
  jobId: '82',
  kind: 'stream',
  source: { url: 'https://cdn.example/1/3/reel_ab12cd34ef.mov', bytes: 1000 },
  outputs: [
    {
      id: 'hls',
      type: 'hls',
      ladder: [
        { height: 480, crf: 26, maxrateKbps: 1200 },
        { height: 720, crf: 24, maxrateKbps: 2800 },
        { height: 1080, crf: 23, maxrateKbps: 5000 },
      ],
      small: 480,
      audio: false,
      maxFps: 30,
      segmentSeconds: 2,
    },
    { id: 'poster', type: 'poster', maxWidth: 1920, smallWidth: 854, quality: 80 },
  ],
});

const hash = (digit: string) => digit.repeat(64);

/** The example of spec section 7.2, with every referenced chunk listed. */
const bundle = (): any => ({
  protocol: 1,
  jobId: '81',
  processor: '0.1.0',
  ffmpeg: '6.1.1',
  probe: { width: 3840, height: 2160, fps: 50, duration: 7.9, frames: 395, hasAudio: false },
  outputs: [
    {
      id: '1920-h264',
      type: 'af',
      status: 'ok',
      meta: {
        width: 1920,
        height: 1080,
        codec: 'avc1.640028',
        fps: 30,
        totalFrames: 239,
        bytes: 2900000,
      },
      files: [
        { name: 'c000.bin', role: 'chunk', bytes: 1048000, sha256: hash('a') },
        { name: 'c001.bin', role: 'chunk', bytes: 1048000, sha256: hash('b') },
        {
          name: 'manifest.json',
          role: 'af-manifest',
          bytes: 9100,
          sha256: hash('c'),
          refs: ['c000.bin', 'c001.bin'],
        },
      ],
    },
    { id: '2560-h264', type: 'af', status: 'skipped', reason: 'wider than the source' },
  ],
});

const specErrors = (input: unknown): string[] => {
  const result = validateJobSpec(input);
  return result.ok ? [] : result.errors;
};

const bundleErrors = (input: unknown): string[] => {
  const result = validateBundle(input);
  return result.ok ? [] : result.errors;
};

const expectSpecError = (change: (spec: any) => void, message: string) => {
  const spec = sequenceSpec();
  change(spec);
  expect(validateJobSpec(spec).ok).toBe(false);
  expect(specErrors(spec)).toContainEqual(expect.stringContaining(message));
};

describe('protocol constants', () => {
  it('declares protocol 1 and recipe version 1', () => {
    expect(PROTOCOL).toEqual({ min: 1, max: 1 });
    expect(RECIPE_VERSION).toBe(1);
  });

  it('is re-exported from the package root', () => {
    expect(root.PROTOCOL).toBe(PROTOCOL);
    expect(root.validateJobSpec).toBe(validateJobSpec);
  });
});

describe('safe identifiers', () => {
  it('accepts well-formed output ids, file names and job ids', () => {
    expect(isSafeId('1920-h264')).toBe(true);
    expect(isSafeId('a'.repeat(64))).toBe(true);
    expect(isSafeName('manifest.json')).toBe(true);
    expect(isSafeName('a'.repeat(128))).toBe(true);
    expect(isSafeJobId('81')).toBe(true);
    expect(isSafeJobId('Job_a-1')).toBe(true);
  });

  it.each(['../x', 'a/b', '', 'A', '-a', 'a.b', 'a\n', 'a'.repeat(65), 1, undefined])(
    'rejects the output id %j',
    (id) => {
      expect(isSafeId(id)).toBe(false);
    }
  );

  it.each(['../x', 'a/b', '', '.hidden', 'A.bin', 'a\\b', 'a'.repeat(129), 1, undefined])(
    'rejects the file name %j',
    (name) => {
      expect(isSafeName(name)).toBe(false);
    }
  );

  it.each(['../x', 'a/b', '', '.', '_a', 'a'.repeat(65), 81, undefined])(
    'rejects the job id %j',
    (id) => {
      expect(isSafeJobId(id)).toBe(false);
    }
  );
});

describe('validateJobSpec', () => {
  it('accepts the sequence spec of spec 7.1 and returns it', () => {
    expect(validateJobSpec(sequenceSpec())).toEqual({ ok: true, spec: sequenceSpec() });
  });

  it('accepts a stream spec and returns it', () => {
    expect(validateJobSpec(streamSpec())).toEqual({ ok: true, spec: streamSpec() });
  });

  it('rejects an input that is not an object', () => {
    expect(specErrors(null)).toContainEqual(expect.stringContaining('spec must be an object'));
  });

  it('rejects an unsupported protocol', () => {
    expectSpecError((s) => (s.protocol = 7), 'unsupported protocol 7 (supported 1..1)');
  });

  it('rejects an unsafe job id', () => {
    expectSpecError((s) => (s.jobId = '../x'), 'jobId must match');
  });

  it('rejects an unknown kind', () => {
    expectSpecError((s) => (s.kind = 'image'), 'kind must be sequence or stream');
  });

  it('rejects a missing source', () => {
    expectSpecError((s) => delete s.source, 'source must be an object');
  });

  it('rejects a bad source url and size', () => {
    expectSpecError((s) => (s.source.url = ''), 'source.url must be a non-empty string');
    expectSpecError((s) => (s.source.bytes = -1), 'source.bytes must be a non-negative integer');
  });

  it('rejects a bad common frame rate', () => {
    expectSpecError((s) => (s.common.fps = 0), 'common.fps must be a number');
    expectSpecError((s) => (s.common.fps = 121), 'common.fps must be a number');
  });

  it('rejects bad limits', () => {
    expectSpecError((s) => (s.limits.threads = -1), 'limits.threads must be');
    expectSpecError((s) => (s.limits.nice = 20), 'limits.nice must be an integer from -20 to 19');
  });

  it('rejects empty outputs', () => {
    expectSpecError((s) => (s.outputs = []), 'outputs must be a non-empty array');
  });

  it('rejects an unknown output type', () => {
    expectSpecError((s) => (s.outputs[0].type = 'gif'), 'outputs[0].type must be one of');
  });

  it('rejects a duplicate output id', () => {
    expectSpecError((s) => (s.outputs[1].id = '1920-h264'), 'outputs[1].id duplicates 1920-h264');
  });

  it.each(['../x', 'a/b', '', 'A'])('rejects the output id %j', (id) => {
    expectSpecError((s) => (s.outputs[0].id = id), 'outputs[0].id must match');
  });

  it.each([1921, 256, 4000])('rejects the af maxWidth %d', (maxWidth) => {
    expectSpecError(
      (s) => (s.outputs[0].maxWidth = maxWidth),
      'outputs[0].maxWidth must be an even integer from 320 to 3840'
    );
  });

  it('rejects an unknown codec', () => {
    expectSpecError((s) => (s.outputs[0].codec = 'av1'), 'outputs[0].codec must be h264 or h265');
  });

  it.each([-1, 52])('rejects the crf %d', (crf) => {
    expectSpecError(
      (s) => (s.outputs[1].crf = crf),
      'outputs[1].crf must be an integer from 0 to 51'
    );
    expectSpecError(
      (s) => (s.outputs[3].crf = crf),
      'outputs[3].crf must be an integer from 0 to 51'
    );
  });

  it('rejects gop 0', () => {
    expectSpecError((s) => (s.outputs[0].gop = 0), 'outputs[0].gop must be an integer');
  });

  it.each([1000, 20000000])('rejects the chunkBytes %d', (chunkBytes) => {
    expectSpecError(
      (s) => (s.outputs[0].chunkBytes = chunkBytes),
      'outputs[0].chunkBytes must be an integer from 262144 to 16777216'
    );
  });

  it('rejects a bad mp4 width and poster time', () => {
    expectSpecError((s) => (s.outputs[3].maxWidth = 721), 'outputs[3].maxWidth must be');
    expectSpecError((s) => (s.outputs[2].time = -1), 'outputs[2].time must be');
  });

  it.each([
    ['maxWidth', 1921, 'outputs[2].maxWidth must be a positive even integer'],
    ['maxWidth', 0, 'outputs[2].maxWidth must be a positive even integer'],
    ['maxWidth', undefined, 'outputs[2].maxWidth must be a positive even integer'],
    ['smallWidth', 853, 'outputs[2].smallWidth must be a positive even integer'],
    ['smallWidth', 85.5, 'outputs[2].smallWidth must be a positive even integer'],
    ['smallWidth', undefined, 'outputs[2].smallWidth must be a positive even integer'],
    ['smallWidth', 1922, 'outputs[2].smallWidth must not exceed maxWidth'],
    ['quality', 0, 'outputs[2].quality must be an integer from 1 to 100'],
    ['quality', 101, 'outputs[2].quality must be an integer from 1 to 100'],
    ['quality', 80.5, 'outputs[2].quality must be an integer from 1 to 100'],
    ['quality', undefined, 'outputs[2].quality must be an integer from 1 to 100'],
  ])('rejects a poster with %s %s', (field, value, message) => {
    expectSpecError((s) => (s.outputs[2][field] = value), message);
  });

  it('accepts a poster whose small width equals its width', () => {
    const spec = sequenceSpec();
    spec.outputs[2].smallWidth = spec.outputs[2].maxWidth;
    expect(specErrors(spec)).toEqual([]);
  });

  it('rejects an hls output in a sequence job', () => {
    expectSpecError(
      (s) => s.outputs.push(streamSpec().outputs[0]),
      'outputs[4].type hls is not allowed in a sequence job'
    );
  });

  it('rejects an af output in a stream job', () => {
    const spec = streamSpec();
    spec.outputs.push(sequenceSpec().outputs[0]);
    expect(specErrors(spec)).toContainEqual(
      expect.stringContaining('outputs[2].type af is not allowed in a stream job')
    );
  });

  it('rejects bad hls fields', () => {
    const spec = streamSpec();
    Object.assign(spec.outputs[0], { small: 0, audio: 'no', maxFps: 121 });
    spec.outputs[0].ladder = [
      { height: 145, crf: 52, maxrateKbps: 0 },
      { height: 720, crf: 24, maxrateKbps: 2800 },
      { height: 720, crf: 24, maxrateKbps: 2800 },
    ];
    const errors = specErrors(spec);
    for (const message of [
      'outputs[0].ladder[0].height must be an even integer from 144 to 2160',
      'outputs[0].ladder[0].crf must be an integer from 0 to 51',
      'outputs[0].ladder[0].maxrateKbps must be a positive integer',
      'outputs[0].ladder[2].height duplicates 720',
      'outputs[0].small must be a positive integer',
      'outputs[0].audio must be a boolean',
      'outputs[0].maxFps must be a number',
    ]) {
      expect(errors).toContainEqual(expect.stringContaining(message));
    }
  });

  it('requires segmentSeconds', () => {
    const spec = streamSpec();
    delete spec.outputs[0].segmentSeconds;
    expect(specErrors(spec)).toContainEqual(
      expect.stringContaining('outputs[0].segmentSeconds must be a positive even integer')
    );
  });

  it.each([0, 3, 2.5, -2, '2'])('rejects segmentSeconds %s', (value) => {
    const spec = streamSpec();
    spec.outputs[0].segmentSeconds = value;
    expect(specErrors(spec)).toContainEqual(
      expect.stringContaining('outputs[0].segmentSeconds must be a positive even integer')
    );
  });

  it.each([2, 4])('accepts segmentSeconds %d', (value) => {
    const spec = streamSpec();
    spec.outputs[0].segmentSeconds = value;
    expect(validateJobSpec(spec)).toMatchObject({ ok: true });
  });

  it.each([0, 7])('rejects a ladder of %d rungs', (count) => {
    const spec = streamSpec();
    spec.outputs[0].ladder = Array.from({ length: count }, (_, i) => ({
      height: 144 + i * 2,
      crf: 23,
      maxrateKbps: 1000,
    }));
    expect(specErrors(spec)).toContainEqual(
      expect.stringContaining('outputs[0].ladder must be an array of 1 to 6 rungs')
    );
  });

  it('collects all errors', () => {
    const spec = sequenceSpec();
    spec.protocol = 7;
    spec.kind = 'image';
    spec.outputs[0].crf = 52;
    expect(specErrors(spec)).toHaveLength(3);
  });
});

describe('validateBundle', () => {
  const expectBundleError = (change: (value: any) => void, message: string) => {
    const value = bundle();
    change(value);
    expect(validateBundle(value).ok).toBe(false);
    expect(bundleErrors(value)).toContainEqual(expect.stringContaining(message));
  };

  it('accepts the bundle of spec 7.2 and returns it', () => {
    expect(validateBundle(bundle())).toEqual({ ok: true, bundle: bundle() });
  });

  it('rejects an input that is not an object', () => {
    expect(bundleErrors([])).toContainEqual(expect.stringContaining('bundle must be an object'));
  });

  it('rejects an unsupported protocol', () => {
    expectBundleError((b) => (b.protocol = 7), 'unsupported protocol 7 (supported 1..1)');
  });

  it('rejects bad header fields', () => {
    expectBundleError((b) => (b.jobId = 'a/b'), 'jobId must match');
    expectBundleError((b) => delete b.processor, 'processor must be a string');
    expectBundleError((b) => (b.ffmpeg = 6), 'ffmpeg must be a string');
    expectBundleError((b) => delete b.probe, 'probe must be an object');
    expectBundleError((b) => delete b.outputs, 'outputs must be an array');
  });

  it('rejects unsafe or duplicate output ids', () => {
    expectBundleError((b) => (b.outputs[0].id = '../x'), 'outputs[0].id must match');
    expectBundleError((b) => (b.outputs[1].id = '1920-h264'), 'outputs[1].id duplicates');
  });

  it('rejects an unknown output type and status', () => {
    expectBundleError((b) => (b.outputs[0].type = 'gif'), 'outputs[0].type must be one of');
    expectBundleError((b) => (b.outputs[0].status = 'done'), 'outputs[0].status must be one of');
  });

  it('rejects an ok output without files', () => {
    expectBundleError(
      (b) => (b.outputs[0].files = []),
      'outputs[0].files must be a non-empty array'
    );
    expectBundleError(
      (b) => delete b.outputs[0].files,
      'outputs[0].files must be a non-empty array'
    );
  });

  it.each(['../x', 'a/b', '', '.hidden'])('rejects the file name %j', (name) => {
    expectBundleError(
      (b) => (b.outputs[0].files[0].name = name),
      'outputs[0].files[0].name must match'
    );
  });

  it('rejects a duplicate file name within an output', () => {
    expectBundleError(
      (b) => (b.outputs[0].files[1].name = 'c000.bin'),
      'outputs[0].files[1].name duplicates c000.bin'
    );
  });

  it('rejects a bad role, size and hash', () => {
    expectBundleError((b) => (b.outputs[0].files[0].role = 'x'), 'files[0].role must be one of');
    expectBundleError(
      (b) => (b.outputs[0].files[0].bytes = 1.5),
      'files[0].bytes must be a non-negative integer'
    );
    expectBundleError(
      (b) => (b.outputs[0].files[0].sha256 = hash('A')),
      'files[0].sha256 must be 64 lowercase hex characters'
    );
    expectBundleError(
      (b) => (b.outputs[0].files[0].sha256 = 'abc'),
      'files[0].sha256 must be 64 lowercase hex characters'
    );
  });

  it('rejects a manifest ref that names a file of another output', () => {
    const value = bundle();
    value.outputs[1] = {
      id: '1280-h264',
      type: 'af',
      status: 'ok',
      files: [{ name: 'c009.bin', role: 'chunk', bytes: 10, sha256: hash('d') }],
    };
    value.outputs[0].files[2].refs = ['c000.bin', 'c009.bin'];
    expect(bundleErrors(value)).toEqual([
      'outputs[0].files[2].refs names c009.bin, which is not a file of output 1920-h264',
    ]);
  });

  it('rejects refs on a chunk', () => {
    expectBundleError(
      (b) => (b.outputs[0].files[0].refs = ['c001.bin']),
      'outputs[0].files[0].refs is allowed only on af-manifest, hls-playlist, hls-master'
    );
  });

  it('rejects refs that are not a list of names', () => {
    expectBundleError(
      (b) => (b.outputs[0].files[2].refs = 'c000.bin'),
      'outputs[0].files[2].refs must be an array of file names'
    );
  });
});
