import { PLUGIN_ID } from './pluginId';

const BASE_URL = `/${PLUGIN_ID}`;

export const STATUS_URL = `${BASE_URL}/status`;
export const SETTINGS_URL = `${BASE_URL}/settings`;
export const SETTINGS_IMPACT_URL = `${SETTINGS_URL}/impact`;
export const ASSETS_URL = `${BASE_URL}/assets`;
export const BULK_ENCODE_URL = `${ASSETS_URL}/bulk-encode`;
export const SLUG_GENERATE_URL = `${BASE_URL}/slugs/generate`;
export const SLUG_CHECK_URL = `${BASE_URL}/slugs/check`;
export const UPLOADS_URL = `${BASE_URL}/uploads`;
export const CONVERSION_FIELDS_URL = `${BASE_URL}/conversion/fields`;
export const CONVERSION_RUN_URL = `${BASE_URL}/conversion/run`;
export const assetUrl = (id: number) => `${ASSETS_URL}/${id}`;
export const assetEncodeUrl = (id: number) => `${assetUrl(id)}/encode`;
export const uploadUrl = (id: number) => `${UPLOADS_URL}/${id}`;
export const uploadCompleteUrl = (id: number) => `${uploadUrl(id)}/complete`;
export const uploadPartUrl = (id: number, n: number) => `${uploadUrl(id)}/parts/${n}`;
export const jobRetryUrl = (id: number) => `${BASE_URL}/jobs/${id}/retry`;
export const jobCancelUrl = (id: number) => `${BASE_URL}/jobs/${id}/cancel`;

export const ACTION_READ = `plugin::${PLUGIN_ID}.read`;
export const ACTION_MANAGE = `plugin::${PLUGIN_ID}.manage`;
export const ACTION_SETTINGS = `plugin::${PLUGIN_ID}.settings`;

export type AssetKind = 'sequence' | 'stream';

export type AssetStatus =
  | 'draft'
  | 'uploading'
  | 'queued'
  | 'processing'
  | 'ready'
  | 'failed'
  | 'broken';

export type JobStatus =
  | 'queued'
  | 'claimed'
  | 'encoding'
  | 'uploading'
  | 'publishing'
  | 'done'
  | 'partial'
  | 'failed'
  | 'cancelled';

export interface JobProgress {
  output: string;
  stage: string;
  percent: number;
}

export interface ActiveJob {
  id: number;
  status: string;
  progress: JobProgress | null;
}

/** A gallery row of `GET /assets`. */
export interface AssetRow {
  id: number;
  kind: AssetKind;
  title: string;
  slug: string;
  status: AssetStatus;
  error: string | null;
  posterUrl: string | null;
  /** The small poster (`poster-small.webp`), or `posterUrl` when there is none. */
  posterUrlSmall: string | null;
  /** Whether a master is recorded, so that the asset can be encoded. */
  hasMaster: boolean;
  width: number | null;
  height: number | null;
  /** The frame rate of the sequence (the master's, capped). */
  fps: number | null;
  /** Seconds, of the master. */
  duration: number | null;
  frames: number | null;
  /** Of the live variants. */
  bytes: number;
  variantIds: string[];
  outdated: boolean;
  staleCount: number;
  missingCount: number;
  obsoleteCount: number;
  job: ActiveJob | null;
  /** A stream: the heights of its live `hls` variant and whether it keeps the sound. */
  stream: { rungs: number[]; audio: boolean } | null;
}

/** The per-asset encoding settings (spec 3.2); a missing key takes the default. */
export interface AssetOverrides {
  /** Integer 1 to 60. */
  fps?: number;
  /** By output id (`<presetId>-h264`, `<presetId>-h265`, `fallback`). */
  crf?: Record<string, number>;
  posterTime?: number;
  /** By preset id. */
  codecs?: Record<string, { h264?: boolean; h265?: boolean }>;
  /** By preset id. */
  gop?: Record<string, number>;
  chunkBytes?: number;
  fallback?: { enabled?: boolean; maxWidth?: number };
  /** Stream only: the rungs the asset uses, by height of the settings ladder. */
  ladder?: { height: number; crf?: number }[];
  /** Stream only: integer 1 to 60. */
  maxFps?: number;
  audio?: boolean;
  mode?: string;
}

/** One rung of the stream ladder (spec 3.2). */
export interface LadderRung {
  height: number;
  crf: number;
  maxrateKbps: number;
}

/** The defaults the per-asset form shows as placeholders. */
export interface EncodingDefaults {
  fps: number;
  chunkBytes: number;
  fallback: { maxWidth: number; crf: number };
  presets: SequencePreset[];
  stream: { ladder: LadderRung[]; smallHeight: number; maxFps: number };
}

/** The body of `POST /assets`. */
export interface CreateAsset {
  kind: AssetKind;
  title: string;
  slug?: string;
  presetIds?: string[];
  overrides?: AssetOverrides;
  /** A Media Library video as the master; no upload follows. */
  sourceFileId?: number;
}

/** What the admin reads of the asset `POST /assets` answers with. */
export interface CreatedAsset {
  id: number;
}

export interface Pagination {
  page: number;
  pageSize: number;
  total: number;
}

export interface AssetList {
  results: AssetRow[];
  pagination: Pagination;
}

