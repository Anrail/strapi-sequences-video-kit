import { describe, expect, it } from 'vitest';
import plugin from '../server/src';
import { PLUGIN_ID } from '../server/src/constants';

describe('plugin entry', () => {
  it('exposes the plugin id and the server barrels', () => {
    expect(PLUGIN_ID).toBe('sequences-video-kit');
    expect(Object.keys(plugin).sort()).toEqual(
      [
        'bootstrap',
        'config',
        'contentTypes',
        'controllers',
        'destroy',
        'register',
        'routes',
        'services',
      ].sort()
    );
  });
});
