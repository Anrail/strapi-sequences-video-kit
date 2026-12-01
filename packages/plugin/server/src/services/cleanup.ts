import { join } from 'node:path';
import type { Core } from '@strapi/strapi';

import { getConfig } from '../config';
import { ASSET_UID, JOB_UID, PLUGIN_ID, UPLOAD_SESSION_UID } from '../constants';
import { ACTIVE } from '../core/lease';
import type { Variant } from '../core/spec';
import { createStore } from '../core/upload-store';
import { checkWorkDir as defaultCheckWorkDir } from '../core/workdir';

const HOUR_MS = 3600000;
const FOLDER_UID = 'plugin::upload.folder';
/** The folder of one output revision, `<outputId>.r<n>` (spec 9.3). */
const REVISION_FOLDER = /^[a-z0-9][a-z0-9-]*\.r\d+$/;
/** A revision folder younger than this is never taken for an orphan. */
const ORPHAN_AGE_MS = HOUR_MS;
/** A session in one of these states expires when it is idle; one that is `storing` does not. */
const EXPIRABLE_SESSIONS = ['open', 'assembled'];
/** The states in which a session or a job still needs its directory. */
const UNFINISHED_SESSIONS = [...EXPIRABLE_SESSIONS, 'storing'];
const UNFINISHED_JOBS = ['queued', ...ACTIVE];

interface VariantRow extends Variant {
  rev: number;
  folderId?: number | null;
}

interface AssetRow {
  id: number;
  folderId?: number | null;
  variants?: VariantRow[] | null;
}

interface SessionRow {
  id: number;
  assetId: number;
  purpose?: string;
  touchedAt: string | Date;
}

interface FolderRow {
  id: number;
  name: string;
  createdAt: string | Date;
}

type Store = ReturnType<typeof createStore>;

const isBefore = (date: string | Date, limit: number) => new Date(date).getTime() < limit;

interface Dependencies {
  strapi: Core.Strapi;
  checkWorkDir?: typeof defaultCheckWorkDir;
}

