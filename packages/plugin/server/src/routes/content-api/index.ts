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
  ],
};
