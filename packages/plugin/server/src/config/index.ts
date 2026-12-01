import type { Core } from '@strapi/strapi';

import { CONFIG_UID, MAX_PART_BYTES, MIN_PART_BYTES } from '../constants';

/** Deployment config (spec 3.1): box-specific, not editable in the admin. */
export interface PluginConfig {
  workDir: string | null;
  /** Argv prefix that spawns the CLI; null = the bin of the processor dependency. */
  processorCommand: string | string[] | null;
  ffmpegPath: string;
  ffprobePath: string;
  maxMasterBytes: number;
  partBytes: number;
  uploadTtlHours: number;
  retiredTtlHours: number;
  leaseSeconds: number;
  maxAttempts: number;
  nice: number;
  threads: number;
}

export interface ResolvedConfig extends Omit<PluginConfig, 'processorCommand'> {
  /** Empty when the processor was not found. */
  processorCommand: string[];
}

const POSITIVE_INTEGERS = [
  'maxMasterBytes',
  'uploadTtlHours',
  'retiredTtlHours',
  'leaseSeconds',
  'maxAttempts',
] as const;

const isNonEmptyString = (value: unknown) => typeof value === 'string' && value !== '';

const isIntegerBetween = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

const fail = (key: keyof PluginConfig, rule: string): never => {
  throw new Error(`sequences-video-kit: ${key} must be ${rule}`);
};

const resolveProcessorCommand = (command: PluginConfig['processorCommand']): string[] => {
  if (typeof command === 'string') return command.split(/\s+/).filter(Boolean);
  if (command) return command;
  try {
    return [process.execPath, require.resolve('sequences-video-kit-processor/bin/svk.js')];
  } catch {
    return [];
  }
};

export const normalizeConfig = (raw: PluginConfig): ResolvedConfig => ({
  ...raw,
  processorCommand: resolveProcessorCommand(raw.processorCommand),
});

export const getConfig = (strapi: Core.Strapi): ResolvedConfig =>
  normalizeConfig(strapi.config.get(CONFIG_UID) as PluginConfig);

export default {
  default: {
    workDir: null,
    processorCommand: null,
    ffmpegPath: 'ffmpeg',
    ffprobePath: 'ffprobe',
    maxMasterBytes: 4294967296,
    partBytes: 33554432,
    uploadTtlHours: 24,
    retiredTtlHours: 24,
    leaseSeconds: 120,
    maxAttempts: 3,
    nice: 19,
    threads: 0,
  } as PluginConfig,
  validator(config: PluginConfig) {
    if (!isIntegerBetween(config.partBytes, MIN_PART_BYTES, MAX_PART_BYTES)) {
      fail('partBytes', `an integer from ${MIN_PART_BYTES} to ${MAX_PART_BYTES}`);
    }
    for (const key of POSITIVE_INTEGERS) {
      if (!isIntegerBetween(config[key], 1)) fail(key, 'a positive integer');
    }
    if (!isIntegerBetween(config.threads, 0)) fail('threads', 'an integer of 0 or more');
    if (!isIntegerBetween(config.nice, -20, 19)) fail('nice', 'an integer from -20 to 19');
    if (config.workDir !== null && !isNonEmptyString(config.workDir)) {
      fail('workDir', 'null or a non-empty string');
    }
    for (const key of ['ffmpegPath', 'ffprobePath'] as const) {
      if (!isNonEmptyString(config[key])) fail(key, 'a non-empty string');
    }
    const command = config.processorCommand;
    const isArgv = Array.isArray(command) && command.length > 0 && command.every(isNonEmptyString);
    if (command !== null && !isNonEmptyString(command) && !isArgv) {
      fail(
        'processorCommand',
        'null, a non-empty string or a non-empty array of non-empty strings'
      );
    }
  },
};
