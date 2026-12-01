import { promises } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import bootstrap from '../server/src/bootstrap';
import { ASSET_UID, JOB_UID, UPLOAD_SESSION_UID } from '../server/src/constants';
import destroy from '../server/src/destroy';
import services from '../server/src/services';
import cleanupService from '../server/src/services/cleanup';
import { makeStrapi, type FakeOptions, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const NOW = new Date('2026-12-01T12:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3600000);
/** Past the default TTLs of 24 hours, and within them. */
const OLD = hoursAgo(25);
const RECENT = hoursAgo(23);

let workDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  workDir = await promises.mkdtemp(join(TMP, 'cleanup-'));
});

afterEach(async () => {
  await promises.rm(workDir, { recursive: true, force: true });
});

const setup = (pluginConfig: FakeOptions['pluginConfig'] = {}) => {
  const fake = makeStrapi({ pluginConfig: { workDir, ...pluginConfig } });
  fake.strapi.dirs = { app: { root: join(TMP, 'app') } };
  const service = cleanupService({ strapi: fake.strapi });
  const run = () => service.run({ now: NOW });
  return { ...fake, service, run };
};

const entry = (...parts: string[]) => join(workDir, ...parts);

const makeDirs = async (...paths: string[]) => {
  for (const path of paths) {
    await promises.mkdir(entry(path), { recursive: true });
    await promises.writeFile(entry(path, 'data'), 'x');
  }
};

const exists = (path: string) =>
  promises.access(entry(path)).then(
    () => true,
    () => false
  );

const session = (id: number, status: string, touchedAt: Date, assetId = id) => ({
  id,
  assetId,
  purpose: 'master',
  status,
  touchedAt,
});

const retired = (outputId: string, folderId: number, retiredAt: Date, rev = 1) => ({
  outputId,
  rev,
  folderId,
  retiredAt: retiredAt.toISOString(),
});

describe('cleanup service', () => {
  it('is registered as cleanup', () => {
    expect(services.cleanup).toBe(cleanupService);
  });

  it('runs on an empty work dir without an argument', async () => {
    const { service, strapi } = setup();

    await expect(service.run()).resolves.toBeUndefined();

    expect(strapi.log.error).not.toHaveBeenCalled();
  });
});

describe('idle uploads', () => {
  it.each(['open', 'assembled'])(
    'expires an %s session past the TTL and keeps a fresh one',
    async (status) => {
      const { run, tables } = setup();
      tables.sessions.push(session(1, status, OLD), session(2, status, RECENT));
      tables.assets.push({ id: 1, status: 'uploading' }, { id: 2, status: 'uploading' });
      await makeDirs('uploads/1', 'uploads/2');

      await run();

      expect(tables.sessions.map((row) => row.status)).toEqual(['expired', status]);
      expect(tables.assets.map((row) => row.status)).toEqual(['draft', 'uploading']);
      expect(await exists('uploads/1')).toBe(false);
      expect(await exists('uploads/2')).toBe(true);
    }
  );

  it('expires an idle job-output session without touching an asset', async () => {
    const { run, tables } = setup();
    tables.sessions.push({ ...session(1, 'open', OLD), purpose: 'job-output', jobId: 1 });
    tables.assets.push({ id: 1, status: 'uploading' });
    await makeDirs('uploads/1');

    await run();

    expect(tables.sessions[0].status).toBe('expired');
    expect(tables.assets[0].status).toBe('uploading');
    expect(await exists('uploads/1')).toBe(false);
  });

  it('follows uploadTtlHours', async () => {
    const { run, tables } = setup({ uploadTtlHours: 48 });
    tables.sessions.push(session(1, 'open', OLD));
    await makeDirs('uploads/1');

    await run();

    expect(tables.sessions[0].status).toBe('open');
    expect(await exists('uploads/1')).toBe(true);
  });

  it('leaves an old session that is being stored', async () => {
    const { run, tables } = setup();
    tables.sessions.push(session(1, 'storing', OLD));
    tables.assets.push({ id: 1, status: 'uploading' });
    await makeDirs('uploads/1');

    await run();

    expect(tables.sessions[0].status).toBe('storing');
    expect(tables.assets[0].status).toBe('uploading');
    expect(await exists('uploads/1')).toBe(true);
  });

  it('changes only the status of an asset that is uploading', async () => {
    const { run, tables } = setup();
    tables.sessions.push(session(1, 'open', OLD));
    tables.assets.push({ id: 1, status: 'ready' });

    await run();

    expect(tables.sessions[0].status).toBe('expired');
    expect(tables.assets[0].status).toBe('ready');
  });

  it('leaves a session that was claimed meanwhile', async () => {
    const { run, tables, query } = setup();
    tables.sessions.push(session(1, 'open', OLD));
    tables.assets.push({ id: 1, status: 'uploading' });
    await makeDirs('uploads/1');
    query(UPLOAD_SESSION_UID).findMany.mockImplementationOnce(async () => {
      const read = [{ ...tables.sessions[0] }];
      tables.sessions[0].status = 'storing';
      return read;
    });

    await run();

    expect(tables.sessions[0].status).toBe('storing');
    expect(tables.assets[0].status).toBe('uploading');
    expect(await exists('uploads/1')).toBe(true);
  });
});

