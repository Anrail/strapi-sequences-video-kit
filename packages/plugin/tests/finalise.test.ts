import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { validateJobSpec } from 'sequences-video-kit-processor/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UPLOAD_SESSION_UID } from '../server/src/constants';
import { processorEnv, runProcessor, type ExecFile } from '../server/src/core/exec';
import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import { createStore } from '../server/src/core/upload-store';
import assetsService from '../server/src/services/assets';
import runnerService from '../server/src/services/runner';
import uploadsService from '../server/src/services/uploads';
import { makeStrapi, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const PUBLIC = resolve('/srv/app/public');
const CONTENT = '0123456789';

const REPORT = {
  width: 1920,
  height: 1080,
  fps: 50,
  duration: 7.9,
  frames: 395,
  videoCodec: 'h264',
  hasAudio: false,
  bytes: 10,
};
const { videoCodec: _codec, bytes: _bytes, ...PROBE } = REPORT;

let workDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'finalise-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await promises.rm(workDir, { recursive: true, force: true });
});

type Reply = { error?: Error | null; stdout?: string; stderr?: string };

const exitError = (code: number | string | null, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`Command failed (${code})`), { code, ...extra });

const fakeExecFile = (reply: Reply = { stdout: JSON.stringify(REPORT) }) =>
  vi.fn<ExecFile>((_file, _args, _options, callback) => {
    callback(reply.error ?? null, reply.stdout ?? '', reply.stderr ?? '');
  });

const setup = (reply?: Reply) => {
  const fake = makeStrapi({
    pluginConfig: {
      workDir,
      processorCommand: ['node', 'svk.js'],
      ffmpegPath: '/opt/ffmpeg',
      ffprobePath: '/opt/ffprobe',
    },
    serverUrl: 'https://api.example.com',
  });
  fake.strapi.dirs = { app: { root: resolve('/srv/app') }, static: { public: PUBLIC } };
  const settings = structuredClone(DEFAULT_SETTINGS);
  fake.services.settings = { get: vi.fn(async () => settings) };
  fake.services.runner = runnerService({ strapi: fake.strapi });
  const execFile = fakeExecFile(reply);
  const service = assetsService({ strapi: fake.strapi, execFile });
  fake.services.assets = service;
  return { ...fake, settings, service, execFile };
};

const store = () => createStore(join(workDir, 'uploads'));

const bytes = (text: string) => Readable.from([Buffer.from(text)], { objectMode: false });

/** An asset with an assembled upload on disk. */
const assembled = async (
  tables: ReturnType<typeof setup>['tables'],
  { kind = 'sequence', session = {} }: { kind?: string; session?: Row } = {}
) => {
  tables.assets.push({
    id: 1,
    kind,
    title: 'About',
    slug: 'about',
    status: 'uploading',
    folderId: 33,
    presetIds: null,
    overrides: {},
    variants: [],
    common: {},
    error: 'an earlier failure',
  });
  tables.sessions.push({
    id: 5,
    purpose: 'master',
    assetId: 1,
    filename: 'master.mov',
    mime: 'video/quicktime',
    // A biginteger column comes back as a string.
    bytes: String(CONTENT.length),
    partBytes: 64,
    status: 'assembled',
    ...session,
  });
  await store().create('5', CONTENT.length, 64);
  await store().writePart('5', 0, bytes(CONTENT));
};

const source = (jobId: number) => join(workDir, 'jobs', String(jobId), 'source');

const exists = (path: string) =>
  promises.access(path).then(
    () => true,
    () => false
  );

