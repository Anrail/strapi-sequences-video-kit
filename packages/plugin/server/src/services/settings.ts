import type { Core } from '@strapi/strapi';

import { PLUGIN_ID } from '../constants';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../core/settings';
import { badRequest } from '../errors';

const KEY = 'settings';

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

  return {
    async get(): Promise<Settings> {
      if (cache) return cache;
      const loaded = await load();
      // A set() that finished during the read holds the newer value.
      cache ??= loaded;
      return cache;
    },

    async set(input: unknown): Promise<Settings> {
      const result = parseSettings(input);
      if ('errors' in result) {
        throw badRequest(`invalid settings: ${result.errors.join('; ')}`, {
          errors: result.errors,
        });
      }
      await store().set({ key: KEY, value: result.settings });
      cache = result.settings;
      return cache;
    },
  };
};

export default settings;