describe('orphan directories', () => {
  it('removes the upload directories without an unfinished session', async () => {
    const { run, tables } = setup();
    tables.sessions.push(
      session(1, 'open', RECENT),
      session(2, 'assembled', RECENT),
      session(3, 'storing', RECENT),
      session(4, 'done', RECENT),
      session(5, 'failed', RECENT),
      session(6, 'aborted', RECENT)
    );
    const names = [1, 2, 3, 4, 5, 6, 7].map((id) => `uploads/${id}`);
    await makeDirs(...names);

    await run();

    const left = await promises.readdir(entry('uploads'));
    expect(left.sort()).toEqual(['1', '2', '3']);
  });

  it('removes the job directories without a queued or active job', async () => {
    const { run, tables } = setup();
    const statuses = [
      'queued',
      'claimed',
      'encoding',
      'uploading',
      'publishing',
      'done',
      'partial',
      'failed',
      'cancelled',
    ];
    statuses.forEach((status, index) => tables.jobs.push({ id: index + 1, status }));
    await makeDirs(...[...statuses, 'orphan'].map((_status, index) => `jobs/${index + 1}`));

    await run();

    const left = await promises.readdir(entry('jobs'));
    expect(left.sort()).toEqual(['1', '2', '3', '4', '5']);
  });

  it('leaves files that are no directory', async () => {
    const { run } = setup();
    await promises.mkdir(entry('jobs'));
    await promises.writeFile(entry('jobs', 'note'), 'x');

    await run();

    expect(await exists('jobs/note')).toBe(true);
  });
});

describe('retired revisions', () => {
  const live = { outputId: '720-h264', rev: 2, folderId: 12 };

  it('deletes the folder of an old one and drops it, keeping a recent one', async () => {
    const { run, tables, media } = setup();
    const recent = retired('1280-h264', 13, RECENT);
    tables.assets.push({
      id: 1,
      folderId: 3,
      variants: [retired('720-h264', 11, OLD), live, recent],
    });

    await run();

    expect(media.folder.deleteByIds.mock.calls).toEqual([[[11]]]);
    expect(tables.assets[0].variants).toEqual([live, recent]);
  });

  it('follows retiredTtlHours', async () => {
    const { run, tables, media } = setup({ retiredTtlHours: 48 });
    tables.assets.push({ id: 1, folderId: 3, variants: [retired('720-h264', 11, OLD)] });

    await run();

    expect(media.folder.deleteByIds).not.toHaveBeenCalled();
    expect(tables.assets[0].variants).toHaveLength(1);
  });

  it('drops one whose folder is the asset folder without deleting the folder', async () => {
    const { run, tables, media } = setup();
    tables.assets.push({ id: 1, folderId: 3, variants: [retired('poster', 3, OLD), live] });

    await run();

    expect(media.folder.deleteByIds).not.toHaveBeenCalled();
    expect(tables.assets[0].variants).toEqual([live]);
  });

  it('keeps one whose folder could not be deleted and goes on', async () => {
    const { run, tables, media, strapi } = setup();
    const first = retired('720-h264', 11, OLD);
    tables.assets.push(
      { id: 1, folderId: 3, variants: [first, retired('1280-h264', 13, OLD)] },
      { id: 2, folderId: 4, variants: [retired('720-h264', 21, OLD)] }
    );
    media.folder.deleteByIds.mockRejectedValueOnce(new Error('provider down'));

    await expect(run()).resolves.toBeUndefined();

    expect(tables.assets[0].variants).toEqual([first]);
    expect(tables.assets[1].variants).toEqual([]);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('provider down'));
  });

  it('keeps a variant that was published while the folder was being deleted', async () => {
    const { run, tables, media } = setup();
    tables.assets.push({ id: 1, folderId: 3, variants: [retired('720-h264', 11, OLD), live] });
    const published = { outputId: '1920-h264', rev: 1, folderId: 14 };
    media.folder.deleteByIds.mockImplementationOnce(async () => {
      tables.assets[0].variants = [...tables.assets[0].variants, published];
    });

    await run();

    expect(tables.assets[0].variants).toEqual([live, published]);
  });

  it('writes nothing for an asset without an expired revision', async () => {
    const { run, tables, query } = setup();
    tables.assets.push({ id: 1, folderId: 3, variants: [live] }, { id: 2, variants: null });

    await run();

    expect(query(ASSET_UID).update).not.toHaveBeenCalled();
  });
});

