import { describe, expect, it } from 'vitest';

import { formatBytes, isActive, statusTone, variantLabel } from '../admin/src/utils/format';

describe('formatBytes', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [2.9 * 1024 ** 2, '2.9 MB'],
    [1.2 * 1024 ** 3, '1.20 GB'],
  ])('formats %d as %s', (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe('variantLabel', () => {
  it('separates the size from the codec', () => {
    expect(variantLabel('1920-h264')).toBe('1920 h264');
    expect(variantLabel('720-h265')).toBe('720 h265');
  });

  it('keeps the dashes of a preset id', () => {
    expect(variantLabel('wide-1920-h264')).toBe('wide-1920 h264');
  });

  it('keeps an id without a codec', () => {
    expect(variantLabel('poster')).toBe('poster');
  });
});

describe('statusTone', () => {
  it.each([
    ['draft', 'neutral'],
    ['uploading', 'secondary'],
    ['queued', 'secondary'],
    ['processing', 'primary'],
    ['ready', 'success'],
    ['failed', 'danger'],
    ['broken', 'warning'],
  ] as const)('shows %s as %s', (status, tone) => {
    expect(statusTone(status)).toBe(tone);
  });
});

describe('isActive', () => {
  const job = { id: 1, status: 'encoding', progress: null };

  it.each(['uploading', 'queued', 'processing'] as const)('is true while %s', (status) => {
    expect(isActive({ status, job: null })).toBe(true);
  });

  it.each(['draft', 'ready', 'failed', 'broken'] as const)(
    'is false when %s without a job',
    (status) => {
      expect(isActive({ status, job: null })).toBe(false);
    }
  );

  it('is true while a ready asset has a job', () => {
    expect(isActive({ status: 'ready', job })).toBe(true);
  });
});
