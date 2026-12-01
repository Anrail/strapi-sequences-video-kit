import { describe, expect, it } from 'vitest';

import bootstrap from '../server/src/bootstrap';
import { ACTION_MANAGE, ACTION_READ, ACTION_SETTINGS, PLUGIN_ID } from '../server/src/constants';
import { makeStrapi } from './helpers/strapi';

describe('bootstrap', () => {
  it('registers the three RBAC actions once', async () => {
    const { strapi, permission } = makeStrapi();

    await bootstrap({ strapi });

    const { registerMany } = permission.actionProvider;
    expect(registerMany).toHaveBeenCalledTimes(1);
    expect(registerMany).toHaveBeenCalledWith(
      [
        ['read', 'Read'],
        ['manage', 'Create and manage assets'],
        ['settings', 'Edit the settings'],
      ].map(([uid, displayName]) => ({
        section: 'plugins',
        displayName,
        uid,
        pluginName: PLUGIN_ID,
      }))
    );
    expect([ACTION_READ, ACTION_MANAGE, ACTION_SETTINGS]).toEqual([
      'plugin::sequences-video-kit.read',
      'plugin::sequences-video-kit.manage',
      'plugin::sequences-video-kit.settings',
    ]);
  });
});
