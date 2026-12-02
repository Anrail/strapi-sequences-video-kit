import type { AssetOverrides } from '../api';

/** Whether each collapsible section of the asset page is open, until the editor says otherwise. */
export const SECTION_DEFAULTS = {
  preview: true,
  encoding: false,
  copy: true,
  variants: true,
  jobs: true,
};

export type SectionId = keyof typeof SECTION_DEFAULTS;

export type SectionState = Record<SectionId, boolean>;

/** One key for the plugin: the layout is the editor's, the same for every asset. */
export const SECTIONS_KEY = 'strapi-sequences-video-kit:asset-sections';

const IDS = Object.keys(SECTION_DEFAULTS) as SectionId[];

/** The stored text as a state; whatever is missing or unreadable takes its default. */
export const parseSections = (raw: string | null): SectionState => {
  const state: SectionState = { ...SECTION_DEFAULTS };
  let stored: unknown;
  try {
    stored = JSON.parse(raw ?? '');
  } catch {
    return state;
  }
  if (typeof stored !== 'object' || stored === null) return state;
  for (const id of IDS) {
    const open = (stored as Record<string, unknown>)[id];
    if (typeof open === 'boolean') state[id] = open;
  }
  return state;
};

export const readSections = (storage: Pick<Storage, 'getItem'>): SectionState => {
  try {
    return parseSections(storage.getItem(SECTIONS_KEY));
  } catch {
    return { ...SECTION_DEFAULTS };
  }
};

export const writeSections = (storage: Pick<Storage, 'setItem'>, state: SectionState): void => {
  try {
    storage.setItem(SECTIONS_KEY, JSON.stringify(state));
  } catch {
    // The layout then lasts as long as the page.
  }
};

export const toggleSection = (state: SectionState, id: SectionId): SectionState => ({
  ...state,
  [id]: !state[id],
});

const isSet = (value: unknown): boolean =>
  value !== undefined &&
  (typeof value !== 'object' || value === null || Object.keys(value).length > 0);

/** How many encoding settings the asset has of its own: its presets and each overridden key. */
export const overrideCount = ({
  presetIds,
  overrides,
}: {
  presetIds: string[] | null;
  overrides: AssetOverrides | null;
}): number => (presetIds ? 1 : 0) + Object.values(overrides ?? {}).filter(isSet).length;
