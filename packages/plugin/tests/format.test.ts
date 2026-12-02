import { describe, expect, it } from 'vitest';

import {
  canRetry,
  formatDimensions,
  formatBytes,
  formatDuration,
  formatFps,
  isActive,
  isJobActive,
  jobProgress,
  jobTone,
  statusTone,
  variantLabel,
  variantRows,
} from '../admin/src/utils/format';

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
    ['processing', 'secondary'],
    ['ready', 'success'],
    ['failed', 'danger'],
    ['broken', 'danger'],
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

describe('jobTone', () => {
  it.each([
    ['queued', 'secondary'],
    ['claimed', 'primary'],
    ['encoding', 'primary'],
    ['uploading', 'primary'],
    ['publishing', 'primary'],
    ['done', 'success'],
    ['partial', 'warning'],
    ['failed', 'danger'],
    ['cancelled', 'neutral'],
  ] as const)('shows %s as %s', (status, tone) => {
    expect(jobTone(status)).toBe(tone);
  });
});

describe('isJobActive', () => {
  it.each(['queued', 'claimed', 'encoding', 'uploading', 'publishing'] as const)(
    'is true while %s',
    (status) => {
      expect(isJobActive(status)).toBe(true);
    }
  );

  it.each(['done', 'partial', 'failed', 'cancelled'] as const)('is false when %s', (status) => {
    expect(isJobActive(status)).toBe(false);
  });
});

describe('canRetry', () => {
  it.each(['failed', 'cancelled'] as const)('is true when %s', (status) => {
    expect(canRetry(status)).toBe(true);
  });

  it.each(['queued', 'claimed', 'encoding', 'uploading', 'publishing', 'done', 'partial'] as const)(
    'is false when %s',
    (status) => {
      expect(canRetry(status)).toBe(false);
    }
  );
});

describe('jobProgress', () => {
  const progress = { output: '1920-h264', stage: 'encode', percent: 41.6 };

  it('rounds the percent and names the stage', () => {
    expect(jobProgress({ status: 'encoding', progress })).toEqual({
      percent: 42,
      stage: 'encode',
    });
  });

  it('starts at zero before the first report', () => {
    expect(jobProgress({ status: 'claimed', progress: null })).toEqual({
      percent: 0,
      stage: null,
    });
  });

  it('ignores what an earlier attempt left on a queued job', () => {
    expect(jobProgress({ status: 'queued', progress })).toEqual({ percent: 0, stage: null });
  });
});

describe('formatDimensions', () => {
  it('joins the width and the height', () => {
    expect(formatDimensions(1920, 1080)).toBe('1920x1080');
  });

  it.each([
    [undefined, undefined],
    [1920, undefined],
    [null, 1080],
    ['1920', '1080'],
  ])('shows a dash for %s and %s', (width, height) => {
    expect(formatDimensions(width, height)).toBe('—');
  });
});

describe('variantRows', () => {
  const variant = (outputId: string, rev: number, retiredAt?: string) => ({
    outputId,
    rev,
    signature: 'abc',
    entryUrl: null,
    ...(retiredAt && { retiredAt }),
  });
  const none = { missing: [], stale: [], obsolete: [] };

  it('is empty without variants and differences', () => {
    expect(variantRows([], none)).toEqual([]);
  });

  it('marks the stale and obsolete live variants', () => {
    const fresh = variant('poster', 1);
    const stale = variant('1920-h264', 2);
    const obsolete = variant('720-h264', 1);

    expect(
      variantRows([fresh, stale, obsolete], {
        missing: [],
        stale: [{ id: '1920-h264', changed: ['crf'] }],
        obsolete: ['720-h264'],
      })
    ).toEqual([
      { key: 'poster.r1', outputId: 'poster', variant: fresh, marks: [] },
      {
        key: '1920-h264.r2',
        outputId: '1920-h264',
        variant: stale,
        marks: ['stale'],
        changed: ['crf'],
      },
      { key: '720-h264.r1', outputId: '720-h264', variant: obsolete, marks: ['obsolete'] },
    ]);
  });

  it('adds a row for each missing output after the live variants', () => {
    const live = variant('poster', 1);

    expect(variantRows([live], { ...none, missing: ['1920-h265'] })).toEqual([
      { key: 'poster.r1', outputId: 'poster', variant: live, marks: [] },
      { key: '1920-h265.missing', outputId: '1920-h265', variant: null, marks: ['missing'] },
    ]);
  });

  it('puts the retired variants last and leaves them unmarked', () => {
    const retired = variant('1920-h264', 1, '2026-11-30T10:00:00.000Z');
    const live = variant('1920-h264', 2);

    const stale = [{ id: '1920-h264', changed: ['maxWidth', 'crf'] }];

    expect(variantRows([retired, live], { ...none, stale })).toEqual([
      {
        key: '1920-h264.r2',
        outputId: '1920-h264',
        variant: live,
        marks: ['stale'],
        changed: ['maxWidth', 'crf'],
      },
      { key: '1920-h264.r1', outputId: '1920-h264', variant: retired, marks: [] },
    ]);
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0 s'],
    [59, '59 s'],
    [60, '1 min'],
    [150, '3 min'],
    [3599, '1 h'],
    [3900, '1 h 5 min'],
    [7200, '2 h'],
  ])('formats %d seconds as %s', (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text);
  });
});

describe('formatFps', () => {
  it('names the unit', () => {
    expect(formatFps(30)).toBe('30 fps');
  });

  it('keeps a fractional frame rate to two decimals', () => {
    expect(formatFps(29.97)).toBe('29.97 fps');
    expect(formatFps(23.976)).toBe('23.98 fps');
    expect(formatFps(12.5)).toBe('12.5 fps');
  });

  it('is a dash while the frame rate is unknown', () => {
    expect(formatFps(null)).toBe('—');
  });
});
