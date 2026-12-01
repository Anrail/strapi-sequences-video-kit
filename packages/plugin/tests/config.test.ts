import { describe, expect, it } from 'vitest';

import config, { getConfig, normalizeConfig } from '../server/src/config';
import { CONFIG_UID, MAX_PART_BYTES, MIN_PART_BYTES } from '../server/src/constants';
import { makeStrapi } from './helpers/strapi';

const validate = (override: Record<string, unknown>) =>
  config.validator({ ...config.default, ...override } as never);

describe('config', () => {
  it('has the defaults of spec 3.1', () => {
    expect(config.default).toEqual({
      workDir: null,
      processorCommand: null,
      ffmpegPath: 'ffmpeg',
      ffprobePath: 'ffprobe',
      maxMasterBytes: 4294967296,
      partBytes: 33554432,
      uploadTtlHours: 24,
      retiredTtlHours: 24,
      leaseSeconds: 120,
      maxAttempts: 3,
      nice: 19,
      threads: 0,
    });
  });

  it.each([
    [{}],
    [{ processorCommand: 'node /opt/svk/bin/svk.js' }],
    [{ processorCommand: ['node', '/opt/svk/bin/svk.js'] }],
    [{ workDir: '/var/lib/svk' }],
    [{ partBytes: MIN_PART_BYTES }],
    [{ partBytes: MAX_PART_BYTES }],
    [{ nice: -20 }],
    [{ threads: 8 }],
  ])('accepts %j', (override) => {
    expect(() => validate(override)).not.toThrow();
  });

  it.each([
    ['partBytes', 96 * 1024 * 1024],
    ['partBytes', 512 * 1024],
    ['partBytes', MIN_PART_BYTES + 0.5],
    ['maxMasterBytes', 0],
    ['uploadTtlHours', 1.5],
    ['retiredTtlHours', -1],
    ['leaseSeconds', '120'],
    ['maxAttempts', 0],
    ['threads', -1],
    ['nice', 20],
    ['nice', -21],
    ['processorCommand', 42],
    ['processorCommand', []],
    ['processorCommand', ''],
    ['processorCommand', ['node', '']],
    ['workDir', ''],
    ['workDir', 42],
    ['ffmpegPath', ''],
    ['ffprobePath', null],
  ])('rejects %s = %j', (key, value) => {
    expect(() => validate({ [key]: value })).toThrow(new RegExp(`^sequences-video-kit: ${key} `));
  });
});

describe('normalizeConfig', () => {
  it('splits a processorCommand string into its words', () => {
    const resolved = normalizeConfig({
      ...config.default,
      processorCommand: 'node /opt/svk/bin/svk.js',
    });

    expect(resolved.processorCommand).toEqual(['node', '/opt/svk/bin/svk.js']);
  });

  it('ignores repeated and surrounding whitespace in a string', () => {
    const resolved = normalizeConfig({
      ...config.default,
      processorCommand: ' node \t /opt/svk/bin/svk.js ',
    });

    expect(resolved.processorCommand).toEqual(['node', '/opt/svk/bin/svk.js']);
  });

  it('keeps a processorCommand array', () => {
    const processorCommand = ['/opt/node 22/bin/node', '/opt/svk/bin/svk.js'];

    const resolved = normalizeConfig({ ...config.default, processorCommand });

    expect(resolved.processorCommand).toEqual(processorCommand);
  });

  it('turns a null processorCommand into the bin of the processor dependency', () => {
    const resolved = normalizeConfig(config.default);

    expect(resolved.processorCommand).toEqual([
      process.execPath,
      expect.stringMatching(/bin[\\/]svk\.js$/),
    ]);
    expect(resolved).toEqual({ ...config.default, processorCommand: resolved.processorCommand });
  });
});

describe('getConfig', () => {
  it('reads the plugin config and normalizes it', () => {
    const { strapi } = makeStrapi({
      pluginConfig: { processorCommand: 'svk', workDir: '/var/lib/svk' },
    });

    const resolved = getConfig(strapi);

    expect(strapi.config.get).toHaveBeenCalledWith(CONFIG_UID);
    expect(resolved.processorCommand).toEqual(['svk']);
    expect(resolved.workDir).toBe('/var/lib/svk');
  });
});
