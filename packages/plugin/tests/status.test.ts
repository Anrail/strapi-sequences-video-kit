import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import type { PluginConfig } from '../server/src/config';
import services from '../server/src/services';
import statusService, { type ExecFile } from '../server/src/services/status';
import { makeStrapi } from './helpers/strapi';

const REPORT = {
  processor: '0.1.0',
  protocol: { min: 1, max: 1 },
  ffmpeg: '7.1',
  ffprobe: '7.1',
  encoders: { libx264: true, libx265: true, aac: true },
  node: '22.0.0',
};

const NO_ENCODERS = { libx264: false, libx265: false, aac: false };

type Reply = { error?: Error | null; stdout?: string; stderr?: string };

const fakeExecFile = (reply: Reply = { stdout: JSON.stringify(REPORT) }) =>
  vi.fn<ExecFile>((_file, _args, _options, callback) => {
    callback(reply.error ?? null, reply.stdout ?? '', reply.stderr ?? '');
  });

const exitError = (code: number | string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`Command failed (${code})`), { code, ...extra });

interface Setup {
  pluginConfig?: Partial<PluginConfig>;
  serverUrl?: string;
  /** The origin of the request the status is asked in. */
  origin?: string;
  upload?: Record<string, unknown>;
  execFile?: ReturnType<typeof fakeExecFile>;
}

const setup = ({
  pluginConfig,
  serverUrl,
  origin,
  upload,
  execFile = fakeExecFile(),
}: Setup = {}) => {
  const {
    strapi,
    services: registry,
    storeValues,
  } = makeStrapi({
    pluginConfig: { processorCommand: ['node', 'svk.js'], ...pluginConfig },
    serverUrl,
  });
  if (origin) strapi.requestContext = { get: () => ({ request: { origin } }) };
  const get = strapi.config.get.getMockImplementation();
  strapi.config.get.mockImplementation((path: string) =>
    path === 'plugin::upload' ? upload : get(path)
  );
  strapi.dirs = { app: { root: resolve(__dirname, '..') } };
  registry.settings = { get: vi.fn(async () => ({ processorMode: 'local-cli' })) };

  let time = 1000000;
  const service = statusService({ strapi, execFile, now: () => time });
  const advance = (ms: number) => {
    time += ms;
  };
  return { service, execFile, advance, storeValues };
};

