import { Play } from '@strapi/icons';

import { ACTION_READ, ACTION_SETTINGS } from './api';
import { getTranslation } from './utils/getTranslation';
import { PLUGIN_ID } from './pluginId';
import { Initializer } from './components/Initializer';

import type { StrapiApp } from '@strapi/strapi/admin';

const NAME = { id: getTranslation('plugin.name'), defaultMessage: 'Sequences & Video' };

const plugin: StrapiApp['appPlugins'][string] = {
  register(app) {
    app.addMenuLink({
      to: `plugins/${PLUGIN_ID}`,
      icon: Play,
      intlLabel: NAME,
      Component: () => import('./pages/App'),
      permissions: [{ action: ACTION_READ, subject: null }],
    });

    app.addSettingsLink('global', {
      id: PLUGIN_ID,
      to: PLUGIN_ID,
      intlLabel: NAME,
      Component: () => import('./pages/SettingsPage'),
      permissions: [
        { action: ACTION_READ, subject: null },
        { action: ACTION_SETTINGS, subject: null },
      ],
    });

    app.registerPlugin({
      id: PLUGIN_ID,
      initializer: Initializer,
      isReady: false,
      name: PLUGIN_ID,
    });
  },

  registerTrads({ locales }) {
    return Promise.all(
      locales.map(async (locale) => {
        try {
          const { default: data } = (await import(`./translations/${locale}.json`)) as {
            default: Record<string, string>;
          };

          const newData: Record<string, string> = {};
          for (const key of Object.keys(data)) {
            newData[getTranslation(key)] = data[key];
          }

          return { data: newData, locale };
        } catch {
          return { data: {}, locale };
        }
      })
    );
  },
};

export default plugin;
