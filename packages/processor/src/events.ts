/** The events of a job and how they are written (spec section 6). */
import type { NdjsonEvent } from './protocol';

export type Emit = (event: NdjsonEvent) => void;

/** One JSON object per line. */
export const ndjsonEmitter =
  (write: (line: string) => void): Emit =>
  (event) =>
    write(`${JSON.stringify(event)}\n`);

export const silentEmitter: Emit = () => {};
