import { parse } from 'node:path';
import type { Core } from '@strapi/strapi';

import { ASSET_UID, CUSTOM_FIELD_KINDS, PLUGIN_ID } from '../constants';
import { slugify, uniqueSlug } from '../core/slug';
import { PluginError, badRequest } from '../errors';

const FILE_UID = 'plugin::upload.file';
const DIRECTIONS = ['media-to-asset', 'asset-to-media'] as const;
const BATCH_SIZE = 100;
const MAX_ITEMS = 200;
/** As `assets.create` limits it. */
const MAX_TITLE_LENGTH = 200;

type Kind = (typeof CUSTOM_FIELD_KINDS)[number];

interface Attribute {
  type: string;
  multiple?: boolean;
  allowedTypes?: string[] | null;
  customField?: string;
}

interface Schema {
  kind?: string;
  info: { displayName: string };
  attributes: Record<string, Attribute>;
}

export interface ConvertibleModel {
  uid: string;
  displayName: string;
  kind: 'collectionType' | 'singleType' | 'component';
  /** The single-media fields that may hold a video. */
  media: string[];
  stream: string[];
  sequence: string[];
}

interface Model {
  schema: Schema;
  kind: ConvertibleModel['kind'];
}

export interface ConversionResult {
  rows: number;
  /** The rows written, or that a run would write. */
  changed: number;
  created: number;
  reused: number;
  skipped: { id: number; reason: string }[];
  items: { id: number; locale?: string; from: string; to: string }[];
}

interface Request {
  uid: string;
  from: string;
  to: string;
  direction: (typeof DIRECTIONS)[number];
  encode: boolean;
  dryRun: boolean;
  /** Of the asset field. */
  kind: Kind;
}

interface FileRow {
  id: number;
  name: string;
  mime?: string;
}

type Row = Record<string, unknown> & { id: number; locale?: string | null };

/** What to do with one row; `undefined` for a row whose source is empty. */
type Decision = { skip: string } | { value: string | number; from: string; to: string } | undefined;

const isVideoMedia = ({ type, multiple, allowedTypes }: Attribute) =>
  type === 'media' && !multiple && (!allowedTypes || allowedTypes.includes('videos'));

/** The asset kind a field takes; the type of a custom field is already `string` at runtime. */
const assetKindOf = (attribute: Attribute): Kind | undefined =>
  CUSTOM_FIELD_KINDS.find((kind) => attribute.customField === `plugin::${PLUGIN_ID}.${kind}`);

const isEmpty = (value: unknown) => value === undefined || value === null || value === '';

