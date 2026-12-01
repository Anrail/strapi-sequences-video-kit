import { describe, expect, it } from 'vitest';

import {
  isExpired,
  leaseUntil,
  newLease,
  protocolHeaderOk,
  redactToken,
} from '../server/src/core/worker-lease';

const NOW = new Date('2026-12-02T12:00:00.000Z');

describe('newLease', () => {
  it('is 32 random bytes as hex', () => {
    expect(newLease()).toMatch(/^[0-9a-f]{64}$/);
    expect(newLease()).not.toBe(newLease());
  });
});

describe('leaseUntil', () => {
  it('adds the seconds to now', () => {
    expect(leaseUntil(NOW, 120)).toEqual(new Date('2026-12-02T12:02:00.000Z'));
  });
});

describe('isExpired', () => {
  const before = new Date(NOW.getTime() - 1000);
  const after = new Date(NOW.getTime() + 1000);

  it.each(['claimed', 'encoding', 'uploading'])('is true for a %s job past its lease', (status) => {
    expect(isExpired({ status, leaseUntil: before }, NOW)).toBe(true);
    expect(isExpired({ status, leaseUntil: before.toISOString() }, NOW)).toBe(true);
  });

  it('is false while the lease runs', () => {
    expect(isExpired({ status: 'encoding', leaseUntil: after }, NOW)).toBe(false);
    expect(isExpired({ status: 'encoding', leaseUntil: NOW }, NOW)).toBe(false);
  });

  it('is never true for publishing, queued or final jobs', () => {
    for (const status of ['publishing', 'queued', 'done', 'failed']) {
      expect(isExpired({ status, leaseUntil: before }, NOW)).toBe(false);
    }
  });

  it('is false without a lease time', () => {
    expect(isExpired({ status: 'encoding', leaseUntil: null }, NOW)).toBe(false);
  });
});

describe('protocolHeaderOk', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['1.5', false],
    ['abc', false],
    ['0', false],
    ['2', false],
    ['1', true],
  ])('%j -> %s with the default range', (value, ok) => {
    expect(protocolHeaderOk(value)).toBe(ok);
  });

  it('uses the given range', () => {
    expect(protocolHeaderOk('2', { min: 1, max: 3 })).toBe(true);
    expect(protocolHeaderOk('4', { min: 1, max: 3 })).toBe(false);
  });
});

describe('redactToken', () => {
  it('replaces every occurrence', () => {
    expect(redactToken('a SECRET b SECRET', 'SECRET')).toBe('a [redacted] b [redacted]');
  });

  it('leaves the text alone for an empty token', () => {
    expect(redactToken('abc', '')).toBe('abc');
  });

  it('keeps the last 8 KB', () => {
    const out = redactToken(`${'a'.repeat(9000)}${'b'.repeat(8192)}`, 'x');
    expect(Buffer.byteLength(out)).toBe(8192);
    expect(out).toBe('b'.repeat(8192));
  });

  it('does not split a UTF-8 character', () => {
    // 3-byte characters: the cut falls inside one.
    const out = redactToken('€'.repeat(3000), 'x');
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(8192);
    expect(out).toMatch(/^€+$/);
  });

  it('cuts after the replacement', () => {
    const out = redactToken(`${'a'.repeat(9000)} TOKEN`, 'TOKEN');
    expect(out.endsWith('a [redacted]')).toBe(true);
    expect(out).not.toContain('TOKEN');
  });
});
