import { describe, expect, it, vi } from 'vitest';

import register from '../server/src/register';

describe('register', () => {
  it('registers the stream and the sequence custom fields as plain strings', () => {
    const strapi = { customFields: { register: vi.fn() } };

    register({ strapi: strapi as never });

    expect(strapi.customFields.register.mock.calls.flatMap(([field]) => field)).toEqual([
      { name: 'stream', plugin: 'sequences-video-kit', type: 'string' },
      { name: 'sequence', plugin: 'sequences-video-kit', type: 'string' },
    ]);
  });
});
