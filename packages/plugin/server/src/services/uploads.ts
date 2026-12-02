import type { IncomingHttpHeaders } from 'node:http';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { Core } from '@strapi/strapi';

import { getConfig } from '../config';
import { ASSET_UID, JOB_UID, PLUGIN_ID, UPLOAD_SESSION_UID } from '../constants';
import { ACTIVE } from '../core/lease';
import { createStore } from '../core/upload-store';
import { checkWorkDir as defaultCheckWorkDir } from '../core/workdir';
import { badRequest, conflict, notFound, payloadTooLarge } from '../errors';

const DEFAULT_SIZE_LIMIT = 1000000000;
/** Free space required on top of the file itself (spec 10.4). */
const FREE_SPACE_MARGIN = 1024 * 1024 * 1024;
const MAX_FILENAME_LENGTH = 255;
/** An asset has at most one session in these states. */
const ACTIVE_STATUSES = ['open', 'assembled', 'storing'];

export interface OpenInput {
  assetId?: unknown;
  filename?: unknown;
  bytes?: unknown;
  mime?: unknown;
  user?: { id: number };
}

interface UploadSession {
  id: number;
  assetId: number;
  /** A biginteger column comes back as a string. */
  bytes: number | string;
  partBytes: number;
  status: 'open' | 'assembled' | 'storing' | 'done' | 'failed' | 'expired' | 'aborted';
}

