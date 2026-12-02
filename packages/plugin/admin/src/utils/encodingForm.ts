import type { AssetKind, AssetOverrides, LadderRung, SequencePreset } from '../api';

export const CODECS = ['h264', 'h265'] as const;

export type Codec = (typeof CODECS)[number];

/** What the asset changes of one preset; an empty text is the preset's own value. */
export interface PresetChoice {
  h264: boolean;
  h265: boolean;
  crf: Record<Codec, string>;
  gop: string;
}

/** Whether a stream uses one rung of the ladder; an empty CRF is the rung's own. */
export interface RungChoice {
  on: boolean;
  crf: string;
}

/** The settings only a stream has. */
export interface StreamForm {
  mode: 'background' | 'player';
  audio: boolean;
  maxFps: string;
  /** By height, for every rung of the defaults. */
  rungs: Record<string, RungChoice>;
}

/** The per-asset settings as typed: numbers are text, so that a field can be empty (the default). */
export interface EncodingForm {
  fps: string;
  /** Null: the presets that are enabled in the defaults. */
  presetIds: string[] | null;
  /** By preset id, for every preset of the defaults. */
  presets: Record<string, PresetChoice>;
  chunkKiB: string;
  posterTime: string;
  fallback: { enabled: boolean; maxWidth: string; crf: string };
  stream: StreamForm;
}

/** What `POST /assets` and `PUT /assets/:id` take. */
export interface EncodingValues {
  presetIds: string[] | null;
  overrides: AssetOverrides;
}

export type EncodingError =
  'fps' | 'crf' | 'gop' | 'chunk' | 'posterTime' | 'width' | 'noOutput' | 'noRung';

/**
 * The errors of a form, by field: `fps`, `crf.<output id>`, `gop.<preset id>`, `presets`, and of a
 * stream `maxFps`, `ladder.<height>`, `ladder`.
 */
export type EncodingErrors = Record<string, EncodingError>;

const KIB = 1024;

// The ranges of the server's `checkOverrides`.
const FPS = { min: 1, max: 60 };
const MAX_CRF = 51;
const CHUNK_BYTES = { min: 262144, max: 16777216 };
const WIDTH = { min: 320, max: 3840 };

const filled = (text: string): boolean => text.trim() !== '';

const text = (value: number | undefined): string => (value === undefined ? '' : String(value));

const isInt = (value: number, min: number, max = Number.MAX_SAFE_INTEGER): boolean =>
  Number.isInteger(value) && value >= min && value <= max;

const hasKeys = (value: object): boolean => Object.keys(value).length > 0;

/**
 * The stored settings of an asset as a form; `presets` and `ladder` are those of the defaults.
 * A stream without a stored ladder uses every rung.
 */
export const toForm = (
  saved: { presetIds?: string[] | null; overrides?: AssetOverrides | null },
  presets: SequencePreset[],
  ladder: Pick<LadderRung, 'height'>[] = []
): EncodingForm => {
  const overrides = saved.overrides ?? {};
  const known = (saved.presetIds ?? []).filter((id) => presets.some((preset) => preset.id === id));
  const chosen = (height: number) => overrides.ladder?.find((rung) => rung.height === height);

  return {
    fps: text(overrides.fps),
    // The server reads an empty list as the defaults.
    presetIds: known.length ? known : null,
    presets: Object.fromEntries(
      presets.map((preset): [string, PresetChoice] => [
        preset.id,
        {
          h264: overrides.codecs?.[preset.id]?.h264 ?? preset.h264.enabled,
          h265: overrides.codecs?.[preset.id]?.h265 ?? preset.h265.enabled,
          crf: {
            h264: text(overrides.crf?.[`${preset.id}-h264`]),
            h265: text(overrides.crf?.[`${preset.id}-h265`]),
          },
          gop: text(overrides.gop?.[preset.id]),
        },
      ])
    ),
    chunkKiB: overrides.chunkBytes === undefined ? '' : String(overrides.chunkBytes / KIB),
    posterTime: text(overrides.posterTime),
    fallback: {
      enabled: overrides.fallback?.enabled !== false,
      maxWidth: text(overrides.fallback?.maxWidth),
      crf: text(overrides.crf?.fallback),
    },
    stream: {
      mode: overrides.mode === 'player' ? 'player' : 'background',
      audio: overrides.audio === true,
      maxFps: text(overrides.maxFps),
      rungs: Object.fromEntries(
        ladder.map(({ height }): [string, RungChoice] => [
          String(height),
          { on: !overrides.ladder || Boolean(chosen(height)), crf: text(chosen(height)?.crf) },
        ])
      ),
    },
  };
};

/** The presets the asset is encoded with, in the order of the defaults. */
export const selectedPresets = (form: EncodingForm, presets: SequencePreset[]): SequencePreset[] =>
  presets.filter((preset) =>
    form.presetIds ? form.presetIds.includes(preset.id) : preset.enabled
  );

/**
 * The filled fields only, and only of the presets and codecs in use. Meant for a form without
 * errors; a field that is not a number becomes `NaN`.
 */
