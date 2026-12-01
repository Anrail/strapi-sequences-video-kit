import { vi } from 'vitest';

import config, { type PluginConfig } from '../../server/src/config';
import { CONFIG_UID } from '../../server/src/constants';

export interface FakeOptions {
  pluginConfig?: Partial<PluginConfig>;
  /** The config of the upload plugin. */
  upload?: { sizeLimit?: number; provider?: string };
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

/** Equality and `$in`, which is all the plugin's `where` clauses use so far. */
const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([key, value]) =>
    value?.$in ? value.$in.includes(row[key]) : row[key] === value
  );

/** Backs `findOne`, `create`, `update` and `delete` of a query with the returned rows. */
export const useRows = (stubs: ReturnType<typeof makeQuery>, initial: Row[] = []) => {
  const rows: Row[] = initial.map((row) => ({ ...row }));
  let lastId = Math.max(0, ...rows.map((row) => row.id));
  const find = (where: Row) => rows.find((row) => matches(row, where));
  const copy = (row: Row | undefined) => (row ? { ...row } : null);

  stubs.findOne.mockImplementation(async ({ where }) => copy(find(where)));
  stubs.create.mockImplementation(async ({ data }) => {
    lastId += 1;
    const row = { ...data, id: lastId };
    rows.push(row);
    return copy(row);
  });
  stubs.update.mockImplementation(async ({ where, data }) => {
    const row = find(where);
    if (row) Object.assign(row, data);
    return copy(row);
  });
  stubs.delete.mockImplementation(async ({ where }) => {
    const row = find(where);
    if (row) rows.splice(rows.indexOf(row), 1);
    return copy(row);
  });

  return rows;
};

/**
 * A fake strapi covering what the plugin touches; later tasks add to it. `services` holds the
 * plugin services a test registers; `db.query(uid)` returns the same stubs for the same uid.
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
  };

  const query = (uid: string) => {
    const stubs = queries.get(uid) ?? makeQuery();
    queries.set(uid, stubs);
    return stubs;
  };

  const strapi = {
    config: { get: vi.fn((path: string) => configValues[path]) },
    log: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
    service: vi.fn((uid: string) => {
      if (uid === 'admin::permission') return permission;
      throw new Error(`unexpected service ${uid}`);
    }),
    plugin: vi.fn((_id: string) => ({ service: (name: string) => services[name] })),
    db: { query: vi.fn(query) },
  } as any;

  return { strapi, services, permission, query };
};