describe('runProcessor', () => {
  const options = { env: process.env, timeoutMs: 20000 };
  const node = (script: string) => [process.execPath, '-e', script];

  it('returns the output and the exit code without throwing', async () => {
    const script = 'process.stdout.write(process.argv[1]); process.stderr.write("bad");';

    await expect(runProcessor(node(script), ['an argument'], options)).resolves.toEqual({
      code: 0,
      stdout: 'an argument',
      stderr: 'bad',
    });
    await expect(runProcessor(node(`${script} process.exit(3)`), ['x'], options)).resolves.toEqual({
      code: 3,
      stdout: 'x',
      stderr: 'bad',
    });
  });

  it('throws when the binary cannot start', async () => {
    const command = [join(workDir, 'no-such-binary')];

    await expect(runProcessor(command, [], options)).rejects.toThrow('ENOENT');
    await expect(runProcessor([], ['probe'], options)).rejects.toThrow('processor was not found');
  });

  it('reports a process that ran out of time as a failure', async () => {
    const execFile = fakeExecFile({ error: exitError(null, { killed: true }), stderr: 'slow' });

    const result = await runProcessor(['svk'], [], { ...options, execFile });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain('slow');
    expect(result.stderr).toContain('timed out');
  });

  it('passes the ffmpeg paths in the environment', () => {
    const env = processorEnv({ ffmpegPath: '/a/ffmpeg', ffprobePath: '/a/ffprobe' });

    expect(env).toEqual({ ...process.env, SVK_FFMPEG: '/a/ffmpeg', SVK_FFPROBE: '/a/ffprobe' });
  });
});

