/** The events of a job and how they are written (spec section 6, D21 item 9). */
import type { NdjsonEvent, RunEvent } from './protocol';

export type Emit = (event: NdjsonEvent) => void;
export type RunEmit = (event: RunEvent) => void;

/** One JSON object per line. */
export const ndjsonEmitter =
  (write: (line: string) => void): RunEmit =>
  (event) =>
    write(`${JSON.stringify(event)}\n`);

export const silentEmitter: Emit = () => {};

/** The line of an event for a person. */
export const humanLine = (event: RunEvent): string => {
  switch (event.event) {
    case 'start':
      return (
        `job ${event.jobId}: ${event.outputs.join(', ')} ` +
        `(processor ${event.processor}, ffmpeg ${event.ffmpeg})`
      );
    case 'probe':
      return (
        `source: ${event.width}x${event.height}, ${event.fps} fps, ` +
        `${event.duration} s, ${event.frames} frames`
      );
    case 'progress':
      return `${event.output} ${event.stage} ${event.percent}%`;
    case 'output':
      return `${event.output}: ${event.status}${event.reason ? ` (${event.reason})` : ''}`;
    case 'log':
      return `${event.level}: ${event.message}`;
    case 'done':
      return `done: ${event.status}`;
    case 'error':
      return `error: ${event.message}`;
    case 'claim':
      return `${event.resumed ? 'resumed' : 'claimed'} job ${event.jobId} on ${event.server}`;
    case 'upload':
      return (
        `uploaded ${event.output}/${event.name}: ${event.sentParts} sent, ` +
        `${event.skippedParts} skipped of ${event.totalParts} parts`
      );
    case 'publish':
      return `publish: ${event.status}`;
    case 'summary': {
      const { files, sentParts, skippedParts } = event.uploaded;
      return (
        `job ${event.jobId}: ${event.status}` +
        `${event.message ? ` - ${event.message}` : ''} ` +
        `(${files} files uploaded, ${sentParts} parts sent, ${skippedParts} skipped)`
      );
    }
  }
};
