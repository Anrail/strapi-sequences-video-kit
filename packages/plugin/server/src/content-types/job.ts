/** One encode of an asset (spec 8.1 and 9.1). `createdAt` orders the queue. */
export const job = {
  schema: {
    kind: 'collectionType',
    collectionName: 'svk_jobs',
    info: {
      singularName: 'job',
      pluralName: 'jobs',
      displayName: 'Video Kit job',
      description: 'Encode jobs (sequences-video-kit plugin)',
    },
    options: { draftAndPublish: false },
    pluginOptions: {
      'content-manager': { visible: false },
      'content-type-builder': { visible: false },
    },
    attributes: {
      assetId: { type: 'integer', required: true },
      kind: { type: 'enumeration', enum: ['sequence', 'stream'] },
      spec: { type: 'json' },
      status: {
        type: 'enumeration',
        enum: [
          'queued',
          'claimed',
          'encoding',
          'uploading',
          'publishing',
          'done',
          'partial',
          'failed',
          'cancelled',
        ],
        default: 'queued',
      },
      mode: { type: 'enumeration', enum: ['server', 'local-cli', 'remote'] },
      // 0 new, 1 editor, 2 bulk.
      priority: { type: 'integer', default: 0 },
      attempts: { type: 'integer', default: 0 },
      claimedBy: { type: 'string' },
      lease: { type: 'string' },
      leaseUntil: { type: 'datetime' },
      cancelRequested: { type: 'boolean', default: false },
      progress: { type: 'json' },
      logTail: { type: 'text' },
      error: { type: 'text' },
      startedAt: { type: 'datetime' },
      finishedAt: { type: 'datetime' },
    },
  },
};