describe('finaliseMaster', () => {
  it('runs svk probe on the assembled file', async () => {
    const { service, execFile, tables } = setup();
    await assembled(tables);

    await service.finaliseMaster(5);

    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledWith(
      'node',
      ['svk.js', 'probe', store().dataPath('5'), '--json'],
      expect.objectContaining({
        env: expect.objectContaining({
          SVK_FFMPEG: '/opt/ffmpeg',
          SVK_FFPROBE: '/opt/ffprobe',
        }),
      }),
      expect.any(Function)
    );
  });

  it.each([
    ['exit 2', { error: exitError(2), stderr: 'no video stream in data\n' }],
    ['no JSON', { stdout: 'oops', stderr: 'no video stream in data\n' }],
    [
      'a report without a frame rate',
      { stdout: JSON.stringify({ ...REPORT, fps: 0 }), stderr: 'no video stream in data\n' },
    ],
  ])('fails the session and the asset on %s', async (_case, reply) => {
    const { service, tables, media, strapi } = setup(reply);
    await assembled(tables);

    await expect(service.finaliseMaster(5)).resolves.toBeUndefined();

    const error = 'Not a playable video: no video stream in data';
    expect(tables.sessions[0]).toMatchObject({ status: 'failed', error });
    expect(tables.assets[0]).toMatchObject({ status: 'failed', error });
    expect(await store().exists('5')).toBe(false);
    expect(media.upload.upload).not.toHaveBeenCalled();
    expect(tables.jobs).toEqual([]);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining(error));
  });

  it('keeps only the tail of a long stderr', async () => {
    const stderr = `${'x'.repeat(5000)}the reason`;
    const { service, tables } = setup({ error: exitError(2), stderr });
    await assembled(tables);

    await service.finaliseMaster(5);

    expect(tables.assets[0].error).toMatch(/^Not a playable video: x+the reason$/);
    expect(tables.assets[0].error.length).toBeLessThan(600);
  });

  it('stores the master in the asset folder while the session is storing', async () => {
    const { service, tables, media } = setup();
    await assembled(tables);
    const upload = media.upload.upload.getMockImplementation()!;
    let status: string | undefined;
    media.upload.upload.mockImplementationOnce(async (input) => {
      status = tables.sessions[0].status;
      return upload(input);
    });

    await service.finaliseMaster(5);

    expect(status).toBe('storing');
    expect(media.upload.upload).toHaveBeenCalledWith({
      data: { fileInfo: { name: 'master.mov', folder: 33 } },
      files: {
        filepath: store().dataPath('5'),
        originalFilename: 'master.mov',
        mimetype: 'video/quicktime',
        size: 10,
      },
    });
  });

  it('updates the asset, queues the first job and moves the file to it', async () => {
    const { service, tables, settings, strapi } = setup();
    await assembled(tables);

    await service.finaliseMaster(5);

    expect(strapi.log.error).not.toHaveBeenCalled();
    const asset = tables.assets[0];
    expect(asset).toMatchObject({
      sourceFileId: tables.files[0].id,
      common: { fps: 30 },
      status: 'queued',
      error: null,
    });
    expect(asset.probe).toEqual(PROBE);
    expect(tables.sessions[0].status).toBe('done');

    expect(tables.jobs).toHaveLength(1);
    const [job] = tables.jobs;
    expect(job).toMatchObject({ assetId: 1, status: 'queued', priority: 0, attempts: 0 });
    expect(job.spec.outputs).toEqual(desiredOutputs(asset as unknown as Asset, settings));
    expect(job.spec.source).toEqual({
      url: 'https://api.example.com/uploads/master.mov',
      bytes: 10,
      name: 'master.mov',
    });
    expect(job.spec.common).toEqual({ fps: 30 });
    expect(validateJobSpec(job.spec)).toMatchObject({ ok: true });

    expect(await promises.readFile(source(job.id), 'utf8')).toBe(CONTENT);
    expect(await store().exists('5')).toBe(false);
  });

  it('keeps the rate of a slower source', async () => {
    const { service, tables } = setup({ stdout: JSON.stringify({ ...REPORT, fps: 23.976 }) });
    await assembled(tables);

    await service.finaliseMaster(5);

    expect(tables.assets[0].common).toEqual({ fps: 23.976 });
  });

  it('caps the rate of a stream at streamMaxFps', async () => {
    const { service, tables, settings } = setup();
    settings.streamMaxFps = 48;
    await assembled(tables, { kind: 'stream' });

    await service.finaliseMaster(5);

    expect(tables.assets[0].common).toEqual({ fps: 48 });
    expect(validateJobSpec(tables.jobs[0].spec)).toMatchObject({ ok: true });
  });

  it('copies the file when the job directory is on another device', async () => {
    const { service, tables } = setup();
    await assembled(tables);
    const rename = vi.spyOn(promises, 'rename').mockRejectedValueOnce(exitError('EXDEV'));

    await service.finaliseMaster(5);

    expect(rename).toHaveBeenCalledTimes(1);
    expect(tables.sessions[0].status).toBe('done');
    expect(await promises.readFile(source(1), 'utf8')).toBe(CONTENT);
    expect(await store().exists('5')).toBe(false);
  });

  it('fails the session and the asset when the file cannot be stored', async () => {
    const { service, tables, media, strapi } = setup();
    await assembled(tables);
    media.upload.upload.mockRejectedValueOnce(new Error('bucket unreachable'));

    await expect(service.finaliseMaster(5)).resolves.toBeUndefined();

    const failed = { status: 'failed', error: 'bucket unreachable' };
    expect(tables.sessions[0]).toMatchObject(failed);
    expect(tables.assets[0]).toMatchObject(failed);
    expect(tables.jobs).toEqual([]);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('bucket unreachable'));
  });

  it('fails the session and the asset when the processor cannot start', async () => {
    const error = exitError('ENOENT', { message: 'spawn node ENOENT' });
    const { service, tables } = setup({ error });
    await assembled(tables);

    await service.finaliseMaster(5);

    expect(tables.sessions[0]).toMatchObject({ status: 'failed', error: 'spawn node ENOENT' });
    expect(tables.assets[0]).toMatchObject({ status: 'failed', error: 'spawn node ENOENT' });
  });

  it('never throws, even when the failure cannot be recorded', async () => {
    const { service, tables, media, query, strapi } = setup();
    await assembled(tables);
    media.upload.upload.mockRejectedValueOnce(new Error('bucket unreachable'));
    query(UPLOAD_SESSION_UID).update.mockRejectedValue(new Error('database gone'));

    await expect(service.finaliseMaster(5)).resolves.toBeUndefined();

    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('database gone'));
  });

  it.each(['open', 'storing', 'done', 'failed', 'aborted'])(
    'leaves a session that is %s alone',
    async (status) => {
      const { service, tables, execFile } = setup();
      await assembled(tables, { session: { status } });

      await service.finaliseMaster(5);

      expect(execFile).not.toHaveBeenCalled();
      expect(tables.sessions[0].status).toBe(status);
      expect(tables.assets[0].status).toBe('uploading');
    }
  );

  it('leaves the upload of a worker alone', async () => {
    const { service, tables, execFile } = setup();
    await assembled(tables, { session: { purpose: 'job-output' } });

    await service.finaliseMaster(5);

    expect(execFile).not.toHaveBeenCalled();
    expect(tables.sessions[0].status).toBe('assembled');
  });

  it('stores a session once when called twice at the same time', async () => {
    const { service, tables, media } = setup();
    await assembled(tables);

    await Promise.all([service.finaliseMaster(5), service.finaliseMaster(5)]);

    expect(media.upload.upload).toHaveBeenCalledTimes(1);
    expect(tables.jobs).toHaveLength(1);
    expect(tables.sessions[0].status).toBe('done');
  });
});

