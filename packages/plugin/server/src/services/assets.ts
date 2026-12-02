import { promises } from 'node:fs';
import { join } from 'node:path';
import type { Core } from '@strapi/strapi';
import type { JobSpec, Output, OutputMeta, Probe } from 'sequences-video-kit-processor/protocol';

import { getConfig } from '../config';
import {
  ASSET_UID,
  JOB_UID,
  PLUGIN_ID,
  ROOT_FOLDER,
  SEQUENCES_FOLDER,
  STREAMS_FOLDER,
  UPLOAD_SESSION_UID,
} from '../constants';
import { asset as assetType } from '../content-types/asset';
import { processorEnv, runProcessor, type ExecFile } from '../core/exec';
import { livePosterSmallFileId, posterUrlSmallOf } from '../core/poster';
import { purgeReason, requestPurge } from '../core/purge-request';
import type { Settings } from '../core/settings';
import { diffVariants } from '../core/signature';
import { isValidSlug, slugify, uniqueSlug } from '../core/slug';
import { desiredOutputs, isFpsLocked, sequenceFpsOf, type Asset, type Variant } from '../core/spec';
import { createStore } from '../core/upload-store';
import { absoluteUrl } from '../core/urls';
import { badRequest, conflict, notFound } from '../errors';

const FILE_UID = 'plugin::upload.file';
const FOLDER_UID = 'plugin::upload.folder';

const PROBE_TIMEOUT_MS = 120000;
/** How long `remove` waits for a master that is being finalised. */
const MASTER_WAIT_MS = 10 * 60 * 1000;
const MAX_ERROR_LENGTH = 500;
const MAX_TITLE_LENGTH = 200;
const ACTIVE_JOB_STATUSES = ['queued', 'claimed', 'encoding', 'uploading', 'publishing'];
const LATEST_JOBS = 10;
/** Outputs that are a plain file, not a manifest a player loads. */
const PLAIN_OUTPUTS = ['poster', 'fallback'];
const NEWEST_FIRST = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
const ENCODE_MODES = ['update', 'all', 'prune'] as const;
/** Job priorities (spec 9.1): what an editor asks for runs before a bulk re-encode. */
const EDITOR_PRIORITY = 1;
const BULK_PRIORITY = 2;

type Kind = JobSpec['kind'];

export interface CreateInput {
  kind?: unknown;
  title?: unknown;
  slug?: unknown;
  presetIds?: unknown;
  overrides?: unknown;
  sourceFileId?: unknown;
}

export type UpdateInput = Omit<CreateInput, 'sourceFileId'>;

export interface ListInput {
  kind?: unknown;
  status?: unknown;
  outdated?: unknown;
  page?: unknown;
  pageSize?: unknown;
}

interface VariantRow extends Variant {
  folderId?: number | null;
  entryFileId?: number | null;
  /** Of an `hls` variant: `master-small.m3u8`. */
  smallEntryFileId?: number | null;
  fileIds?: number[];
  bytes?: number;
  meta?: OutputMeta;
}

interface AssetRow extends Asset {
  id: number;
  title: string;
  slug: string;
  status: string;
  error?: string | null;
  folderId?: number | null;
  sourceFileId?: number | null;
  posterFileId?: number | null;
  fallbackFileId?: number | null;
  variants?: VariantRow[] | null;
}

interface FileRow {
  id: number;
  name: string;
  url: string;
  mime?: string;
  /** Kilobytes. */
  size: number;
}

interface JobRow {
  id: number;
  assetId: number;
  status: string;
  progress?: unknown;
  mode?: string | null;
  lease?: string | null;
}

interface SessionRow {
  id: number;
  assetId: number;
  filename: string;
  mime: string;
  /** A biginteger column comes back as a string. */
  bytes: number | string;
}

/** A master that is in the Media Library and has been probed. */
interface Master {
  file: FileRow;
  probe: Probe;
}

const isPositiveInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const checkKind = (kind: unknown): Kind => {
  if (kind !== 'sequence' && kind !== 'stream') throw badRequest('kind must be sequence or stream');
  return kind;
};

const SLUG_RULE =
  'slug must be lowercase letters, digits and dashes, start with a letter or digit ' +
  'and have at most 64 characters';
const MAX_SLUG_LENGTH = 64;

const checkTitle = (title: unknown): string => {
  if (typeof title !== 'string' || !title || title.length > MAX_TITLE_LENGTH) {
    throw badRequest(`title must be a string of 1 to ${MAX_TITLE_LENGTH} characters`);
  }
  return title;
};

const checkPresetIds = (presetIds: unknown, settings: Settings, kind: Kind): string[] | null => {
  // Back to the default presets.
  if (presetIds === null) return null;
  if (kind === 'stream') throw badRequest('presetIds applies to sequences only');
  if (!Array.isArray(presetIds) || !presetIds.every((id) => typeof id === 'string')) {
    throw badRequest('presetIds must be an array of strings');
  }
  const known = settings.sequencePresets.map((preset) => preset.id);
  const unknown = presetIds.filter((id) => !known.includes(id));
  if (unknown.length) {
    throw badRequest(`presetIds names unknown presets: ${unknown.join(', ')}`);
  }
  return presetIds;
};

const isCrf = (value: unknown) =>
  Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 51;

const isInt = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER) =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

/** The object under `overrides.<name>`, which is keyed by ids of known presets. */
const checkPresetMap = (value: unknown, name: string, settings: Settings) => {
  if (!isObject(value)) throw badRequest(`overrides.${name} must be an object`);
  const known = settings.sequencePresets.map((preset) => preset.id);
  const unknown = Object.keys(value).filter((id) => !known.includes(id));
  if (unknown.length) {
    throw badRequest(`overrides.${name} names unknown presets: ${unknown.join(', ')}`);
  }
  return value;
};

