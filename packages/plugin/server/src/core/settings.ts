import { isSafeId, type HlsOutput } from 'sequences-video-kit-processor/protocol';

const PROCESSOR_MODES = ['server', 'local-cli', 'remote'] as const;

/** Leaves room in an output id for the codec: `<id>-h265` (at most 64 characters). */
const MAX_PRESET_ID = 48;

export type ProcessorMode = (typeof PROCESSOR_MODES)[number];

export interface CodecSettings {
  enabled: boolean;
  crf: number;
}

export interface SequencePreset {
  id: string;
  maxWidth: number;
  gop: number;
  enabled: boolean;
  h264: CodecSettings;
  h265: CodecSettings;
}

/** Admin settings (spec 3.2), kept in the plugin store. */
export interface Settings {
  processorMode: ProcessorMode;
  sequencePresets: SequencePreset[];
  chunkBytes: number;
  /** The frame rate a sequence is re-timed to when its master is faster (D22). */
  sequenceFps: number;
  fallback: { maxWidth: number; crf: number };
  streamLadder: HlsOutput['ladder'];
  streamSmallHeight: number;
  streamMaxFps: number;
  snippets: { sequence: string; stream: string };
}

const preset = (maxWidth: number, h265: boolean, enabled = true): SequencePreset => ({
  id: String(maxWidth),
  maxWidth,
  gop: 12,
  enabled,
  h264: { enabled: true, crf: 23 },
  h265: { enabled: h265, crf: 27 },
});

export const DEFAULT_SETTINGS: Settings = {
  processorMode: 'server',
  sequencePresets: [
    preset(720, false),
    preset(1280, false),
    preset(1920, true),
    // Off until the device checks of phase 5.
    preset(2560, true, false),
  ],
  chunkBytes: 1048576,
  sequenceFps: 30,
  fallback: { maxWidth: 720, crf: 26 },
  streamLadder: [
    { height: 360, crf: 27, maxrateKbps: 700 },
    { height: 480, crf: 26, maxrateKbps: 1200 },
    { height: 720, crf: 24, maxrateKbps: 2800 },
    { height: 1080, crf: 23, maxrateKbps: 5000 },
  ],
  streamSmallHeight: 480,
  streamMaxFps: 30,
  snippets: {
    sequence: '<CommonVideoScroller slug="{{slug}}" section=".your-section" />',
    stream: `<StreamVideo :source="await useStreamVideo('{{slug}}')" />`,
  },
};

type Fields = Record<string, unknown>;

const isObject = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isInt = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): boolean =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

// The ranges below are those of the job spec validator, so that every job the plugin builds passes.

const checkEvenInt = (
  value: unknown,
  path: string,
  min: number,
  max: number,
  errors: string[]
): void => {
  if (!isInt(value, min, max) || (value as number) % 2 !== 0) {
    errors.push(`${path} must be an even integer from ${min} to ${max}`);
  }
};

const checkCrf = (value: unknown, path: string, errors: string[]): void => {
  if (!isInt(value, 0, 51)) errors.push(`${path} must be an integer from 0 to 51`);
};

const checkBoolean = (value: unknown, path: string, errors: string[]): void => {
  if (typeof value !== 'boolean') errors.push(`${path} must be a boolean`);
};

/** Whether the preset produces at least one output. */
const isUsable = ({ enabled, h264, h265 }: Fields): boolean =>
  enabled === true && [h264, h265].some((codec) => isObject(codec) && codec.enabled === true);

