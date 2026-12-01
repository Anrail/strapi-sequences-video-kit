import { describe, expect, it, vi } from 'vitest';

import { ACTION_SETTINGS, JOB_UID } from '../server/src/constants';
import adminController from '../server/src/controllers/admin';
import { DEFAULT_SETTINGS, type Settings } from '../server/src/core/settings';
import adminRoutes from '../server/src/routes/admin';
import settingsService from '../server/src/services/settings';
import { makeStrapi } from './helpers/strapi';

const defaults = (): Settings => structuredClone(DEFAULT_SETTINGS);

/** The defaults with one change. */
const changed = (change: (settings: Settings) => void): Settings => {
  const settings = defaults();
  change(settings);
  return settings;
};

const setup = () => {
  const { strapi, services, query } = makeStrapi();
  // Keeps the value as the plugin store does: as JSON, over restarts of the service.
  let stored: string | undefined;
  const store = {
    get: vi.fn(async (_query: unknown) => (stored === undefined ? null : JSON.parse(stored))),
    set: vi.fn(async ({ value }: { key: string; value: unknown }) => {
      stored = JSON.stringify(value);
    }),
  };
  strapi.store = vi.fn(() => store);
  const runner = {
    enqueue: vi.fn(),
    retry: vi.fn(),
    cancel: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
    wake: vi.fn(),
  };
  Object.assign(services, { settings: settingsService({ strapi }), runner });
  return { strapi, store, runner, query, controller: adminController({ strapi }) };
};

const makeContext = (body?: unknown) => ({
  params: {},
  query: {},
  request: { body },
  state: { user: { id: 7 } },
  status: 404,
  body: undefined as any,
});

describe('PUT /settings route', () => {
  it('needs the settings action', () => {
    expect(adminRoutes.routes).toContainEqual({
      method: 'PUT',
      path: '/settings',
      handler: 'admin.updateSettings',
      config: {
        policies: [
          'admin::isAuthenticatedAdmin',
          { name: 'admin::hasPermissions', config: { actions: [ACTION_SETTINGS] } },
        ],
      },
    });
  });
});

