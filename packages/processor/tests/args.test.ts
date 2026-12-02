import { describe, expect, it } from 'vitest';
import { afArgs, levelFor, mp4Args, outputSize, posterArgs, shouldSkip } from '../src/ffmpeg/args';
import type { AfOutput, Mp4Output, Output, PosterOutput } from '../src/protocol';

const af = (maxWidth: number, codec: 'h264' | 'h265' = 'h264', id?: string): AfOutput => ({
  id: id ?? `${maxWidth}-${codec}`,
  type: 'af',
  maxWidth,
  codec,
  crf: 23,
  gop: 12,
  chunkBytes: 1048576,
});

/** The argument list of scripts/encode-af.cjs for 1920, h264, gop 12, crf 23, no fps. */
const SCRIPT_ARGS = [
  '-i',
  'in.mp4',
  '-c:v',
  'libx264',
  '-tag:v',
  'avc1',
  '-vf',
  "scale='min(1920,iw)':-2",
  '-crf',
  '23',
  '-map_metadata',
  '-1',
  '-refs',
  '1',
  '-sc_threshold',
  '0',
  '-level:v',
  '4.0',
  '-tune',
  'fastdecode',
  '-preset',
  'medium',
  '-profile:v',
  'high',
  '-pix_fmt',
  'yuv420p',
  '-g',
  '12',
  '-bf',
  '0',
  '-movflags',
  '+faststart',
  '-an',
  '-y',
  'out.mp4',
];

const build = (extra: Partial<Parameters<typeof afArgs>[0]> = {}) =>
  afArgs({
    input: 'in.mp4',
    output: af(1920),
    size: { width: 1920, height: 1080 },
    threads: 0,
    tmpFile: 'out.mp4',
    ...extra,
  });

/** The script list with extra tokens placed right before `-y`. */
const beforeY = (...tokens: string[]) => [
  ...SCRIPT_ARGS.slice(0, -2),
  ...tokens,
  ...SCRIPT_ARGS.slice(-2),
];

describe('afArgs', () => {
  it('matches encode-af.cjs token for token', () => {
    expect(build()).toEqual(SCRIPT_ARGS);
  });

  it('swaps encoder, tag and profile for h265', () => {
    const expected = [...SCRIPT_ARGS];
    expected[expected.indexOf('libx264')] = 'libx265';
    expected[expected.indexOf('avc1')] = 'hvc1';
    expected[expected.indexOf('high')] = 'main';
    expect(build({ output: af(1920, 'h265') })).toEqual(expected);
  });

  it('takes the level from the output size', () => {
    const args = build({ output: af(2560), size: { width: 2560, height: 1440 } });
    expect(args[args.indexOf('-level:v') + 1]).toBe('5.1');
    expect(args[args.indexOf('-vf') + 1]).toBe("scale='min(2560,iw)':-2");
  });

  it('inserts -r before -y when fps is given', () => {
    expect(build({ fps: 30 })).toEqual(beforeY('-r', '30'));
  });

  it('inserts -threads before -y when threads is positive', () => {
    expect(build({ threads: 4 })).toEqual(beforeY('-threads', '4'));
  });

  it('puts -r before -threads', () => {
    expect(build({ fps: 30, threads: 4 })).toEqual(beforeY('-r', '30', '-threads', '4'));
  });
});

describe('outputSize', () => {
  it('scales down to the maximum width', () => {
    expect(outputSize({ width: 3840, height: 2160 }, 1920)).toEqual({ width: 1920, height: 1080 });
  });

  it('rounds the height to the nearest even number', () => {
    expect(outputSize({ width: 1920, height: 1074 }, 1280)).toEqual({ width: 1280, height: 716 });
    // 1280x546 at 640 is 273 high before rounding.
    expect(outputSize({ width: 1280, height: 546 }, 640)).toEqual({ width: 640, height: 274 });
    expect(outputSize({ width: 1920, height: 817 }, 1280)).toEqual({ width: 1280, height: 544 });
  });

  it('never upscales', () => {
    expect(outputSize({ width: 1280, height: 720 }, 1920)).toEqual({ width: 1280, height: 720 });
  });
});

describe('levelFor', () => {
  it('is 4.0 up to 2097152 pixels and 5.1 above', () => {
    expect(levelFor({ width: 1920, height: 1080 })).toBe('4.0');
    expect(levelFor({ width: 2048, height: 1024 })).toBe('4.0');
    expect(levelFor({ width: 2048, height: 1026 })).toBe('5.1');
    expect(levelFor({ width: 2560, height: 1440 })).toBe('5.1');
  });
});

