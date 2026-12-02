import { describe, expect, it, vi } from 'vitest';

import controllers from '../server/src/controllers';
import adminController from '../server/src/controllers/admin';
import { badRequest, conflict, notFound } from '../server/src/errors';
import { makeStrapi } from './helpers/strapi';

const USER = { id: 7 };

const setup = () => {
  const { strapi, services } = makeStrapi();
  const assets = {
    list: vi.fn(async (_input: unknown) => ({ results: [], pagination: { total: 0 } })),
    create: vi.fn(async (_input: unknown, _user: unknown) => ({ id: 3, slug: 'about' })),
    get: vi.fn(async (_id: number) => ({ id: 3 })),
    update: vi.fn(async (_id: number, _input: unknown) => ({ id: 3, title: 'New' })),
    remove: vi.fn(async (_id: number) => {}),
    generateSlug: vi.fn(async (_input: unknown) => ({ slug: 'about-2' })),
    checkSlug: vi.fn(async (_input: unknown) => ({ isAvailable: false, suggestion: 'about-2' })),
  };
  const runner = {
    retry: vi.fn(async (_id: number) => {}),
    cancel: vi.fn(async (_id: number) => {}),
  };
  const status = { status: vi.fn(async () => ({ protocolOk: true })) };
  const settings = { get: vi.fn(async () => ({ chunkBytes: 1 })) };
  Object.assign(services, { assets, runner, status, settings });
  return { controller: adminController({ strapi }), assets, runner };
};

interface ContextOptions {
  params?: Record<string, string>;
  query?: Record<string, unknown>;
  body?: unknown;
}

const makeContext = ({ params = {}, query = {}, body }: ContextOptions = {}) => ({
  params,
  query,
  request: { body },
  state: { user: USER },
  status: 404,
  body: undefined as unknown,
});

