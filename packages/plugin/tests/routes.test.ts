import { describe, expect, it } from 'vitest';

import { ACTION_MANAGE, ACTION_READ, ACTION_SETTINGS } from '../server/src/constants';
import controllers from '../server/src/controllers';
import routes from '../server/src/routes';
import adminRoutes from '../server/src/routes/admin';
import contentApiRoutes from '../server/src/routes/content-api';
import { makeStrapi } from './helpers/strapi';

const ADMIN = [
  ['POST', '/uploads', 'uploads.open', ACTION_MANAGE],
  ['PUT', '/uploads/:id/parts/:n', 'uploads.putPart', ACTION_MANAGE],
  ['GET', '/uploads/:id', 'uploads.get', ACTION_MANAGE],
  ['POST', '/uploads/:id/complete', 'uploads.complete', ACTION_MANAGE],
  ['DELETE', '/uploads/:id', 'uploads.abort', ACTION_MANAGE],
  ['GET', '/status', 'admin.status', ACTION_READ],
  ['GET', '/settings', 'admin.getSettings', ACTION_SETTINGS],
  ['PUT', '/settings', 'admin.updateSettings', ACTION_SETTINGS],
  ['POST', '/settings/impact', 'admin.settingsImpact', ACTION_SETTINGS],
  ['GET', '/assets', 'admin.listAssets', ACTION_READ],
  ['POST', '/assets', 'admin.createAsset', ACTION_MANAGE],
  ['GET', '/assets/:id', 'admin.getAsset', ACTION_READ],
  ['PUT', '/assets/:id', 'admin.updateAsset', ACTION_MANAGE],
  ['DELETE', '/assets/:id', 'admin.deleteAsset', ACTION_MANAGE],
  ['POST', '/assets/:id/encode', 'admin.encodeAsset', ACTION_MANAGE],
  ['POST', '/assets/bulk-encode', 'admin.bulkEncode', ACTION_SETTINGS],
  ['POST', '/slugs/generate', 'admin.generateSlug', ACTION_MANAGE],
  ['POST', '/slugs/check', 'admin.checkSlug', ACTION_MANAGE],
  ['POST', '/jobs/:id/retry', 'admin.retryJob', ACTION_MANAGE],
  ['POST', '/jobs/:id/cancel', 'admin.cancelJob', ACTION_MANAGE],
  ['GET', '/conversion/fields', 'admin.conversionFields', ACTION_SETTINGS],
  ['POST', '/conversion/run', 'admin.runConversion', ACTION_SETTINGS],
];

/** Whether the controller barrel has the action a handler names. */
const hasAction = (handler: string) => {
  const [name, action] = handler.split('.');
  const factory = controllers[name] as (context: unknown) => Record<string, unknown>;
  return typeof factory?.({ strapi: makeStrapi().strapi })[action] === 'function';
};

describe('routes', () => {
  it('registers the admin and the content API routers', () => {
    expect(routes).toEqual({ admin: adminRoutes, 'content-api': contentApiRoutes });
  });
});

describe('admin routes', () => {
  it('requires an authenticated admin with the right action on every route', () => {
    expect(adminRoutes.type).toBe('admin');
    expect(adminRoutes.routes).toHaveLength(ADMIN.length);
    for (const [method, path, handler, action] of ADMIN) {
      expect(adminRoutes.routes).toContainEqual({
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
    }
  });

  it.each(ADMIN.map(([, , handler]) => handler))('has the handler %s', (handler) => {
    expect(hasAction(handler)).toBe(true);
  });
});

describe('content API routes', () => {
  const WORKER = [
    ['GET', '/worker/hello', 'worker.hello'],
    ['POST', '/worker/jobs/claim', 'worker.claim'],
    ['POST', '/worker/jobs/:id/heartbeat', 'worker.heartbeat'],
    ['POST', '/worker/jobs/:id/fail', 'worker.fail'],
    ['POST', '/worker/jobs/:id/files', 'worker.files'],
    ['PUT', '/worker/jobs/:id/files/:uploadId/parts/:n', 'worker.filePart'],
    ['POST', '/worker/jobs/:id/files/:uploadId/complete', 'worker.fileComplete'],
    ['POST', '/worker/jobs/:id/complete', 'worker.complete'],
  ];

  it('exposes the sequence route and does not disable auth', () => {
    expect(contentApiRoutes.type).toBe('content-api');
    const route = (contentApiRoutes.routes as any[]).find(
      ({ path }) => path === '/sequences/:slug'
    );
    expect(route).toMatchObject({
      method: 'GET',
      path: '/sequences/:slug',
      handler: 'sequence.findOne',
    });
    expect(route.config?.auth).not.toBe(false);
    expect(hasAction(route.handler)).toBe(true);
  });

  it('exposes the stream route and does not disable auth', () => {
    const route = (contentApiRoutes.routes as any[]).find(({ path }) => path === '/streams/:slug');
    expect(route).toMatchObject({
      method: 'GET',
      path: '/streams/:slug',
      handler: 'stream.findOne',
    });
    expect(route.config?.auth).not.toBe(false);
    expect(hasAction(route.handler)).toBe(true);
  });

  it('lists the eight worker routes with their handlers', () => {
    expect(contentApiRoutes.routes).toHaveLength(2 + WORKER.length);
    for (const [method, path, handler] of WORKER) {
      const route = (contentApiRoutes.routes as any[]).find((item) => item.path === path);
      expect(route).toMatchObject({ method, path, handler });
      expect(route.config?.auth).not.toBe(false);
    }
  });

  it.each(WORKER.map(([, , handler]) => handler))('has the handler %s', (handler) => {
    expect(hasAction(handler)).toBe(true);
  });
});