/** Media Library fields and asset fields, and the conversion of one into the other (D25 item 4). */
const conversion = ({ strapi }: { strapi: Core.Strapi }) => {
  const query = (uid: string) => strapi.db.query(uid as never);
  const assets = () => strapi.plugin(PLUGIN_ID).service('assets');

  /** The content types of the project and every component. */
  const schemas = () => {
    const found = new Map<string, Model>();
    for (const [uid, schema] of Object.entries(
      strapi.contentTypes as unknown as Record<string, Schema>
    )) {
      if (!uid.startsWith('api::')) continue;
      const kind = schema.kind === 'singleType' ? 'singleType' : 'collectionType';
      found.set(uid, { schema, kind });
    }
    for (const [uid, schema] of Object.entries(
      strapi.components as unknown as Record<string, Schema>
    )) {
      found.set(uid, { schema, kind: 'component' });
    }
    return found;
  };

  const fields = (): ConvertibleModel[] =>
    [...schemas()]
      .map(([uid, { schema, kind }]) => {
        const named = (test: (attribute: Attribute) => boolean) =>
          Object.entries(schema.attributes)
            .filter(([, attribute]) => test(attribute))
            .map(([name]) => name);
        return {
          uid,
          displayName: schema.info.displayName,
          kind,
          media: named(isVideoMedia),
          stream: named((attribute) => assetKindOf(attribute) === 'stream'),
          sequence: named((attribute) => assetKindOf(attribute) === 'sequence'),
        };
      })
      .filter(({ media, stream, sequence }) => media.length + stream.length + sequence.length > 0);

  const parseRequest = (input: unknown): Request => {
    if (typeof input !== 'object' || input === null) throw badRequest('the body must be an object');
    const { uid, from, to, direction, encode = false, dryRun } = input as Record<string, unknown>;
    const model = typeof uid === 'string' ? schemas().get(uid) : undefined;
    if (!model) throw badRequest('uid must name a content type of the project or a component');
    const known = DIRECTIONS.find((item) => item === direction);
    if (!known) throw badRequest(`direction must be one of ${DIRECTIONS.join(', ')}`);
    if (typeof dryRun !== 'boolean') throw badRequest('dryRun must be a boolean');
    if (typeof encode !== 'boolean') throw badRequest('encode must be a boolean');
    if (from === to) throw badRequest('from and to must differ');

    const { attributes } = model.schema;
    const attributeOf = (name: unknown) =>
      typeof name === 'string' && Object.prototype.hasOwnProperty.call(attributes, name)
        ? attributes[name]
        : undefined;
    const checkMedia = (name: unknown, label: string) => {
      const attribute = attributeOf(name);
      if (!attribute || !isVideoMedia(attribute)) {
        throw badRequest(`${label} must name a single media field of ${uid} that allows videos`);
      }
    };
    const checkAsset = (name: unknown, label: string): Kind => {
      const attribute = attributeOf(name);
      const kind = attribute && assetKindOf(attribute);
      if (!kind) throw badRequest(`${label} must name a stream or sequence field of ${uid}`);
      return kind;
    };

    let kind: Kind;
    if (known === 'media-to-asset') {
      checkMedia(from, 'from');
      kind = checkAsset(to, 'to');
    } else {
      kind = checkAsset(from, 'from');
      checkMedia(to, 'to');
    }
    return {
      uid: uid as string,
      from: from as string,
      to: to as string,
      direction: known,
      encode,
      dryRun,
      kind,
    };
  };

  /**
   * Decides the rows of a media field: one asset per file, an existing one where the file already
   * is a master. A dry run only predicts the slugs of the new assets.
   */
  const toAsset = (
    { from, to, kind, dryRun }: Request,
    result: ConversionResult,
    created: number[],
    user?: { id: number }
  ) => {
    const byFile = new Map<number, { slug: string } | { skip: string }>();
    const planned = new Set<string>();
    const isTaken = async (slug: string) =>
      planned.has(slug) || Boolean(await query(ASSET_UID).findOne({ where: { slug } }));

    const assetOf = async (file: FileRow) => {
      const existing = await query(ASSET_UID).findOne({
        where: { sourceFileId: file.id, kind },
        orderBy: { id: 'asc' },
      });
      if (existing) {
        result.reused += 1;
        return { slug: existing.slug as string };
      }
      const title = parse(file.name).name.slice(0, MAX_TITLE_LENGTH) || 'asset';
      if (dryRun) {
        const slug = await uniqueSlug(slugify(title), isTaken);
        planned.add(slug);
        result.created += 1;
        return { slug };
      }
      try {
        const asset = await assets().create({ kind, title, sourceFileId: file.id }, user);
        created.push(asset.id);
        result.created += 1;
        return { slug: asset.slug as string };
      } catch (error) {
        // A file the asset service refuses (not playable) leaves its rows, not the whole run.
        if (!(error instanceof PluginError)) throw error;
        return { skip: error.message };
      }
    };

    return async (row: Row): Promise<Decision> => {
      const file = row[from] as FileRow | null | undefined;
      if (!file) return undefined;
      if (!isEmpty(row[to])) return { skip: 'target set' };
      if (!file.mime?.startsWith('video/')) return { skip: 'not a video' };
      const found = byFile.get(file.id) ?? (await assetOf(file));
      byFile.set(file.id, found);
      return 'skip' in found ? found : { value: found.slug, from: file.name, to: found.slug };
    };
  };

  /** Decides the rows of an asset field: the media field takes the master of the asset. */
  const toMedia =
    ({ from, to, kind }: Request) =>
    async (row: Row): Promise<Decision> => {
      const slug = row[from];
      if (typeof slug !== 'string' || !slug) return undefined;
      if (row[to]) return { skip: 'target set' };
      const asset = await query(ASSET_UID).findOne({ where: { slug, kind } });
      if (!asset) return { skip: 'unknown slug' };
      const file: FileRow | null = asset.sourceFileId
        ? await query(FILE_UID).findOne({ where: { id: asset.sourceFileId } })
        : null;
      if (!file) return { skip: 'no master' };
      return { value: file.id, from: slug, to: file.name };
    };

  /** The new assets start as `POST /assets/:id/encode {mode:'update'}` starts them. */
  const startEncoding = async (ids: number[]) => {
    for (const id of ids) {
      try {
        await assets().encode(id, { mode: 'update' });
      } catch (error) {
        // The fields are written by now: the asset stays ready to encode.
        strapi.log.error(
          `[${PLUGIN_ID}] asset ${id} was not queued for encoding: ${(error as Error).message}`
        );
      }
    }
  };

  return {
    fields,

    /**
     * Copies a media field into an asset field, or back, for every row of a content type or a
     * component: every locale, draft and published. Rows are written at row level, so nothing is
     * published or drafted; no value, file or field is deleted. A dry run writes nothing.
     */
    async run(input: unknown, user?: { id: number }): Promise<ConversionResult> {
      const request = parseRequest(input);
      const { uid, from, to, direction, dryRun } = request;
      const isToAsset = direction === 'media-to-asset';
      const result: ConversionResult = {
        rows: 0,
        changed: 0,
        created: 0,
        reused: 0,
        skipped: [],
        items: [],
      };
      const created: number[] = [];
      const decide = isToAsset ? toAsset(request, result, created, user) : toMedia(request);

      let lastId = 0;
      let batch: Row[];
      do {
        batch = await query(uid).findMany({
          where: { id: { $gt: lastId } },
          populate: { [isToAsset ? from : to]: true },
          orderBy: { id: 'asc' },
          limit: BATCH_SIZE,
        });
        for (const row of batch) {
          lastId = row.id;
          result.rows += 1;
          const decision = await decide(row);
          if (!decision) continue;
          if ('skip' in decision) {
            result.skipped.push({ id: row.id, reason: decision.skip });
            continue;
          }
          if (!dryRun) {
            // A media field takes the id of the file: the query engine replaces its relation.
            await query(uid).update({ where: { id: row.id }, data: { [to]: decision.value } });
            // `update` stamps updatedAt, which would turn a modified draft into "Published" (or
            // the reverse); `updateMany` with an object skips the timestamps subscriber.
            if (row.updatedAt) {
              await query(uid).updateMany({
                where: { id: row.id },
                data: { updatedAt: row.updatedAt },
              });
            }
          }
          result.changed += 1;
          if (result.items.length < MAX_ITEMS) {
            result.items.push({
              id: row.id,
              ...(row.locale && { locale: row.locale }),
              from: decision.from,
              to: decision.to,
            });
          }
        }
      } while (batch.length === BATCH_SIZE);

      if (request.encode && !dryRun) await startEncoding(created);
      return result;
    },
  };
};

export default conversion;
