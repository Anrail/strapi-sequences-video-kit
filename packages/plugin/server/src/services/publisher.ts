import { createHash } from 'node:crypto';
import { createReadStream, promises } from 'node:fs';
import { join } from 'node:path';
import type { Core } from '@strapi/strapi';
import {
  isSafeId,
  isSafeName,
  type Bundle,
  type BundleFile,
  type BundleOutput,
  type FileRole,
  type JobSpec,
  type Output,
} from 'sequences-video-kit-processor/protocol';

import { getConfig } from '../config';
import { ASSET_UID, PLUGIN_ID } from '../constants';
import { mimeFor } from '../core/mime';
import { rewriteAfManifest, rewritePlaylist, storedName } from '../core/rewrite';
import { signatureOf, usesFrameRate } from '../core/signature';
import type { Asset, Variant } from '../core/spec';
import { conflict, notFound } from '../errors';

const FILE_UID = 'plugin::upload.file';

/** The role of the file a player (or the API) starts from. */
const ENTRY_ROLES: Record<Output['type'], FileRole> = {
  af: 'af-manifest',
  hls: 'hls-master',
  poster: 'poster',
  mp4: 'fallback',
};
/** Outputs whose files name each other: each revision gets its own folder (spec 9.2). */
const FOLDER_TYPES: Output['type'][] = ['af', 'hls'];
/** The asset field that points at the file of a single-file output. */
const FILE_FIELDS = { poster: 'posterFileId', mp4: 'fallbackFileId' } as const;
/** The names of the two masters of an `hls` output (spec 5): the entry and the small one. */
const HLS_MASTER = 'master.m3u8';
const HLS_MASTER_SMALL = 'master-small.m3u8';
/** The names of the two files of a `poster` output: the full one is the entry. */
const POSTER = 'poster.webp';
const POSTER_SMALL = 'poster-small.webp';
/** Upload order (spec 9.2): a file comes after every file it names. Other roles are leaves. */
const UPLOAD_RANKS: Partial<Record<FileRole, number>> = {
  'af-manifest': 1,
  'hls-playlist': 1,
  'hls-master': 2,
};

interface PublishedVariant extends Variant {
  rev: number;
  folderId: number;
  entryFileId: number;
  /** An `hls` output: `master-small.m3u8`. A `poster` output: `poster-small.webp`. */
  smallEntryFileId?: number;
  fileIds: number[];
  meta: NonNullable<BundleOutput['meta']>;
  bytes: number;
  processor: string;
  ffmpeg: string;
  encodedAt: string;
}

interface AssetRow extends Asset {
  id: number;
  folderId: number;
  posterFileId?: number | null;
  fallbackFileId?: number | null;
  variants?: PublishedVariant[] | null;
}

interface FileRow {
  id: number;
  url: string;
}

export interface PublishInput {
  asset: { id: number };
  /** `startedAt` is when the current attempt began, which a resumed publish keeps. */
  job: { id: number; spec: JobSpec; startedAt?: string | Date | null };
  /** Holds `<outputId>/<file>` for every output of the bundle. */
  bundleDir: string;
  bundle: Bundle;
}

export interface PublishResult {
  published: string[];
  failed: { id: string; error: string }[];
}

const rankOf = (file: BundleFile) => UPLOAD_RANKS[file.role] ?? 0;

const sha256Of = async (path: string) => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

/** Throws unless every file of an output is on disk as the bundle describes it. */
const verifyFiles = async (dir: string, files: BundleFile[]) => {
  for (const { name, bytes, sha256 } of files) {
    if (!isSafeName(name)) throw new Error(`${JSON.stringify(name)} is not a safe file name`);
    const path = join(dir, name);
    const stats = await promises.stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!stats?.isFile()) throw new Error(`${name} is missing from the bundle`);
    if (stats.size !== bytes) {
      throw new Error(`${name} has ${stats.size} bytes instead of ${bytes}`);
    }
    if ((await sha256Of(path)) !== sha256) {
      throw new Error(`the sha256 of ${name} does not match the bundle`);
    }
  }
};

/**
 * Whether the asset serves this output as recorded after `startedAt`: a publish that is resumed
 * after a restart has switched it already.
 */
