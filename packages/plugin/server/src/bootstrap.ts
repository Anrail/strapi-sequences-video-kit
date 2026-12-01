import type { Core } from '@strapi/strapi';

import { getConfig } from './config';
import { PLUGIN_ID } from './constants';
import { checkWorkDir } from './core/workdir';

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

/** One warning when the working directory is unusable; never fails the boot. */
const isWorkDirUsable = async (strapi: Core.Strapi): Promise<boolean> => {
  const warn = (reason?: string) =>
    strapi.log.warn(`[${PLUGIN_ID}] uploads and server mode are off: ${reason}`);
  try {
    const check = await checkWorkDir({
      workDir: getConfig(strapi).workDir,
      appRoot: strapi.dirs.app.root,
    });
    if (!check.ok) warn(check.reason);
    return check.ok;
  } catch (error) {
    warn((error as Error).message);
    return false;
  }
};

/** Starts the job runner in `server` mode; never fails the boot. */
const startRunner = async (strapi: Core.Strapi) => {
  try {
    const plugin = strapi.plugin(PLUGIN_ID);
    const { processorMode } = await plugin.service('settings').get();
    if (processorMode === 'server') await plugin.service('runner').start();
  } catch (error) {
    strapi.log.error(`[${PLUGIN_ID}] the job runner did not start: ${(error as Error).message}`);
  }
};

const bootstrap = async ({ strapi }: { strapi: Core.Strapi }) => {
  await strapi.service('admin::permission').actionProvider.registerMany(RBAC_ACTIONS);
  if (await isWorkDirUsable(strapi)) await startRunner(strapi);
};

export default bootstrap;
