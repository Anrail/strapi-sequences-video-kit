import type { AssetRow, AssetStatus, Job, JobStatus, Variant, VariantDiff } from '../api';

export type StatusTone = 'neutral' | 'secondary' | 'primary' | 'success' | 'danger' | 'warning';

/** How `formatDate` of react-intl shows a point in time. */
export const DATE_TIME = { dateStyle: 'medium', timeStyle: 'short' } as const;

const KB = 1024;
const UNITS = [
  { unit: 'GB', size: KB ** 3, decimals: 2 },
  { unit: 'MB', size: KB ** 2, decimals: 1 },
  { unit: 'KB', size: KB, decimals: 1 },
];

const TONES: Record<AssetStatus, StatusTone> = {
  draft: 'neutral',
  uploading: 'secondary',
  queued: 'secondary',
  processing: 'secondary',
  ready: 'success',
  failed: 'danger',
  broken: 'danger',
};

const ACTIVE_STATUSES: AssetStatus[] = ['uploading', 'queued', 'processing'];

const JOB_TONES: Record<JobStatus, StatusTone> = {
  queued: 'secondary',
  claimed: 'primary',
  encoding: 'primary',
  uploading: 'primary',
  publishing: 'primary',
  done: 'success',
  partial: 'warning',
  failed: 'danger',
  cancelled: 'neutral',
};

const ACTIVE_JOB_STATUSES: JobStatus[] = [
  'queued',
  'claimed',
  'encoding',
  'uploading',
  'publishing',
];

export type VariantMark = 'stale' | 'missing' | 'obsolete';

export interface VariantRow {
  key: string;
  outputId: string;
  /** Null for a missing output. */
  variant: Variant | null;
  marks: VariantMark[];
  /** Why a stale row is stale. */
  changed?: string[];
}

/** `0 B`, `1.0 KB`, `2.9 MB`, `1.20 GB`; 1024 based. */
export const formatBytes = (bytes: number): string => {
  const scale = UNITS.find(({ size }) => bytes >= size);
  return scale ? `${(bytes / scale.size).toFixed(scale.decimals)} ${scale.unit}` : `${bytes} B`;
};

/** A rough duration: `45 s`, `3 min`, `1 h 5 min`. */
export const formatDuration = (seconds: number): string => {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const total = Math.round(seconds / 60);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (!hours) return `${minutes} min`;
  return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
};

/** `30 fps`, `29.97 fps`; a dash while the frame rate is unknown. */
export const formatFps = (fps: number | null | undefined): string =>
  fps ? `${Number(fps.toFixed(2))} fps` : '—';

/** `1920-h264` as `1920 h264`. */
export const variantLabel = (id: string): string => id.replace(/-(h264|h265)$/, ' $1');

/** The badge variant of an asset status. */
export const statusTone = (status: AssetStatus): StatusTone => TONES[status];

/** Whether the row can still change on its own, so the gallery keeps polling. */
export const isActive = ({ status, job }: Pick<AssetRow, 'status' | 'job'>): boolean =>
  job !== null || ACTIVE_STATUSES.includes(status);

/** The badge variant of a job status. */
export const jobTone = (status: JobStatus): StatusTone => JOB_TONES[status];

/** Whether the job is queued or running: it can be cancelled and will change on its own. */
export const isJobActive = (status: JobStatus): boolean => ACTIVE_JOB_STATUSES.includes(status);

export const canRetry = (status: JobStatus): boolean =>
  status === 'failed' || status === 'cancelled';

/** What the progress bar of an active job shows; the stage is null before the first report. */
export const jobProgress = ({
  status,
  progress,
}: Pick<Job, 'status' | 'progress'>): { percent: number; stage: string | null } => {
  // A job that was queued again keeps the report of its earlier attempt.
  const current = status === 'queued' ? null : progress;
  return { percent: Math.round(current?.percent ?? 0), stage: current?.stage ?? null };
};

/** `1920x1080`, or a dash when either side is unknown. */
export const formatDimensions = (width: unknown, height: unknown): string =>
  typeof width === 'number' && typeof height === 'number' ? `${width}x${height}` : '—';

/** The rows of the variants table: live variants, then missing outputs, then retired revisions. */
export const variantRows = (variants: Variant[], diff: VariantDiff): VariantRow[] => {
  const toRow = (variant: Variant, marks: VariantMark[]): VariantRow => ({
    key: `${variant.outputId}.r${variant.rev}`,
    outputId: variant.outputId,
    variant,
    marks,
  });
  const live = variants
    .filter((variant) => !variant.retiredAt)
    .map((variant): VariantRow => {
      const stale = diff.stale.find(({ id }) => id === variant.outputId);
      if (stale) return { ...toRow(variant, ['stale']), changed: stale.changed };
      return toRow(variant, diff.obsolete.includes(variant.outputId) ? ['obsolete'] : []);
    });
  const missing = diff.missing.map((outputId): VariantRow => ({
    key: `${outputId}.missing`,
    outputId,
    variant: null,
    marks: ['missing'],
  }));
  const retired = variants
    .filter((variant) => variant.retiredAt)
    .map((variant) => toRow(variant, []));

  return [...live, ...missing, ...retired];
};
