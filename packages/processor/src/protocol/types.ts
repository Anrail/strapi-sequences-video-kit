/** Protocol versions this package speaks (spec sections 7 and 8.2). */
export const PROTOCOL = { min: 1, max: 1 } as const;

/** Bumped only when the ffmpeg arguments of an output type change. */
export const RECIPE_VERSION = 1;

export interface AfOutput {
  id: string;
  type: 'af';
  maxWidth: number;
  codec: 'h264' | 'h265';
  crf: number;
  gop: number;
  chunkBytes: number;
}

/**
 * The three fields after `time` were added with the WebP poster in two widths. Nothing is
 * published to npm, so no compatibility with an older processor is kept.
 */
export interface PosterOutput {
  id: string;
  type: 'poster';
  /** Seconds, default 0. */
  time?: number;
  /** Width of `poster.webp`, never above the source width. */
  maxWidth: number;
  /** Width of `poster-small.webp`, never above the source width. */
  smallWidth: number;
  /** WebP quality, 1 to 100. */
  quality: number;
}

export interface Mp4Output {
  id: string;
  type: 'mp4';
  maxWidth: number;
  crf: number;
}

export interface HlsOutput {
  id: string;
  type: 'hls';
  ladder: { height: number; crf: number; maxrateKbps: number }[];
  small: number;
  audio: boolean;
  maxFps: number;
  /** Positive even integer: a segment starts on a keyframe, and the GOP is 2 seconds. */
  segmentSeconds: number;
}

export type Output = AfOutput | PosterOutput | Mp4Output | HlsOutput;

export interface JobSpec {
  protocol: number;
  jobId: string;
  kind: 'sequence' | 'stream';
  source: { url?: string; bytes?: number; name?: string };
  common?: { fps?: number };
  outputs: Output[];
  limits?: { threads?: number; nice?: number };
}

export interface Probe {
  width: number;
  height: number;
  fps: number;
  duration: number;
  frames: number;
  hasAudio: boolean;
}

export type FileRole =
  | 'chunk'
  | 'media'
  | 'poster'
  | 'fallback'
  | 'af-manifest'
  | 'hls-playlist'
  | 'hls-master';

export interface BundleFile {
  name: string;
  role: FileRole;
  bytes: number;
  sha256: string;
  /** Names of files of the same output that this file points to. */
  refs?: string[];
}

/** The named fields are set for `af` outputs. */
export interface OutputMeta {
  width?: number;
  height?: number;
  codec?: string;
  fps?: number;
  totalFrames?: number;
  bytes?: number;
  [key: string]: unknown;
}

export interface BundleOutput {
  id: string;
  type: Output['type'];
  status: 'ok' | 'skipped' | 'failed';
  reason?: string;
  meta?: OutputMeta;
  files?: BundleFile[];
}

export interface Bundle {
  protocol: number;
  jobId: string;
  processor: string;
  ffmpeg: string;
  probe: Probe;
  outputs: BundleOutput[];
}

/** One line of `--progress ndjson` output (spec section 6). */
export type NdjsonEvent =
  | { event: 'start'; jobId: string; outputs: string[]; processor: string; ffmpeg: string }
  | ({ event: 'probe' } & Probe)
  | { event: 'progress'; output: string; stage: 'encode' | 'pack'; percent: number; fps?: number }
  | { event: 'output'; output: string; status: BundleOutput['status']; reason?: string }
  | { event: 'log'; level: string; message: string }
  | { event: 'done'; status: 'ok' | 'partial'; bundle: string }
  | { event: 'error'; message: string; retryable: boolean };

/** What `svk run` ends with: the job's final status or why the run stopped (D21 item 9). */
export type RunStatus =
  | 'done'
  | 'partial'
  | 'failed'
  | 'cancelled'
  | 'interrupted'
  | 'lease-lost'
  | 'not-claimable'
  | 'setup-error'
  | 'retryable-error';

export interface UploadTotals {
  files: number;
  sentParts: number;
  skippedParts: number;
}

/** The lines of `svk run --json`: the encode events plus the worker's own. */
export type RunEvent =
  | NdjsonEvent
  | { event: 'claim'; jobId: string; server: string; resumed: boolean }
  | {
      event: 'upload';
      output: string;
      name: string;
      sentParts: number;
      skippedParts: number;
      totalParts: number;
    }
  | { event: 'publish'; status: string }
  | {
      event: 'summary';
      ok: boolean;
      exitCode: number;
      jobId: string;
      status: RunStatus;
      message?: string;
      uploaded: UploadTotals;
    };
