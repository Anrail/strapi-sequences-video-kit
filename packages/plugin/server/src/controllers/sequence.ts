import type { Core } from '@strapi/strapi';
import type { OutputMeta, Probe } from 'sequences-video-kit-processor/protocol';

import { ASSET_UID } from '../constants';
import { isValidSlug } from '../core/slug';
import type { Variant } from '../core/spec';
import { absoluteUrl } from '../core/urls';
import { notFound } from '../errors';
import { handle, type ResponseContext } from './respond';

const FILE_UID = 'plugin::upload.file';
/** The id of an `af` output ends with its codec. */
const AF_OUTPUT = /-(h264|h265)$/;

interface Context extends ResponseContext {
  params: Record<string, string>;
  request?: { origin?: string };
}

interface VariantRow extends Variant {
  entryFileId?: number | null;
  bytes?: number;
  meta?: OutputMeta;
}

interface AssetRow {
  kind: string;
  title: string;
  slug: string;
  posterFileId?: number | null;
  fallbackFileId?: number | null;
  probe?: Probe | null;
  common?: { fps?: number } | null;
  variants?: VariantRow[] | null;
}

/** The content API of a scroll sequence (spec 13.1). */
const sequence = ({ strapi }: { strapi: Core.Strapi }) => {
  /** The absolute URL of each of these files that still has its row, or null. */
  const fileUrls = async (
    ids: unknown[],
    origin: string
  ): Promise<(id: unknown) => string | null> => {
    const found: { id: number; url: string }[] = await strapi.db
      .query(FILE_UID)
      .findMany({ where: { id: { $in: ids.filter(Boolean) } } });
    // Without a configured server.url, relative (local provider) URLs resolve against the
    // request's own origin, so a frontend always gets absolute URLs.
    const serverUrl = (strapi.config.get('server.url') as string | undefined) || origin;
    const urls = new Map<unknown, string>(
      found.map((file) => [file.id, absoluteUrl(file.url, serverUrl)])
    );
    return (id) => urls.get(id) ?? null;
  };

  const bodyOf = async (slug: string, origin: string) => {
    const missing = notFound('sequence not found');
    // Only a slug may reach the `where` clause.
    if (!isValidSlug(slug)) throw missing;
    const asset: AssetRow | null = await strapi.db.query(ASSET_UID).findOne({ where: { slug } });
    if (asset?.kind !== 'sequence') throw missing;

    const live = (asset.variants ?? []).filter(
      (variant) => !variant.retiredAt && AF_OUTPUT.test(variant.outputId)
    );
    const urlOf = await fileUrls(
      [asset.posterFileId, asset.fallbackFileId, ...live.map((variant) => variant.entryFileId)],
      origin
    );
    const variants = live
      .flatMap((variant) => {
        const manifestUrl = urlOf(variant.entryFileId);
        // A player has nothing to start from without the manifest.
        if (!manifestUrl) return [];
        const { width, height, codec: codecString, totalFrames } = variant.meta ?? {};
        const codec = AF_OUTPUT.exec(variant.outputId)![1];
        const { outputId: id, bytes } = variant;
        return [
          { totalFrames, row: { id, width, height, codec, codecString, bytes, manifestUrl } },
        ];
      })
      .sort(
        (a, b) =>
          Number(a.row.width) - Number(b.row.width) || a.row.codec.localeCompare(b.row.codec)
      );
    if (variants.length === 0) throw missing;

    return {
      slug: asset.slug,
      title: asset.title,
      fps: asset.common?.fps,
      totalFrames: variants[0].totalFrames,
      duration: asset.probe?.duration,
      width: asset.probe?.width,
      height: asset.probe?.height,
      posterUrl: urlOf(asset.posterFileId),
      fallbackUrl: urlOf(asset.fallbackFileId),
      variants: variants.map(({ row }) => row),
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

export default sequence;
