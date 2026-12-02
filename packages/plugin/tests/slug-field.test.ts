import { describe, expect, it } from 'vitest';

import { isValidSlug as serverIsValidSlug } from '../server/src/core/slug';
import { isValidSlug, slugFieldState } from '../admin/src/utils/slugField';

describe('isValidSlug', () => {
  it.each(['a', '2', 'about-us-v2', 'a-', 'x'.repeat(64), '', '-a', 'About', 'a b', 'a_b', 'a.b'])(
    'agrees with the server on %j',
    (slug) => {
      expect(isValidSlug(slug)).toBe(serverIsValidSlug(slug));
    }
  );

  it('rejects 65 characters and a trailing line break', () => {
    expect(isValidSlug('x'.repeat(65))).toBe(false);
    expect(isValidSlug('a\n')).toBe(false);
  });
});

describe('slugFieldState', () => {
  const available = { slug: 'hero', isAvailable: true, suggestion: null };
  const taken = { slug: 'hero', isAvailable: false, suggestion: 'hero-2' };

  it('is empty without a slug', () => {
    expect(slugFieldState('', null)).toBe('empty');
    expect(slugFieldState('', available)).toBe('empty');
  });

  it('is invalid for a slug the server would reject, whatever was checked', () => {
    expect(slugFieldState('Not a slug', null)).toBe('invalid');
    expect(slugFieldState('-hero', available)).toBe('invalid');
  });

  it('is checking until the answer for this very slug is in', () => {
    expect(slugFieldState('hero', null)).toBe('checking');
    expect(slugFieldState('hero-3', available)).toBe('checking');
    expect(slugFieldState('her', taken)).toBe('checking');
  });

  it('is available or unavailable as the server answered for the slug', () => {
    expect(slugFieldState('hero', available)).toBe('available');
    expect(slugFieldState('hero', taken)).toBe('unavailable');
  });
});
