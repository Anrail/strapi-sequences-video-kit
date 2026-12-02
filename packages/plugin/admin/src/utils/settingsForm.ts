import type {
  AssetKind,
  CodecSettings,
  LadderRung,
  ProcessorMode,
  SequencePreset,
  Settings,
} from '../api';
import { PLUGIN_ID } from '../pluginId';

/** The modes this release can run. */
export const AVAILABLE_MODES: ProcessorMode[] = ['server', 'local-cli'];

/** The settings page edits numbers as text, so that a field can be empty or unfinished. */
export interface CodecForm {
  enabled: boolean;
  crf: string;
}

export interface PresetForm {
  /** Identifies the row while its id is edited. */
  key: number;
  /** Only a new row can change its id. */
  isNew: boolean;
  id: string;
  maxWidth: string;
  gop: string;
  enabled: boolean;
  h264: CodecForm;
  h265: CodecForm;
}

export interface RungForm {
  /** Identifies the row while its height is edited. */
  key: number;
  height: string;
  crf: string;
  maxrateKbps: string;
}

export interface SettingsForm {
  processorMode: Settings['processorMode'];
  sequencePresets: PresetForm[];
  chunkKiB: string;
  sequenceFps: string;
  fallback: { maxWidth: string; crf: string };
  streamLadder: RungForm[];
  streamSmallHeight: string;
  streamMaxFps: string;
  snippets: Settings['snippets'];
}

export type FormError =
  | 'id'
  | 'idDuplicate'
  | 'width'
  | 'gop'
  | 'crf'
  | 'chunk'
  | 'fps'
  | 'noPreset'
  | 'height'
  | 'heightDuplicate'
  | 'bitrate'
  | 'ladderCount'
  | 'smallHeight'
  | 'streamFps';

/** The errors of a form, by the field names the server uses. */
export type FormErrors = Record<string, FormError>;

const KIB = 1024;
const CODECS = ['h264', 'h265'] as const;

// The rules of the server's `parseSettings`.
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const MAX_PRESET_ID = 48;
const WIDTH = { min: 320, max: 3840 };
const MAX_CRF = 51;
const CHUNK_BYTES = { min: 262144, max: 16777216 };
const FPS = { min: 1, max: 60 };
const RUNGS = { min: 1, max: 6 };
const HEIGHT = { min: 144, max: 2160 };
const MAX_STREAM_FPS = 120;

/** `NaN` for an empty field, which `Number` would read as 0. */
const toNumber = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

const codecForm = ({ enabled, crf }: CodecSettings): CodecForm => ({ enabled, crf: String(crf) });

const codecSettings = ({ enabled, crf }: CodecForm): CodecSettings => ({
  enabled,
  crf: toNumber(crf),
});

const presetForm = (preset: SequencePreset, key: number): PresetForm => ({
  key,
  isNew: false,
  id: preset.id,
  maxWidth: String(preset.maxWidth),
  gop: String(preset.gop),
  enabled: preset.enabled,
  h264: codecForm(preset.h264),
  h265: codecForm(preset.h265),
});

const rungForm = (rung: LadderRung, key: number): RungForm => ({
  key,
  height: String(rung.height),
  crf: String(rung.crf),
  maxrateKbps: String(rung.maxrateKbps),
});

export const toForm = (settings: Settings): SettingsForm => {
  const { fallback, snippets } = settings;
  return {
    processorMode: settings.processorMode,
    sequencePresets: settings.sequencePresets.map(presetForm),
    chunkKiB: String(settings.chunkBytes / KIB),
    sequenceFps: String(settings.sequenceFps),
    fallback: { maxWidth: String(fallback.maxWidth), crf: String(fallback.crf) },
    streamLadder: settings.streamLadder.map(rungForm),
    streamSmallHeight: String(settings.streamSmallHeight),
    streamMaxFps: String(settings.streamMaxFps),
    snippets: { ...snippets },
  };
};

/** Meant for a form without errors; a field that is not a number becomes `NaN`. */
export const toSettings = (form: SettingsForm): Settings => ({
  processorMode: form.processorMode,
  sequencePresets: form.sequencePresets.map((preset) => ({
    id: preset.id,
    maxWidth: toNumber(preset.maxWidth),
    gop: toNumber(preset.gop),
    enabled: preset.enabled,
    h264: codecSettings(preset.h264),
    h265: codecSettings(preset.h265),
  })),
  chunkBytes: toNumber(form.chunkKiB) * KIB,
  sequenceFps: toNumber(form.sequenceFps),
  fallback: { maxWidth: toNumber(form.fallback.maxWidth), crf: toNumber(form.fallback.crf) },
  streamLadder: form.streamLadder.map((rung) => ({
    height: toNumber(rung.height),
    crf: toNumber(rung.crf),
    maxrateKbps: toNumber(rung.maxrateKbps),
  })),
  streamSmallHeight: toNumber(form.streamSmallHeight),
  streamMaxFps: toNumber(form.streamMaxFps),
  snippets: { ...form.snippets },
});

