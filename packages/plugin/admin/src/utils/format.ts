import type { AssetRow, AssetStatus } from '../api';

export type StatusTone = 'neutral' | 'secondary' | 'primary' | 'success' | 'danger' | 'warning';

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
  processing: 'primary',
  ready: 'success',
  failed: 'danger',
  broken: 'warning',
};

const ACTIVE_STATUSES: AssetStatus[] = ['uploading', 'queued', 'processing'];

/** `0 B`, `1.0 KB`, `2.9 MB`, `1.20 GB`; 1024 based. */
export const formatBytes = (bytes: number): string => {
  const scale = UNITS.find(({ size }) => bytes >= size);
  return scale ? `${(bytes / scale.size).toFixed(scale.decimals)} ${scale.unit}` : `${bytes} B`;
};

/** `1920-h264` as `1920 h264`. */
export const variantLabel = (id: string): string => id.replace(/-(h264|h265)$/, ' $1');

/** The badge variant of an asset status. */
export const statusTone = (status: AssetStatus): StatusTone => TONES[status];

/** Whether the row can still change on its own, so the gallery keeps polling. */
export const isActive = ({ status, job }: Pick<AssetRow, 'status' | 'job'>): boolean =>
  job !== null || ACTIVE_STATUSES.includes(status);