describe('posterArgs', () => {
  const output: PosterOutput = {
    id: 'poster',
    type: 'poster',
    maxWidth: 1920,
    smallWidth: 854,
    quality: 80,
  };
  const target = (label: string, file: string, threads: string[] = [], quality = '80') => [
    '-map',
    `[${label}]`,
    '-frames:v',
    '1',
    '-c:v',
    'libwebp',
    '-quality',
    quality,
    '-map_metadata',
    '-1',
    ...threads,
    file,
  ];
  const graph =
    "[0:v]split=2[a][b];[a]scale='min(1920,iw)':-2[full];[b]scale='min(854,iw)':-2[small]";

  it('writes the full and the small WebP from one run', () => {
    expect(
      posterArgs({
        input: 'in.mp4',
        output,
        threads: 0,
        file: 'poster.webp',
        smallFile: 'poster-small.webp',
      })
    ).toEqual([
      '-ss',
      '0',
      '-i',
      'in.mp4',
      '-filter_complex',
      graph,
      '-y',
      ...target('full', 'poster.webp'),
      ...target('small', 'poster-small.webp'),
    ]);
  });

  it('seeks to the poster time, takes the widths and quality, and limits threads', () => {
    expect(
      posterArgs({
        input: 'in.mp4',
        output: { ...output, time: 1.5, maxWidth: 1280, smallWidth: 640, quality: 60 },
        threads: 4,
        file: 'a.webp',
        smallFile: 'b.webp',
      })
    ).toEqual([
      '-ss',
      '1.5',
      '-i',
      'in.mp4',
      '-filter_complex',
      "[0:v]split=2[a][b];[a]scale='min(1280,iw)':-2[full];[b]scale='min(640,iw)':-2[small]",
      '-y',
      ...target('full', 'a.webp', ['-threads', '4'], '60'),
      ...target('small', 'b.webp', ['-threads', '4'], '60'),
    ]);
  });
});

describe('mp4Args', () => {
  const output: Mp4Output = { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 };
  const head = [
    '-i',
    'in.mp4',
    '-c:v',
    'libx264',
    '-crf',
    '26',
    '-preset',
    'medium',
    '-profile:v',
    'high',
    '-pix_fmt',
    'yuv420p',
    '-vf',
    "scale='min(720,iw)':-2",
    '-movflags',
    '+faststart',
    '-an',
  ];

  it('builds the fallback arguments', () => {
    expect(mp4Args({ input: 'in.mp4', output, threads: 0, file: 'fallback.mp4' })).toEqual([
      ...head,
      '-y',
      'fallback.mp4',
    ]);
  });

  it('adds the frame rate and the thread limit', () => {
    expect(mp4Args({ input: 'in.mp4', output, fps: 30, threads: 4, file: 'fallback.mp4' })).toEqual(
      [...head, '-r', '30', '-threads', '4', '-y', 'fallback.mp4']
    );
  });
});

describe('shouldSkip', () => {
  const source = { width: 1920, height: 1080 };

  it('keeps an output that fits the source', () => {
    const outputs = [af(1280), af(1920)];
    expect(shouldSkip(outputs[0], source, outputs)).toBe(false);
    expect(shouldSkip(outputs[1], source, outputs)).toBe(false);
  });

  it('skips a too wide output when one of its codec fits', () => {
    const outputs = [af(1920), af(2560)];
    expect(shouldSkip(outputs[1], source, outputs)).toBe(true);
  });

  it('keeps a too wide output that is the only one of its codec', () => {
    const outputs = [af(2560), af(1920, 'h265')];
    expect(shouldSkip(outputs[0], source, outputs)).toBe(false);
  });

  it('keeps only the narrowest when none of the codec fits', () => {
    const outputs = [af(3840), af(2560)];
    expect(shouldSkip(outputs[1], source, outputs)).toBe(false);
    expect(shouldSkip(outputs[0], source, outputs)).toBe(true);
  });

  it('breaks a tie between equally wide outputs by id', () => {
    const outputs = [af(2560, 'h264', 'b'), af(2560, 'h264', 'a')];
    expect(shouldSkip(outputs[1], source, outputs)).toBe(false);
    expect(shouldSkip(outputs[0], source, outputs)).toBe(true);
  });

  it('works when the siblings do not include the output itself', () => {
    expect(shouldSkip(af(2560), source, [])).toBe(false);
    expect(shouldSkip(af(3840), source, [af(2560)])).toBe(true);
  });

  it('never skips poster and mp4 outputs', () => {
    const outputs: Output[] = [
      af(1280),
      { id: 'poster', type: 'poster', maxWidth: 1920, smallWidth: 854, quality: 80 },
      { id: 'fallback', type: 'mp4', maxWidth: 3840, crf: 26 },
    ];
    expect(shouldSkip(outputs[1], source, outputs)).toBe(false);
    expect(shouldSkip(outputs[2], source, outputs)).toBe(false);
  });
});