export interface Variant {
  outputId: string;
  rev: number;
  signature: string;
  folderId?: number | null;
  entryFileId?: number | null;
  entryUrl: string | null;
  /** Of an `hls` variant: `master-small.m3u8`. */
  smallEntryUrl?: string | null;
  /** What the variant was encoded from. */
  output?: { audio?: boolean } | null;
  fileIds?: number[];
  meta?: Record<string, unknown> | null;
  bytes?: number;
  processor?: string;
  ffmpeg?: string;
  encodedAt?: string;
  retiredAt?: string | null;
}

export interface Job extends ActiveJob {
  status: JobStatus;
  assetId: number;
  kind: AssetKind;
  mode: ProcessorMode | null;
  priority: number;
  attempts: number;
  claimedBy: string | null;
  /** Only on a queued or active `local-cli` job. */
  runCommand?: string;
  cancelRequested: boolean;
  logTail: string | null;
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface StaleOutput {
  id: string;
  /** The keys of the output that changed, or `unknown`. */
  changed: string[];
}

/** The live variants against the desired outputs, by output id. */
export interface VariantDiff {
  missing: string[];
  stale: StaleOutput[];
  obsolete: string[];
}

/** An entry of `GET /conversion/fields`: the media and asset fields of a type or a component. */
export interface ConvertibleModel {
  uid: string;
  displayName: string;
  kind: 'collectionType' | 'singleType' | 'component';
  media: string[];
  stream: string[];
  sequence: string[];
}

export type ConversionDirection = 'media-to-asset' | 'asset-to-media';

/** The body of `POST /conversion/run`. */
export interface ConversionRequest {
  uid: string;
  from: string;
  to: string;
  direction: ConversionDirection;
  encode?: boolean;
  dryRun: boolean;
}

export interface ConversionResult {
  rows: number;
  changed: number;
  created: number;
  reused: number;
  skipped: { id: number; reason: string }[];
  items: { id: number; locale?: string; from: string; to: string }[];
}

/** `GET /assets/:id`. */
export interface AssetDetail {
  id: number;
  kind: AssetKind;
  title: string;
  slug: string;
  status: AssetStatus;
  error: string | null;
  folderId: number | null;
  sourceFileId: number | null;
  posterFileId: number | null;
  fallbackFileId: number | null;
  probe: {
    width: number;
    height: number;
    fps: number;
    duration: number;
    frames: number;
    hasAudio: boolean;
  } | null;
  common: { fps?: number } | null;
  presetIds: string[] | null;
  overrides: AssetOverrides | null;
  variants: Variant[];
  diff: VariantDiff;
  outdated: boolean;
  /** The frame rate is fixed: the asset has a live sequence variant. */
  fpsLocked: boolean;
  /** The frame rate a start would use now; null until the master is probed. */
  fps: number | null;
  frames: number | null;
  defaults: EncodingDefaults;
  noMaster: boolean;
  posterUrl: string | null;
  posterUrlSmall: string | null;
  fallbackUrl: string | null;
  sourceUrl: string | null;
  /** Approximate size of the master file (Strapi stores kB). */
  sourceSize: number | null;
  jobs: Job[];
  copy: {
    slug: string;
    apiUrl: string;
    entries: { id: string; url: string }[];
    snippet: string;
  };
}

/** What `POST /assets/:id/encode` is asked to do. */
export type EncodeMode = 'update' | 'all' | 'prune';

/** `POST /settings/impact`: what the proposed settings would change. */
export interface Impact {
  /** The assets with a missing or a stale output. */
  assets: number;
  toCreate: number;
  toReencode: number;
  obsolete: number;
  estimatedSeconds: number;
}

/** `POST /assets/bulk-encode`, as asset ids. */
export interface BulkEncodeResult {
  queued: number[];
  skipped: number[];
}

interface Tool {
  ok: boolean;
  version?: string;
}

/** `GET /status`. */
export interface Status {
  processorMode: ProcessorMode;
  processor: {
    ok: boolean;
    command: string[];
    version?: string;
    protocol?: { min: number; max: number };
    error?: string;
  };
  protocolOk: boolean;
  ffmpeg: Tool;
  ffprobe: Tool;
  encoders: { libx264: boolean; libx265: boolean; aac: boolean };
  workDir: { path: string | null; ok: boolean; reason?: string; freeBytes?: number };
  sizeLimit: number;
  maxMasterBytes: number;
  provider: string;
  lastWorker: { processorId: string; processor: string; at: string } | null;
  /** The `--server` of the worker's commands. */
  serverUrl: string;
}

export type ProcessorMode = 'server' | 'local-cli' | 'remote';

export interface CodecSettings {
  enabled: boolean;
  crf: number;
}

export interface SequencePreset {
  id: string;
  maxWidth: number;
  gop: number;
  enabled: boolean;
  h264: CodecSettings;
  h265: CodecSettings;
}

/** `GET /settings`. */
export interface Settings {
  processorMode: ProcessorMode;
  sequencePresets: SequencePreset[];
  chunkBytes: number;
  /** The frame rate a sequence is re-timed to when its master is faster. */
  sequenceFps: number;
  fallback: { maxWidth: number; crf: number };
  streamLadder: LadderRung[];
  streamSmallHeight: number;
  streamMaxFps: number;
  snippets: { sequence: string; stream: string };
}

/** The HTTP status the server answered a failed request with. */
export const errorStatus = (err: unknown): number | undefined =>
  (err as { response?: { data?: { error?: { status?: number } } } })?.response?.data?.error?.status;

export const errorMessage = (err: unknown, fallback: string): string =>
  (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
    ?.message ?? fallback;
