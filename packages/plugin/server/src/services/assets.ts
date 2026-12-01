import { promises } from 'node:fs';
import { join } from 'node:path';
import type { Core } from '@strapi/strapi';
import type { JobSpec, Probe } from 'sequences-video-kit-processor/protocol';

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
import type { Settings } from '../core/settings';
import { diffVariants } from '../core/signature';
import { isValidSlug, slugify, uniqueSlug } from '../core/slug';
import { desiredOutputs, type Asset, type Variant } from '../core/spec';
import { createStore } from '../core/upload-store';
import { absoluteUrl } from '../core/urls';
import { badRequest, conflict, notFound } from '../errors';

const FILE_UID = 'plugin::upload.file';
const FOLDER_UID = 'plugin::upload.folder';

/** A sequence is re-timed to this when its master is faster; streams use `streamMaxFps`. */
const SEQUENCE_MAX_FPS = 30;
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
  entryFileId?: number | null;
  bytes?: number;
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
  sourceBytes: number;
  sourceName: string;
}

const isPositiveInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const checkKind = (kind: unknown): Kind => {
  if (kind !== 'sequence' && kind !== 'stream') throw badRequest('kind must be sequence or stream');
  return kind;
};

const checkTitle = (title: unknown): string => {
  if (typeof title !== 'string' || !title || title.length > MAX_TITLE_LENGTH) {
    throw badRequest(`title must be a string of 1 to ${MAX_TITLE_LENGTH} characters`);
  }
  return title;
};

const checkPresetIds = (presetIds: unknown, settings: Settings): string[] => {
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

/** What of the overrides reaches a job spec must pass its validator. */
const checkOverrides = (overrides: unknown): Asset['overrides'] | undefined => {
  if (overrides === undefined) return undefined;
  if (!isObject(overrides)) throw badRequest('overrides must be an object');
  const { crf, posterTime, audio, mode } = overrides;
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
  if (mode !== undefined && typeof mode !== 'string') {
    throw badRequest('overrides.mode must be a string');
  }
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
    // Without a master there is nothing to encode again.
    outdated: Boolean(asset.sourceFileId) && (missing.length > 0 || stale.length > 0),
  };
};

/** `rename`, or copy and delete when the two paths are on different devices. */
const moveFile = async (from: string, to: string) => {
  try {
    await promises.rename(from, to);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
    await promises.copyFile(from, to);
    await promises.unlink(from);
  }
};

interface Dependencies {
  strapi: Core.Strapi;
  execFile?: ExecFile;
}