describe('status service', () => {
  it('is registered as status', () => {
    expect(services.status).toBe(statusService);
  });

  it('runs svk doctor with the configured ffmpeg paths', async () => {
    const { service, execFile } = setup({
      pluginConfig: { ffmpegPath: '/opt/ffmpeg', ffprobePath: '/opt/ffprobe' },
    });

    await service.status();

    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledWith(
      'node',
      ['svk.js', 'doctor', '--json'],
      expect.objectContaining({
        timeout: 15000,
        env: expect.objectContaining({
          ...process.env,
          SVK_FFMPEG: '/opt/ffmpeg',
          SVK_FFPROBE: '/opt/ffprobe',
        }),
      }),
      expect.any(Function)
    );
  });

  it('fills the status from the doctor report', async () => {
    const { service } = setup({ upload: { sizeLimit: 5000000000, provider: 'uni-storage' } });

    expect(await service.status()).toEqual({
      processorMode: 'local-cli',
      processor: {
        ok: true,
        command: ['node', 'svk.js'],
        version: '0.1.0',
        protocol: { min: 1, max: 1 },
      },
      protocolOk: true,
      ffmpeg: { ok: true, version: '7.1' },
      ffprobe: { ok: true, version: '7.1' },
      encoders: { libx264: true, libx265: true, aac: true },
      workDir: {
        path: null,
        ok: false,
        reason: 'workDir is not configured (set SVK_WORK_DIR)',
      },
      sizeLimit: 5000000000,
      maxMasterBytes: 4294967296,
      provider: 'uni-storage',
      lastWorker: null,
      serverUrl: '',
    });
  });

  it('answers server.url as the address for the worker, without a trailing slash', async () => {
    const { service } = setup({
      serverUrl: 'https://cms.example.com/',
      origin: 'http://localhost:1337',
    });

    expect((await service.status()).serverUrl).toBe('https://cms.example.com');
  });

  it('falls back to the origin of the request when server.url is empty', async () => {
    const { service } = setup({ serverUrl: '', origin: 'http://localhost:1337' });

    expect((await service.status()).serverUrl).toBe('http://localhost:1337');
  });

  it('returns the last worker of the plugin store', async () => {
    const { service, storeValues } = setup();
    const worker = { processorId: 'dev-pc', processor: '0.1.0', at: '2026-12-01T10:00:00.000Z' };
    storeValues.set('worker', worker);

    expect((await service.status()).lastWorker).toEqual(worker);
  });

  it('returns a null lastWorker when none was recorded', async () => {
    const { service } = setup();

    expect((await service.status()).lastWorker).toBeNull();
  });

  it.each([[undefined], [{}]])(
    'defaults sizeLimit and provider for an upload config of %j',
    async (upload) => {
      const { service } = setup({ upload });

      const status = await service.status();

      expect(status.sizeLimit).toBe(1000000000);
      expect(status.provider).toBe('local');
    }
  );

  it.each([
    [{ min: 2, max: 3 }, false],
    [{ min: 0, max: 0 }, false],
    [{ min: 0, max: 1 }, true],
    [{ min: 1, max: 4 }, true],
  ])('sets protocolOk for a processor of %j to %s', async (protocol, expected) => {
    const stdout = JSON.stringify({ ...REPORT, protocol });
    const { service } = setup({ execFile: fakeExecFile({ stdout }) });

    expect((await service.status()).protocolOk).toBe(expected);
  });

  it('checks the working directory against the app root', async () => {
    const outside = await setup({
      pluginConfig: { workDir: resolve(__dirname, '..', '..') },
    }).service.status();
    const inside = await setup({ pluginConfig: { workDir: __dirname } }).service.status();

    expect(outside.workDir).toEqual({
      path: resolve(__dirname, '..', '..'),
      ok: true,
      freeBytes: expect.any(Number),
    });
    expect(inside.workDir).toEqual({
      path: __dirname,
      ok: false,
      reason: `workDir ${__dirname} is inside the project directory`,
    });
  });

  it('parses the report of a doctor that exits non-zero without ffmpeg', async () => {
    const stdout = JSON.stringify({
      ...REPORT,
      ffmpeg: null,
      ffprobe: null,
      encoders: NO_ENCODERS,
    });
    const { service } = setup({ execFile: fakeExecFile({ error: exitError(1), stdout }) });

    const status = await service.status();

    expect(status.processor).toEqual({
      ok: true,
      command: ['node', 'svk.js'],
      version: '0.1.0',
      protocol: { min: 1, max: 1 },
    });
    expect(status.protocolOk).toBe(true);
    expect(status.ffmpeg).toEqual({ ok: false });
    expect(status.ffprobe).toEqual({ ok: false });
    expect(status.encoders).toEqual(NO_ENCODERS);
  });

  it('accepts the ok, problems and server fields of a newer doctor', async () => {
    const stdout = JSON.stringify({
      ...REPORT,
      ok: false,
      problems: ['SVK_TOKEN is not set'],
      server: { ok: false, url: 'http://localhost:1337', error: 'SVK_TOKEN is not set' },
    });
    const { service } = setup({ execFile: fakeExecFile({ error: exitError(3), stdout }) });

    const status = await service.status();

    expect(status.processor.ok).toBe(true);
    expect(status.ffmpeg.ok).toBe(true);
  });

  const failures: [string, Reply, string][] = [
    [
      'a command that cannot start',
      { error: exitError('ENOENT') },
      'svk doctor failed: Command failed (ENOENT)',
    ],
    [
      'a non-zero exit without a report',
      { error: exitError(1), stderr: "Cannot find module 'svk.js'\n" },
      "svk doctor failed: Cannot find module 'svk.js'",
    ],
    [
      'a timeout',
      { error: exitError('', { killed: true }), stdout: JSON.stringify(REPORT) },
      'svk doctor timed out after 15 s',
    ],
    ['invalid JSON', { stdout: 'svk 0.1.0' }, 'svk doctor did not print a JSON report'],
    ['JSON that is no report', { stdout: '{}' }, 'svk doctor did not print a JSON report'],
    ['a JSON null', { stdout: 'null' }, 'svk doctor did not print a JSON report'],
  ];

  it.each(failures)('reports %s without throwing', async (_case, reply, error) => {
    const { service } = setup({ execFile: fakeExecFile(reply) });

    const status = await service.status();

    expect(status.processor).toEqual({ ok: false, command: ['node', 'svk.js'], error });
    expect(status.protocolOk).toBe(false);
    expect(status.ffmpeg).toEqual({ ok: false });
    expect(status.ffprobe).toEqual({ ok: false });
    expect(status.encoders).toEqual(NO_ENCODERS);
  });

  it('reports an execFile that throws', async () => {
    const execFile = vi.fn<ExecFile>(() => {
      throw new Error('spawn EINVAL');
    });
    const { service } = setup({ execFile });

    const status = await service.status();

    expect(status.processor).toMatchObject({
      ok: false,
      error: 'svk doctor failed: spawn EINVAL',
    });
  });

  it('reports an empty processorCommand without running anything', async () => {
    const { service, execFile } = setup({ pluginConfig: { processorCommand: ' ' } });

    const status = await service.status();

    expect(status.processor).toEqual({
      ok: false,
      command: [],
      error: expect.stringContaining('SVK_PROCESSOR_COMMAND'),
    });
    expect(execFile).not.toHaveBeenCalled();
  });

  it('runs the doctor at most once per 60 s', async () => {
    const { service, execFile, advance } = setup();

    const first = await service.status();
    advance(59999);
    const second = await service.status();

    expect(execFile).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);

    advance(1);
    await service.status();

    expect(execFile).toHaveBeenCalledTimes(2);
  });

  it('shares one doctor run between concurrent calls', async () => {
    const { service, execFile } = setup();

    await Promise.all([service.status(), service.status()]);

    expect(execFile).toHaveBeenCalledTimes(1);
  });

  it('runs the real processor command by default', async () => {
    const {
      strapi,
      services: registry,
      storeValues,
    } = makeStrapi({
      pluginConfig: { processorCommand: [process.execPath, join(__dirname, 'no-such-svk.js')] },
    });
    strapi.dirs = { app: { root: resolve(__dirname, '..') } };
    registry.settings = { get: async () => ({ processorMode: 'server' }) };

    const status = await statusService({ strapi }).status();

    expect(status.processor.ok).toBe(false);
    expect(status.processor.error).toContain('no-such-svk.js');
  });
});
