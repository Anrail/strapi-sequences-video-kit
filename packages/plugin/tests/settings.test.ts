import { describe, expect, it, vi } from 'vitest';

import { PLUGIN_ID } from '../server/src/constants';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../server/src/core/settings';
import services from '../server/src/services';
import settingsService from '../server/src/services/settings';
import { makeStrapi } from './helpers/strapi';

const EXPECTED_DEFAULTS = {
  processorMode: 'server',
  sequencePresets: [
    {
      id: '720',
      maxWidth: 720,
      gop: 12,
      enabled: true,
      h264: { enabled: true, crf: 23 },
      h265: { enabled: false, crf: 27 },
    },
    {
      id: '1280',
      maxWidth: 1280,
      gop: 12,
      enabled: true,
      h264: { enabled: true, crf: 23 },
      h265: { enabled: false, crf: 27 },
    },
    {
      id: '1920',
      maxWidth: 1920,
      gop: 12,
      enabled: true,
      h264: { enabled: true, crf: 23 },
      h265: { enabled: true, crf: 27 },
    },
    {
      id: '2560',
      maxWidth: 2560,
      gop: 12,
      enabled: false,
      h264: { enabled: true, crf: 23 },
      h265: { enabled: true, crf: 27 },
    },
  ],
  chunkBytes: 1048576,
  fallback: { maxWidth: 720, crf: 26 },
  streamLadder: [
    { height: 360, crf: 27, maxrateKbps: 700 },
    { height: 480, crf: 26, maxrateKbps: 1200 },
    { height: 720, crf: 24, maxrateKbps: 2800 },
    { height: 1080, crf: 23, maxrateKbps: 5000 },
  ],
  streamSmallHeight: 480,
  sequenceFps: 30,
  streamMaxFps: 30,
  snippets: {
    sequence: '<CommonVideoScroller slug="{{slug}}" section=".your-section" />',
    stream: `<StreamVideo :source="await useStreamVideo('{{slug}}')" />`,
  },
};

const defaults = (): Settings => structuredClone(DEFAULT_SETTINGS);

const errorsOf = (input: unknown): string[] => {
  const result = parseSettings(input);
  return 'errors' in result ? result.errors : [];
};

const withPreset = (patch: Record<string, unknown>) => {
  const { sequencePresets } = defaults();
  Object.assign(sequencePresets[0], patch);
  return { sequencePresets };
};

const rungs = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    height: 240 + index * 120,
    crf: 24,
    maxrateKbps: 1000,
  }));

describe('DEFAULT_SETTINGS', () => {
  it('equals the defaults of spec 3.2', () => {
    expect(DEFAULT_SETTINGS).toEqual(EXPECTED_DEFAULTS);
  });
});

describe('parseSettings', () => {
  it('fills every missing key with its default', () => {
    expect(parseSettings({})).toEqual({ ok: true, settings: EXPECTED_DEFAULTS });
  });

  it('keeps the given keys', () => {
    const result = parseSettings({ processorMode: 'remote', chunkBytes: 262144 });

    expect(result).toEqual({
      ok: true,
      settings: { ...EXPECTED_DEFAULTS, processorMode: 'remote', chunkBytes: 262144 },
    });
  });

  it('does not share objects with the defaults', () => {
    const result = parseSettings({});

    if (!('settings' in result)) throw new Error('expected settings');
    result.settings.sequencePresets[0].h264.crf = 1;
    expect(DEFAULT_SETTINGS).toEqual(EXPECTED_DEFAULTS);
  });

  it.each([
    [{ processorMode: 'local-cli' }],
    [{ chunkBytes: 16777216 }],
    [{ streamLadder: rungs(1) }],
    [{ streamLadder: rungs(6) }],
    [withPreset({ maxWidth: 320 })],
    [withPreset({ maxWidth: 3840 })],
    [withPreset({ h264: { enabled: true, crf: 0 } })],
    [withPreset({ h265: { enabled: true, crf: 51 } })],
    [withPreset({ gop: 1 })],
  ])('accepts %j', (input) => {
    expect(parseSettings(input).ok).toBe(true);
  });

  it('rejects a duplicate preset id', () => {
    const { sequencePresets } = defaults();
    sequencePresets[1].id = '720';

    expect(parseSettings({ sequencePresets }).ok).toBe(false);
    expect(errorsOf({ sequencePresets })).toEqual([
      expect.stringContaining('sequencePresets[1].id'),
    ]);
  });

  it.each([
    ['sequencePresets[0].maxWidth', withPreset({ maxWidth: 721 })],
    ['sequencePresets[0].maxWidth', withPreset({ maxWidth: 318 })],
    ['sequencePresets[0].maxWidth', withPreset({ maxWidth: 3842 })],
    ['sequencePresets[0].id', withPreset({ id: '../720' })],
    ['sequencePresets[0].gop', withPreset({ gop: 0 })],
    ['sequencePresets[0].enabled', withPreset({ enabled: 'yes' })],
    ['sequencePresets[0].h264.crf', withPreset({ h264: { enabled: true, crf: 60 } })],
    ['sequencePresets[0].h265.crf', withPreset({ h265: { enabled: true, crf: -1 } })],
    ['sequencePresets[0].h265.enabled', withPreset({ h265: { crf: 27 } })],
    ['sequencePresets[0].h264', withPreset({ h264: null })],
    ['sequencePresets[0]', { sequencePresets: [null] }],
    ['sequencePresets', { sequencePresets: {} }],
    ['chunkBytes', { chunkBytes: 1000 }],
    ['chunkBytes', { chunkBytes: 16777217 }],
    ['fallback.maxWidth', { fallback: { maxWidth: 721, crf: 26 } }],
    ['fallback.crf', { fallback: { maxWidth: 720, crf: 60 } }],
    ['fallback', { fallback: null }],
    ['streamLadder', { streamLadder: rungs(7) }],
    ['streamLadder', { streamLadder: [] }],
    ['streamLadder[1].height', { streamLadder: [rungs(1)[0], rungs(1)[0]] }],
    ['streamLadder[0].height', { streamLadder: [{ height: 481, crf: 24, maxrateKbps: 1000 }] }],
    ['streamLadder[0].crf', { streamLadder: [{ height: 480, crf: 52, maxrateKbps: 1000 }] }],
    ['streamLadder[0].maxrateKbps', { streamLadder: [{ height: 480, crf: 24 }] }],
    ['streamSmallHeight', { streamSmallHeight: 0 }],
    ['streamMaxFps', { streamMaxFps: 121 }],
    ['sequenceFps', { sequenceFps: 0 }],
    ['sequenceFps', { sequenceFps: 61 }],
    ['sequenceFps', { sequenceFps: 29.5 }],
    ['sequenceFps', { sequenceFps: '30' }],
    ['processorMode', { processorMode: 'cloud' }],
    ['snippets.sequence', { snippets: { sequence: 1, stream: '' } }],
    ['snippets.stream', { snippets: { sequence: '' } }],
    ['snippets', { snippets: 'text' }],
  ])('names %s when it rejects it', (field, input) => {
    expect(parseSettings(input).ok).toBe(false);
    expect(errorsOf(input)).toEqual([expect.stringContaining(`${field} `)]);
  });

  it('defaults sequenceFps to 30 and accepts 1 and 60', () => {
    expect(DEFAULT_SETTINGS.sequenceFps).toBe(30);
    expect(errorsOf({ sequenceFps: 1 })).toEqual([]);
    expect(errorsOf({ sequenceFps: 60 })).toEqual([]);
    expect(errorsOf({ sequenceFps: 0 })).toEqual(['sequenceFps must be an integer from 1 to 60']);
  });

  it.each([[null], [undefined], ['server'], [[]]])('rejects %j as a whole', (input) => {
    expect(errorsOf(input)).toEqual(['settings must be an object']);
  });
});