describe('orphan revision folders', () => {
  const minutesAgo = (minutes: number) => hoursAgo(minutes / 60).toISOString();
  const folder = (id: number, name: string, parent: number | null, minutes = 61) => ({
    id,
    name,
    parent,
    createdAt: minutesAgo(minutes),
  });
  const idsOf = (rows: Row[]) => rows.map((row) => row.id).sort((a, b) => a - b);

  it('deletes an old one that no variant references and keeps the rest', async () => {
    const { run, tables, media, strapi } = setup();
    tables.assets.push({
      id: 1,
      folderId: 3,
      variants: [{ outputId: '720-h264', rev: 1, folderId: 12 }, retired('1280-h264', 13, RECENT)],
    });
    tables.folders.push(
      folder(2, 'Sequences', null),
      folder(3, 'about', 2),
      folder(11, '1920-h264.r2', 3),
      folder(12, '720-h264.r1', 3),
      folder(13, '1280-h264.r1', 3),
      folder(14, '1920-h265.r1', 3, 10),
      folder(15, 'misc', 3),
      folder(16, '1920-h264.r2-old', 3),
      folder(17, '1920-h264.r', 3),
      // Not a child of an asset folder.
      folder(18, '1920-h264.r2', 2)
    );

    await run();

    expect(media.folder.deleteByIds.mock.calls).toEqual([[[11]]]);
    expect(idsOf(tables.folders)).toEqual([2, 3, 12, 13, 14, 15, 16, 17, 18]);
    expect(strapi.log.error).not.toHaveBeenCalled();
  });

  it.each(['queued', 'claimed', 'encoding', 'uploading', 'publishing'])(
    'keeps one whose asset has a job that is %s',
    async (status) => {
      const { run, tables, media } = setup();
      tables.assets.push({ id: 1, folderId: 3, variants: [] }, { id: 2, folderId: 4 });
      tables.jobs.push({ id: 1, assetId: 1, status });
      tables.folders.push(folder(11, '1920-h264.r2', 3), folder(21, '1920-h264.r2', 4));

      await run();

      expect(media.folder.deleteByIds.mock.calls).toEqual([[[21]]]);
      expect(idsOf(tables.folders)).toEqual([11]);
    }
  );

  it.each(['done', 'partial', 'failed', 'cancelled'])(
    'deletes one whose asset has only a job that is %s',
    async (status) => {
      const { run, tables } = setup();
      tables.assets.push({ id: 1, folderId: 3, variants: [] });
      tables.jobs.push({ id: 1, assetId: 1, status });
      tables.folders.push(folder(11, '1920-h264.r2', 3));

      await run();

      expect(tables.folders).toEqual([]);
    }
  );

  it('keeps one that was published while the jobs were being read', async () => {
    const { run, tables, query, media } = setup({ workDir: null });
    tables.assets.push({ id: 1, folderId: 3, variants: [] });
    tables.folders.push(folder(11, '1920-h264.r1', 3));
    query(JOB_UID).findMany.mockImplementationOnce(async () => {
      tables.assets[0].variants = [{ outputId: '1920-h264', rev: 1, folderId: 11 }];
      return [];
    });

    await run();

    expect(media.folder.deleteByIds).not.toHaveBeenCalled();
  });

  it('leaves the root folders alone for an asset without a folder', async () => {
    const { run, tables, media } = setup();
    tables.assets.push({ id: 1, folderId: null, variants: [] });
    tables.folders.push(folder(11, '1920-h264.r2', null));

    await run();

    expect(media.folder.deleteByIds).not.toHaveBeenCalled();
  });

  it('logs a folder that cannot be deleted and goes on', async () => {
    const { run, tables, media, strapi } = setup();
    tables.assets.push({ id: 1, folderId: 3 }, { id: 2, folderId: 4 });
    tables.folders.push(folder(11, '1920-h264.r2', 3), folder(21, '1920-h264.r2', 4));
    media.folder.deleteByIds.mockRejectedValueOnce(new Error('provider down'));

    await expect(run()).resolves.toBeUndefined();

    expect(idsOf(tables.folders)).toEqual([11]);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('provider down'));
  });
});

