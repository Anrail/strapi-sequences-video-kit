import type { Core } from '@strapi/strapi';
import type { Probe } from 'sequences-video-kit-processor/protocol';

import { ASSET_UID } from '../constants';
import { livePosterSmallFileId, posterUrlSmallOf } from '../core/poster';
import { isValidSlug } from '../core/slug';
import type { Variant } from '../core/spec';
import { notFound } from '../errors';
import { fileUrls } from './file-urls';
import { handle, type ResponseContext } from './respond';

interface Context extends ResponseContext {
  params: Record<string, string>;
  request?: { origin?: string };
}

interface VariantRow extends Variant {
  entryFileId?: number | null;
  smallEntryFileId?: number | null;
}

interface AssetRow {
  kind: string;
  title: string;
  slug: string;
  posterFileId?: number | null;
  probe?: Probe | null;
  overrides?: { mode?: string } | null;
  variants?: VariantRow[] | null;
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** `"16 / 9"`: the width and the height of the master, reduced by their greatest common divisor. */
const aspectRatioOf = (probe: Probe): string => {
  const divisor = gcd(probe.width, probe.height);
  return `${probe.width / divisor} / ${probe.height / divisor}`;
};

/** The content API of a self-hosted HLS stream (spec 13.2, the neutral shape of D16). */
const stream = ({ strapi }: { strapi: Core.Strapi }) => {
  const bodyOf = async (slug: string, origin: string) => {
    const missing = notFound('stream not found');
    // Only a slug may reach the `where` clause.
    if (!isValidSlug(slug)) throw missing;
    const asset: AssetRow | null = await strapi.db.query(ASSET_UID).findOne({ where: { slug } });
    if (asset?.kind !== 'stream' || !asset.probe) throw missing;

    // The newest revision that is live.
    const live = (asset.variants ?? []).filter(
      (variant) => !variant.retiredAt && variant.outputId === 'hls'
    );
    const hls = live.at(-1);
    if (!hls) throw missing;

    const posterSmallId = livePosterSmallFileId(asset.variants);
    const urlOf = await fileUrls(
      strapi,
      [asset.posterFileId, posterSmallId, hls.entryFileId, hls.smallEntryFileId],
      origin
    );
    const hlsUrl = urlOf(hls.entryFileId);
    // Nothing to play without master.m3u8.
    if (!hlsUrl) throw missing;

    const posterUrl = urlOf(asset.posterFileId);
    return {
      hlsUrl,
      hlsUrlSmall: urlOf(hls.smallEntryFileId) ?? hlsUrl,
      posterUrl,
      posterUrlSmall: posterUrlSmallOf(posterUrl, urlOf(posterSmallId)),
      aspectRatio: aspectRatioOf(asset.probe),
      mode: asset.overrides?.mode ?? 'background',
      duration: asset.probe.duration,
      title: asset.title,
    };
  };

  return {
    findOne: (ctx: Context) =>
      handle(ctx, async () => {
        const body = await bodyOf(ctx.params.slug, ctx.request?.origin ?? '');
        ctx.status = 200;
        ctx.body = body;
      }),
  };
};

export default stream;
