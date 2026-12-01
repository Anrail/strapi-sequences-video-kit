/** Reads the `--progress ndjson` output of `svk` (spec 6). */
import { StringDecoder } from 'node:string_decoder';
import type { NdjsonEvent } from 'sequences-video-kit-processor/protocol';

const withoutReturn = (line: string) => (line.endsWith('\r') ? line.slice(0, -1) : line);

/** Hands over complete lines; `end` hands over what follows the last newline. */
export const createLineSplitter = (onLine: (line: string) => void) => {
  // Keeps a character that is split across two buffers.
  const decoder = new StringDecoder('utf8');
  let rest = '';

  return {
    push(chunk: string | Buffer): void {
      const lines = (rest + (typeof chunk === 'string' ? chunk : decoder.write(chunk))).split('\n');
      rest = lines.pop() as string;
      for (const line of lines) onLine(withoutReturn(line));
    },

    end(): void {
      const line = withoutReturn(rest + decoder.end());
      rest = '';
      if (line) onLine(line);
    },
  };
};

/** Null for a line that is not an event. */
export const parseEvent = (line: string): NdjsonEvent | null => {
  try {
    const value = JSON.parse(line);
    return typeof value?.event === 'string' ? value : null;
  } catch {
    return null;
  }
};
