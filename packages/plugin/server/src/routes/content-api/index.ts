/** Default content-API auth: the project grants an action to the Public role or to a token. */
export default {
  type: 'content-api',
  routes: [
    {
      method: 'GET',
      path: '/sequences/:slug',
      handler: 'sequence.findOne',
      config: { policies: [] },
    },
    {
      method: 'GET',
      path: '/streams/:slug',
      handler: 'stream.findOne',
      config: { policies: [] },
    },
    {
      method: 'GET',
      path: '/worker/hello',
      handler: 'worker.hello',
      config: { policies: [] },
    },
    {
      method: 'POST',
      path: '/worker/jobs/claim',
      handler: 'worker.claim',
      config: { policies: [] },
    },
    {
      method: 'POST',
      path: '/worker/jobs/:id/heartbeat',
      handler: 'worker.heartbeat',
      config: { policies: [] },
    },
    {
      method: 'POST',
      path: '/worker/jobs/:id/fail',
      handler: 'worker.fail',
      config: { policies: [] },
    },
    {
      method: 'POST',
      path: '/worker/jobs/:id/files',
      handler: 'worker.files',
      config: { policies: [] },
    },
    {
      method: 'PUT',
      path: '/worker/jobs/:id/files/:uploadId/parts/:n',
      handler: 'worker.filePart',
      config: { policies: [] },
    },
    {
      method: 'POST',
      path: '/worker/jobs/:id/files/:uploadId/complete',
      handler: 'worker.fileComplete',
      config: { policies: [] },
    },
    {
      method: 'POST',
      path: '/worker/jobs/:id/complete',
      handler: 'worker.complete',
      config: { policies: [] },
    },
  ],
};