export const toValues = (
  form: EncodingForm,
  presets: SequencePreset[],
  kind: AssetKind = 'sequence'
): EncodingValues => {
  const overrides: AssetOverrides = {};
  const presetIds = form.presetIds && selectedPresets(form, presets).map(({ id }) => id);

  if (kind === 'sequence') {
    const crf: Record<string, number> = {};
    const codecs: NonNullable<AssetOverrides['codecs']> = {};
    const gop: Record<string, number> = {};
    for (const preset of selectedPresets(form, presets)) {
      const choice = form.presets[preset.id];
      for (const codec of CODECS) {
        if (choice[codec] !== preset[codec].enabled) {
          codecs[preset.id] = { ...codecs[preset.id], [codec]: choice[codec] };
        }
        if (choice[codec] && filled(choice.crf[codec])) {
          crf[`${preset.id}-${codec}`] = Number(choice.crf[codec]);
        }
      }
      if (filled(choice.gop)) gop[preset.id] = Number(choice.gop);
    }
    const fallback: NonNullable<AssetOverrides['fallback']> = {};
    if (!form.fallback.enabled) {
      fallback.enabled = false;
    } else {
      if (filled(form.fallback.maxWidth)) fallback.maxWidth = Number(form.fallback.maxWidth);
      if (filled(form.fallback.crf)) crf.fallback = Number(form.fallback.crf);
    }

    if (filled(form.fps)) overrides.fps = Number(form.fps);
    if (hasKeys(crf)) overrides.crf = crf;
    if (filled(form.posterTime)) overrides.posterTime = Number(form.posterTime);
    if (hasKeys(codecs)) overrides.codecs = codecs;
    if (hasKeys(gop)) overrides.gop = gop;
    if (filled(form.chunkKiB)) overrides.chunkBytes = Number(form.chunkKiB) * KIB;
    if (hasKeys(fallback)) overrides.fallback = fallback;
  } else {
    const { mode, audio, maxFps } = form.stream;
    const rungs = Object.entries(form.stream.rungs);
    const used = rungs.filter(([, rung]) => rung.on);
    // Every rung with its own CRF is what the defaults give: no ladder is sent then.
    const custom = used.length < rungs.length || used.some(([, rung]) => filled(rung.crf));

    if (mode === 'player') overrides.mode = mode;
    if (audio) overrides.audio = true;
    if (filled(maxFps)) overrides.maxFps = Number(maxFps);
    if (filled(form.posterTime)) overrides.posterTime = Number(form.posterTime);
    if (custom && used.length > 0) {
      overrides.ladder = used
        .map(([height, rung]) => ({
          height: Number(height),
          ...(filled(rung.crf) && { crf: Number(rung.crf) }),
        }))
        .sort((a, b) => a.height - b.height);
    }
  }

  return { presetIds, overrides };
};

/** The server's rules for what `toValues` would send, applied while typing. */
export const validateEncoding = (
  form: EncodingForm,
  presets: SequencePreset[],
  kind: AssetKind = 'sequence'
): EncodingErrors => {
  const errors: EncodingErrors = {};
  const { overrides } = toValues(form, presets, kind);

  if (overrides.fps !== undefined && !isInt(overrides.fps, FPS.min, FPS.max)) errors.fps = 'fps';
  for (const [id, value] of Object.entries(overrides.crf ?? {})) {
    if (!isInt(value, 0, MAX_CRF)) errors[`crf.${id}`] = 'crf';
  }
  for (const [id, value] of Object.entries(overrides.gop ?? {})) {
    if (!isInt(value, 1)) errors[`gop.${id}`] = 'gop';
  }
  if (overrides.maxFps !== undefined && !isInt(overrides.maxFps, FPS.min, FPS.max)) {
    errors.maxFps = 'fps';
  }
  for (const { height, crf } of overrides.ladder ?? []) {
    if (crf !== undefined && !isInt(crf, 0, MAX_CRF)) errors[`ladder.${height}`] = 'crf';
  }
  // Without the ladder (no permission to read the settings) the server picks the rungs.
  const rungs = Object.values(form.stream.rungs);
  if (kind === 'stream' && rungs.length > 0 && !rungs.some((rung) => rung.on)) {
    errors.ladder = 'noRung';
  }
  const { chunkBytes, posterTime } = overrides;
  if (chunkBytes !== undefined && !isInt(chunkBytes, CHUNK_BYTES.min, CHUNK_BYTES.max)) {
    errors.chunkBytes = 'chunk';
  }
  if (posterTime !== undefined && !(Number.isFinite(posterTime) && posterTime >= 0)) {
    errors.posterTime = 'posterTime';
  }
  const width = overrides.fallback?.maxWidth;
  if (width !== undefined && (!isInt(width, WIDTH.min, WIDTH.max) || width % 2 !== 0)) {
    errors['fallback.maxWidth'] = 'width';
  }
  // Without the presets (no permission to read the settings) the server judges the outputs.
  if (kind === 'sequence' && presets.length > 0) {
    const usable = selectedPresets(form, presets).some((preset) =>
      CODECS.some((codec) => form.presets[preset.id][codec])
    );
    if (!usable) errors.presets = 'noOutput';
  }

  return errors;
};

/**
 * The frame rate and the frame count a start would give: the master's rate, capped by the field
 * or, while it is empty, by the default. Null for a frame rate that is not valid.
 */
export const frameCount = (
  master: { duration: number; fps: number },
  fpsText: string,
  defaultFps: number
): { fps: number; frames: number } | null => {
  const cap = filled(fpsText) ? Number(fpsText) : defaultFps;
  if (!isInt(cap, FPS.min, FPS.max)) return null;
  const fps = Math.min(master.fps, cap);
  return { fps, frames: Math.round(master.duration * fps) };
};