/** A new row, with the GOP and the CRF values of the default presets. */
export const addPreset = (form: SettingsForm): SettingsForm => {
  const preset: PresetForm = {
    key: Math.max(-1, ...form.sequencePresets.map(({ key }) => key)) + 1,
    isNew: true,
    id: '',
    maxWidth: '',
    gop: '12',
    enabled: true,
    h264: { enabled: true, crf: '23' },
    h265: { enabled: false, crf: '27' },
  };
  return { ...form, sequencePresets: [...form.sequencePresets, preset] };
};

/** A new, empty rung of the stream ladder. */
export const addRung = (form: SettingsForm): SettingsForm => {
  const rung: RungForm = {
    key: Math.max(-1, ...form.streamLadder.map(({ key }) => key)) + 1,
    height: '',
    crf: '',
    maxrateKbps: '',
  };
  return { ...form, streamLadder: [...form.streamLadder, rung] };
};

const isInt = (value: number, min: number, max = Number.MAX_SAFE_INTEGER): boolean =>
  Number.isInteger(value) && value >= min && value <= max;

/** The server's rules, applied while typing; the server has the last word. */
export const validateForm = (form: SettingsForm): FormErrors => {
  const errors: FormErrors = {};
  const settings = toSettings(form);

  const checkWidth = (value: number, field: string) => {
    if (!isInt(value, WIDTH.min, WIDTH.max) || value % 2 !== 0) errors[field] = 'width';
  };
  const checkCrf = (value: number, field: string) => {
    if (!isInt(value, 0, MAX_CRF)) errors[field] = 'crf';
  };

  const ids = new Set<string>();
  settings.sequencePresets.forEach((preset, index) => {
    const at = `sequencePresets[${index}]`;
    if (!ID_PATTERN.test(preset.id) || preset.id.length > MAX_PRESET_ID) {
      errors[`${at}.id`] = 'id';
    } else if (ids.has(preset.id)) {
      errors[`${at}.id`] = 'idDuplicate';
    }
    ids.add(preset.id);
    checkWidth(preset.maxWidth, `${at}.maxWidth`);
    if (!isInt(preset.gop, 1)) errors[`${at}.gop`] = 'gop';
    for (const codec of CODECS) checkCrf(preset[codec].crf, `${at}.${codec}.crf`);
  });
  const usable = settings.sequencePresets.some(
    (preset) => preset.enabled && CODECS.some((codec) => preset[codec].enabled)
  );
  if (!usable) errors.sequencePresets = 'noPreset';

  if (!isInt(settings.sequenceFps, FPS.min, FPS.max)) errors.sequenceFps = 'fps';
  if (!isInt(settings.chunkBytes, CHUNK_BYTES.min, CHUNK_BYTES.max)) errors.chunkBytes = 'chunk';
  checkWidth(settings.fallback.maxWidth, 'fallback.maxWidth');
  checkCrf(settings.fallback.crf, 'fallback.crf');

  const { streamLadder, streamSmallHeight, streamMaxFps } = settings;
  if (!isInt(streamLadder.length, RUNGS.min, RUNGS.max)) errors.streamLadder = 'ladderCount';
  const heights = new Set<number>();
  streamLadder.forEach((rung, index) => {
    const at = `streamLadder[${index}]`;
    if (heights.has(rung.height)) {
      errors[`${at}.height`] = 'heightDuplicate';
    } else if (!isInt(rung.height, HEIGHT.min, HEIGHT.max) || rung.height % 2 !== 0) {
      errors[`${at}.height`] = 'height';
    }
    heights.add(rung.height);
    checkCrf(rung.crf, `${at}.crf`);
    if (!isInt(rung.maxrateKbps, 1)) errors[`${at}.maxrateKbps`] = 'bitrate';
  });
  if (!isInt(streamSmallHeight, 1)) errors.streamSmallHeight = 'smallHeight';
  if (!(streamMaxFps > 0 && streamMaxFps <= MAX_STREAM_FPS)) errors.streamMaxFps = 'streamFps';

  return errors;
};

/** A snippet template as the detail view of an asset would show it, with sample values. */
export const previewSnippet = (kind: AssetKind, template: string): string => {
  const values: Record<string, string> = {
    slug: 'about',
    apiUrl: `https://example.com/api/${PLUGIN_ID}/${kind}s/about`,
    title: 'About',
  };
  // The one pass of the server: a value that holds a placeholder stays as it is.
  return template.replace(/\{\{(slug|apiUrl|title)\}\}/g, (_match, name: string) => values[name]);
};