const isPositiveInteger = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(2)} GB`;

interface Dependencies {
  strapi: Core.Strapi;
  checkWorkDir?: typeof defaultCheckWorkDir;
}

/** Chunked resumable uploads of masters (spec 10). */
const uploads = ({ strapi, checkWorkDir = defaultCheckWorkDir }: Dependencies) => {
  const assets = () => strapi.db.query(ASSET_UID);
  const sessions = () => strapi.db.query(UPLOAD_SESSION_UID);

  const store = () => {
    const { workDir } = getConfig(strapi);
    if (!workDir) throw conflict('workDir is not configured (set SVK_WORK_DIR)');
    return createStore(join(workDir, 'uploads'));
  };

  const findSession = async (id: number): Promise<UploadSession> => {
    const session = await sessions().findOne({ where: { id } });
    if (!session) throw notFound(`upload ${id} not found`);
    return session;
  };

  /** What follows the last part: probe and store the master (spec 10.3, D22), in the background. */
  const afterAssembled = (id: number): void => {
    const finalise = async () => strapi.plugin(PLUGIN_ID).service('assets').finaliseMaster(id);
    finalise().catch((error: Error) => {
      strapi.log.error(`[${PLUGIN_ID}] upload ${id} could not be finalised: ${error.message}`);
    });
  };

  /** The conflict of an action that the state of the session does not allow. */
  const refused = async (id: number) => conflict(`upload is ${(await findSession(id)).status}`);

  /**
   * Moves a session out of one of the `from` states, or refuses. `updateMany` is one statement, so
   * of two parallel calls only one succeeds; `update` would read the row and then write it.
   */
  const claim = async (
    id: number,
    from: UploadSession['status'][],
    status: UploadSession['status']
  ) => {
    const { count } = await sessions().updateMany({
      where: { id, status: { $in: from } },
      data: { status },
    });
    if (count !== 1) throw await refused(id);
  };

  return {
    async open({ assetId, filename, bytes, mime, user }: OpenInput) {
      // The id comes from a request body: only an integer may reach the `where` clause.
      const asset = isPositiveInteger(assetId)
        ? await assets().findOne({ where: { id: assetId } })
        : null;
      if (!asset) throw notFound('asset not found');
      if (typeof filename !== 'string' || !filename || filename.length > MAX_FILENAME_LENGTH) {
        throw badRequest(`filename must be a string of 1 to ${MAX_FILENAME_LENGTH} characters`);
      }
      if (typeof mime !== 'string' || !mime.startsWith('video/')) {
        throw badRequest('mime must be a video type');
      }
      if (!isPositiveInteger(bytes)) throw badRequest('bytes must be a positive integer');

      const config = getConfig(strapi);
      const upload = strapi.config.get('plugin::upload') as
        { sizeLimit?: number; provider?: string } | undefined;
      const sizeLimit = upload?.sizeLimit ?? DEFAULT_SIZE_LIMIT;
      const [limit, setting] =
        config.maxMasterBytes < sizeLimit
          ? [config.maxMasterBytes, 'maxMasterBytes of sequences-video-kit']
          : [sizeLimit, "the upload plugin's sizeLimit"];
      if (bytes > limit) {
        throw payloadTooLarge(
          `The file is ${gigabytes(bytes)}; the limit is ${gigabytes(limit)} set by ${setting} ` +
            '(config/plugins). Raise it to accept larger masters.'
        );
      }

      const workDir = await checkWorkDir({
        workDir: config.workDir,
        appRoot: strapi.dirs.app.root,
      });
      if (!workDir.ok) throw conflict(`Uploads are off: ${workDir.reason}`);

      // The local provider copies the file into public/uploads.
      const copies = (upload?.provider || 'local') === 'local' ? 2 : 1;
      const required = (bytes + FREE_SPACE_MARGIN) * copies;
      const free = workDir.freeBytes ?? 0;
      if (free < required) {
        throw conflict(
          `Not enough free space in workDir: ${free} bytes (${gigabytes(free)}) free, ` +
            `${required} bytes (${gigabytes(required)}) required.`
        );
      }

      const active = await sessions().findOne({
        where: { assetId, status: { $in: ACTIVE_STATUSES } },
      });
      if (active) throw conflict(`upload ${active.id} of this asset is not finished`);
      // A replacement marks the variants stale while a job may be publishing them: one job per
      // asset at a time (spec 9.1), and none is queued by the replacement itself (D22).
      if (asset.sourceFileId) {
        const busy = await strapi.db
          .query(JOB_UID)
          .count({ where: { assetId, status: { $in: ['queued', ...ACTIVE] } } });
        if (busy > 0)
          throw conflict('a job of this asset is queued or running; replace the master after it');
      }

      const target = store();
      const { partBytes } = config;
      const session = await sessions().create({
        data: {
          purpose: 'master',
          assetId,
          filename,
          mime,
          bytes,
          partBytes,
          status: 'open',
          createdBy: user?.id,
          touchedAt: new Date(),
        },
      });
      let parts: number;
      try {
        ({ parts } = await target.create(String(session.id), bytes, partBytes));
      } catch (error) {
        await sessions().delete({ where: { id: session.id } });
        throw error;
      }
      // A replacement leaves the status alone: the asset keeps serving its variants, and an
      // abort has nothing to restore.
      if (!asset.sourceFileId) {
        await assets().update({ where: { id: assetId }, data: { status: 'uploading' } });
      }

      return { uploadId: session.id as number, partBytes, parts };
    },

    async putPart(id: number, n: number, stream: Readable, headers: IncomingHttpHeaders) {
      const session = await findSession(id);
      if (session.status !== 'open') throw conflict(`upload ${id} is ${session.status}`);

      const sha256 = headers['x-part-sha256'] as string | undefined;
      await store().writePart(String(id), n, stream, { sha256 });
      await sessions().update({ where: { id }, data: { touchedAt: new Date() } });
    },

    async get(id: number) {
      const session = await findSession(id);
      return {
        status: session.status,
        bytes: Number(session.bytes),
        partBytes: session.partBytes,
        receivedParts: await store().received(String(id)),
      };
    },

    async complete(id: number) {
      const { status } = await findSession(id);
      if (status !== 'open') throw await refused(id);
      const missingParts = await store().missing(String(id));
      if (missingParts.length > 0) throw conflict('missing parts', { missingParts });

      await claim(id, ['open'], 'assembled');
      afterAssembled(id);
      return { status: 'assembled' as const };
    },

    async abort(id: number) {
      const session = await findSession(id);
      const target = store();
      // The claim comes first: a session that is being stored keeps its file.
      await claim(id, ['open', 'assembled'], 'aborted');
      await target.remove(String(id));
      // An asset that has a master does not become a draft again.
      await assets().update({
        where: { id: session.assetId, status: 'uploading', sourceFileId: null },
        data: { status: 'draft' },
      });
    },
  };
};

export default uploads;
