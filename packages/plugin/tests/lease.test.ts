import { describe, expect, it } from 'vitest';

import { ACTIVE, FINAL, transition, type LeaseEvent } from '../server/src/core/lease';

const NOW = new Date('2026-12-01T12:00:00.000Z');
const OPTIONS = { maxAttempts: 3, now: NOW };

const STATUSES = ['queued', ...ACTIVE, ...FINAL];

const apply = (status: string, event: LeaseEvent, attempts = 0) =>
  transition({ status, attempts }, event, OPTIONS);

describe('statuses', () => {
  it('lists the active and the final ones', () => {
    expect(ACTIVE).toEqual(['claimed', 'encoding', 'uploading', 'publishing']);
    expect(FINAL).toEqual(['done', 'partial', 'failed', 'cancelled']);
  });
});

describe('transition', () => {
  it('starts a queued job', () => {
    expect(apply('queued', { type: 'start' })).toEqual({ status: 'encoding', startedAt: NOW });
  });

  it('moves an encoded job to publishing', () => {
    expect(apply('encoding', { type: 'encoded' })).toEqual({ status: 'publishing' });
  });

  it.each(['done', 'partial'] as const)('finishes a published job as %s', (status) => {
    expect(apply('publishing', { type: 'published', status })).toEqual({
      status,
      error: null,
      finishedAt: NOW,
    });
  });

  it.each([
    [0, 1],
    [1, 2],
  ])('queues a job again after a retryable exit with %i attempts', (before, attempts) => {
    expect(apply('encoding', { type: 'exit', code: 1, error: 'crashed' }, before)).toEqual({
      status: 'queued',
      attempts,
      error: 'crashed',
    });
  });

  it.each([2, 7])('fails a job when %i attempts reach maxAttempts', (before) => {
    expect(apply('encoding', { type: 'exit', code: 1, error: 'crashed' }, before)).toEqual({
      status: 'failed',
      attempts: before + 1,
      error: 'crashed',
      finishedAt: NOW,
    });
  });

  it('counts missing attempts as none', () => {
    const event: LeaseEvent = { type: 'exit', code: 1, error: 'crashed' };

    expect(transition({ status: 'encoding', attempts: null }, event, OPTIONS)).toMatchObject({
      status: 'queued',
      attempts: 1,
    });
  });

  it('fails a job at once after a permanent exit', () => {
    expect(apply('encoding', { type: 'exit', code: 2, error: 'bad spec' })).toEqual({
      status: 'failed',
      error: 'bad spec',
      finishedAt: NOW,
    });
  });

  it.each(ACTIVE)('takes an exit of a job that is %s', (status) => {
    expect(apply(status, { type: 'exit', code: 1, error: 'x' }).status).toBe('queued');
    expect(apply(status, { type: 'exit', code: 2, error: 'x' }).status).toBe('failed');
  });

  it.each(['queued', ...ACTIVE])('cancels a job that is %s', (status) => {
    expect(apply(status, { type: 'cancelled' })).toEqual({
      status: 'cancelled',
      finishedAt: NOW,
    });
  });

  it.each(ACTIVE)('queues a lost job that was %s again', (status) => {
    expect(apply(status, { type: 'lost' }, 1)).toEqual({
      status: 'queued',
      attempts: 2,
      error: expect.stringContaining('interrupted'),
    });
  });

  it('fails a lost job at maxAttempts', () => {
    expect(apply('encoding', { type: 'lost' }, 2)).toEqual({
      status: 'failed',
      attempts: 3,
      error: expect.stringContaining('interrupted'),
      finishedAt: NOW,
    });
  });

  it.each(['failed', 'cancelled'])('retries a job that is %s', (status) => {
    expect(apply(status, { type: 'retry' }, 3)).toEqual({
      status: 'queued',
      attempts: 0,
      error: null,
      cancelRequested: false,
      finishedAt: null,
    });
  });

  const ALLOWED: [LeaseEvent, string[]][] = [
    [{ type: 'start' }, ['queued']],
    [{ type: 'encoded' }, ['encoding']],
    [{ type: 'published', status: 'done' }, ['publishing']],
    [{ type: 'exit', code: 1, error: 'x' }, [...ACTIVE]],
    [{ type: 'exit', code: 2, error: 'x' }, [...ACTIVE]],
    [{ type: 'cancelled' }, ['queued', ...ACTIVE]],
    [{ type: 'lost' }, [...ACTIVE]],
    [{ type: 'retry' }, ['failed', 'cancelled']],
  ];
  const INVALID = ALLOWED.flatMap(([event, allowed]) =>
    STATUSES.filter((status) => !allowed.includes(status)).map(
      (status) => [event.type, status, event] as const
    )
  );

  it.each(INVALID)('refuses %s for a job that is %s', (type, status, event) => {
    expect(() => apply(status, event)).toThrow(`cannot apply ${type} to a job that is ${status}`);
  });
});

describe('worker events', () => {
  it('claims a queued job', () => {
    expect(apply('queued', { type: 'claim' })).toEqual({ status: 'claimed', startedAt: NOW });
  });

  it.each([
    ['claimed', 'encoding'],
    ['claimed', 'uploading'],
    ['encoding', 'uploading'],
  ] as const)('moves a %s job forward to %s', (from, stage) => {
    expect(apply(from, { type: 'stage', stage })).toEqual({ status: stage });
  });

  it.each([
    ['encoding', 'encoding'],
    ['uploading', 'uploading'],
    ['uploading', 'encoding'],
  ] as const)('refuses to move a %s job to %s', (from, stage) => {
    expect(() => apply(from, { type: 'stage', stage })).toThrow(/cannot apply stage/);
  });

  it.each(['queued', 'publishing', ...FINAL])('refuses a stage of a job that is %s', (status) => {
    expect(() => apply(status, { type: 'stage', stage: 'uploading' })).toThrow(
      /cannot apply stage/
    );
  });

  it.each(['claimed', 'encoding', 'uploading'])('moves a %s job to publishing', (status) => {
    expect(apply(status, { type: 'uploaded' })).toEqual({ status: 'publishing' });
  });

  it.each(['queued', 'publishing', ...FINAL])('refuses uploaded for a job that is %s', (status) => {
    expect(() => apply(status, { type: 'uploaded' })).toThrow(/cannot apply uploaded/);
  });

  it('refuses a claim of a job that is not queued', () => {
    for (const status of [...ACTIVE, ...FINAL]) {
      expect(() => apply(status, { type: 'claim' })).toThrow(`cannot apply claim`);
    }
  });

  it('takes lost and exit from claimed', () => {
    expect(apply('claimed', { type: 'lost' }).status).toBe('queued');
    expect(apply('claimed', { type: 'exit', code: 2, error: 'x' }).status).toBe('failed');
  });
});
