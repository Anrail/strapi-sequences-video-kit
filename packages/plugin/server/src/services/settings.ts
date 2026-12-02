import type { Core } from '@strapi/strapi';
import type { Output } from 'sequences-video-kit-processor/protocol';

import { ASSET_UID, JOB_UID, PLUGIN_ID } from '../constants';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../core/settings';
import { diffVariants } from '../core/signature';
import { desiredOutputs, type Asset } from '../core/spec';
import { badRequest } from '../errors';

const KEY = 'settings';
const FILE_UID = 'plugin::upload.file';
/** The estimate of an output whose type no job has encoded yet. */
const FALLBACK_SECONDS = 10;
/** The states of a job whose duration says something about the next one. */
const TIMED_JOB_STATUSES = ['done', 'partial'];

/** What applying proposed settings would ask for (spec 11). */
export interface Impact {
  /** The assets with a missing or a stale output. */
  assets: number;
  toCreate: number;
  toReencode: number;
  obsolete: number;
  estimatedSeconds: number;
}

interface TimedJob {
  spec?: { outputs?: { type: Output['type'] }[] } | null;
  startedAt?: string | Date | null;
  finishedAt?: string | Date | null;
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

/**
 * The seconds one output of each type takes: the median over the jobs that had the type, each
 * counted with its duration divided by the number of its outputs.
 */
const secondsPerOutput = (jobs: TimedJob[]): Map<Output['type'], number> => {
  const samples = new Map<Output['type'], number[]>();
  for (const { spec, startedAt, finishedAt } of jobs) {
    const outputs = spec?.outputs ?? [];
    if (!outputs.length || !startedAt || !finishedAt) continue;
    const duration = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
    for (const type of new Set(outputs.map((output) => output.type))) {
      samples.set(type, [...(samples.get(type) ?? []), duration / 1000 / outputs.length]);
    }
  }
  return new Map([...samples].map(([type, values]) => [type, median(values)]));
};

/** The settings, or a 400 that names what is wrong with them. */
const parseOrReject = (input: unknown): Settings => {
  const result = parseSettings(input);
  if ('errors' in result) {
    throw badRequest(`invalid settings: ${result.errors.join('; ')}`, { errors: result.errors });
  }
  return result.settings;
};

const settings = ({ strapi }: { strapi: Core.Strapi }) => {
  let cache: Settings | undefined;
  const store = () => strapi.store({ type: 'plugin', name: PLUGIN_ID });

  const load = async (): Promise<Settings> => {
    const stored = await store().get({ key: KEY });
    if (stored === null || stored === undefined) return structuredClone(DEFAULT_SETTINGS);
    const result = parseSettings(stored);
    if ('errors' in result) {
      strapi.log.warn(
        `[${PLUGIN_ID}] the stored settings are invalid, using the defaults: ` +
          result.errors.join('; ')
      );
      return structuredClone(DEFAULT_SETTINGS);
    }
    return result.settings;
  };

  /** The assets whose master still has its file row. */
  const assetsWithMaster = async (): Promise<(Asset & { sourceFileId: number })[]> => {
    const all: (Asset & { sourceFileId?: number | null })[] = await strapi.db
      .query(ASSET_UID)
      .findMany();
    const sourced = all.filter((asset): asset is Asset & { sourceFileId: number } =>
      Boolean(asset.sourceFileId)
    );
    if (!sourced.length) return [];
    const files: { id: number }[] = await strapi.db
      .query(FILE_UID)
      .findMany({ where: { id: { $in: sourced.map((asset) => asset.sourceFileId) } } });
    const found = new Set(files.map((file) => file.id));
    return sourced.filter((asset) => found.has(asset.sourceFileId));
  };

  return {
    async get(): Promise<Settings> {
      if (cache) return cache;
      const loaded = await load();
      // A set() that finished during the read holds the newer value.
      cache ??= loaded;
      return cache;
    },

    async set(input: unknown): Promise<Settings> {
      const parsed = parseOrReject(input);
      // Read before the write; a service that was not asked yet reads the store.
      const previous = cache ?? (await load());
      await store().set({ key: KEY, value: parsed });
      cache = parsed;
      // Queued jobs follow the mode; active ones keep theirs.
      if (previous.processorMode !== parsed.processorMode) {
        await strapi.db
          .query(JOB_UID)
          .updateMany({ where: { status: 'queued' }, data: { mode: parsed.processorMode } });
        strapi.plugin(PLUGIN_ID).service('runner').wake();
      }
      return cache;
    },

    /** What saving these settings would leave to encode or to remove; nothing is changed. */
    async impact(proposed: unknown): Promise<Impact> {
      const parsed = parseOrReject(proposed);
      const found = await assetsWithMaster();
      const jobs: TimedJob[] = await strapi.db
        .query(JOB_UID)
        .findMany({ where: { status: { $in: TIMED_JOB_STATUSES } } });
      const seconds = secondsPerOutput(jobs);

      const impact = { assets: 0, toCreate: 0, toReencode: 0, obsolete: 0, estimatedSeconds: 0 };
      for (const asset of found) {
        // Ready to encode, not outdated: it waits for its own start (D22).
        if (!(asset.variants ?? []).some((variant) => !variant.retiredAt)) continue;
        const { missing, stale, obsolete } = diffVariants(asset, parsed);
        if (missing.length || stale.length) impact.assets += 1;
        impact.toCreate += missing.length;
        impact.toReencode += stale.length;
        impact.obsolete += obsolete.length;

        const pending = new Set([...missing, ...stale].map(({ id }) => id));
        for (const { id, type } of desiredOutputs(asset, parsed)) {
          if (pending.has(id)) impact.estimatedSeconds += seconds.get(type) ?? FALLBACK_SECONDS;
        }
      }
      return { ...impact, estimatedSeconds: Math.round(impact.estimatedSeconds) };
    },
  };
};

export default settings;
