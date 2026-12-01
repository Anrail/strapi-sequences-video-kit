import type { SequencePreset } from '../api';

const CODECS = ['h264', 'h265'] as const;

/** The advanced fields as typed: text, so that a field can be empty or unfinished. */
export interface OverridesForm {
  /** By output id. */
  crf: Record<string, string>;
  posterTime: string;
}

export interface CreateOverrides {
  crf?: Record<string, number>;
  posterTime?: number;
}

export interface OutputField {
  id: string;
  /** The preset's CRF, which applies without an override. */
  crf: number;
}

/** The outputs of the selected presets, like the server's spec builds them. */
export const outputIds = (presets: SequencePreset[], selected: string[]): OutputField[] =>
  presets
    .filter((preset) => selected.includes(preset.id))
    .flatMap((preset) =>
      CODECS.filter((codec) => preset[codec].enabled).map((codec) => ({
        id: `${preset.id}-${codec}`,
        crf: preset[codec].crf,
      }))
    );

const filled = (text: string): boolean => text.trim() !== '';

/** The filled fields only; undefined when there are none. */
export const buildOverrides = (form: OverridesForm): CreateOverrides | undefined => {
  const crf: Record<string, number> = {};
  for (const [id, text] of Object.entries(form.crf)) {
    if (filled(text)) crf[id] = Number(text);
  }
  const overrides: CreateOverrides = {};
  if (Object.keys(crf).length > 0) overrides.crf = crf;
  if (filled(form.posterTime)) overrides.posterTime = Number(form.posterTime);
  return Object.keys(overrides).length > 0 ? overrides : undefined;
};

/** Messages by field name (`crf.<output id>`, `posterTime`), as the server's rules read. */
export const validateOverrides = (form: OverridesForm): Record<string, string> => {
  const errors: Record<string, string> = {};
  for (const [id, text] of Object.entries(form.crf)) {
    if (!filled(text)) continue;
    const value = Number(text);
    if (!Number.isInteger(value) || value < 0 || value > 51) {
      errors[`crf.${id}`] = 'CRF must be an integer from 0 to 51';
    }
  }
  if (filled(form.posterTime)) {
    const value = Number(form.posterTime);
    if (!Number.isFinite(value) || value < 0) {
      errors.posterTime = 'Poster time must be a number of at least 0';
    }
  }
  return errors;
};
