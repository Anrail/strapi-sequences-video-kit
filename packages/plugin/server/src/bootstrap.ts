import type { Core } from '@strapi/strapi';

import { getConfig } from './config';
import { PLUGIN_ID } from './constants';
import { checkWorkDir } from './core/workdir';
import { registerMediaDeleteListener } from './events';

export const CLEANUP_TASK = 'sequences-video-kit-cleanup';
export const LEASE_SWEEP_TASK = 'sequences-video-kit-lease-sweep';
/** Ends the Media Library listener of an instance; `destroy` calls it. */
export const unsubscribers = new WeakMap<Core.Strapi, () => void>();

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

/** The Media Library listener and the cleanup, at boot and hourly; never fails the boot. */
const startUpkeep = (strapi: Core.Strapi) => {
  const report = (what: string) => (error: unknown) =>
    strapi.log.error(`[${PLUGIN_ID}] ${what}: ${(error as Error).message}`);
  const cleanup = async (): Promise<void> => strapi.plugin(PLUGIN_ID).service('cleanup').run();

  try {
    const unsubscribe = registerMediaDeleteListener(strapi);
    if (unsubscribe) unsubscribers.set(strapi, unsubscribe);
  } catch (error) {
    report('deleted files are not watched')(error);
  }
  try {
    strapi.cron.add({ [CLEANUP_TASK]: { task: cleanup, options: { rule: '0 * * * *' } } });
  } catch (error) {
    report('the hourly cleanup was not scheduled')(error);
  }
  try {
    const sweep = async (): Promise<void> => strapi.plugin(PLUGIN_ID).service('worker').sweep();
    strapi.cron.add({ [LEASE_SWEEP_TASK]: { task: sweep, options: { rule: '*/30 * * * * *' } } });
  } catch (error) {
    report('the lease sweep was not scheduled')(error);
  }
  cleanup().catch(report('the cleanup failed'));
};

const bootstrap = async ({ strapi }: { strapi: Core.Strapi }) => {
  await strapi.service('admin::permission').actionProvider.registerMany(RBAC_ACTIONS);
  if (await isWorkDirUsable(strapi)) await startRunner(strapi);
  startUpkeep(strapi);
};

export default bootstrap;
