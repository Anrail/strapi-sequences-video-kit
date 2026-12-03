export type SvkStreamMode = 'background' | 'player';

/** The answer of `GET /api/sequences-video-kit/streams/:slug` (spec 13.2). */
export interface SvkStreamResponse {
  hlsUrl: string;
  /** The playlist capped for phones; equals `hlsUrl` when there is no small one. */
  hlsUrlSmall: string;
  posterUrl: string | null;
  posterUrlSmall: string | null;
  /** CSS `aspect-ratio` value, e.g. `16 / 9`. */
  aspectRatio: string;
  mode: SvkStreamMode;
  /** Seconds. */
  duration: number;
  title: string;
}

export type SvkCodec = 'h264' | 'h265';

export interface SvkSequenceVariant {
  id: string;
  width: number;
  height: number;
  codec: SvkCodec;
  codecString: string;
  bytes: number;
  manifestUrl: string;
}

/** The answer of `GET /api/sequences-video-kit/sequences/:slug` (spec 13.1). */
export interface SvkSequenceResponse {
  slug: string;
  title: string;
  fps: number;
  totalFrames: number;
  /** Seconds. */
  duration: number;
  /** Size of the master. */
  width: number;
  height: number;
  posterUrl: string | null;
  posterUrlSmall: string | null;
  /** Plain MP4 for browsers without WebCodecs. */
  fallbackUrl: string | null;
  variants: SvkSequenceVariant[];
}

export interface SvkSequenceFrame {
  /** Chunk index. */
  c: number;
  /** Offset inside the chunk. */
  o: number;
  /** Length in bytes. */
  l: number;
  /** Timestamp in microseconds. */
  t: number;
  ty: 'key' | 'delta';
}

/** The manifest of one sequence variant (spec 4.2). */
export interface SvkSequenceManifest {
  codec: string;
  width: number;
  height: number;
  fps: number;
  /** Base64 `avcC` or `hvcC`. */
  description: string;
  totalFrames: number;
  chunks: Array<{ file: string; size: number }>;
  frames: SvkSequenceFrame[];
}
