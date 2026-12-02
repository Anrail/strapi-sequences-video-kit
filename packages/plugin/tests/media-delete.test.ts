import { describe, expect, it, vi } from 'vitest';

import { ASSET_UID } from '../server/src/constants';
import { registerMediaDeleteListener } from '../server/src/events';
import { makeStrapi } from './helpers/strapi';

const ERROR = 'A file of this asset was deleted in the Media Library';

const setup = () => {
  const fake = makeStrapi();
  const off = vi.fn();
  let listener: ((payload?: unknown) => Promise<void>) | undefined;
  const eventHub = {
    on: vi.fn((_event: string, handler: (payload?: unknown) => Promise<void>) => {
      listener = handler;
      return off;
    }),
  };
  fake.strapi.eventHub = eventHub;
  const isDeleting = vi.fn((_assetId: number) => false);
  fake.services.assets = { isDeleting };
  fake.tables.assets.push(
    {
      id: 1,
      status: 'ready',
      error: null,
      sourceFileId: 10,
      posterFileId: 11,
      fallbackFileId: 12,
      variants: [
        { outputId: '720-h264', entryFileId: 20, fileIds: [20, 21] },
        {
          outputId: 'poster',
          entryFileId: 11,
          smallEntryFileId: 13,
          fileIds: [13, 11],
        },
        {
          outputId: 'poster',
          entryFileId: 40,
          smallEntryFileId: 41,
          fileIds: [40, 41],
          retiredAt: '2026-11-02T00:00:00.000Z',
        },
        {
          outputId: '720-h264',
          entryFileId: 30,
          fileIds: [30, 31],
          retiredAt: '2026-11-02T00:00:00.000Z',
        },
      ],
    },
    { id: 2, status: 'draft', error: null, variants: null }
  );
  const unsubscribe = registerMediaDeleteListener(fake.strapi);
  const remove = (id: number) => listener!({ media: { id, name: 'file' } });
  const update = fake.query(ASSET_UID).update;
  const emit = (payload?: unknown) => listener!(payload);
  return { ...fake, eventHub, off, isDeleting, unsubscribe, remove, emit, update };
};

describe('media.delete listener', () => {
  it('listens to media.delete and returns the unsubscribe function', () => {
    const { eventHub, unsubscribe, off } = setup();

    expect(eventHub.on).toHaveBeenCalledWith('media.delete', expect.any(Function));
    expect(unsubscribe).toBe(off);
  });

  it('returns nothing when the event hub gives no unsubscribe function', () => {
    const { strapi } = makeStrapi();
    strapi.eventHub = { on: vi.fn() };

    expect(registerMediaDeleteListener(strapi)).toBeUndefined();
  });

  it.each([
    ['the entry file of a live variant', 20],
    ['another file of a live variant', 21],
    ['the poster', 11],
    ['the small poster', 13],
    ['the fallback', 12],
  ])('marks the asset broken when %s is deleted', async (_case, fileId) => {
    const { remove, tables } = setup();

    await remove(fileId);

    expect(tables.assets[0]).toMatchObject({ status: 'broken', error: ERROR });
    expect(tables.assets[1]).toMatchObject({ status: 'draft', error: null });
  });

  it.each([
    ['the master', 10],
    ['the entry file of a retired variant', 30],
    ['another file of a retired variant', 31],
    ['the small poster of a retired variant', 41],
    ['a file of no asset', 999],
  ])('writes nothing when %s is deleted', async (_case, fileId) => {
    const { remove, update } = setup();

    await remove(fileId);

    expect(update).not.toHaveBeenCalled();
  });

  it('ignores a file the plugin is deleting itself', async () => {
    const { remove, isDeleting, update } = setup();
    isDeleting.mockImplementation((assetId) => assetId === 1);

    await remove(20);

    expect(isDeleting).toHaveBeenCalledWith(1);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([[undefined], [{}], [{ media: null }], [{ media: {} }]])(
    'ignores the payload %j',
    async (payload) => {
      const { emit, update, strapi } = setup();

      await expect(emit(payload)).resolves.toBeUndefined();

      expect(update).not.toHaveBeenCalled();
      expect(strapi.log.error).not.toHaveBeenCalled();
    }
  );

  it.each(['findMany', 'update'] as const)(
    'logs a %s that throws instead of throwing',
    async (method) => {
      const { remove, query, strapi } = setup();
      query(ASSET_UID)[method].mockRejectedValue(new Error('database gone'));

      await expect(remove(20)).resolves.toBeUndefined();

      expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('database gone'));
    }
  );
});
