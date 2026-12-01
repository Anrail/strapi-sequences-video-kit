import { vi } from 'vitest';

import config, { type PluginConfig } from '../../server/src/config';
import { CONFIG_UID } from '../../server/src/constants';

export interface FakeOptions {
  pluginConfig?: Partial<PluginConfig>;
}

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