/** Assets and what turns their master into the first job (spec 9, 10.3 and 12). */
const assets = ({ strapi, execFile }: Dependencies) => {
  /** Assets whose files the plugin is deleting itself. */
  const deleting = new Set<number>();
  /** The master finalisation under way of an asset; it never rejects. */
  const finalising = new Map<number, Promise<void>>();
  /** Settles when the last holder of the folder lock is done. */
  let folderLock: Promise<unknown> = Promise.resolve();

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

  /** One at a time, so that parallel calls do not each create a missing shared folder. */
  const withFolderLock = <T>(action: () => Promise<T>): Promise<T> => {
    const result = folderLock.then(action);
    // A failure belongs to its caller and does not stop the next one.
    folderLock = result.catch(() => {});
    return result;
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
    return {
      file,
      probe: report.probe,
      sourceBytes: report.bytes || Math.round(file.size * 1000),
      sourceName: file.name,
    };
  };

  /** Records the master on the asset and queues the first job (spec 10.3). */
  const queueMaster = async (
    assetId: number,
    kind: Kind,
    { file, probe, sourceBytes, sourceName }: Master
  ) => {
    const current = await settings();
    const maxFps = kind === 'stream' ? current.streamMaxFps : SEQUENCE_MAX_FPS;
    const asset = await rows().update({
      where: { id: assetId },
      data: {
        sourceFileId: file.id,
        probe,
        common: { fps: Math.min(probe.fps, maxFps) },
        status: 'queued',
        error: null,
      },
    });
    if (!asset) throw notFound(`asset ${assetId} not found`);
    return runner().enqueue({
      assetId,
      outputs: desiredOutputs(asset as AssetRow, current),
      priority: 0,
      sourceUrl: absoluteUrl(file.url, serverUrl()),
      sourceBytes,
      sourceName,
    });
  };

  const failMaster = async (session: SessionRow, error: string) => {
    const data = { status: 'failed', error };
    await sessions().update({ where: { id: session.id }, data });
    await rows().update({ where: { id: session.assetId }, data });
  };

  /** Probes the assembled file, stores it and hands it to the first job. */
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

    const job = await queueMaster(asset.id, asset.kind, {
      file,
      probe: report.probe,
      sourceBytes: bytes,
      sourceName: session.filename,
    });
    // Server mode encodes this copy instead of downloading the master again.
    const jobDir = join(workDir, 'jobs', String(job.id));
    await promises.mkdir(jobDir, { recursive: true });
    await moveFile(dataPath, join(jobDir, 'source'));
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

  return {
    isDeleting: (assetId: number): boolean => deleting.has(assetId),

    async create(input: CreateInput, user?: { id: number }) {
      const kind = checkKind(input.kind);
      const title = checkTitle(input.title);
      const presetIds =
        input.presetIds === undefined
          ? undefined
          : checkPresetIds(input.presetIds, await settings());
      const overrides = checkOverrides(input.overrides);
      if (input.slug !== undefined) {
        if (!isValidSlug(input.slug)) {
          throw badRequest(
            'slug must be lowercase letters, digits and dashes, start with a letter or digit ' +
              'and have at most 64 characters'
          );
        }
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

      await queueMaster(asset.id, kind, master);
      return findAsset(asset.id);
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
      const urlOf = await fileUrls(found.map((asset) => asset.posterFileId));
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
        const fps = asset.common?.fps;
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
          width: asset.probe?.width ?? null,
          height: asset.probe?.height ?? null,
          frames: duration && fps ? Math.round(duration * fps) : null,
          bytes: live.reduce((sum, variant) => sum + (variant.bytes ?? 0), 0),
          variantIds: live.map((variant) => variant.outputId),
          outdated,
          staleCount: diff.stale.length,
          missingCount: diff.missing.length,
          obsoleteCount: diff.obsolete.length,
          job: job ? { id: job.id, status: job.status, progress: job.progress ?? null } : null,
        };
      });

      return { results, pagination: { ...pagination, total } };
    },

    /** `origin` (the admin request's) stands in for an empty server.url in the copy values. */
    async get(id: number, origin = '') {
      const asset = await findAsset(id);
      const variants = asset.variants ?? [];
      const [current, latest, urlOf] = await Promise.all([
        settings(),
        jobs().findMany({
          where: { assetId: asset.id },
          orderBy: NEWEST_FIRST,
          limit: LATEST_JOBS,
        }) as Promise<JobRow[]>,
        fileUrls([
          asset.posterFileId,
          asset.fallbackFileId,
          asset.sourceFileId,
          ...variants.map((variant) => variant.entryFileId),
        ]),
      ]);
      const withUrls = variants.map((variant) => ({
        ...variant,
        entryUrl: urlOf(variant.entryFileId),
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

      return {
        ...asset,
        variants: withUrls,
        ...diffOf(asset, current),
        // Without the row of its file the asset cannot be encoded again.
        noMaster: sourceUrl === null,
        posterUrl: urlOf(asset.posterFileId),
        fallbackUrl: urlOf(asset.fallbackFileId),
        sourceUrl,
        // A lease is the credential of a worker and never leaves the server.
        jobs: latest.map(({ lease: _lease, ...job }) => job),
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
      const data = {
        ...(input.title !== undefined && { title: checkTitle(input.title) }),
        ...(input.presetIds !== undefined && {
          presetIds: checkPresetIds(input.presetIds, await settings()),
        }),
        ...(input.overrides !== undefined && { overrides: checkOverrides(input.overrides) }),
      };
      return (await rows().update({ where: { id: asset.id }, data })) as AssetRow;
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
    },
  };
};

export default assets;
