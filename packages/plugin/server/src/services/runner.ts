import type { Core } from '@strapi/strapi';
import type { Output } from 'sequences-video-kit-processor/protocol';

import { getConfig } from '../config';
import { ASSET_UID, JOB_UID, PLUGIN_ID } from '../constants';
import { buildJobSpec } from '../core/spec';
import { notFound } from '../errors';

export interface EnqueueInput {
  assetId: number;
  outputs: Output[];
  /** 0 new, 1 editor, 2 bulk. */
  priority: number;
  sourceUrl?: string;
  sourceBytes?: number;
  sourceName?: string;
}

/** The encode jobs (spec 8.1). So far it only queues them and asks for their cancellation. */
const runner = ({ strapi }: { strapi: Core.Strapi }) => {
  const jobs = () => strapi.db.query(JOB_UID);

  return {
    async enqueue({ assetId, outputs, priority, ...source }: EnqueueInput) {
      const asset = await strapi.db.query(ASSET_UID).findOne({ where: { id: assetId } });
      if (!asset) throw notFound(`asset ${assetId} not found`);
      const { processorMode } = await strapi.plugin(PLUGIN_ID).service('settings').get();

      const job = await jobs().create({
        data: {
          assetId,
          kind: asset.kind,
          status: 'queued',
          mode: processorMode,
          priority,
          attempts: 0,
        },
      });
      // The spec names its job, so it needs the id of the row.
      const { threads, nice } = getConfig(strapi);
      const spec = buildJobSpec({
        asset,
        jobId: job.id,
        outputs,
        ...source,
        limits: { threads, nice },
      });
      return jobs().update({ where: { id: job.id }, data: { spec } });
    },

    async cancel(jobId: number): Promise<void> {
      await jobs().update({ where: { id: jobId }, data: { cancelRequested: true } });
    },
  };
};

export default runner;