describe('remove while the master is being stored', () => {
  const TEN_MINUTES = 10 * 60 * 1000;

  /** Lets what does not wait for a gate run to its end. */
  const settle = () => new Promise((done) => setImmediate(() => setTimeout(done, 50)));

  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((done) => {
      open = done;
    });
    return { open, closed };
  };

  /** An asset whose master the provider is still storing. */
  const storing = async () => {
    const context = setup();
    await assembled(context.tables);
    context.tables.folders.push({ id: 33, name: 'about', parent: null });
    const provider = gate();
    const upload = context.media.upload.upload.getMockImplementation()!;
    context.media.upload.upload.mockImplementationOnce(async (input) => {
      await provider.closed;
      return upload(input);
    });
    const finalised = context.service.finaliseMaster(5);
    await vi.waitFor(() => expect(context.media.upload.upload).toHaveBeenCalled());
    return { ...context, provider, finalised };
  };

  it('waits for the upload and leaves nothing in storage', async () => {
    const { service, tables, media, provider, finalised, strapi } = await storing();

    const removed = service.remove(1);
    await settle();

    expect(media.folder.deleteByIds).not.toHaveBeenCalled();
    expect(tables.assets).toHaveLength(1);

    provider.open();
    await Promise.all([finalised, removed]);

    expect(media.upload.remove).toHaveBeenCalledTimes(1);
    expect(media.upload.remove.mock.invocationCallOrder[0]).toBeLessThan(
      media.folder.deleteByIds.mock.invocationCallOrder[0]
    );
    expect(tables.files).toEqual([]);
    expect(tables.folders).toEqual([]);
    expect(tables.assets).toEqual([]);
    expect(tables.sessions).toEqual([]);
    expect(tables.jobs).toEqual([]);
    expect(await store().exists('5')).toBe(false);
    expect(strapi.log.error).not.toHaveBeenCalled();
  });

  it('goes on after 10 minutes, and the late upload is removed', async () => {
    const { service, tables, media, provider, finalised } = await storing();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const removed = service.remove(1);
      await vi.advanceTimersByTimeAsync(TEN_MINUTES - 1);

      expect(media.folder.deleteByIds).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      await removed;
    } finally {
      vi.useRealTimers();
    }
    expect(tables.assets).toEqual([]);

    provider.open();
    await finalised;

    expect(media.upload.remove).toHaveBeenCalledTimes(1);
    expect(tables.files).toEqual([]);
    expect(tables.jobs).toEqual([]);
  });

  it('cancels and removes the job that the finalisation was already queueing', async () => {
    const context = setup();
    const { service, tables, media } = context;
    await assembled(tables);
    const runner = context.services.runner as ReturnType<typeof runnerService>;
    const queueing = gate();
    const enqueue = runner.enqueue;
    const enqueued = vi.spyOn(runner, 'enqueue').mockImplementationOnce(async (input) => {
      await queueing.closed;
      return enqueue(input);
    });
    const cancel = vi.spyOn(runner, 'cancel');
    const finalised = service.finaliseMaster(5);
    await vi.waitFor(() => expect(enqueued).toHaveBeenCalled());

    const removed = service.remove(1);
    await settle();

    expect(media.folder.deleteByIds).not.toHaveBeenCalled();

    queueing.open();
    await Promise.all([finalised, removed]);

    expect(cancel).toHaveBeenCalledWith(1);
    expect(tables.jobs).toEqual([]);
    expect(tables.files).toEqual([]);
    expect(await exists(join(workDir, 'jobs', '1'))).toBe(false);
  });

  /** What a discarded master leaves: no file, an aborted session and no job. */
  const expectDiscarded = ({ tables, media }: ReturnType<typeof setup>) => {
    expect(media.upload.upload).toHaveBeenCalledTimes(1);
    expect(media.upload.remove).toHaveBeenCalledWith(
      expect.objectContaining({ url: '/uploads/master.mov' })
    );
    expect(tables.files).toEqual([]);
    expect(tables.sessions[0].status).toBe('aborted');
    expect(tables.jobs).toEqual([]);
  };

  it('removes the stored master of an asset that is being deleted', async () => {
    const context = setup();
    const { service, tables, media } = context;
    await assembled(tables);
    const folder = gate();
    media.folder.deleteByIds.mockImplementationOnce(async () => folder.closed);
    const removed = service.remove(1);
    await vi.waitFor(() => expect(media.folder.deleteByIds).toHaveBeenCalled());

    await service.finaliseMaster(5);

    expectDiscarded(context);
    expect(await store().exists('5')).toBe(false);

    folder.open();
    await removed;
  });

  it('removes the stored master of an asset that has no row any more', async () => {
    const context = setup();
    const { service, tables, media } = context;
    await assembled(tables);
    const upload = media.upload.upload.getMockImplementation()!;
    media.upload.upload.mockImplementationOnce(async (input) => {
      tables.assets.splice(0);
      return upload(input);
    });

    await service.finaliseMaster(5);

    expectDiscarded(context);
  });
});

