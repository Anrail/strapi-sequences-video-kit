import { vi } from 'vitest';

import config, { type PluginConfig } from '../../server/src/config';
import { ASSET_UID, CONFIG_UID, JOB_UID, UPLOAD_SESSION_UID } from '../../server/src/constants';

const FILE_UID = 'plugin::upload.file';
const FOLDER_UID = 'plugin::upload.folder';

export interface FakeOptions {
  pluginConfig?: Partial<PluginConfig>;
  /** The config of the upload plugin. */
  upload?: { sizeLimit?: number; provider?: string };
  serverUrl?: string;
}

export type Row = Record<string, any>;

const makeQuery = () => ({
  findOne: vi.fn(),
  findMany: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  delete: vi.fn(),
  deleteMany: vi.fn(),
});

/** The comparable value of a field: dates compare by time. */
const comparable = (value: any) => (value instanceof Date ? value.getTime() : value);

/** Equality, `null`, `$in`, `$lt` and `$lte`, which is all the plugin's `where` clauses use. */
const matches = (row: Row, where: Row = {}) =>
  Object.entries(where).every(([key, value]) => {
    if (value === null) return row[key] === null || row[key] === undefined;
    if (value?.$in) return value.$in.includes(row[key]);
    // Like SQL, a missing value is never less than anything.
    if (value?.$lt !== undefined) {
      return row[key] != null && comparable(row[key]) < comparable(value.$lt);
    }
    if (value?.$lte !== undefined) {
      return row[key] != null && comparable(row[key]) <= comparable(value.$lte);
    }
    return row[key] === value;
  });

type Order = Record<string, 'asc' | 'desc'>;

const sort = (rows: Row[], orderBy: Order | Order[] = []) => {
  const keys = [orderBy].flat().flatMap((order) => Object.entries(order));
  return [...rows].sort((a, b) => {
    for (const [key, direction] of keys) {
      if (a[key] === b[key]) continue;
      return (a[key] > b[key] ? 1 : -1) * (direction === 'desc' ? -1 : 1);
    }
    return 0;
  });
};

/** Backs the methods of a query with the returned rows. */
export const useRows = (stubs: ReturnType<typeof makeQuery>, initial: Row[] = []) => {
  const rows: Row[] = initial.map((row) => ({ ...row }));
  let lastId = 0;
  const select = (where?: Row) => rows.filter((row) => matches(row, where));
  const copy = (row: Row | undefined) => (row ? { ...row } : null);
  const drop = (row: Row) => rows.splice(rows.indexOf(row), 1);

  stubs.findOne.mockImplementation(async ({ where }) => copy(select(where)[0]));
  stubs.findMany.mockImplementation(async ({ where, orderBy, limit, offset = 0 } = {}) =>
    sort(select(where), orderBy)
      .slice(offset, limit === undefined ? undefined : offset + limit)
      .map((row) => ({ ...row }))
  );
  stubs.count.mockImplementation(async ({ where } = {}) => select(where).length);
  stubs.create.mockImplementation(async ({ data }) => {
    // Also counts the rows a test has pushed itself.
    lastId = Math.max(lastId, ...rows.map((row) => row.id)) + 1;
    const row = { ...data, id: lastId };
    rows.push(row);
    return copy(row);
  });
  stubs.update.mockImplementation(async ({ where, data }) => {
    const row = select(where)[0];
    if (row) Object.assign(row, data);
    return copy(row);
  });
  stubs.updateMany.mockImplementation(async ({ where, data }) => {
    const found = select(where);
    for (const row of found) Object.assign(row, data);
    return { count: found.length };
  });
  stubs.delete.mockImplementation(async ({ where }) => {
    const row = select(where)[0];
    if (row) drop(row);
    return copy(row);
  });
  stubs.deleteMany.mockImplementation(async ({ where }) => {
    const found = select(where);
    found.forEach(drop);
    return { count: found.length };
  });

  return rows;
};

/**
 * A fake strapi covering what the plugin touches; later tasks add to it. `services` holds the
 * plugin services a test registers; `db.query(uid)` returns the same stubs for the same uid.
 * The rows of the plugin's types and of the upload plugin's files and folders are in `tables`.
 */
export const makeStrapi = (options: FakeOptions = {}) => {
  const services: Record<string, unknown> = {};
  const queries = new Map<string, ReturnType<typeof makeQuery>>();

  const permission = {
    actionProvider: { registerMany: vi.fn(async (_actions: unknown[]) => {}) },
  };

  const configValues: Record<string, unknown> = {
    [CONFIG_UID]: { ...config.default, ...options.pluginConfig },
    'plugin::upload': options.upload,
    'server.url': options.serverUrl,
  };

  const query = (uid: string) => {
    const stubs = queries.get(uid) ?? makeQuery();
    queries.set(uid, stubs);
    return stubs;
  };

  const tables = {
    assets: useRows(query(ASSET_UID)),
    jobs: useRows(query(JOB_UID)),
    sessions: useRows(query(UPLOAD_SESSION_UID)),
    files: useRows(query(FILE_UID)),
    folders: useRows(query(FOLDER_UID)),
  };

  /** The services of the upload plugin. */
  const media = {
    upload: {
      upload: vi.fn(async ({ data, files }: { data: Row; files: Row }): Promise<Row[]> => {
        const { name, folder } = data.fileInfo;
        const file = await query(FILE_UID).create({
          data: {
            name,
            folder,
            url: `/uploads/${name}`,
            mime: files.mimetype,
            size: files.size / 1000,
          },
        });
        return [file];
      }),
      remove: vi.fn(async (file: Row): Promise<unknown> =>
        query(FILE_UID).delete({ where: { id: file.id } })
      ),
    },
    folder: {
      create: vi.fn(async ({ name, parent }: Row, _options?: Row): Promise<Row> =>
        query(FOLDER_UID).create({ data: { name, parent: parent ?? null } })
      ),
      deleteByIds: vi.fn(async (ids: number[]) => {
        await query(FILE_UID).deleteMany({ where: { folder: { $in: ids } } });
        await query(FOLDER_UID).deleteMany({ where: { id: { $in: ids } } });
      }),
    },
  };

  /** The values of the plugin store, by key. */
  const storeValues = new Map<string, unknown>();
  const store = vi.fn((_options: Row) => ({
    get: vi.fn(async ({ key }: { key: string }) => storeValues.get(key) ?? null),
    set: vi.fn(async ({ key, value }: { key: string; value: unknown }) => {
      storeValues.set(key, value);
    }),
  }));

  const strapi = {
    store,
    config: { get: vi.fn((path: string) => configValues[path]) },
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    service: vi.fn((uid: string) => {
      if (uid === 'admin::permission') return permission;
      throw new Error(`unexpected service ${uid}`);
    }),
    plugin: vi.fn((id: string) => ({
      service: (name: string) =>
        id === 'upload' ? media[name as keyof typeof media] : services[name],
    })),
    db: { query: vi.fn(query) },
    eventHub: { emit: vi.fn(async (_name: string, _payload?: unknown) => undefined) },
  } as any;

  return { strapi, services, permission, query, tables, media, storeValues };
};
