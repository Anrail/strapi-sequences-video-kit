import type { Core } from '@strapi/strapi';

import { CLEANUP_TASK, LEASE_SWEEP_TASK, unsubscribers } from './bootstrap';
import { PLUGIN_ID } from './constants';

const destroy = async ({ strapi }: { strapi: Core.Strapi }) => {
  strapi.cron?.remove(CLEANUP_TASK);
  strapi.cron?.remove(LEASE_SWEEP_TASK);
  unsubscribers.get(strapi)?.();
  await strapi.plugin(PLUGIN_ID).service('runner').stop();
};

export default destroy;