describe('updateSettings', () => {
  it('moves the queued jobs to a new processorMode and wakes the runner', async () => {
    const { controller, query, runner } = setup();
    const jobs = [
      { id: 1, status: 'queued', mode: 'server' },
      { id: 2, status: 'queued', mode: 'server' },
      { id: 3, status: 'encoding', mode: 'server' },
      { id: 4, status: 'claimed', mode: 'remote' },
      { id: 5, status: 'done', mode: 'server' },
    ];
    for (const row of jobs) await query(JOB_UID).create({ data: row });
    const ctx = makeContext({ ...defaults(), processorMode: 'local-cli' });

    await controller.updateSettings(ctx);

    expect(ctx.status).toBe(200);
    expect(query(JOB_UID).updateMany).toHaveBeenCalledWith({
      where: { status: 'queued' },
      data: { mode: 'local-cli' },
    });
    const modes = await query(JOB_UID).findMany({ orderBy: { id: 'asc' } });
    expect(modes.map((row: any) => row.mode)).toEqual([
      'local-cli',
      'local-cli',
      'server',
      'remote',
      'server',
    ]);
    expect(runner.wake).toHaveBeenCalledTimes(1);
  });

  it('leaves the jobs alone when the processorMode does not change', async () => {
    const { controller, query, runner } = setup();
    const ctx = makeContext({ ...defaults(), chunkBytes: 524288 });

    await controller.updateSettings(ctx);

    expect(query(JOB_UID).updateMany).not.toHaveBeenCalled();
    expect(runner.wake).not.toHaveBeenCalled();
  });

  it('saves and answers the parsed settings', async () => {
    const { controller, store } = setup();
    const ctx = makeContext({ chunkBytes: 524288, unknown: 'dropped' });
    const expected = { ...defaults(), chunkBytes: 524288 };

    await controller.updateSettings(ctx);

    expect(ctx.status).toBe(200);
    expect(ctx.body).toEqual({ data: expected });
    expect(store.set).toHaveBeenCalledWith({ key: 'settings', value: expected });
  });

  it('accepts a preset id of 48 characters', async () => {
    const { controller } = setup();
    const ctx = makeContext(changed((s) => (s.sequencePresets[0].id = 'a'.repeat(48))));

    await controller.updateSettings(ctx);

    expect(ctx.status).toBe(200);
  });

  it('accepts one enabled preset with one enabled codec', async () => {
    const { controller } = setup();
    const ctx = makeContext(
      changed((s) => {
        for (const preset of s.sequencePresets) preset.enabled = false;
        s.sequencePresets[2].enabled = true;
        s.sequencePresets[2].h264.enabled = false;
      })
    );

    await controller.updateSettings(ctx);

    expect(ctx.status).toBe(200);
  });

  it.each<[string, string, Settings]>([
    [
      'an odd maxWidth',
      'sequencePresets[0].maxWidth',
      changed((s) => (s.sequencePresets[0].maxWidth = 721)),
    ],
    ['a duplicate id', 'sequencePresets[1].id', changed((s) => (s.sequencePresets[1].id = '720'))],
    ['crf 60', 'sequencePresets[0].h264.crf', changed((s) => (s.sequencePresets[0].h264.crf = 60))],
    ['chunkBytes 1000', 'chunkBytes', changed((s) => (s.chunkBytes = 1000))],
    [
      'an id of 49 characters',
      'sequencePresets[0].id',
      changed((s) => (s.sequencePresets[0].id = 'a'.repeat(49))),
    ],
    [
      'no enabled preset',
      'sequencePresets',
      changed((s) => {
        for (const preset of s.sequencePresets) preset.enabled = false;
      }),
    ],
    [
      'no enabled codec in an enabled preset',
      'sequencePresets',
      changed((s) => {
        for (const preset of s.sequencePresets) {
          preset.h264.enabled = false;
          preset.h265.enabled = false;
        }
      }),
    ],
    ['an empty preset list', 'sequencePresets', changed((s) => (s.sequencePresets = []))],
  ])('answers 400 for %s', async (_case, field, input) => {
    const { controller, store } = setup();
    const ctx = makeContext(input);

    await controller.updateSettings(ctx);

    expect(ctx.status).toBe(400);
    expect(ctx.body).toEqual({
      data: null,
      error: {
        status: 400,
        name: 'PluginError',
        message: expect.stringContaining(`${field} `),
        details: { errors: [expect.stringContaining(`${field} `)] },
      },
    });
    expect(store.set).not.toHaveBeenCalled();
  });

  it('answers 400 without a body object', async () => {
    const { controller, store } = setup();
    const ctx = makeContext();

    await controller.updateSettings(ctx);

    expect(ctx.status).toBe(400);
    expect(store.set).not.toHaveBeenCalled();
  });

  it('never calls the runner or the job query', async () => {
    const { controller, runner, query, strapi } = setup();

    await controller.updateSettings(
      makeContext(changed((s) => (s.sequencePresets[0].h264.crf = 20)))
    );
    await controller.updateSettings(makeContext({ chunkBytes: 1000 }));

    for (const method of [...Object.values(runner), ...Object.values(query(JOB_UID))]) {
      expect(method).not.toHaveBeenCalled();
    }
    expect(strapi.db.query).not.toHaveBeenCalled();
  });

  it('keeps the value for a fresh service with an empty cache', async () => {
    const { controller, strapi, store } = setup();
    const input = changed((s) => {
      s.sequencePresets[0].h264.crf = 20;
      s.snippets.sequence = '<Scroller slug="{{slug}}" />';
    });

    await controller.updateSettings(makeContext(input));
    const fresh = settingsService({ strapi });

    expect(await fresh.get()).toEqual(input);
    // One read of `set` (the mode before the write) and one of the fresh service.
    expect(store.get).toHaveBeenCalledTimes(2);
  });
});
