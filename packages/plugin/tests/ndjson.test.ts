import { describe, expect, it } from 'vitest';

import { createLineSplitter, parseEvent } from '../server/src/core/ndjson';

const split = (...chunks: (string | Buffer)[]) => {
  const lines: string[] = [];
  const splitter = createLineSplitter((line) => lines.push(line));
  for (const chunk of chunks) splitter.push(chunk);
  return { lines, splitter };
};

describe('createLineSplitter', () => {
  it('hands over one line per newline', () => {
    expect(split('a\nb\n').lines).toEqual(['a', 'b']);
  });

  it('joins a line split across two chunks', () => {
    expect(split('{"event":"pro', 'gress"}\nnext').lines).toEqual(['{"event":"progress"}']);
  });

  it('accepts \\r\\n, also when it is split', () => {
    expect(split('a\r\nb\r', '\n').lines).toEqual(['a', 'b']);
  });

  it('keeps a character split across two buffers', () => {
    const bytes = Buffer.from('é\n');

    expect(split(bytes.subarray(0, 1), bytes.subarray(1)).lines).toEqual(['é']);
  });

  it('hands over the unterminated rest on end, once', () => {
    const { lines, splitter } = split('a\nrest\r');
    expect(lines).toEqual(['a']);

    splitter.end();
    splitter.end();

    expect(lines).toEqual(['a', 'rest']);
  });

  it('adds no line on end after a newline', () => {
    const { lines, splitter } = split('a\n');

    splitter.end();

    expect(lines).toEqual(['a']);
  });
});

describe('parseEvent', () => {
  it('reads an event', () => {
    expect(parseEvent('{"event":"log","level":"info","message":"hi"}')).toEqual({
      event: 'log',
      level: 'info',
      message: 'hi',
    });
  });

  it.each([
    '',
    'frame=12',
    '{"event":"log"',
    '{"level":"info"}',
    '{"event":3}',
    'null',
    '12',
    '"event"',
    '[{"event":"log"}]',
  ])('ignores %j', (line) => {
    expect(parseEvent(line)).toBeNull();
  });
});