const checkPresets = (presets: unknown, errors: string[]): void => {
  if (!Array.isArray(presets)) {
    errors.push('sequencePresets must be an array');
    return;
  }
  const ids = new Set<unknown>();
  presets.forEach((item: unknown, index) => {
    const at = `sequencePresets[${index}]`;
    if (!isObject(item)) {
      errors.push(`${at} must be an object`);
      return;
    }
    if (!isSafeId(item.id) || (item.id as string).length > MAX_PRESET_ID) {
      errors.push(
        `${at}.id must be lowercase letters, digits and dashes (max ${MAX_PRESET_ID} characters)`
      );
    } else if (ids.has(item.id)) {
      errors.push(`${at}.id duplicates ${item.id}`);
    }
    ids.add(item.id);
    checkEvenInt(item.maxWidth, `${at}.maxWidth`, 320, 3840, errors);
    if (!isInt(item.gop, 1)) errors.push(`${at}.gop must be an integer of at least 1`);
    checkBoolean(item.enabled, `${at}.enabled`, errors);
    for (const name of ['h264', 'h265']) {
      const codec = item[name];
      if (!isObject(codec)) {
        errors.push(`${at}.${name} must be an object`);
        continue;
      }
      checkBoolean(codec.enabled, `${at}.${name}.enabled`, errors);
      checkCrf(codec.crf, `${at}.${name}.crf`, errors);
    }
  });
  // An item that is not an object has its own error, and what it was meant to enable is unknown.
  if (presets.every(isObject) && !presets.some(isUsable)) {
    errors.push('sequencePresets needs at least one enabled preset with an enabled codec');
  }
};

const checkLadder = (ladder: unknown, errors: string[]): void => {
  if (!Array.isArray(ladder) || ladder.length < 1 || ladder.length > 6) {
    errors.push('streamLadder must be an array of 1 to 6 rungs');
    return;
  }
  const heights = new Set<unknown>();
  ladder.forEach((rung: unknown, index) => {
    const at = `streamLadder[${index}]`;
    if (!isObject(rung)) {
      errors.push(`${at} must be an object`);
      return;
    }
    if (heights.has(rung.height)) {
      errors.push(`${at}.height duplicates ${rung.height}`);
    } else {
      checkEvenInt(rung.height, `${at}.height`, 144, 2160, errors);
    }
    heights.add(rung.height);
    checkCrf(rung.crf, `${at}.crf`, errors);
    if (!isInt(rung.maxrateKbps, 1)) errors.push(`${at}.maxrateKbps must be a positive integer`);
  });
};

const CHECKS: Record<keyof Settings, (value: unknown, errors: string[]) => void> = {
  processorMode: (value, errors) => {
    if (!(PROCESSOR_MODES as readonly unknown[]).includes(value)) {
      errors.push(`processorMode must be one of ${PROCESSOR_MODES.join(', ')}`);
    }
  },
  sequencePresets: checkPresets,
  chunkBytes: (value, errors) => {
    if (!isInt(value, 262144, 16777216)) {
      errors.push('chunkBytes must be an integer from 262144 to 16777216');
    }
  },
  sequenceFps: (value, errors) => {
    if (!isInt(value, 1, 60)) errors.push('sequenceFps must be an integer from 1 to 60');
  },
  fallback: (value, errors) => {
    if (!isObject(value)) {
      errors.push('fallback must be an object');
      return;
    }
    checkEvenInt(value.maxWidth, 'fallback.maxWidth', 320, 3840, errors);
    checkCrf(value.crf, 'fallback.crf', errors);
  },
  streamLadder: checkLadder,
  streamSmallHeight: (value, errors) => {
    if (!isInt(value, 1)) errors.push('streamSmallHeight must be a positive integer');
  },
  streamMaxFps: (value, errors) => {
    if (!(typeof value === 'number' && value > 0 && value <= 120)) {
      errors.push('streamMaxFps must be a number greater than 0 and at most 120');
    }
  },
  snippets: (value, errors) => {
    if (!isObject(value)) {
      errors.push('snippets must be an object');
      return;
    }
    for (const name of ['sequence', 'stream']) {
      if (typeof value[name] !== 'string') errors.push(`snippets.${name} must be a string`);
    }
  },
};

/** Validates settings; a missing top-level key takes its default, an unknown one is dropped. */
export const parseSettings = (
  input: unknown
): { ok: true; settings: Settings } | { ok: false; errors: string[] } => {
  if (!isObject(input)) return { ok: false, errors: ['settings must be an object'] };
  const errors: string[] = [];
  const merged: Fields = {};
  for (const key of Object.keys(CHECKS) as (keyof Settings)[]) {
    merged[key] = input[key] === undefined ? DEFAULT_SETTINGS[key] : input[key];
    CHECKS[key](merged[key], errors);
  }

  return errors.length
    ? { ok: false, errors }
    : { ok: true, settings: structuredClone(merged) as unknown as Settings };
};
