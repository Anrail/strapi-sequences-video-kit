import { ACTION_MANAGE } from '../../constants';

const route = (method: string, path: string, handler: string, action: string) => ({
  method,
  path,
  handler,
  config: {
    policies: [
      'admin::isAuthenticatedAdmin',
      { name: 'admin::hasPermissions', config: { actions: [action] } },
    ],
  },
});

export default {
  type: 'admin',
  routes: [
    route('POST', '/uploads', 'uploads.open', ACTION_MANAGE),
    route('PUT', '/uploads/:id/parts/:n', 'uploads.putPart', ACTION_MANAGE),
    route('GET', '/uploads/:id', 'uploads.get', ACTION_MANAGE),
    route('POST', '/uploads/:id/complete', 'uploads.complete', ACTION_MANAGE),
    route('DELETE', '/uploads/:id', 'uploads.abort', ACTION_MANAGE),
  ],
};