describe('failures', () => {
  it.each([
    ['is not configured', null],
    ['does not exist', join(TMP, 'cleanup-nowhere')],
  ])('skips the disk steps when workDir %s', async (_case, path) => {
    const { run, tables, query, media } = setup({ workDir: path });
    tables.sessions.push(session(1, 'open', OLD));
    tables.assets.push({
      id: 1,
      status: 'uploading',
      folderId: 3,
      variants: [retired('720-h264', 11, OLD)],
    });
    await makeDirs('uploads/1', 'uploads/9', 'jobs/9');

    await expect(run()).resolves.toBeUndefined();

    expect(tables.sessions[0].status).toBe('expired');
    expect(tables.assets[0]).toMatchObject({ status: 'draft', variants: [] });
    expect(media.folder.deleteByIds).toHaveBeenCalledWith([11]);
    expect(query('plugin::sequences-video-kit.job').findMany).not.toHaveBeenCalled();
    for (const dir of ['uploads/1', 'uploads/9', 'jobs/9']) expect(await exists(dir)).toBe(true);
  });

  it('removes nothing when the rows cannot be read, runs the other steps and logs', async () => {
    const { run, tables, query, strapi } = setup();
    tables.assets.push({ id: 1, folderId: 3, variants: [retired('720-h264', 11, OLD)] });
    query(UPLOAD_SESSION_UID).findMany.mockRejectedValue(new Error('database gone'));
    await makeDirs('uploads/9', 'jobs/9');

    await expect(run()).resolves.toBeUndefined();

    expect(await exists('uploads/9')).toBe(true);
    expect(await exists('jobs/9')).toBe(false);
    expect(tables.assets[0].variants).toEqual([]);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('database gone'));
  });

  it('does not throw when the check of the work dir throws', async () => {
    const { run, strapi, tables } = setup();
    delete strapi.dirs;
    tables.sessions.push(session(1, 'open', OLD));

    await expect(run()).resolves.toBeUndefined();

    expect(tables.sessions[0].status).toBe('expired');
    expect(strapi.log.error).toHaveBeenCalled();
  });
});

describe('bootstrap and destroy', () => {
  const TASK = 'sequences-video-kit-cleanup';

  const boot = () => {
    const context = setup({ workDir: null });
    const off = vi.fn();
    const eventHub = { on: vi.fn((_event: string, _listener: unknown) => off) };
    const cron = { add: vi.fn((_tasks: Row) => {}), remove: vi.fn((_name: string) => {}) };
    Object.assign(context.strapi, { eventHub, cron });
    const cleanup = { run: vi.fn(async () => {}) };
    const runner = { start: vi.fn(), stop: vi.fn(async () => {}) };
    Object.assign(context.services, { cleanup, runner });
    return { ...context, off, eventHub, cron, cleanup, runner };
  };

  it('listens, registers the hourly task and runs the cleanup once', async () => {
    const { strapi, eventHub, cron, cleanup } = boot();

    await bootstrap({ strapi });

    expect(eventHub.on).toHaveBeenCalledWith('media.delete', expect.any(Function));
    // The cleanup and the lease sweep of the worker jobs.
    expect(cron.add).toHaveBeenCalledTimes(2);
    expect(cron.add).toHaveBeenCalledWith({
      [TASK]: { task: expect.any(Function), options: { rule: '0 * * * *' } },
    });
    expect(cleanup.run).toHaveBeenCalledTimes(1);

    await cron.add.mock.calls[0][0][TASK].task();

    expect(cleanup.run).toHaveBeenCalledTimes(2);
  });

  it('does not wait for the cleanup at boot', async () => {
    const { strapi, cleanup } = boot();
    cleanup.run.mockImplementation(() => new Promise<void>(() => {}));

    await expect(bootstrap({ strapi })).resolves.toBeUndefined();
  });

  it('logs a cleanup that fails at boot', async () => {
    const { strapi, cleanup } = boot();
    cleanup.run.mockRejectedValue(new Error('boom'));

    await expect(bootstrap({ strapi })).resolves.toBeUndefined();

    await vi.waitFor(() =>
      expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('boom'))
    );
  });

  it('removes the task and the listener, then stops the runner', async () => {
    const { strapi, cron, off, runner } = boot();
    await bootstrap({ strapi });

    await destroy({ strapi });

    expect(cron.remove).toHaveBeenCalledWith(TASK);
    expect(off).toHaveBeenCalledTimes(1);
    expect(runner.stop).toHaveBeenCalledTimes(1);
  });
});
