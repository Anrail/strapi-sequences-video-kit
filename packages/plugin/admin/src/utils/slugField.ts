// The rules of the server's `isValidSlug`.
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const MAX_SLUG_LENGTH = 64;

export const isValidSlug = (slug: string): boolean =>
  slug.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(slug);

/** `POST /slugs/check`, with the slug it was asked about. */
export interface SlugCheck {
  slug: string;
  isAvailable: boolean;
  /** The first free numbered slug when this one is taken. */
  suggestion: string | null;
}

export type SlugFieldState = 'empty' | 'invalid' | 'checking' | 'available' | 'unavailable';

/** What the slug field shows; only an available slug can be submitted. */
export const slugFieldState = (slug: string, check: SlugCheck | null): SlugFieldState => {
  if (!slug) return 'empty';
  if (!isValidSlug(slug)) return 'invalid';
  if (check?.slug !== slug) return 'checking';
  return check.isAvailable ? 'available' : 'unavailable';
};