describe('admin controller', () => {
  it('is registered as admin', () => {
    expect(controllers.admin).toBe(adminController);
  });

  it('answers the status and the settings', async () => {
    const { controller } = setup();
    const status = makeContext();
    const settings = makeContext();

    await controller.status(status);
    await controller.getSettings(settings);

    expect(status).toMatchObject({ status: 200, body: { data: { protocolOk: true } } });
    expect(settings).toMatchObject({ status: 200, body: { data: { chunkBytes: 1 } } });
  });

  it('lists the assets for the query', async () => {
    const { controller, assets } = setup();
    const query = { kind: 'stream', status: 'ready', outdated: 'true', page: '2', pageSize: '5' };
    const ctx = makeContext({ query: { ...query, other: 'x' } });

    await controller.listAssets(ctx);

    expect(assets.list).toHaveBeenCalledWith(query);
    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({ data: { results: [], pagination: { total: 0 } } });
  });

  it('creates an asset for the admin user and answers 201', async () => {
    const { controller, assets } = setup();
    const body = { kind: 'sequence', title: 'About' };
    const ctx = makeContext({ body });

    await controller.createAsset(ctx);

    expect(assets.create).toHaveBeenCalledWith(body, USER);
    expect(ctx.status).toBe(201);
    expect(ctx.body).toEqual({ data: { id: 3, slug: 'about' } });
  });

  it('passes an empty input when there is no body', async () => {
    const { controller, assets } = setup();

    await controller.createAsset(makeContext());
    await controller.updateAsset(makeContext({ params: { id: '3' } }));

    expect(assets.create).toHaveBeenCalledWith({}, USER);
    expect(assets.update).toHaveBeenCalledWith(3, {});
  });

  it('reads, updates and deletes an asset', async () => {
    const { controller, assets } = setup();
    const params = { id: '3' };
    const get = makeContext({ params });
    const update = makeContext({ params, body: { title: 'New' } });
    const remove = makeContext({ params });

    await controller.getAsset(get);
    await controller.updateAsset(update);
    await controller.deleteAsset(remove);

    expect(assets.get).toHaveBeenCalledWith(3, '');
    expect(get).toMatchObject({ status: 200, body: { data: { id: 3 } } });
    expect(assets.update).toHaveBeenCalledWith(3, { title: 'New' });
    expect(update).toMatchObject({ status: 200, body: { data: { id: 3, title: 'New' } } });
    expect(assets.remove).toHaveBeenCalledWith(3);
    expect(remove.status).toBe(204);
    expect(remove.body).toBeUndefined();
  });

  it('generates a slug and checks one', async () => {
    const { controller, assets } = setup();
    const generate = makeContext({ body: { title: 'About' } });
    const check = makeContext({ body: { slug: 'about' } });

    await controller.generateSlug(generate);
    await controller.checkSlug(check);

    expect(assets.generateSlug).toHaveBeenCalledWith({ title: 'About' });
    expect(generate).toMatchObject({ status: 200, body: { data: { slug: 'about-2' } } });
    expect(assets.checkSlug).toHaveBeenCalledWith({ slug: 'about' });
    expect(check).toMatchObject({
      status: 200,
      body: { data: { isAvailable: false, suggestion: 'about-2' } },
    });
  });

  it('passes an empty input to the slug actions when there is no body', async () => {
    const { controller, assets } = setup();
    assets.generateSlug.mockRejectedValueOnce(badRequest('title is wrong'));
    assets.checkSlug.mockRejectedValueOnce(badRequest('slug is wrong'));
    const generate = makeContext();
    const check = makeContext();

    await controller.generateSlug(generate);
    await controller.checkSlug(check);

    expect(assets.generateSlug).toHaveBeenCalledWith({});
    expect(assets.checkSlug).toHaveBeenCalledWith({});
    expect(generate.status).toBe(400);
    expect(check.status).toBe(400);
  });

  it('answers 409 when the frame rate cannot change and 400 for bad overrides', async () => {
    const { controller, assets } = setup();
    assets.update.mockRejectedValueOnce(
      conflict('the frame rate is locked: asset 3 has published variants')
    );
    assets.update.mockRejectedValueOnce(
      badRequest('overrides.fps must be an integer from 1 to 60')
    );
    const body = { overrides: { fps: 24 } };
    const locked = makeContext({ params: { id: '3' }, body });
    const invalid = makeContext({ params: { id: '3' }, body });

    await controller.updateAsset(locked);
    await controller.updateAsset(invalid);

    expect(locked.status).toBe(409);
    expect(invalid.status).toBe(400);
    expect(assets.update).toHaveBeenCalledWith(3, body);
  });

  it.each([
    ['retryJob', 'retry'],
    ['cancelJob', 'cancel'],
  ] as const)('%s calls the runner', async (action, method) => {
    const { controller, runner } = setup();
    const ctx = makeContext({ params: { id: '9' } });

    await controller[action](ctx);

    expect(runner[method]).toHaveBeenCalledWith(9);
    expect(ctx).toMatchObject({ status: 200, body: { data: { id: 9 } } });
  });

  it.each([
    ['createAsset', 'create', badRequest('title is wrong'), 400],
    ['getAsset', 'get', notFound('asset 3 not found'), 404],
    ['createAsset', 'create', conflict('the slug is used'), 409],
  ] as const)('%s maps a PluginError to its status', async (action, method, error, status) => {
    const { controller, assets } = setup();
    assets[method].mockRejectedValueOnce(error);
    const ctx = makeContext({ params: { id: '3' } });

    await controller[action](ctx);

    expect(ctx.status).toBe(status);
    expect(ctx.body).toMatchObject({ data: null, error: { status, message: error.message } });
  });

  it.each(['abc', '1.5', '-1', '1e3', '', '9'.repeat(20)])(
    'rejects the id %j with 400',
    async (id) => {
      const { controller, assets, runner } = setup();
      const actions = [
        controller.getAsset,
        controller.updateAsset,
        controller.deleteAsset,
        controller.retryJob,
        controller.cancelJob,
      ];

      for (const action of actions) {
        const ctx = makeContext({ params: { id } });
        await action(ctx);
        expect(ctx.status).toBe(400);
      }
      for (const method of [...Object.values(assets), ...Object.values(runner)]) {
        expect(method).not.toHaveBeenCalled();
      }
    }
  );
});
