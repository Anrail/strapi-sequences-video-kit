/**
 * ffmpeg argument lists (spec sections 4.1 and 4.3). A change to any list here needs a bump of
 * RECIPE_VERSION.
 */
import type { AfOutput, Mp4Output, Output, PosterOutput } from '../protocol';

interface Size {
  width: number;
  height: number;
}

const POSTER_MAX_WIDTH = 1920;
const MAX_LEVEL_4_PIXELS = 2097152;

const scaleFilter = (maxWidth: number) => `scale='min(${maxWidth},iw)':-2`;

const rateArgs = (fps: number | undefined) => (fps === undefined ? [] : ['-r', String(fps)]);

const threadArgs = (threads: number) => (threads > 0 ? ['-threads', String(threads)] : []);

/** Output frame size: never wider than the source, height rounded to the nearest even number. */
export const outputSize = (source: Size, maxWidth: number): Size => {
  const width = Math.min(maxWidth, source.width);
  const height = Math.round((source.height * width) / source.width / 2) * 2;
  return { width, height };
};

export const levelFor = (size: Size): '4.0' | '5.1' =>
  size.width * size.height <= MAX_LEVEL_4_PIXELS ? '4.0' : '5.1';

/** The argument list of the legacy `encode-af.cjs`, with the differences of spec section 4.1. */
export const afArgs = ({
  input,
  output,
  size,
  fps,
  threads,
  tmpFile,
}: {
  input: string;
  output: AfOutput;
  /** Output frame size, which decides the level. */
  size: Size;
  fps?: number;
  threads: number;
  tmpFile: string;
}): string[] => {
  const isH264 = output.codec === 'h264';
  return [
    '-i',
    input,
    '-c:v',
    isH264 ? 'libx264' : 'libx265',
    '-tag:v',
    isH264 ? 'avc1' : 'hvc1',
    '-vf',
    scaleFilter(output.maxWidth),
    '-crf',
    String(output.crf),
    '-map_metadata',
    '-1',
    '-refs',
    '1',
    '-sc_threshold',
    '0',
    '-level:v',
    levelFor(size),
    '-tune',
    'fastdecode',
    '-preset',
    'medium',
    '-profile:v',
    isH264 ? 'high' : 'main',
    '-pix_fmt',
    'yuv420p',
    '-g',
    String(output.gop),
    '-bf',
    '0',
    '-movflags',
    '+faststart',
    '-an',
    ...rateArgs(fps),
    ...threadArgs(threads),
    '-y',
    tmpFile,
  ];
};

export const posterArgs = ({
  input,
  output,
  threads,
  file,
}: {
  input: string;
  output: PosterOutput;
  threads: number;
  file: string;
}): string[] => [
  '-ss',
  String(output.time ?? 0),
  '-i',
  input,
  '-frames:v',
  '1',
  '-vf',
  scaleFilter(POSTER_MAX_WIDTH),
  '-q:v',
  '2',
  ...threadArgs(threads),
  '-y',
  file,
];

/** The plain MP4 for devices without WebCodecs. */
export const mp4Args = ({
  input,
  output,
  fps,
  threads,
  file,
}: {
  input: string;
  output: Mp4Output;
  fps?: number;
  threads: number;
  file: string;
}): string[] => [
  '-i',
  input,
  '-c:v',
  'libx264',
  '-crf',
  String(output.crf),
  '-preset',
  'medium',
  '-profile:v',
  'high',
  '-pix_fmt',
  'yuv420p',
  '-vf',
  scaleFilter(output.maxWidth),
  '-movflags',
  '+faststart',
  '-an',
  ...rateArgs(fps),
  ...threadArgs(threads),
  '-y',
  file,
];

/**
 * An `af` output wider than the source would duplicate the largest real variant, so it is skipped.
 * When no output of its codec fits the source, the narrowest one (then the lowest id) is kept.
 */
export const shouldSkip = (output: Output, source: Size, siblings: Output[]): boolean => {
  if (output.type !== 'af' || output.maxWidth <= source.width) return false;
  const sameCodec = siblings.filter(
    (other): other is AfOutput => other.type === 'af' && other.codec === output.codec
  );
  return sameCodec.some(
    (other) =>
      other.maxWidth <= source.width ||
      other.maxWidth < output.maxWidth ||
      (other.maxWidth === output.maxWidth && other.id < output.id)
  );
};