const SEQUENCE_ONLY = ['fps', 'codecs', 'gop', 'chunkBytes', 'fallback', 'crf'];
const STREAM_ONLY = ['ladder', 'maxFps', 'mode', 'audio'];

/** The rungs of a stream: unique heights of the settings ladder, a CRF to replace the default. */
const checkLadder = (ladder: unknown, settings: Settings): void => {
  if (!Array.isArray(ladder) || ladder.length < 1) {
    throw badRequest('overrides.ladder must be an array of at least one rung');
  }
  const known = settings.streamLadder.map((rung) => rung.height);
  const seen = new Set<unknown>();
  ladder.forEach((rung: unknown, index) => {
    const at = `overrides.ladder[${index}]`;
    if (!isObject(rung)) throw badRequest(`${at} must be an object`);
    if (!known.includes(rung.height as number)) {
      throw badRequest(`${at}.height must be one of ${known.join(', ')}`);
    }
    if (seen.has(rung.height)) throw badRequest(`${at}.height duplicates ${rung.height}`);
    seen.add(rung.height);
    if (rung.crf !== undefined && !isCrf(rung.crf)) {
      throw badRequest(`${at}.crf must be an integer from 0 to 51`);
    }
  });
};

/** A sequence must keep at least one sequence output (D22). */
const checkHasOutput = (
  overrides: Asset['overrides'],
  { settings, kind, presetIds }: { settings: Settings; kind: Kind; presetIds?: string[] | null }
): void => {
  if (kind !== 'sequence') return;
  // Without the probe: whether a preset fits the master is not for the settings to judge.
  const asset: Asset = { kind, presetIds, overrides };
  if (!desiredOutputs(asset, settings).some((output) => output.type === 'af')) {
    throw badRequest('the asset would have no sequence output');
  }
};

/**
 * What of the overrides reaches a job spec must pass its validator (ranges as in the settings),
 * and a sequence must keep at least one sequence output (D22).
 */
const checkOverrides = (
  overrides: unknown,
  { settings, kind, presetIds }: { settings: Settings; kind: Kind; presetIds?: string[] | null }
): Asset['overrides'] | undefined => {
  if (overrides === undefined) return undefined;
  if (!isObject(overrides)) throw badRequest('overrides must be an object');
  const { crf, posterTime, audio, mode, fps, codecs, gop, chunkBytes, fallback } = overrides;
  const { ladder, maxFps } = overrides;
  // A key of the other kind would sit in the row unused: refuse it.
  const foreign = kind === 'stream' ? SEQUENCE_ONLY : STREAM_ONLY;
  for (const key of foreign) {
    if (overrides[key] !== undefined) {
      throw badRequest(
        `overrides.${key} applies to ${kind === 'stream' ? 'sequences' : 'streams'} only`
      );
    }
  }
  if (crf !== undefined) {
    if (!isObject(crf)) throw badRequest('overrides.crf must be an object');
    for (const [outputId, value] of Object.entries(crf)) {
      if (!isCrf(value)) {
        throw badRequest(`overrides.crf.${outputId} must be an integer from 0 to 51`);
      }
    }
  }
  const isTime = Number.isFinite(posterTime) && (posterTime as number) >= 0;
  if (posterTime !== undefined && !isTime) {
    throw badRequest('overrides.posterTime must be a number of at least 0');
  }
  if (audio !== undefined && typeof audio !== 'boolean') {
    throw badRequest('overrides.audio must be a boolean');
  }
  if (mode !== undefined && mode !== 'background' && mode !== 'player') {
    throw badRequest('overrides.mode must be background or player');
  }
  if (maxFps !== undefined && !isInt(maxFps, 1, 60)) {
    throw badRequest('overrides.maxFps must be an integer from 1 to 60');
  }
  if (ladder !== undefined) checkLadder(ladder, settings);
  if (fps !== undefined && !isInt(fps, 1, 60)) {
    throw badRequest('overrides.fps must be an integer from 1 to 60');
  }
  if (codecs !== undefined) {
    for (const [id, choice] of Object.entries(checkPresetMap(codecs, 'codecs', settings))) {
      if (!isObject(choice)) throw badRequest(`overrides.codecs.${id} must be an object`);
      for (const codec of ['h264', 'h265']) {
        if (choice[codec] !== undefined && typeof choice[codec] !== 'boolean') {
          throw badRequest(`overrides.codecs.${id}.${codec} must be a boolean`);
        }
      }
    }
  }
  if (gop !== undefined) {
    for (const [id, value] of Object.entries(checkPresetMap(gop, 'gop', settings))) {
      if (!isInt(value, 1))
        throw badRequest(`overrides.gop.${id} must be an integer of at least 1`);
    }
  }
  if (chunkBytes !== undefined && !isInt(chunkBytes, 262144, 16777216)) {
    throw badRequest('overrides.chunkBytes must be an integer from 262144 to 16777216');
  }
  if (fallback !== undefined) {
    if (!isObject(fallback)) throw badRequest('overrides.fallback must be an object');
    if (fallback.enabled !== undefined && typeof fallback.enabled !== 'boolean') {
      throw badRequest('overrides.fallback.enabled must be a boolean');
    }
    const { maxWidth } = fallback;
    if (maxWidth !== undefined && (!isInt(maxWidth, 320, 3840) || (maxWidth as number) % 2 !== 0)) {
      throw badRequest('overrides.fallback.maxWidth must be an even integer from 320 to 3840');
    }
  }
  checkHasOutput(overrides as Asset['overrides'], { settings, kind, presetIds });
  return overrides;
};

