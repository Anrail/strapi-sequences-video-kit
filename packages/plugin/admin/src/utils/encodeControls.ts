import type { AssetDetail, AssetRow, AssetStatus, Job } from '../api';
import { isJobActive, statusTone, type StatusTone } from './format';

export interface GalleryControls {
  /** Start encoding is offered. */
  start: boolean;
  /** The active job that Stop cancels; null without one. */
  stopJobId: number | null;
}

/**
 * What a card or a table row offers: Start for a draft with a master, one whose first job failed,
 * or an outdated asset.
 */
export const galleryControls = ({
  hasMaster,
  status,
  outdated,
  job,
}: Pick<AssetRow, 'hasMaster' | 'status' | 'outdated' | 'job'>): GalleryControls => ({
  start: hasMaster && job === null && (status === 'draft' || status === 'failed' || outdated),
  stopJobId: job?.id ?? null,
});

export interface AssetControls {
  canStart: boolean;
  /** The queued or running job that Stop cancels; null without one. */
  stopJobId: number | null;
  /** Why nothing can be started. */
  reason: 'noMaster' | 'busy' | 'upToDate' | null;
}

/** The Start and Stop of the asset page (spec 11). */
export const assetControls = ({
  noMaster,
  diff,
  jobs,
}: Pick<AssetDetail, 'noMaster' | 'diff'> & {
  jobs: Pick<Job, 'id' | 'status'>[];
}): AssetControls => {
  const stopJobId = jobs.find((job) => isJobActive(job.status))?.id ?? null;
  const pending = diff.missing.length > 0 || diff.stale.length > 0;
  const reason = noMaster ? 'noMaster' : stopJobId !== null ? 'busy' : pending ? null : 'upToDate';
  return { canStart: reason === null, stopJobId, reason };
};

/** The badge of an asset: a draft that has its master is ready to encode (D22). */
export const assetStatus = (
  status: AssetStatus,
  hasMaster: boolean
): { label: AssetStatus | 'readyToEncode'; tone: StatusTone } =>
  status === 'draft' && hasMaster
    ? { label: 'readyToEncode', tone: 'primary' }
    : { label: status, tone: statusTone(status) };
