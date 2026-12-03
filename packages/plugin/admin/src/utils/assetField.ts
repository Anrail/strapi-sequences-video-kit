import type { AssetKind, AssetList, AssetRow } from '../api';

/** The custom field `plugin::sequences-video-kit.<kind>` takes assets of its name. */
export const kindOfField = (customField: string): AssetKind =>
  customField.endsWith('.sequence') ? 'sequence' : 'stream';

export const filterAssets = (assets: AssetRow[], query: string): AssetRow[] => {
  const wanted = query.trim().toLowerCase();
  return assets.filter(
    ({ title, slug }) => title.toLowerCase().includes(wanted) || slug.toLowerCase().includes(wanted)
  );
};

export const optionLabel = ({ title, slug }: AssetRow): string => `${title} (${slug})`;

/** Every asset, page by page: a slug beyond the first page must not read as missing. */
export const readAssets = async (
  read: (page: number) => Promise<AssetList>
): Promise<AssetRow[]> => {
  const assets: AssetRow[] = [];
  for (let page = 1; ; page += 1) {
    const { results, pagination } = await read(page);
    assets.push(...results);
    if (!results.length || assets.length >= pagination.total) return assets;
  }
};