/** A page number or size, which a query string carries as text. */
const checkCount = (value: unknown, name: string): number => {
  const count = typeof value === 'string' ? Number(value) : value;
  if (!isPositiveInteger(count)) throw badRequest(`${name} must be a positive integer`);
  return count;
};

/** A switch of a query string; absent means off. */
const checkFlag = (value: unknown, name: string): boolean => {
  if (value === undefined || value === 'false') return false;
  if (value !== 'true') throw badRequest(`${name} must be true or false`);
  return true;
};

/** The JSON of `svk probe --json` (spec 6); undefined when it does not describe a video. */
const parseProbe = (stdout: string): { probe: Probe; bytes: number } | undefined => {
  let report: Record<string, unknown>;
  try {
    report = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!isObject(report)) return undefined;
  const { width, height, fps, duration, frames, hasAudio, bytes } = report;
  const isPositive = (value: unknown) => Number.isFinite(value) && (value as number) > 0;
  const isCount = (value: unknown) => Number.isFinite(value) && (value as number) >= 0;
  if (![width, height, fps].every(isPositive) || ![duration, frames].every(isCount)) {
    return undefined;
  }
  if (typeof hasAudio !== 'boolean') return undefined;
  return {
    probe: { width, height, fps, duration, frames, hasAudio } as Probe,
    bytes: isPositiveInteger(bytes) ? bytes : 0,
  };
};

const liveVariants = (asset: AssetRow) =>
  (asset.variants ?? []).filter((variant) => !variant.retiredAt);

const diffOf = (asset: AssetRow, settings: Settings) => {
  const { missing, stale, obsolete } = diffVariants(asset, settings);
  return {
    diff: { missing: missing.map((output) => output.id), stale, obsolete },
    // Without a master there is nothing to encode, and an asset that has no live variant yet is
    // ready to encode, not outdated (D22).
    outdated:
      Boolean(asset.sourceFileId) &&
      liveVariants(asset).length > 0 &&
      (missing.length > 0 || stale.length > 0),
  };
};

const checkMode = (mode: unknown): (typeof ENCODE_MODES)[number] => {
  const known = ENCODE_MODES.find((item) => item === mode);
  if (!known) throw badRequest(`mode must be one of ${ENCODE_MODES.join(', ')}`);
  return known;
};

/** The desired outputs that are missing or stale. */
const pendingOutputs = (asset: AssetRow, settings: Settings): Output[] => {
  const { missing, stale } = diffVariants(asset, settings);
  const pending = new Set([...missing, ...stale].map(({ id }) => id));
  return desiredOutputs(asset, settings).filter((output) => pending.has(output.id));
};

/** Runs the actions given to it one at a time, in the order of the calls. */
const createLock = () => {
  /** Settles when the last holder is done. */
  let last: Promise<unknown> = Promise.resolve();
  return <T>(action: () => Promise<T>): Promise<T> => {
    const result = last.then(action);
    // A failure belongs to its caller and does not stop the next one.
    last = result.catch(() => {});
    return result;
  };
};

interface Dependencies {
  strapi: Core.Strapi;
  execFile?: ExecFile;
}

