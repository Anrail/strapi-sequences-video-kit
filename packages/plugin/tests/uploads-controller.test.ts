import { Readable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';

import { ACTION_MANAGE } from '../server/src/constants';
import controllers from '../server/src/controllers';
import { handle } from '../server/src/controllers/respond';
import uploadsController from '../server/src/controllers/uploads';
import { conflict, notFound } from '../server/src/errors';
import routes from '../server/src/routes/admin';
import { makeStrapi } from './helpers/strapi';

const USER = { id: 7 };

const setup = () => {
  const { strapi, services } = makeStrapi();
  const service = {
    open: vi.fn(async (_input: unknown) => ({ uploadId: 3, partBytes: 4, parts: 3 })),
    putPart: vi.fn(async (..._args: unknown[]) => {}),
    get: vi.fn(async (_id: number) => ({
      status: 'open',
      bytes: 10,
      partBytes: 4,
      receivedParts: [1],
    })),
    complete: vi.fn(async (_id: number) => ({ status: 'assembled' })),
    abort: vi.fn(async (_id: number) => {}),
  };
  services.uploads = service;
  return { controller: uploadsController({ strapi }), service, strapi };
};

interface ContextOptions {
  params?: Record<string, string>;
  type?: string;
  body?: unknown;
}

const makeContext = ({ params = {}, type = '', body }: ContextOptions = {}) => ({
  params,
  request: { type, body, headers: { 'content-type': type, 'x-part-sha256': 'abc' } },
  req: Readable.from([]),
  state: { user: USER },
  status: 404,
  body: undefined as unknown,
});

const putContext = (options: ContextOptions = {}) =>
  makeContext({ params: { id: '3', n: '1' }, type: 'application/octet-stream', ...options });

describe('handle', () => {
  it('maps a PluginError to the status and the error body', async () => {
    const ctx = makeContext();

    await handle(ctx, async () => {
      throw conflict('missing parts', { missingParts: [0] });
    });

    expect(ctx.status).toBe(409);
    expect(ctx.body).toEqual({
      data: null,
      error: {
        status: 409,
        name: 'PluginError',
        message: 'missing parts',
        details: { missingParts: [0] },
      },
    });
  });

  it('rethrows any other error', async () => {
    const ctx = makeContext();
    const error = new Error('disk full');

    await expect(
      handle(ctx, async () => {
        throw error;
      })
    ).rejects.toBe(error);
    expect(ctx.body).toBeUndefined();
  });
});

describe('uploads controller', () => {
  it('is registered as uploads', () => {
    expect(controllers.uploads).toBe(uploadsController);
  });

  it('opens an upload for the admin user', async () => {
    const { controller, service, strapi } = setup();
    const body = { assetId: 1, filename: 'a.mov', bytes: 10, mime: 'video/quicktime' };
    const ctx = makeContext({ body: { ...body, user: { id: 1 }, extra: true } });

    await controller.open(ctx);

    expect(strapi.plugin).toHaveBeenCalledWith('sequences-video-kit');
    expect(service.open).toHaveBeenCalledWith({ ...body, user: USER });
    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({ uploadId: 3, partBytes: 4, parts: 3 });
  });

  it('passes an open without a body to the service', async () => {
    const { controller, service } = setup();

    await controller.open(makeContext());

    expect(service.open).toHaveBeenCalledWith({ user: USER });
  });

  it('passes the raw request through on PUT and answers 204', async () => {
    const { controller, service } = setup();
    const ctx = putContext();

    await controller.putPart(ctx);

    expect(service.putPart).toHaveBeenCalledTimes(1);
    const [id, n, stream, headers] = service.putPart.mock.calls[0];
    expect([id, n]).toEqual([3, 1]);
    expect(stream).toBe(ctx.req);
    expect(headers).toBe(ctx.request.headers);
    expect(ctx.status).toBe(204);
    expect(ctx.body).toBeUndefined();
  });

  it.each(['application/json', 'multipart/form-data', 'text/plain', ''])(
    'rejects a PUT of content type %j with 415',
    async (type) => {
      const { controller, service } = setup();
      const ctx = putContext({ type });

      await controller.putPart(ctx);

      expect(ctx.status).toBe(415);
      expect(ctx.body).toMatchObject({ data: null, error: { status: 415 } });
      expect(service.putPart).not.toHaveBeenCalled();
    }
  );

  it('turns a PluginError of the service into the response', async () => {
    const { controller, service } = setup();
    service.putPart.mockRejectedValue(notFound('upload 3 not found'));
    const ctx = putContext();

    await controller.putPart(ctx);

    expect(ctx.status).toBe(404);
    expect(ctx.body).toEqual({
      data: null,
      error: { status: 404, name: 'PluginError', message: 'upload 3 not found' },
    });
  });

  it('answers get with 200', async () => {
    const { controller, service } = setup();
    const ctx = makeContext({ params: { id: '3' } });

    await controller.get(ctx);

    expect(service.get).toHaveBeenCalledWith(3);
    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({ status: 'open', bytes: 10, partBytes: 4, receivedParts: [1] });
  });

  it('answers complete with 202', async () => {
    const { controller, service } = setup();
    const ctx = makeContext({ params: { id: '3' } });

    await controller.complete(ctx);

    expect(service.complete).toHaveBeenCalledWith(3);
    expect(ctx.status).toBe(202);
    expect(ctx.body).toEqual({ status: 'assembled' });
  });

  it('answers abort with 204', async () => {
    const { controller, service } = setup();
    const ctx = makeContext({ params: { id: '3' } });

    await controller.abort(ctx);

    expect(service.abort).toHaveBeenCalledWith(3);
    expect(ctx.status).toBe(204);
    expect(ctx.body).toBeUndefined();
  });

  it.each(['abc', '1.5', '-1', '1e3', '0x1', ' 1', '', '9'.repeat(20)])(
    'rejects the id or part number %j with 400',
    async (value) => {
      const { controller, service } = setup();
      const cases = [
        [controller.get, makeContext({ params: { id: value } })],
        [controller.complete, makeContext({ params: { id: value } })],
        [controller.abort, makeContext({ params: { id: value } })],
        [controller.putPart, putContext({ params: { id: value, n: '0' } })],
        [controller.putPart, putContext({ params: { id: '3', n: value } })],
      ] as const;

      for (const [action, ctx] of cases) {
        await action(ctx);
        expect(ctx.status).toBe(400);
      }
      for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled();
    }
  );
});

describe('upload routes', () => {
  it('guards the five routes with the manage action', () => {
    const policies = [
      'admin::isAuthenticatedAdmin',
      { name: 'admin::hasPermissions', config: { actions: [ACTION_MANAGE] } },
    ];

    expect(routes.type).toBe('admin');
    expect(routes.routes.filter((route: { handler: string }) => route.handler.startsWith('uploads.'))).toEqual(
      [
        ['POST', '/uploads', 'uploads.open'],
        ['PUT', '/uploads/:id/parts/:n', 'uploads.putPart'],
        ['GET', '/uploads/:id', 'uploads.get'],
        ['POST', '/uploads/:id/complete', 'uploads.complete'],
        ['DELETE', '/uploads/:id', 'uploads.abort'],
      ].map(([method, path, handler]) => ({ method, path, handler, config: { policies } }))
    );
  });
});
