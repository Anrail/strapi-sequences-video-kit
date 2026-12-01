/** A scroll sequence or a stream (spec 9.1). Written with strapi.db.query, hidden from CM and CTB. */
export const asset = {
  schema: {
    kind: 'collectionType',
    collectionName: 'svk_assets',
    info: {
      singularName: 'asset',
      pluralName: 'assets',
      displayName: 'Video Kit asset',
      description: 'Scroll sequences and streams (sequences-video-kit plugin)',
    },
    options: { draftAndPublish: false },
    pluginOptions: {
      'content-manager': { visible: false },
      'content-type-builder': { visible: false },
    },
    attributes: {
      kind: { type: 'enumeration', enum: ['sequence', 'stream'], required: true },
      title: { type: 'string', required: true },
      slug: { type: 'string', required: true, unique: true },
      status: {
        type: 'enumeration',
        enum: ['draft', 'uploading', 'queued', 'processing', 'ready', 'failed', 'broken'],
        default: 'draft',
      },
      // Media Library ids are plain integers, not relations.
      folderId: { type: 'integer' },
      sourceFileId: { type: 'integer' },
      posterFileId: { type: 'integer' },
      fallbackFileId: { type: 'integer' },
      probe: { type: 'json' },
      common: { type: 'json' },
      presetIds: { type: 'json' },
      overrides: { type: 'json' },
      variants: { type: 'json' },
      error: { type: 'text' },
    },
  },
};
