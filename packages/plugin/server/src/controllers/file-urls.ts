import type { Core } from '@strapi/strapi';

import { absoluteUrl } from '../core/urls';

const FILE_UID = 'plugin::upload.file';

/** The absolute URL of each of these files that still has its row, or null. */
export const fileUrls = async (
  strapi: Core.Strapi,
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
