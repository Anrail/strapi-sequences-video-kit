/** Slugs of assets (spec 9.1). */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const MAX_SLUG_LENGTH = 64;
/** A derived slug leaves room for the number that makes it unique. */
const MAX_BASE_LENGTH = 60;

const trimDashes = (text: string) => text.replace(/^-+|-+$/g, '');

export const slugify = (title: string): string => {
  const slug = trimDashes(title.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
  return trimDashes(slug.slice(0, MAX_BASE_LENGTH)) || 'asset';
};

export const isValidSlug = (slug: unknown): slug is string =>
  typeof slug === 'string' && slug.length <= MAX_SLUG_LENGTH && SLUG_PATTERN.test(slug);

/** `base`, or the first of `base-2`, `base-3`, ... that is free. */
export const uniqueSlug = async (
  base: string,
  exists: (slug: string) => Promise<boolean>
): Promise<string> => {
  let slug = base;
  for (let n = 2; await exists(slug); n += 1) slug = `${base}-${n}`;
  return slug;
};
