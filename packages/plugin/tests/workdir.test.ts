import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import bootstrap from '../server/src/bootstrap';
import { checkWorkDir } from '../server/src/core/workdir';
import { makeStrapi } from './helpers/strapi';

const APP_ROOT = '/srv/app';
const WORK_DIR = '/var/lib/svk';
const EXT4 = 0xef53;
const TMPFS = 0x01021994;

const fsError = (code: string) => Object.assign(new Error(`${code}: failed`), { code });

const check = (options: Partial<Parameters<typeof checkWorkDir>[0]> = {}) => {
  const statfs = vi.fn(async (_path: string) => ({ type: EXT4, bavail: 1000, bsize: 4096 }));
  const access = vi.fn(async (_path: string, _mode: number) => {});
  return checkWorkDir({ workDir: WORK_DIR, appRoot: APP_ROOT, statfs, access, ...options });
};

const statfsOfType = (type: number) => async () => ({ type, bavail: 1000, bsize: 4096 });

describe('checkWorkDir', () => {
  it.each([[null], [undefined], ['']])('rejects a workDir of %j', async (workDir) => {
    expect(await check({ workDir })).toEqual({
      ok: false,
      reason: 'workDir is not configured (set SVK_WORK_DIR)',
    });
  });

  it('rejects a missing path reported by statfs', async () => {
    const statfs = async () => {
      throw fsError('ENOENT');
    };

    expect(await check({ statfs })).toEqual({
      ok: false,
      reason: `workDir ${WORK_DIR} does not exist`,
    });
  });

  it('rejects a missing path reported by access', async () => {
    const access = async () => {
      throw fsError('ENOENT');
    };

    expect(await check({ access })).toEqual({
      ok: false,
      reason: `workDir ${WORK_DIR} does not exist`,
    });
  });

  it('rejects a path that is not writable', async () => {
    const access = vi.fn(async () => {
      throw fsError('EACCES');
    });

    expect(await check({ access })).toEqual({
      ok: false,
      reason: `workDir ${WORK_DIR} is not writable`,
    });
    expect(access).toHaveBeenCalledWith(WORK_DIR, constants.W_OK);
  });

  it('reports a statfs failure other than a missing path without throwing', async () => {
    const statfs = async () => {
      throw fsError('EIO');
    };

    expect(await check({ statfs })).toEqual({
      ok: false,
      reason: `workDir ${WORK_DIR} cannot be checked: EIO: failed`,
    });
  });

  it('rejects a tmpfs', async () => {
    expect(await check({ statfs: statfsOfType(TMPFS) })).toEqual({
      ok: false,
      reason: `workDir ${WORK_DIR} is a tmpfs (memory); use a directory on disk`,
    });
  });

  it.each([
    ['inside', join(APP_ROOT, 'public', 'svk')],
    ['equal to', APP_ROOT],
    ['equal, with a trailing slash, to', `${APP_ROOT}/`],
  ])('rejects a path %s the project directory', async (_case, workDir) => {
    expect(await check({ workDir })).toEqual({
      ok: false,
      reason: `workDir ${workDir} is inside the project directory`,
    });
  });

  it.each([['/srv'], ['/srv/app-work'], [resolve(APP_ROOT, '..', 'work')]])(
    'accepts %s, outside the project directory',
    async (workDir) => {
      expect((await check({ workDir })).ok).toBe(true);
    }
  );

  it('accepts a Linux directory on disk and reports its free space', async () => {
    const statfs = vi.fn(statfsOfType(EXT4));

    expect(await check({ statfs })).toEqual({ ok: true, freeBytes: 4096000 });
    expect(statfs).toHaveBeenCalledWith(WORK_DIR);
  });

  it('accepts a type that matches nothing, as on Windows', async () => {
    expect(await check({ statfs: statfsOfType(0) })).toEqual({ ok: true, freeBytes: 4096000 });
  });

  it('uses the real file system by default', async () => {
    const result = await checkWorkDir({ workDir: __dirname, appRoot: join(__dirname, 'app') });

    expect(result).toEqual({ ok: true, freeBytes: expect.any(Number) });
  });
});

describe('bootstrap working directory check', () => {
  const boot = async (workDir: string | null) => {
    const { strapi, permission } = makeStrapi({ pluginConfig: { workDir } });
    // Outside it: the tests directory. Nothing is written to either.
    strapi.dirs = { app: { root: resolve(__dirname, '..', 'server') } };
    await bootstrap({ strapi });
    return { strapi, permission };
  };

  it('warns once when the check fails', async () => {
    const { strapi, permission } = await boot(null);

    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
    expect(strapi.log.warn).toHaveBeenCalledWith(
      '[sequences-video-kit] uploads and server mode are off: ' +
        'workDir is not configured (set SVK_WORK_DIR)'
    );
    expect(permission.actionProvider.registerMany).toHaveBeenCalledTimes(1);
  });

  it('does not warn when the check passes', async () => {
    const { strapi } = await boot(__dirname);

    expect(strapi.log.warn).not.toHaveBeenCalled();
  });

  it('warns instead of throwing when the check cannot run', async () => {
    const { strapi } = makeStrapi();
    Object.defineProperty(strapi, 'dirs', {
      get: () => {
        throw new Error('no directories');
      },
    });

    await expect(bootstrap({ strapi })).resolves.toBeUndefined();

    expect(strapi.log.warn).toHaveBeenCalledTimes(1);
    expect(strapi.log.warn).toHaveBeenCalledWith(
      '[sequences-video-kit] uploads and server mode are off: no directories'
    );
  });
});
