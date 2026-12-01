/** The job lifecycle (spec 8.1): which fields a job writes when something happens to it. */

export const ACTIVE = ['claimed', 'encoding', 'uploading', 'publishing'] as const;
export const FINAL = ['done', 'partial', 'failed', 'cancelled'] as const;

export type JobStatus = 'queued' | (typeof ACTIVE)[number] | (typeof FINAL)[number];

export type LeaseEvent =
  | { type: 'start' }
  /** A worker takes a queued job. */
  | { type: 'claim' }
  /** A worker reports the next stage; only forward. */
  | { type: 'stage'; stage: 'encoding' | 'uploading' }
  /** A worker has sent every file. */
  | { type: 'uploaded' }
  | { type: 'encoded' }
  | { type: 'published'; status: 'done' | 'partial' }
  /** Code 1 can be retried and consumes an attempt; code 2 is permanent. */
  | { type: 'exit'; code: 1 | 2; error: string }
  | { type: 'cancelled' }
  /** An active job that nothing runs any more. */
  | { type: 'lost' }
  | { type: 'retry' };

export interface LeaseJob {
  status: string;
  attempts?: number | null;
}

export interface JobChanges {
  status: JobStatus;
  attempts?: number;
  error?: string | null;
  cancelRequested?: boolean;
  startedAt?: Date;
  finishedAt?: Date | null;
}

const LOST_ERROR = 'The job was interrupted before it finished';

const ALLOWED: Record<LeaseEvent['type'], readonly string[]> = {
  start: ['queued'],
  claim: ['queued'],
  stage: ['claimed', 'encoding'],
  uploaded: ['claimed', 'encoding', 'uploading'],
  encoded: ['encoding'],
  published: ['publishing'],
  exit: ACTIVE,
  cancelled: ['queued', ...ACTIVE],
  lost: ACTIVE,
  retry: ['failed', 'cancelled'],
};

/** The changed fields of a job; throws when its status does not allow the event. */
export const transition = (
  job: LeaseJob,
  event: LeaseEvent,
  { maxAttempts, now }: { maxAttempts: number; now: Date }
): JobChanges => {
  if (!ALLOWED[event.type].includes(job.status)) {
    throw new Error(`cannot apply ${event.type} to a job that is ${job.status}`);
  }

  const failed = (error: string): JobChanges => ({ status: 'failed', error, finishedAt: now });
  /** Queued again while it has an attempt left. */
  const consumeAttempt = (error: string): JobChanges => {
    const attempts = (job.attempts ?? 0) + 1;
    return attempts < maxAttempts
      ? { status: 'queued', attempts, error }
      : { ...failed(error), attempts };
  };

  switch (event.type) {
    case 'start':
      return { status: 'encoding', startedAt: now };
    case 'claim':
      return { status: 'claimed', startedAt: now };
    case 'stage':
      // Forward only: claimed < encoding < uploading.
      if (event.stage === 'encoding' && job.status !== 'claimed') {
        throw new Error(`cannot apply stage encoding to a job that is ${job.status}`);
      }
      return { status: event.stage };
    case 'uploaded':
      return { status: 'publishing' };
    case 'encoded':
      return { status: 'publishing' };
    case 'published':
      return { status: event.status, error: null, finishedAt: now };
    case 'exit':
      return event.code === 1 ? consumeAttempt(event.error) : failed(event.error);
    case 'cancelled':
      return { status: 'cancelled', finishedAt: now };
    case 'lost':
      return consumeAttempt(LOST_ERROR);
    case 'retry':
      // A cancel request left on the job would keep it out of the queue.
      return {
        status: 'queued',
        attempts: 0,
        error: null,
        cancelRequested: false,
        finishedAt: null,
      };
  }
};
