import type { Core } from '@strapi/strapi';

import { PLUGIN_ID } from './constants';

const RBAC_ACTIONS = [
  { section: 'plugins', displayName: 'Read', uid: 'read', pluginName: PLUGIN_ID },
  {
    section: 'plugins',
    displayName: 'Create and manage assets',
    uid: 'manage',
    pluginName: PLUGIN_ID,
  },
  { section: 'plugins', displayName: 'Edit the settings', uid: 'settings', pluginName: PLUGIN_ID },
];

const bootstrap = async ({ strapi }: { strapi: Core.Strapi }) => {
  await strapi.service('admin::permission').actionProvider.registerMany(RBAC_ACTIONS);
};

export default bootstrap;