/** What is removed over time: idle uploads, leftovers, old revisions (spec 10.5). */
const cleanup = ({ strapi, checkWorkDir = defaultCheckWorkDir }: Dependencies) => {
  const assets = () => strapi.db.query(ASSET_UID);
  const jobs = () => strapi.db.query(JOB_UID);
  const sessions = () => strapi.db.query(UPLOAD_SESSION_UID);
  const folders = () => strapi.plugin('upload').service('folder');

  /** A failure is logged, so that the rest of the cleanup goes on. */
  const attempt = async (what: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      strapi.log.error(`[${PLUGIN_ID}] cleanup of ${what} failed: ${(error as Error).message}`);
    }
  };

  /** The working directory, when it passes its check. */
  const usableWorkDir = async (): Promise<string | undefined> => {
    const { workDir } = getConfig(strapi);
    const check = await checkWorkDir({ workDir, appRoot: strapi.dirs.app.root });
    if (check.ok) return workDir as string;
    strapi.log.debug(`[${PLUGIN_ID}] cleanup leaves the disk alone: ${check.reason}`);
    return undefined;
  };

  const expireUploads = async (limit: number, store: Store | undefined) => {
    const where = { status: { $in: EXPIRABLE_SESSIONS } };
    const unfinished: SessionRow[] = await sessions().findMany({ where });
    for (const { id, assetId, purpose } of unfinished.filter((row) =>
      isBefore(row.touchedAt, limit)
    )) {
      await attempt(`upload ${id}`, async () => {
        // The claim comes first: a session that is being stored keeps its file.
        const { count } = await sessions().updateMany({
          where: { id, ...where },
          data: { status: 'expired' },
        });
        if (count !== 1) return;
        // A file of a worker's job says nothing about the status of the asset.
        if (purpose === 'master') {
          await assets().update({
            where: { id: assetId, status: 'uploading' },
            data: { status: 'draft' },
          });
        }
        await store?.remove(String(id));
      });
    }
  };

  /** Removes the directories of a store that no row in one of these states names. */
  const removeOrphans = async (
    store: Store,
    query: ReturnType<typeof jobs>,
    statuses: string[]
  ) => {
    // Listed before the rows are read: a row is created before its directory.
    const names = await store.list();
    if (names.length === 0) return;
    const rows: { id: number }[] = await query.findMany({ where: { status: { $in: statuses } } });
    const needed = new Set(rows.map((row) => String(row.id)));
    for (const name of names.filter((item) => !needed.has(item))) {
      await attempt(`directory ${name}`, () => store.remove(name));
    }
  };

  /** Deletes the revisions of an asset that were retired before `limit`. */
  const removeRetired = async (asset: AssetRow, limit: number) => {
    const expired = (asset.variants ?? []).filter(
      (variant) => variant.retiredAt && isBefore(variant.retiredAt, limit)
    );
    const removed: VariantRow[] = [];
    for (const variant of expired) {
      await attempt(`${variant.outputId}.r${variant.rev} of asset ${asset.id}`, async () => {
        const { folderId } = variant;
        // The asset folder holds the master: it is never deleted here.
        if (folderId && folderId !== asset.folderId) {
          await folders().deleteByIds([folderId]);
        }
        removed.push(variant);
      });
    }
    if (removed.length === 0) return;

    // Read again: the deletes take long and a publish may have added a variant meanwhile.
    const current: AssetRow | null = await assets().findOne({ where: { id: asset.id } });
    if (!current) return;
    const isRemoved = (variant: VariantRow) =>
      Boolean(variant.retiredAt) &&
      removed.some((item) => item.outputId === variant.outputId && item.rev === variant.rev);
    await assets().update({
      where: { id: asset.id },
      data: { variants: (current.variants ?? []).filter((variant) => !isRemoved(variant)) },
    });
  };

  /** Deletes the revision folders that an interrupted publish left behind. */
  const removeOrphanFolders = async ({ id, folderId }: AssetRow, limit: number) => {
    // `parent: null` would name the root folders.
    if (!folderId) return;
    // Listed before the jobs and the variants are read: a later publish creates another folder.
    const children: FolderRow[] = await strapi.db
      .query(FOLDER_UID)
      .findMany({ where: { parent: folderId } });
    const old = children.filter(
      (folder) => REVISION_FOLDER.test(folder.name) && isBefore(folder.createdAt, limit)
    );
    if (old.length === 0) return;

    // A job that has yet to finish may be publishing into one of them.
    const unfinished = await jobs().findMany({
      where: { assetId: id, status: { $in: UNFINISHED_JOBS } },
    });
    if (unfinished.length > 0) return;

    // Read after the jobs: a job writes its variants before it finishes.
    const asset: AssetRow | null = await assets().findOne({ where: { id } });
    if (!asset) return;
    const referenced = new Set((asset.variants ?? []).map((variant) => variant.folderId));
    const orphans = old.map((folder) => folder.id).filter((item) => !referenced.has(item));
    if (orphans.length > 0) await folders().deleteByIds(orphans);
  };

  return {
    /** Never throws: what fails is logged and tried again by the next run. */
    async run({ now = new Date() }: { now?: Date } = {}): Promise<void> {
      let workDir: string | undefined;
      await attempt('the working directory', async () => {
        workDir = await usableWorkDir();
      });
      const uploadStore = workDir ? createStore(join(workDir, 'uploads')) : undefined;

      await attempt('idle uploads', async () => {
        const { uploadTtlHours } = getConfig(strapi);
        await expireUploads(now.getTime() - uploadTtlHours * HOUR_MS, uploadStore);
      });
      if (workDir && uploadStore) {
        await attempt('upload directories', () =>
          removeOrphans(uploadStore, sessions(), UNFINISHED_SESSIONS)
        );
        // The directory operations of the store serve the job directories too.
        const jobStore = createStore(join(workDir, 'jobs'));
        await attempt('job directories', () => removeOrphans(jobStore, jobs(), UNFINISHED_JOBS));
      }
      await attempt('retired revisions', async () => {
        const limit = now.getTime() - getConfig(strapi).retiredTtlHours * HOUR_MS;
        for (const asset of (await assets().findMany()) as AssetRow[]) {
          await attempt(`asset ${asset.id}`, () => removeRetired(asset, limit));
        }
      });
      await attempt('orphan revision folders', async () => {
        const limit = now.getTime() - ORPHAN_AGE_MS;
        for (const asset of (await assets().findMany()) as AssetRow[]) {
          await attempt(`folders of asset ${asset.id}`, () => removeOrphanFolders(asset, limit));
        }
      });
    },
  };
};

export default cleanup;
