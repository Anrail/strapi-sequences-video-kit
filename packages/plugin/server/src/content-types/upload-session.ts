/** One chunked upload of a master or of a worker's output file (spec 9.1). */
export const uploadSession = {
  schema: {
    kind: 'collectionType',
    collectionName: 'svk_upload_sessions',
    info: {
      singularName: 'upload-session',
      pluralName: 'upload-sessions',
      displayName: 'Video Kit upload session',
      description: 'Chunked resumable uploads (sequences-video-kit plugin)',
    },
    options: { draftAndPublish: false },
    pluginOptions: {
      'content-manager': { visible: false },
      'content-type-builder': { visible: false },
    },
    attributes: {
      purpose: { type: 'enumeration', enum: ['master', 'job-output'] },
      assetId: { type: 'integer' },
      jobId: { type: 'integer' },
      output: { type: 'string' },
      filename: { type: 'string' },
      mime: { type: 'string' },
      // A master can exceed the range of a 32-bit integer.
      bytes: { type: 'biginteger' },
      partBytes: { type: 'integer' },
      sha256: { type: 'string' },
      status: {
        type: 'enumeration',
        enum: ['open', 'assembled', 'storing', 'done', 'failed', 'expired', 'aborted'],
        default: 'open',
      },
      createdBy: { type: 'integer' },
      touchedAt: { type: 'datetime' },
      error: { type: 'text' },
    },
  },
};
