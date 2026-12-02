import type { Core } from '@strapi/strapi';

import { PLUGIN_ID } from '../constants';

/** The public request event of strapi-cloudflare-purge (D20); without that plugin nobody listens. */
export const PURGE_REQUEST_EVENT = 'cloudflare-purge.content-changed';

export type PurgeReason =
  | 'sequence.publish'
  | 'sequence.update'
  | 'sequence.delete'
  | 'sequence.prune'
  | 'stream.publish'
  | 'stream.update'
  | 'stream.delete'
  | 'stream.prune';

/** The reason of a purge: `<kind>.<what>`, the kind being that of the asset. */
export const purgeReason = (
  kind: 'sequence' | 'stream',
  what: 'publish' | 'update' | 'delete' | 'prune'
): PurgeReason => `${kind}.${what}`;

/** Asks for a purge of the frontend cache: what `GET /sequences/:slug` or `GET /streams/:slug` returns changed. Never throws. */
export const requestPurge = async (
  strapi: Core.Strapi,
  reason: PurgeReason,
  slug: string
): Promise<void> => {
  try {
    await strapi.eventHub.emit(PURGE_REQUEST_EVENT, { source: PLUGIN_ID, reason, slug });
  } catch (error) {
    strapi.log.error(`[${PLUGIN_ID}] the purge request failed: ${(error as Error).message}`);
  }
};
