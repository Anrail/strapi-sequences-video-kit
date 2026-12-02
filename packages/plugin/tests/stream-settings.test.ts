import { validateJobSpec } from 'sequences-video-kit-processor/protocol';
import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../server/src/core/settings';
import { signatureOf } from '../server/src/core/signature';
import { desiredOutputs, type Asset } from '../server/src/core/spec';
import assetsService from '../server/src/services/assets';
import runnerService from '../server/src/services/runner';
import { makeStrapi, type Row } from './helpers/strapi';

/** A 50 fps master: the default stream cap of 30 applies. */
const PROBE = { width: 1920, height: 1080, fps: 50, duration: 4, frames: 200, hasAudio: true };

const setup = () => {
  const fake = makeStrapi({ serverUrl: 'https://api.example.com/' });
  const settings = structuredClone(DEFAULT_SETTINGS);
  fake.services.settings = { get: vi.fn(async () => settings) };
  const runner = runnerService({ strapi: fake.strapi });
  const service = assetsService({ strapi: fake.strapi });
  Object.assign(fake.services, { runner, assets: service });
  fake.tables.files.push({
    id: 10,
    name: 'master.mov',
    url: '/uploads/master_0123456789.mov',
    size: 1234.567,
  });
  return { ...fake, settings, runner, service };
};

type Context = ReturnType<typeof setup>;

const stream = (context: Context, patch: Row = {}) => {
  context.tables.assets.push({
    id: 1,
    kind: 'stream',
    title: 'Reel',
    slug: 'reel',
    status: 'draft',
    folderId: 100,
    sourceFileId: 10,
    presetIds: null,
    overrides: {},
    variants: [],
    probe: PROBE,
    common: { fps: 30 },
    ...patch,
  });
  return context.tables.assets[0];
};

const publish = (context: Context, row: Row) => {
  row.variants = desiredOutputs(row as unknown as Asset, context.settings).map((output, index) => ({
    outputId: output.id,
    rev: 1,
    signature: signatureOf(output, row.common),
    output: structuredClone(output),
    folderId: 100,
    entryFileId: 200 + index,
    fileIds: [200 + index],
    meta: {},
    bytes: 1,
  }));
  return row;
};

describe('stream overrides', () => {
  const bad: [string, Row, string][] = [
    ['an empty ladder', { ladder: [] }, 'overrides.ladder must be an array of at least one rung'],
    [
      'a ladder that is no array',
      { ladder: {} },
      'overrides.ladder must be an array of at least one rung',
    ],
    ['a rung that is no object', { ladder: [480] }, 'overrides.ladder[0] must be an object'],
    [
      'an unknown height',
      { ladder: [{ height: 240 }] },
      'overrides.ladder[0].height must be one of 360, 480, 720, 1080',
    ],
    [
      'a repeated height',
      { ladder: [{ height: 480 }, { height: 480 }] },
      'overrides.ladder[1].height duplicates 480',
    ],
    [
      'a CRF of 52',
      { ladder: [{ height: 480, crf: 52 }] },
      'overrides.ladder[0].crf must be an integer from 0 to 51',
    ],
    [
      'a CRF as text',
      { ladder: [{ height: 480, crf: '20' }] },
      'overrides.ladder[0].crf must be an integer from 0 to 51',
    ],
    ['maxFps 0', { maxFps: 0 }, 'overrides.maxFps must be an integer from 1 to 60'],
    ['maxFps 61', { maxFps: 61 }, 'overrides.maxFps must be an integer from 1 to 60'],
    ['maxFps 29.5', { maxFps: 29.5 }, 'overrides.maxFps must be an integer from 1 to 60'],
    ['an unknown mode', { mode: 'loop' }, 'overrides.mode must be background or player'],
    ['fps', { fps: 24 }, 'overrides.fps applies to sequences only'],
    ['codecs', { codecs: {} }, 'overrides.codecs applies to sequences only'],
    ['gop', { gop: {} }, 'overrides.gop applies to sequences only'],
    ['chunkBytes', { chunkBytes: 262144 }, 'overrides.chunkBytes applies to sequences only'],
    ['fallback', { fallback: { enabled: false } }, 'overrides.fallback applies to sequences only'],
    ['crf', { crf: { fallback: 20 } }, 'overrides.crf applies to sequences only'],
  ];

  it.each(bad)('rejects %s with 400', async (_name, overrides, message) => {
    const context = setup();
    const row = stream(context);

    await expect(context.service.update(1, { overrides })).rejects.toMatchObject({
      status: 400,
      message,
    });
    await expect(
      context.service.create({ kind: 'stream', title: 'X', overrides })
    ).rejects.toMatchObject({ status: 400, message });
    expect(row.overrides).toEqual({});
    expect(context.tables.assets).toHaveLength(1);
  });

  it.each([
    ['ladder', { ladder: [{ height: 480 }] }],
    ['maxFps', { maxFps: 24 }],
    ['mode', { mode: 'player' }],
    ['audio', { audio: true }],
  ])('rejects %s on a sequence with 400', async (key, overrides) => {
    const context = setup();
    const message = `overrides.${key} applies to streams only`;

    await expect(
      context.service.create({ kind: 'sequence', title: 'X', overrides })
    ).rejects.toMatchObject({ status: 400, message });
  });

  it('rejects presetIds on a stream', async () => {
    const context = setup();
    stream(context);

    await expect(context.service.update(1, { presetIds: ['720'] })).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('presetIds'),
    });
    await expect(
      context.service.create({ kind: 'stream', title: 'X', presetIds: ['720'] })
    ).rejects.toMatchObject({ status: 400 });
  });

  it('follows the ladder of the current settings', async () => {
    const context = setup();
    stream(context);
    context.settings.streamLadder = [
      { height: 360, crf: 26, maxrateKbps: 800 },
      { height: 720, crf: 24, maxrateKbps: 2800 },
    ];

    await expect(
      context.service.update(1, { overrides: { ladder: [{ height: 360 }] } })
    ).resolves.toBeTruthy();
    await expect(
      context.service.update(1, { overrides: { ladder: [{ height: 480 }] } })
    ).rejects.toMatchObject({ status: 400 });
  });

  it('stores every stream key at the edge of its range', async () => {
    const context = setup();
    const row = stream(context);
    const overrides = {
      ladder: [{ height: 720, crf: 0 }, { height: 480, crf: 51 }, { height: 1080 }],
      maxFps: 60,
      mode: 'player',
      audio: true,
      posterTime: 1.5,
    };

    await context.service.update(1, { overrides });

    expect(row.overrides).toEqual(overrides);
  });
});

