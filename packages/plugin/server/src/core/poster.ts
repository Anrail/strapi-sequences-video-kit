/** The file id of `poster-small.webp` of the live poster variant, if it has one (spec 9.1). */
export const livePosterSmallFileId = (
  variants:
    | { outputId: string; retiredAt?: string | null; smallEntryFileId?: number | null }[]
    | null
    | undefined
): number | null | undefined =>
  variants?.find((variant) => variant.outputId === 'poster' && !variant.retiredAt)
    ?.smallEntryFileId;

/**
 * The phone poster's URL: the small file, or the full poster for one published before the small
 * one existed. Null without a full poster, so the two never disagree.
 */
export const posterUrlSmallOf = (
  posterUrl: string | null | undefined,
  smallUrl: string | null | undefined
): string | null => (posterUrl ? (smallUrl ?? posterUrl) : null);