describe('settings service', () => {
  const setup = (stored: unknown) => {
    const { strapi, services: registry } = makeStrapi();
    registry.runner = { wake: vi.fn() };
    const store = {
      get: vi.fn(async (_query: unknown) => stored),
      set: vi.fn(async (_query: unknown) => {}),
    };
    strapi.store = vi.fn(() => store);
    return { strapi, store, service: settingsService({ strapi }) };
  };

  it('is registered as settings', () => {
    expect(services.settings).toBe(settingsService);
  });

  it('reads the plugin store once for two gets', async () => {
    const stored = { ...defaults(), processorMode: 'remote' };
    const { strapi, store, service } = setup(stored);

    expect(await service.get()).toEqual(stored);
    expect(await service.get()).toEqual(stored);

    expect(strapi.store).toHaveBeenCalledWith({ type: 'plugin', name: PLUGIN_ID });
    expect(store.get).toHaveBeenCalledTimes(1);
    expect(store.get).toHaveBeenCalledWith({ key: 'settings' });
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  it.each([[null], [undefined]])('uses the defaults without a warning for %s', async (stored) => {
    const { strapi, service } = setup(stored);

    expect(await service.get()).toEqual(EXPECTED_DEFAULTS);
    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  it('falls back to the defaults with one warning on invalid stored data', async () => {
    const { strapi, service } = setup({ chunkBytes: 1000 });

    expect(await service.get()).toEqual(EXPECTED_DEFAULTS);
    expect(await service.get()).toEqual(EXPECTED_DEFAULTS);

    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
    expect(strapi.log.warn).toHaveBeenCalledWith(expect.stringContaining('chunkBytes'));
  });

  it('validates, writes and caches on set', async () => {
    const { store, service } = setup(null);
    await service.get();
    const expected = { ...EXPECTED_DEFAULTS, processorMode: 'local-cli' };

    expect(await service.set({ processorMode: 'local-cli' })).toEqual(expected);
    expect(await service.get()).toEqual(expected);

    expect(store.set).toHaveBeenCalledWith({ key: 'settings', value: expected });
    expect(store.get).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid input with status 400 and writes nothing', async () => {
    const { store, service } = setup(null);

    await expect(service.set({ chunkBytes: 1000 })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('chunkBytes'),
      details: { errors: [expect.stringContaining('chunkBytes')] },
    });

    expect(store.set).not.toHaveBeenCalled();
    expect(await service.get()).toEqual(EXPECTED_DEFAULTS);
  });

  it('keeps the value of a set that overtakes a running get', async () => {
    const { store, service } = setup(null);
    let release: (value: unknown) => void = () => {};
    store.get.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));

    const pending = service.get();
    await service.set({ processorMode: 'remote' });
    release(null);

    expect((await pending).processorMode).toBe('remote');
    expect((await service.get()).processorMode).toBe('remote');
  });
});
