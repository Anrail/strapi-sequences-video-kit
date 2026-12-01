import type { Core } from '@strapi/strapi';

import { ASSET_UID, PLUGIN_ID } from './constants';
import type { Variant } from './core/spec';

const BROKEN_ERROR = 'A file of this asset was deleted in the Media Library';

interface AssetRow {
  id: number;
  posterFileId?: number | null;
  fallbackFileId?: number | null;
  variants?: (Variant & { entryFileId?: number | null; fileIds?: number[] })[] | null;
}

/**
 * Whether the asset serves this file. The master is not one of these: `noMaster` is computed on
 * read. Retired variants are on their way out.
 */
const serves = ({ posterFileId, fallbackFileId, variants }: AssetRow, fileId: number) =>
  posterFileId === fileId ||
  fallbackFileId === fileId ||
  (variants ?? []).some(
    (variant) =>
      !variant.retiredAt && (variant.entryFileId === fileId || variant.fileIds?.includes(fileId))
  );

/** Marks an asset broken when one of its files is deleted by someone else (spec 9.4). */
export const registerMediaDeleteListener = (strapi: Core.Strapi): (() => void) | undefined => {
  const onDelete = async (payload?: { media?: { id?: number } | null }) => {
    try {
      const fileId = payload?.media?.id;
      if (!fileId) return;
      const query = strapi.db.query(ASSET_UID);
      const found: AssetRow[] = await query.findMany();
      for (const asset of found.filter((item) => serves(item, fileId))) {
        if (strapi.plugin(PLUGIN_ID).service('assets').isDeleting(asset.id)) continue;
        await query.update({
          where: { id: asset.id },
          data: { status: 'broken', error: BROKEN_ERROR },
        });
      }
    } catch (error) {
      strapi.log.error(
        `[${PLUGIN_ID}] a deleted file could not be checked: ${(error as Error).message}`
      );
    }
  };

  const unsubscribe: unknown = strapi.eventHub.on('media.delete', onDelete);
  return typeof unsubscribe === 'function' ? (unsubscribe as () => void) : undefined;
};