describe('start encoding a stream', () => {
  it('queues one job with the hls output and the poster and recomputes the frame rate', async () => {
    const context = setup();
    const row = stream(context, {
      common: { fps: 5 },
      overrides: { ladder: [{ height: 720, crf: 20 }], maxFps: 24, audio: true },
    });

    const result = await context.service.encode(1, { mode: 'update' });

    expect(context.tables.jobs).toHaveLength(1);
    const [job] = context.tables.jobs;
    expect(result).toEqual({ jobId: job.id });
    expect(job.spec.kind).toBe('stream');
    expect(job.spec.common).toEqual({ fps: 24 });
    expect(job.spec.outputs).toEqual([
      {
        id: 'hls',
        type: 'hls',
        ladder: [{ height: 720, crf: 20, maxrateKbps: 2800 }],
        small: 480,
        audio: true,
        maxFps: 24,
        segmentSeconds: 2,
      },
      { id: 'poster', type: 'poster', time: 0, maxWidth: 1920, smallWidth: 854, quality: 80 },
    ]);
    expect(validateJobSpec(job.spec)).toMatchObject({ ok: true });
    expect(row.common).toEqual({ fps: 24 });
    expect(row.status).toBe('queued');
  });

  it('does not queue a job when the asset is created or edited', async () => {
    const context = setup();
    const enqueue = vi.spyOn(context.runner, 'enqueue');
    stream(context);

    await context.service.update(1, { overrides: { maxFps: 24 } });

    expect(enqueue).not.toHaveBeenCalled();
    expect(context.tables.jobs).toEqual([]);
  });
});

describe('the frame rate of a stream', () => {
  it('accepts a maxFps change with a live hls variant and makes it stale', async () => {
    const context = setup();
    const row = publish(context, stream(context, { status: 'ready' }));
    expect((await context.service.get(1)).diff.stale).toEqual([]);

    await context.service.update(1, { overrides: { maxFps: 24 } });

    expect(row.overrides).toEqual({ maxFps: 24 });
    expect(row.common).toEqual({ fps: 24 });
    const { diff, outdated } = await context.service.get(1);
    expect(diff.stale.map((item) => item.id)).toContain('hls');
    expect(diff.stale.find((item) => item.id === 'hls')?.changed).toEqual(
      expect.arrayContaining(['maxFps'])
    );
    expect(outdated).toBe(true);
    expect(context.tables.jobs).toEqual([]);
  });

  it('still refuses a maxFps change while a job is queued or running', async () => {
    const context = setup();
    stream(context);
    context.tables.jobs.push({ id: 1, assetId: 1, status: 'queued' });

    await expect(context.service.update(1, { overrides: { maxFps: 24 } })).rejects.toMatchObject({
      status: 409,
    });
  });
});

describe('GET /assets/:id of a stream', () => {
  it('shows what a Start would use, never locked, without frames', async () => {
    const context = setup();
    publish(context, stream(context, { status: 'ready', overrides: { maxFps: 24 } }));

    const result = await context.service.get(1);

    expect(result).toMatchObject({ fps: 24, fpsLocked: false, frames: null });
    expect(result.defaults.stream).toEqual({
      ladder: DEFAULT_SETTINGS.streamLadder,
      smallHeight: 480,
      maxFps: 30,
    });
  });

  it('keeps the frames of a sequence', async () => {
    const context = setup();
    stream(context, { kind: 'sequence' });

    const result = await context.service.get(1);

    expect(result.frames).toBe(120);
    expect(result.defaults.stream).toBeDefined();
  });
});

describe('the purge request of a stream', () => {
  it('names the stream on a title change and on a delete', async () => {
    const context = setup();
    stream(context);

    await context.service.update(1, { title: 'New' });
    await context.service.remove(1);

    for (const reason of ['stream.update', 'stream.delete']) {
      expect(context.strapi.eventHub.emit).toHaveBeenCalledWith(
        'cloudflare-purge.content-changed',
        {
          source: 'sequences-video-kit',
          reason,
          slug: 'reel',
        }
      );
    }
  });
});
