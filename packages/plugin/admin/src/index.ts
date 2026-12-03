import { Images, Play } from '@strapi/icons';

import { ACTION_READ, ACTION_SETTINGS } from './api';
import { getTranslation } from './utils/getTranslation';
import { PLUGIN_ID } from './pluginId';
import { Initializer } from './components/Initializer';

import type { ComponentType } from 'react';

import type { StrapiApp } from '@strapi/strapi/admin';

const NAME = { id: getTranslation('plugin.name'), defaultMessage: 'Sequences & Video' };

/** The custom fields of D25; the server registers the same names. */
const CUSTOM_FIELDS = [
  { name: 'stream', icon: Play, label: 'Video stream', description: 'A self-hosted video stream' },
  {
    name: 'sequence',
    icon: Images,
    label: 'Image sequence',
    description: 'A scroll sequence of video frames',
  },
];

/** A custom field offers only the options it names: those of any field, with Strapi's wording. */
const FIELD_OPTIONS = [
  { name: 'required' as const, key: 'requiredField', label: 'Required field' },
  { name: 'private' as const, key: 'privateField', label: 'Private field' },
].map(({ name, key, label }) => {
  const id = `content-type-builder.form.attribute.item.${key}`;
  return {
    name,
    type: 'checkbox' as const,
    intlLabel: { id, defaultMessage: label },
    description: { id: `${id}.description`, defaultMessage: label },
  };
});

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

    for (const { name, icon, label, description } of CUSTOM_FIELDS) {
      app.customFields.register({
        name,
        pluginId: PLUGIN_ID,
        type: 'string',
        icon,
        intlLabel: { id: getTranslation(`field.${name}.label`), defaultMessage: label },
        intlDescription: {
          id: getTranslation(`field.${name}.description`),
          defaultMessage: description,
        },
        components: {
          // Strapi types the input without props; the Content Manager hands it those of a field.
          Input: () => import('./components/AssetField') as Promise<{ default: ComponentType }>,
        },
        options: { advanced: FIELD_OPTIONS },
      });
    }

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