describe('create with a Media Library file', () => {
  const input = { kind: 'sequence', title: 'About', sourceFileId: 8 };
  const file = {
    id: 8,
    name: 'about.mov',
    url: '/uploads/about_ab12.mov',
    mime: 'video/mp4',
    size: 0.01,
  };

  it('probes the public file path and queues at once', async () => {
    const { service, tables, execFile, media, settings } = setup();
    tables.files.push({ ...file });

    const asset = await service.create(input, { id: 7 });

    expect(execFile.mock.calls[0][1]).toEqual([
      'svk.js',
      'probe',
      join(PUBLIC, 'uploads', 'about_ab12.mov'),
      '--json',
    ]);
    expect(media.upload.upload).not.toHaveBeenCalled();
    expect(asset).toMatchObject({
      status: 'queued',
      sourceFileId: 8,
      probe: PROBE,
      common: { fps: 30 },
    });
    expect(tables.jobs).toHaveLength(1);
    const { spec, priority } = tables.jobs[0];
    expect(priority).toBe(0);
    expect(spec.outputs).toEqual(desiredOutputs(asset as unknown as Asset, settings));
    expect(spec.source).toEqual({
      url: 'https://api.example.com/uploads/about_ab12.mov',
      bytes: 10,
      name: 'about.mov',
    });
    expect(validateJobSpec(spec)).toMatchObject({ ok: true });
  });

  it('probes the url of a file of another provider', async () => {
    const { service, tables, execFile } = setup();
    const url = 'https://cdn.example/1/2/about_ab12.mov';
    tables.files.push({ ...file, url });

    await service.create(input, { id: 7 });

    expect(execFile.mock.calls[0][1][2]).toBe(url);
    expect(tables.jobs[0].spec.source.url).toBe(url);
  });

  it.each([
    ['a missing file', []],
    ['an image', [{ ...file, mime: 'image/png' }]],
  ])('rejects %s with 400', async (_case, files) => {
    const { service, tables, execFile, media } = setup();
    tables.files.push(...files);

    await expect(service.create(input, { id: 7 })).rejects.toMatchObject({ status: 400 });
    expect(execFile).not.toHaveBeenCalled();
    expect(tables.assets).toEqual([]);
    expect(media.folder.create).not.toHaveBeenCalled();
  });

  it('rejects an unplayable file with 400 and creates nothing', async () => {
    const { service, tables, media } = setup({ error: exitError(2), stderr: 'no video stream' });
    tables.files.push({ ...file });

    await expect(service.create(input, { id: 7 })).rejects.toMatchObject({
      status: 400,
      message: 'Not a playable video: no video stream',
    });
    expect(tables.assets).toEqual([]);
    expect(media.folder.create).not.toHaveBeenCalled();
  });
});