/** Assets and the records of their master (spec 9, 10.3 and 12; D22). */
const assets = ({ strapi, execFile }: Dependencies) => {
  /** Assets whose files the plugin is deleting itself. */
  const deleting = new Set<number>();
  /** Assets whose obsolete variants are being removed. */
  const pruning = new Set<number>();
  /** The master finalisation under way of an asset; it never rejects. */
  const finalising = new Map<number, Promise<void>>();
  /** One at a time, so that parallel calls do not each create a missing shared folder. */
  const withFolderLock = createLock();
  /** One at a time, so that parallel requests do not queue two jobs for one asset. */
  const withEncodeLock = createLock();

  const rows = () => strapi.db.query(ASSET_UID);
  const jobs = () => strapi.db.query(JOB_UID);
  const sessions = () => strapi.db.query(UPLOAD_SESSION_UID);
  const files = () => strapi.db.query(FILE_UID);
  const settings = (): Promise<Settings> => strapi.plugin(PLUGIN_ID).service('settings').get();
  const runner = () => strapi.plugin(PLUGIN_ID).service('runner');
  const upload = (name: 'upload' | 'folder') => strapi.plugin('upload').service(name);
  const serverUrl = () => (strapi.config.get('server.url') as string | undefined) ?? '';
  const logError = (message: string) => strapi.log.error(`[${PLUGIN_ID}] ${message}`);

  const findAsset = async (id: number): Promise<AssetRow> => {
    // Only an integer may reach the `where` clause.
    const asset = isPositiveInteger(id) ? await rows().findOne({ where: { id } }) : null;
    if (!asset) throw notFound(`asset ${id} not found`);
    return asset;
  };

  const slugExists = async (slug: string) => Boolean(await rows().findOne({ where: { slug } }));

  /** The URL of each of these files that still has its row. */
  const fileUrls = async (ids: unknown[]): Promise<(id: unknown) => string | null> => {
    const wanted = ids.filter(isPositiveInteger);
    const found: FileRow[] = wanted.length
      ? await files().findMany({ where: { id: { $in: wanted } } })
      : [];
    const urls = new Map<unknown, string>(found.map((file) => [file.id, file.url]));
    return (id) => urls.get(id) ?? null;
  };

  /** `Video Kit/<Sequences|Streams>/<slug>`; the two parents are shared (spec 9.3). */
  const createFolder = async (kind: Kind, slug: string, user?: { id: number }) => {
    const create = (name: string, parent: number | null) =>
      upload('folder').create({ name, parent }, { user });
    const ensure = async (name: string, parent: number | null) =>
      (await strapi.db.query(FOLDER_UID).findOne({ where: { name, parent } })) ??
      (await create(name, parent));

    const root = await ensure(ROOT_FOLDER, null);
    const parent = await ensure(kind === 'stream' ? STREAMS_FOLDER : SEQUENCES_FOLDER, root.id);
    return (await create(slug, parent.id)).id as number;
  };

  const probeFile = async (file: string) => {
    const config = getConfig(strapi);
    const { code, stdout, stderr } = await runProcessor(
      config.processorCommand,
      ['probe', file, '--json'],
      { env: processorEnv(config), timeoutMs: PROBE_TIMEOUT_MS, execFile }
    );
    const report = code === 0 ? parseProbe(stdout) : undefined;
    if (report) return report;
    // The tail: ffprobe names its error last.
    const reason =
      stderr.trim().slice(-MAX_ERROR_LENGTH) || 'svk probe did not report a video stream';
    return { error: `Not a playable video: ${reason}` };
  };

  /** An existing Media Library video as the master of a new asset. */
  const libraryMaster = async (id: unknown): Promise<Master> => {
    const file: FileRow | null = isPositiveInteger(id)
      ? await files().findOne({ where: { id } })
      : null;
    if (!file) throw badRequest('sourceFileId does not name a file');
    if (!file.mime?.startsWith('video/')) throw badRequest('the source file must be a video');

    const path = file.url.startsWith('/uploads/')
      ? join(strapi.dirs.static.public, file.url)
      : absoluteUrl(file.url, serverUrl());
    const report = await probeFile(path);
    if ('error' in report) throw badRequest(report.error);
    return { file, probe: report.probe };
  };

  /**
   * Records the master on the asset (D22): no job is queued. An asset without a live variant is a
   * draft, ready to encode; one that has some keeps its status. The frame rate stays that of the
   * live variants when it is locked, and follows the master and the settings otherwise.
   */
  const recordMaster = async (assetId: number, { file, probe }: Master): Promise<AssetRow> => {
    const current = await settings();
    const existing = await findAsset(assetId);
    const fps = isFpsLocked(existing)
      ? existing.common?.fps
      : sequenceFpsOf({ ...existing, probe }, current);
    const asset = await rows().update({
      where: { id: assetId },
      data: {
        sourceFileId: file.id,
        probe,
        common: { ...existing.common, fps },
        ...(liveVariants(existing).length === 0 && { status: 'draft', error: null }),
      },
    });
    if (!asset) throw notFound(`asset ${assetId} not found`);
    return asset as AssetRow;
  };

  /** Fails the session; the asset too, unless a replacement leaves it as it was. */
  const failMaster = async (session: SessionRow, error: string) => {
    const data = { status: 'failed', error };
    await sessions().update({ where: { id: session.id }, data });
    const asset = await rows().findOne({ where: { id: session.assetId } });
    if (asset && !asset.sourceFileId) {
      await rows().update({ where: { id: session.assetId }, data });
    }
  };

  /** Probes the assembled file and stores it as the master of the asset; no job is queued. */
  const storeMaster = async (session: SessionRow) => {
    const { workDir } = getConfig(strapi);
    if (!workDir) throw conflict('workDir is not configured (set SVK_WORK_DIR)');
    const store = createStore(join(workDir, 'uploads'));
    const key = String(session.id);
    const dataPath = store.dataPath(key);

    const report = await probeFile(dataPath);
    if ('error' in report) {
      logError(`upload ${session.id} failed: ${report.error}`);
      await failMaster(session, report.error);
      await store.remove(key);
      return;
    }

    const asset = await findAsset(session.assetId);
    const replaced = asset.sourceFileId ? await masterFile(asset) : null;
    // A video picked from the Media Library lives elsewhere and may be used there: keep it.
    const ownsReplaced =
      replaced !== null &&
      (await files().count({ where: { id: replaced.id, folder: asset.folderId } })) > 0;
    // A locked rate is fixed for the life of the asset: a slower master cannot be re-timed up.
    if (isFpsLocked(asset)) {
      const locked = asset.common?.fps;
      if (locked !== undefined && report.probe.fps < locked) {
        const error =
          `The new master has a lower frame rate (${report.probe.fps} < ${locked}); ` +
          'create a new asset instead';
        logError(`upload ${session.id} failed: ${error}`);
        await sessions().update({ where: { id: session.id }, data: { status: 'failed', error } });
        await store.remove(key);
        return;
      }
    }
    const bytes = Number(session.bytes);
    const [file] = await upload('upload').upload({
      data: { fileInfo: { name: session.filename, folder: asset.folderId } },
      files: {
        filepath: dataPath,
        originalFilename: session.filename,
        mimetype: session.mime,
        size: bytes,
      },
    });
    if (!file) throw new Error('the upload plugin returned no file');

    // The asset may have been deleted while the provider was storing the file.
    const kept = await rows().findOne({ where: { id: asset.id } });
    if (!kept || deleting.has(asset.id)) {
      await upload('upload').remove(file);
      await sessions().update({ where: { id: session.id }, data: { status: 'aborted' } });
      await store.remove(key);
      return;
    }

    const recorded = await recordMaster(asset.id, { file, probe: report.probe });
    // A new master makes every live variant stale (D22): nothing is encoded until a start.
    if (liveVariants(recorded).length) {
      await rows().update({
        where: { id: asset.id },
        data: {
          variants: (recorded.variants ?? []).map((variant) =>
            variant.retiredAt ? variant : { ...variant, staleReason: 'master' }
          ),
        },
      });
    }
    // After the new master is in place: a failure here leaves the old file, never no master.
    if (replaced && ownsReplaced) {
      await upload('upload')
        .remove(replaced)
        .catch((error: Error) => logError(`the old master could not be removed: ${error.message}`));
    }
    // Every job downloads the master from the Media Library: the assembled copy is not needed.
    await store.remove(key);
    await sessions().update({ where: { id: session.id }, data: { status: 'done' } });
  };

  /** The session, now `storing`; null when it is not an assembled master. */
  const claimAssembled = async (id: number): Promise<SessionRow | null> => {
    const where = { id, purpose: 'master', status: 'assembled' };
    const session = await sessions().findOne({ where });
    if (!session) return null;
    // One statement, so that a session is stored once and an earlier abort wins.
    const { count } = await sessions().updateMany({
      where,
      data: { status: 'storing', touchedAt: new Date() },
    });
    return count === 1 ? session : null;
  };

  /** Waits for the master that is being finalised, but not for longer than `MASTER_WAIT_MS`. */
  const waitForMaster = async (assetId: number) => {
    let timeout: NodeJS.Timeout | undefined;
    await Promise.race([
      finalising.get(assetId),
      new Promise<void>((done) => {
        timeout = setTimeout(done, MASTER_WAIT_MS);
      }),
    ]);
    clearTimeout(timeout);
  };

  /** The file of the master; null for an asset that cannot be encoded again. */
  const masterFile = async ({ sourceFileId }: AssetRow): Promise<FileRow | null> =>
    sourceFileId ? files().findOne({ where: { id: sourceFileId } }) : null;

  /** Whether the asset has a job that is queued or running. */
  const isBusy = async (assetId: number) =>
    (await jobs().count({ where: { assetId, status: { $in: ACTIVE_JOB_STATUSES } } })) > 0;

  /** Queues a job that downloads the master again. */
  const queueEncode = (asset: AssetRow, file: FileRow, outputs: Output[], priority: number) => {
    // The processor downloads over http, so a relative URL needs the address of this server.
    const base = serverUrl() || (strapi.config.get('server.absoluteUrl') as string | undefined);
    return runner().enqueue({
      assetId: asset.id,
      outputs,
      priority,
      sourceUrl: absoluteUrl(file.url, base ?? ''),
      // `files.size` is in kB rounded to 0.01: not exact enough for a worker's size check.
      sourceName: file.name,
    });
  };

  /** Deletes the live variants of these outputs with their revision folders (spec 11). */
  const prune = async (asset: AssetRow, obsolete: string[]): Promise<string[]> => {
    if (!obsolete.length) return [];
    const isObsolete = (variant: VariantRow) =>
      !variant.retiredAt && obsolete.includes(variant.outputId);
    // The asset folder holds the master: it is never deleted here.
    const folderIds = (asset.variants ?? [])
      .filter(isObsolete)
      .map((variant) => variant.folderId)
      .filter((id): id is number => isPositiveInteger(id) && id !== asset.folderId);
    // A poster or a fallback is a file of the asset folder: it goes by itself.
    const plain = PLAIN_OUTPUTS.filter((outputId) => obsolete.includes(outputId));
    const plainFileIds = new Set<unknown>(
      (asset.variants ?? [])
        .filter((variant) => isObsolete(variant) && PLAIN_OUTPUTS.includes(variant.outputId))
        .flatMap((variant) => [variant.entryFileId, ...(variant.fileIds ?? [])])
    );
    if (plain.includes('poster')) plainFileIds.add(asset.posterFileId);
    if (plain.includes('fallback')) plainFileIds.add(asset.fallbackFileId);
    // The files of a live variant go away here, which must not mark the asset broken.
    pruning.add(asset.id);
    try {
      if (folderIds.length) await upload('folder').deleteByIds(folderIds);
      for (const id of [...plainFileIds].filter(isPositiveInteger)) {
        const file: FileRow | null = await files().findOne({ where: { id } });
        if (file) await upload('upload').remove(file);
      }
      // Read again: the deletes take long.
      const current = await findAsset(asset.id);
      await rows().update({
        where: { id: asset.id },
        data: {
          variants: (current.variants ?? []).filter((variant) => !isObsolete(variant)),
          ...(plain.includes('poster') && { posterFileId: null }),
          ...(plain.includes('fallback') && { fallbackFileId: null }),
        },
      });
    } finally {
      pruning.delete(asset.id);
    }
    await requestPurge(strapi, purgeReason(asset.kind, 'prune'), asset.slug);
    return obsolete;
  };

  return {
    /** Whether the plugin is deleting files of this asset. */
    isDeleting: (assetId: number): boolean => deleting.has(assetId) || pruning.has(assetId),

    /** Queues a re-encode of one asset, or removes its obsolete variants (spec 11). */
    async encode(id: number, input: { mode?: unknown }) {
      const mode = checkMode(input.mode);
      return withEncodeLock(async () => {
        let asset = await findAsset(id);
        const file = await masterFile(asset);
        if (!file) throw conflict(`asset ${asset.id} has no master file (noMaster)`);
        if (deleting.has(asset.id)) throw conflict(`asset ${asset.id} is being deleted`);
        if (await isBusy(asset.id)) {
          throw conflict(`asset ${asset.id} already has a queued or active job`);
        }
        const current = await settings();
        if (mode === 'prune') {
          return { removed: await prune(asset, diffVariants(asset, current).obsolete) };
        }
        // Until a variant is live the rate follows the master, the overrides and the defaults.
        const fps = isFpsLocked(asset) ? undefined : sequenceFpsOf(asset, current);
        if (fps !== undefined && fps !== asset.common?.fps) {
          asset = (await rows().update({
            where: { id: asset.id },
            data: { common: { ...asset.common, fps } },
          })) as AssetRow;
        }
        const outputs =
          mode === 'all' ? desiredOutputs(asset, current) : pendingOutputs(asset, current);
        if (!outputs.length) throw badRequest('there is nothing to update');
        const job = await queueEncode(asset, file, outputs, EDITOR_PRIORITY);
        // A first job (or one after a failure) is what the asset waits for; a ready one stays so.
        await rows().updateMany({
          where: { id: asset.id, status: { $in: ['draft', 'failed'] } },
          data: { status: 'queued' },
        });
        return { jobId: job.id as number };
      });
    },

    /**
     * Queues an update of every outdated asset and, with `prune`, removes the obsolete variants.
     * An asset that has work but an unfinished job or no file for its master is skipped; one
     * without a live variant is left to its own start.
     */
    async bulkEncode(input: { prune?: unknown }) {
      const withPrune = input.prune === undefined ? false : input.prune;
      if (typeof withPrune !== 'boolean') throw badRequest('prune must be a boolean');
      return withEncodeLock(async () => {
        const current = await settings();
        const all: AssetRow[] = await rows().findMany({ orderBy: { id: 'asc' } });
        const queued: number[] = [];
        const skipped: number[] = [];
        for (const asset of all) {
          // Never had a master: there is nothing to encode from. Nothing live yet: it waits for
          // its own start (D22).
          if (!asset.sourceFileId || liveVariants(asset).length === 0) continue;
          const outputs = pendingOutputs(asset, current);
          const obsolete = withPrune ? diffVariants(asset, current).obsolete : [];
          if (!outputs.length && !obsolete.length) continue;

          const file = await masterFile(asset);
          if (!file || deleting.has(asset.id) || (await isBusy(asset.id))) {
            skipped.push(asset.id);
            continue;
          }
          // Before the job is queued: the runner may start it at once.
          await prune(asset, obsolete);
          if (!outputs.length) continue;
          await queueEncode(asset, file, outputs, BULK_PRIORITY);
          queued.push(asset.id);
        }
        return { queued, skipped };
      });
    },

    /** A free slug for a title, as `create` would derive it; nothing is reserved. */
    async generateSlug(input: { title?: unknown }) {
      const { title } = input;
      if (typeof title !== 'string' || !title) {
        throw badRequest('title must be a non-empty string');
      }
      return { slug: await uniqueSlug(slugify(title), slugExists) };
    },

    /** Whether a slug is free and, when it is taken, the first free numbered one. */
    async checkSlug(input: { slug?: unknown }) {
      const { slug } = input;
      if (!isValidSlug(slug)) throw badRequest(SLUG_RULE);
      if (!(await slugExists(slug))) return { isAvailable: true, suggestion: null };
      // The number takes the place of the last characters of a slug that has no room for it.
      const numbered = (n: number) => `${slug.slice(0, MAX_SLUG_LENGTH - `-${n}`.length)}-${n}`;
      let n = 2;
      while (await slugExists(numbered(n))) n += 1;
      return { isAvailable: false, suggestion: numbered(n) };
    },

    async create(input: CreateInput, user?: { id: number }) {
      const kind = checkKind(input.kind);
      const title = checkTitle(input.title);
      const current = await settings();
      const presetIds =
        input.presetIds === undefined ? undefined : checkPresetIds(input.presetIds, current, kind);
      const overrides = checkOverrides(input.overrides, { settings: current, kind, presetIds });
      if (input.slug !== undefined) {
        if (!isValidSlug(input.slug)) throw badRequest(SLUG_RULE);
        if (await slugExists(input.slug)) throw conflict(`the slug ${input.slug} is already used`);
      }
      // Before anything is created, so that a bad source leaves nothing behind.
      const master =
        input.sourceFileId === undefined ? null : await libraryMaster(input.sourceFileId);

      // Slug choice, folder and row under one lock: parallel creates never take the same slug.
      const asset: AssetRow = await withFolderLock(async () => {
        if (input.slug !== undefined && (await slugExists(input.slug as string))) {
          throw conflict(`the slug ${input.slug} is already used`);
        }
        const slug = (input.slug as string) ?? (await uniqueSlug(slugify(title), slugExists));
        const folderId = await createFolder(kind, slug, user);
        return rows().create({
          data: {
            kind,
            title,
            slug,
            status: 'draft',
            folderId,
            presetIds: presetIds ?? null,
            overrides: overrides ?? {},
            variants: [],
            common: {},
          },
        });
      });
      if (!master) return asset;

      return recordMaster(asset.id, master);
    },

    /** Runs in the background after the last part; it never throws. */
    async finaliseMaster(sessionId: number): Promise<void> {
      const report = (error: unknown): void => {
        logError(`upload ${sessionId} failed: ${(error as Error).message}`);
      };
      try {
        const session = await claimAssembled(sessionId);
        if (!session) return;
        const work = storeMaster(session)
          .catch(async (error: Error) => {
            report(error);
            await failMaster(session, error.message);
          })
          .catch(report);
        // Registered before anything else is awaited, so that `remove` can wait for it.
        finalising.set(session.assetId, work);
        await work;
        if (finalising.get(session.assetId) === work) finalising.delete(session.assetId);
      } catch (error) {
        report(error);
      }
    },

    async list({ kind, status, outdated, page = 1, pageSize = 24 }: ListInput) {
      const where: Record<string, unknown> = {};
      if (kind !== undefined) where.kind = checkKind(kind);
      if (status !== undefined) {
        const statuses: unknown[] = assetType.schema.attributes.status.enum;
        if (!statuses.includes(status)) {
          throw badRequest(`status must be one of ${statuses.join(', ')}`);
        }
        where.status = status;
      }
      const onlyOutdated = checkFlag(outdated, 'outdated');
      const pagination = {
        page: checkCount(page, 'page'),
        pageSize: checkCount(pageSize, 'pageSize'),
      };
      const offset = (pagination.page - 1) * pagination.pageSize;
      const current = await settings();

      /** `outdated` is not stored, so every row is read and the page is cut afterwards. */
      const outdatedPage = async () => {
        const all: AssetRow[] = await rows().findMany({ where, orderBy: NEWEST_FIRST });
        const matching = all.filter((asset) => diffOf(asset, current).outdated);
        return [matching.slice(offset, offset + pagination.pageSize), matching.length] as const;
      };
      const storedPage = () =>
        Promise.all([
          rows().findMany({
            where,
            orderBy: NEWEST_FIRST,
            limit: pagination.pageSize,
            offset,
          }) as Promise<AssetRow[]>,
          rows().count({ where }) as Promise<number>,
        ]);
      const [found, total] = await (onlyOutdated ? outdatedPage() : storedPage());
      const urlOf = await fileUrls(
        found.flatMap((asset) => [asset.posterFileId, livePosterSmallFileId(asset.variants)])
      );
      const active: JobRow[] = found.length
        ? await jobs().findMany({
            where: {
              assetId: { $in: found.map((asset) => asset.id) },
              status: { $in: ACTIVE_JOB_STATUSES },
            },
            orderBy: NEWEST_FIRST,
          })
        : [];

      const results = found.map((asset) => {
        const live = liveVariants(asset);
        const duration = asset.probe?.duration;
        // A stream is never locked: its stored rate may already differ from what is live.
        const hls =
          asset.kind === 'stream' ? live.filter((v) => v.outputId === 'hls').at(-1) : undefined;
        const hlsFps = hls?.meta?.fps;
        const fps = typeof hlsFps === 'number' ? hlsFps : asset.common?.fps;
        const rungs = hls?.meta?.rungs;
        const encoded = hls?.output?.type === 'hls' ? hls.output.audio : undefined;
        const job = active.find((item) => item.assetId === asset.id);
        const { diff, outdated } = diffOf(asset, current);
        return {
          id: asset.id,
          kind: asset.kind,
          title: asset.title,
          slug: asset.slug,
          status: asset.status,
          error: asset.error ?? null,
          posterUrl: urlOf(asset.posterFileId),
          posterUrlSmall: posterUrlSmallOf(
            urlOf(asset.posterFileId),
            urlOf(livePosterSmallFileId(asset.variants))
          ),
          hasMaster: Boolean(asset.sourceFileId),
          width: asset.probe?.width ?? null,
          height: asset.probe?.height ?? null,
          fps: fps ?? null,
          duration: duration ?? null,
          frames: duration && fps ? Math.round(duration * fps) : null,
          bytes: live.reduce((sum, variant) => sum + (variant.bytes ?? 0), 0),
          variantIds: live.map((variant) => variant.outputId),
          outdated,
          staleCount: diff.stale.length,
          missingCount: diff.missing.length,
          obsoleteCount: diff.obsolete.length,
          job: job ? { id: job.id, status: job.status, progress: job.progress ?? null } : null,
          stream:
            asset.kind === 'stream'
              ? {
                  rungs: Array.isArray(rungs) ? rungs : [],
                  // As encoded; before that, as it would be.
                  audio: encoded ?? asset.overrides?.audio ?? false,
                }
              : null,
        };
      });

      return { results, pagination: { ...pagination, total } };
    },

    /** `origin` (the admin request's) stands in for an empty server.url in the copy values. */
    async get(id: number, origin = '') {
      const asset = await findAsset(id);
      const variants = asset.variants ?? [];
      const [current, latest, urlOf, master] = await Promise.all([
        settings(),
        jobs().findMany({
          where: { assetId: asset.id },
          orderBy: NEWEST_FIRST,
          limit: LATEST_JOBS,
        }) as Promise<JobRow[]>,
        fileUrls([
          asset.posterFileId,
          livePosterSmallFileId(variants),
          asset.fallbackFileId,
          asset.sourceFileId,
          ...variants.flatMap((variant) => [variant.entryFileId, variant.smallEntryFileId]),
        ]),
        masterFile(asset) as Promise<FileRow | null>,
      ]);
      const withUrls = variants.map((variant) => ({
        ...variant,
        entryUrl: urlOf(variant.entryFileId),
        // Only an `hls` variant has a small master.
        ...(variant.smallEntryFileId != null && {
          smallEntryUrl: urlOf(variant.smallEntryFileId),
        }),
      }));
      const sourceUrl = urlOf(asset.sourceFileId);

      const route = asset.kind === 'stream' ? 'streams' : 'sequences';
      const base = serverUrl() || origin;
      const apiUrl = absoluteUrl(`/api/${PLUGIN_ID}/${route}/${asset.slug}`, base);
      const values: Record<string, string> = { slug: asset.slug, apiUrl, title: asset.title };
      const copy = {
        slug: asset.slug,
        apiUrl,
        entries: withUrls
          .filter((variant) => !variant.retiredAt && !PLAIN_OUTPUTS.includes(variant.outputId))
          .flatMap(({ outputId, entryUrl }) =>
            entryUrl ? [{ id: outputId, url: absoluteUrl(entryUrl, base) }] : []
          ),
        // One pass: a value that holds a placeholder stays as it is.
        snippet: current.snippets[asset.kind].replace(
          /\{\{(slug|apiUrl|title)\}\}/g,
          (_match, name: string) => values[name]
        ),
      };

      // What a start would write: the stored rate once it is locked.
      const locked = isFpsLocked(asset);
      const fps = locked ? (asset.common?.fps ?? null) : (sequenceFpsOf(asset, current) ?? null);

      return {
        ...asset,
        variants: withUrls,
        ...diffOf(asset, current),
        fpsLocked: locked,
        fps,
        // A stream has no frame count: HLS plays by time.
        frames:
          asset.kind !== 'stream' && asset.probe && fps
            ? Math.round(asset.probe.duration * fps)
            : null,
        // What the form of the overrides shows as placeholders.
        defaults: {
          fps: current.sequenceFps,
          chunkBytes: current.chunkBytes,
          fallback: current.fallback,
          presets: current.sequencePresets,
          stream: {
            ladder: current.streamLadder,
            smallHeight: current.streamSmallHeight,
            maxFps: current.streamMaxFps,
          },
        },
        // Without the row of its file the asset cannot be encoded again.
        noMaster: sourceUrl === null,
        posterUrl: urlOf(asset.posterFileId),
        posterUrlSmall: posterUrlSmallOf(
          urlOf(asset.posterFileId),
          urlOf(livePosterSmallFileId(variants))
        ),
        fallbackUrl: urlOf(asset.fallbackFileId),
        sourceUrl,
        // For display only: files.size is in kB rounded to 0.01, not an exact byte count.
        sourceSize: master?.size ? Math.round(master.size * 1000) : null,
        // A lease is the credential of a worker and never leaves the server.
        jobs: latest.map(({ lease: _lease, ...job }) =>
          job.mode === 'local-cli' && ACTIVE_JOB_STATUSES.includes(job.status)
            ? {
                ...job,
                runCommand: `svk run --server ${base.replace(/\/+$/, '')} --job ${job.id} --json`,
              }
            : job
        ),
        copy,
      };
    },

    async update(id: number, input: UpdateInput) {
      const asset = await findAsset(id);
      for (const key of ['slug', 'kind'] as const) {
        if (input[key] !== undefined && input[key] !== asset[key]) {
          throw badRequest(`${key} cannot be changed`);
        }
      }
      const current = await settings();
      const presetIds =
        input.presetIds === undefined
          ? undefined
          : checkPresetIds(input.presetIds, current, asset.kind);
      // Either one decides the outputs, and the other stays as it is stored.
      const merged = { presetIds: presetIds === undefined ? asset.presetIds : presetIds };
      const options = { settings: current, kind: asset.kind, ...merged };
      const overrides =
        input.overrides === undefined ? asset.overrides : checkOverrides(input.overrides, options);
      if (input.overrides === undefined && presetIds !== undefined) {
        checkHasOutput(overrides, options);
      }
      const data: Record<string, unknown> = {
        ...(input.title !== undefined && { title: checkTitle(input.title) }),
        ...(presetIds !== undefined && { presetIds }),
        ...(input.overrides !== undefined && { overrides }),
      };
      // What sets the frame rate: `fps` of a sequence, `maxFps` of a stream.
      const rate = asset.kind === 'stream' ? 'maxFps' : 'fps';
      if (input.overrides !== undefined && overrides?.[rate] !== asset.overrides?.[rate]) {
        if (isFpsLocked(asset)) {
          throw conflict(
            `the frame rate is locked: asset ${asset.id} has published variants; ` +
              'create a new asset to change it'
          );
        }
        if (await isBusy(asset.id)) {
          throw conflict(
            `the frame rate cannot change while a job is queued or running (asset ${asset.id})`
          );
        }
        const fps = sequenceFpsOf({ ...asset, overrides }, current);
        if (fps !== undefined) data.common = { ...asset.common, fps };
      }
      const updated = (await rows().update({ where: { id: asset.id }, data })) as AssetRow;
      // The title is part of what the content API returns.
      if (data.title !== undefined && data.title !== asset.title) {
        await requestPurge(strapi, purgeReason(asset.kind, 'update'), asset.slug);
      }
      return updated;
    },

    /** Spec 9.4: the folder with its files, then the rows and the working files. */
    async remove(id: number): Promise<void> {
      const asset = await findAsset(id);
      const where = { assetId: asset.id };

      deleting.add(asset.id);
      try {
        // A master that the provider is still storing would arrive after its folder is gone.
        await waitForMaster(asset.id);
        // Read after the wait: the finalisation may just have queued a job.
        const own: JobRow[] = await jobs().findMany({ where });
        for (const job of own) {
          if (ACTIVE_JOB_STATUSES.includes(job.status)) await runner().cancel(job.id);
        }
        if (asset.folderId) await upload('folder').deleteByIds([asset.folderId]);

        const { workDir } = getConfig(strapi);
        if (workDir) {
          const store = createStore(join(workDir, 'uploads'));
          for (const session of await sessions().findMany({ where })) {
            await store.remove(String(session.id));
          }
          for (const job of own) {
            await promises.rm(join(workDir, 'jobs', String(job.id)), {
              recursive: true,
              force: true,
            });
          }
        }
        await sessions().deleteMany({ where });
        await jobs().deleteMany({ where });
        await rows().delete({ where: { id: asset.id } });
      } finally {
        deleting.delete(asset.id);
      }
      await requestPurge(strapi, purgeReason(asset.kind, 'delete'), asset.slug);
    },
  };
};

export default assets;
