import { ACTION_MANAGE, ACTION_READ, ACTION_SETTINGS } from '../../constants';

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
    route('GET', '/status', 'admin.status', ACTION_READ),
    route('GET', '/settings', 'admin.getSettings', ACTION_SETTINGS),
    route('PUT', '/settings', 'admin.updateSettings', ACTION_SETTINGS),
    route('POST', '/settings/impact', 'admin.settingsImpact', ACTION_SETTINGS),
    route('GET', '/assets', 'admin.listAssets', ACTION_READ),
    route('POST', '/assets', 'admin.createAsset', ACTION_MANAGE),
    route('GET', '/assets/:id', 'admin.getAsset', ACTION_READ),
    route('PUT', '/assets/:id', 'admin.updateAsset', ACTION_MANAGE),
    route('DELETE', '/assets/:id', 'admin.deleteAsset', ACTION_MANAGE),
    route('POST', '/assets/:id/encode', 'admin.encodeAsset', ACTION_MANAGE),
    route('POST', '/assets/bulk-encode', 'admin.bulkEncode', ACTION_SETTINGS),
    route('POST', '/slugs/generate', 'admin.generateSlug', ACTION_MANAGE),
    route('POST', '/slugs/check', 'admin.checkSlug', ACTION_MANAGE),
    route('POST', '/jobs/:id/retry', 'admin.retryJob', ACTION_MANAGE),
    route('POST', '/jobs/:id/cancel', 'admin.cancelJob', ACTION_MANAGE),
    route('GET', '/conversion/fields', 'admin.conversionFields', ACTION_SETTINGS),
    route('POST', '/conversion/run', 'admin.runConversion', ACTION_SETTINGS),
  ],
};