describe('uploads after the last part', () => {
  const uploads = () => {
    const context = setup();
    const finaliseMaster = vi.fn(async (_id: number) => {});
    context.services.assets = { finaliseMaster };
    const service = uploadsService({ strapi: context.strapi });
    return { ...context, service, finaliseMaster };
  };

  it('returns before the background call has finished', async () => {
    const { service, tables, finaliseMaster } = uploads();
    await assembled(tables, { session: { status: 'open' } });
    finaliseMaster.mockImplementation(() => new Promise<void>(() => {}));

    await expect(service.complete(5)).resolves.toEqual({ status: 'assembled' });

    expect(finaliseMaster).toHaveBeenCalledWith(5);
  });

  it('logs a failing background call', async () => {
    const { service, tables, finaliseMaster, strapi } = uploads();
    await assembled(tables, { session: { status: 'open' } });
    finaliseMaster.mockRejectedValue(new Error('boom'));

    await service.complete(5);

    await vi.waitFor(() =>
      expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('boom'))
    );
  });

  it('finalises a completed upload', async () => {
    const { strapi, tables } = setup();
    await assembled(tables, { session: { status: 'open' } });

    await uploadsService({ strapi }).complete(5);

    await vi.waitFor(() => expect(tables.sessions[0].status).toBe('done'));
    expect(tables.assets[0].status).toBe('queued');
  });

  it.each(['assembled', 'storing', 'done', 'failed', 'expired', 'aborted'])(
    'refuses to complete a session that is %s',
    async (status) => {
      const { service, tables, finaliseMaster } = uploads();
      await assembled(tables, { session: { status } });

      await expect(service.complete(5)).rejects.toMatchObject({
        status: 409,
        message: `upload is ${status}`,
      });
      expect(tables.sessions[0].status).toBe(status);
      expect(finaliseMaster).not.toHaveBeenCalled();
    }
  );

  it('starts the background call once for parallel completes', async () => {
    const { service, tables, finaliseMaster } = uploads();
    await assembled(tables, { session: { status: 'open' } });

    const results = await Promise.allSettled([service.complete(5), service.complete(5)]);

    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { status: 409, message: 'upload is assembled' },
    });
    expect(finaliseMaster).toHaveBeenCalledTimes(1);
  });

  it.each(['storing', 'done', 'failed', 'expired', 'aborted'])(
    'refuses to abort a session that is %s',
    async (status) => {
      const { service, tables } = uploads();
      await assembled(tables, { session: { status } });

      await expect(service.abort(5)).rejects.toMatchObject({
        status: 409,
        message: `upload is ${status}`,
      });
      expect(tables.sessions[0].status).toBe(status);
      expect(tables.assets[0].status).toBe('uploading');
      expect(await store().exists('5')).toBe(true);
    }
  );

  it.each(['open', 'assembled'])('aborts a session that is %s', async (status) => {
    const { service, tables } = uploads();
    await assembled(tables, { session: { status } });

    await service.abort(5);

    expect(tables.sessions[0].status).toBe('aborted');
    expect(tables.assets[0].status).toBe('draft');
    expect(await store().exists('5')).toBe(false);
  });

  it('keeps the status of an uploading asset that has a master', async () => {
    const { service, tables } = uploads();
    await assembled(tables, { session: { status: 'open' } });
    tables.assets[0].sourceFileId = 4;

    await service.abort(5);

    expect(tables.assets[0].status).toBe('uploading');
  });
});

describe('store.create over a reused id', () => {
  it('forgets the parts of the earlier entry', async () => {
    await store().create('5', 8, 4);
    await store().writePart('5', 1, bytes('4567'));

    await store().create('5', 8, 4);

    expect(await store().received('5')).toEqual([]);
    expect(await exists(store().dataPath('5'))).toBe(true);
  });
});
