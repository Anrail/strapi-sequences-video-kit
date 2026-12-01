import { describe, expect, it, vi } from 'vitest';

import { isValidSlug, slugify, uniqueSlug } from '../server/src/core/slug';

describe('slugify', () => {
  it('replaces every run of other characters with one dash and trims the ends', () => {
    expect(slugify('About Us — v2!')).toBe('about-us-v2');
    expect(slugify('  --Hero__Loop--  ')).toBe('hero-loop');
  });

  it.each(['', '   ', '!!!', 'Проект'])('falls back to asset for %j', (title) => {
    expect(slugify(title)).toBe('asset');
  });

  it('keeps at most 60 characters and no trailing dash', () => {
    expect(slugify('x'.repeat(100))).toBe('x'.repeat(60));
    expect(slugify(`${'x'.repeat(59)} tail`)).toBe('x'.repeat(59));
  });
});

describe('isValidSlug', () => {
  it.each(['a', '2', 'about-us-v2', 'a-', 'x'.repeat(64)])('accepts %j', (slug) => {
    expect(isValidSlug(slug)).toBe(true);
  });

  it.each(['', '-a', 'About', 'a b', 'a_b', 'a/b', 'a.b', 'x'.repeat(65), 'a\n'])(
    'rejects %j',
    (slug) => {
      expect(isValidSlug(slug)).toBe(false);
    }
  );
});

describe('uniqueSlug', () => {
  const taken = (...slugs: string[]) => vi.fn(async (slug: string) => slugs.includes(slug));

  it('returns a free base as is', async () => {
    expect(await uniqueSlug('about', taken())).toBe('about');
  });

  it('appends -2, then -3', async () => {
    expect(await uniqueSlug('about', taken('about'))).toBe('about-2');
    expect(await uniqueSlug('about', taken('about', 'about-2'))).toBe('about-3');
  });
});