const hasSwitched = (
  { variants, common }: AssetRow,
  output: Output,
  startedAt: PublishInput['job']['startedAt']
) => {
  if (!startedAt) return false;
  const since = new Date(startedAt).getTime();
  const signature = signatureOf(output, common);
  return (variants ?? []).some(
    (variant) =>
      variant.outputId === output.id &&
      !variant.retiredAt &&
      variant.signature === signature &&
      Date.parse(variant.encodedAt) > since
  );
};

/** Stores the outputs of a bundle in the Media Library and switches the asset to them. */
const publisher = ({ strapi }: { strapi: Core.Strapi }) => {
  const assets = () => strapi.db.query(ASSET_UID);
  const upload = (name: 'upload' | 'folder') => strapi.plugin('upload').service(name);
  const logError = (message: string) => strapi.log.error(`[${PLUGIN_ID}] ${message}`);

  const findAsset = async (id: number): Promise<AssetRow> => {
    const asset = await assets().findOne({ where: { id } });
    if (!asset) throw notFound(`asset ${id} not found`);
    return asset;
  };

  /**
   * Uploads the files of one output, adding each stored row to `uploaded` as it goes, so that the
   * caller can remove them when a later one fails.
   */
  const uploadFiles = async (
    files: BundleFile[],
    dirs: { source: string; copies: string },
    folder: number,
    uploaded: FileRow[]
  ) => {
    const names = new Map<string, string>();
    const ids = new Map<string, number>();
    let bytes = 0;
    for (const file of [...files].sort((a, b) => rankOf(a) - rankOf(b))) {
      const { name, role } = file;
      let filepath = join(dirs.source, name);
      let size = file.bytes;
      if (rankOf(file) > 0) {
        const rewrite = role === 'af-manifest' ? rewriteAfManifest : rewritePlaylist;
        const text = rewrite(await promises.readFile(filepath, 'utf8'), names);
        await promises.mkdir(dirs.copies, { recursive: true });
        filepath = join(dirs.copies, name);
        await promises.writeFile(filepath, text);
        size = Buffer.byteLength(text);
      }
      const [row]: FileRow[] = await upload('upload').upload({
        data: { fileInfo: { name, folder } },
        files: { filepath, originalFilename: name, mimetype: mimeFor(name), size },
      });
      if (!row) throw new Error('the upload plugin returned no file');
      uploaded.push(row);
      names.set(name, storedName(row.url));
      ids.set(name, row.id);
      bytes += size;
    }
    return { ids, bytes };
  };

  /**
   * Makes the variant the live one of its output, in a single write. Returns the files that this
   * replaced and that have to be removed: those of an earlier poster or fallback. An earlier
   * revision of any other output is only retired, since a frontend may still be loading it.
   */
  const switchVariant = async (
    assetId: number,
    output: Output,
    encoded: Omit<PublishedVariant, 'signature' | 'output'>
  ): Promise<number[]> => {
    // Read again: the uploads take long and the asset may have changed meanwhile.
    const asset = await findAsset(assetId);
    const variant = {
      ...encoded,
      signature: signatureOf(output, asset.common),
      output,
      fps: usesFrameRate(output) ? (asset.common?.fps ?? null) : null,
    };
    const field =
      output.type === 'poster' || output.type === 'mp4' ? FILE_FIELDS[output.type] : null;
    const earlier = asset.variants ?? [];
    const isSame = (item: PublishedVariant) => item.outputId === variant.outputId;

    const kept = field
      ? earlier.filter((item) => !isSame(item))
      : earlier.map((item) =>
          isSame(item) && !item.retiredAt ? { ...item, retiredAt: variant.encodedAt } : item
        );
    await assets().update({
      where: { id: asset.id },
      data: {
        variants: [...kept, variant],
        ...(field && { [field]: variant.entryFileId }),
      },
    });
    if (!field) return [];

    const replaced = [asset[field], ...earlier.filter(isSame).flatMap((item) => item.fileIds)];
    return [...new Set(replaced)].filter(
      (id): id is number => Boolean(id) && !variant.fileIds.includes(id as number)
    );
  };

  /** Removes what a failed output has stored. It never throws: the first error is the one to tell. */
  const discard = async (revisionFolder: number | undefined, uploaded: FileRow[]) => {
    const report = (error: unknown) =>
      logError(`could not remove the files of a failed output: ${(error as Error).message}`);
    if (revisionFolder !== undefined) {
      await upload('folder').deleteByIds([revisionFolder]).catch(report);
      return;
    }
    for (const file of uploaded) await upload('upload').remove(file).catch(report);
  };

  /** The new file is live by now, so a failure here is only logged. */
  const removeReplaced = async (ids: number[]) => {
    for (const id of ids) {
      try {
        const file = await strapi.db.query(FILE_UID).findOne({ where: { id } });
        if (file) await upload('upload').remove(file);
      } catch (error) {
        logError(`could not remove the replaced file ${id}: ${(error as Error).message}`);
      }
    }
  };

  const publishOutput = async (
    { asset: { id: assetId }, job, bundleDir, bundle }: PublishInput,
    output: BundleOutput,
    publishDir: string
  ) => {
    const specOutput = job.spec.outputs.find((item) => item.id === output.id);
    if (!specOutput || !isSafeId(output.id)) throw new Error(`the job has no output ${output.id}`);
    // Another revision of what is live would only retire it.
    if (hasSwitched(await findAsset(assetId), specOutput, job.startedAt)) return;
    const files = output.files ?? [];
    const entryRole = ENTRY_ROLES[specOutput.type];
    // These two outputs have a small entry next to the entry, found by name.
    const names =
      specOutput.type === 'hls'
        ? { entry: HLS_MASTER, small: HLS_MASTER_SMALL }
        : specOutput.type === 'poster'
          ? { entry: POSTER, small: POSTER_SMALL }
          : undefined;
    const entry = files.find(
      (file) => file.role === entryRole && (!names || file.name === names.entry)
    );
    if (!entry) throw new Error(`the output has no ${names?.entry ?? entryRole} file`);
    const smallEntry = names
      ? files.find((file) => file.role === entryRole && file.name === names.small)
      : undefined;
    if (names && !smallEntry) throw new Error(`the output has no ${names.small} file`);
    const sourceDir = join(bundleDir, output.id);
    await verifyFiles(sourceDir, files);

    const asset = await findAsset(assetId);
    const revisions = (asset.variants ?? [])
      .filter((item) => item.outputId === output.id)
      .map((item) => item.rev);
    const rev = 1 + Math.max(0, ...revisions);

    let revisionFolder: number | undefined;
    const uploaded: FileRow[] = [];
    let replaced: number[];
    try {
      if (FOLDER_TYPES.includes(specOutput.type)) {
        const folder = await upload('folder').create({
          name: `${output.id}.r${rev}`,
          parent: asset.folderId,
        });
        revisionFolder = folder.id;
      }
      const folderId = revisionFolder ?? asset.folderId;
      const dirs = { source: sourceDir, copies: join(publishDir, output.id) };
      const { ids, bytes } = await uploadFiles(files, dirs, folderId, uploaded);
      replaced = await switchVariant(asset.id, specOutput, {
        outputId: output.id,
        rev,
        folderId,
        entryFileId: ids.get(entry.name) as number,
        ...(smallEntry && { smallEntryFileId: ids.get(smallEntry.name) as number }),
        fileIds: uploaded.map((file) => file.id),
        meta: output.meta ?? {},
        bytes,
        processor: bundle.processor,
        ffmpeg: bundle.ffmpeg,
        encodedAt: new Date().toISOString(),
      });
    } catch (error) {
      await discard(revisionFolder, uploaded);
      throw error;
    }
    await removeReplaced(replaced);
  };

  return {
    /**
     * Publishes every `ok` output on its own: a failed one leaves its live revision in place. One
     * that has switched since the job started counts as published.
     */
    async publish(input: PublishInput): Promise<PublishResult> {
      const { workDir } = getConfig(strapi);
      if (!workDir) throw conflict('workDir is not configured (set SVK_WORK_DIR)');
      const publishDir = join(workDir, 'jobs', String(input.job.id), 'publish');
      const result: PublishResult = { published: [], failed: [] };

      try {
        for (const output of input.bundle.outputs) {
          if (output.status !== 'ok') continue;
          try {
            await publishOutput(input, output, publishDir);
            result.published.push(output.id);
          } catch (error) {
            const { message } = error as Error;
            logError(`job ${input.job.id}: output ${output.id} was not published: ${message}`);
            result.failed.push({ id: output.id, error: message });
          }
        }
      } finally {
        await promises.rm(publishDir, { recursive: true, force: true });
      }
      return result;
    },
  };
};

export default publisher;
