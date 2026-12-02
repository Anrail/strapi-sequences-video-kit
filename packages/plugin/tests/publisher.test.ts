import { createHash, randomBytes } from 'node:crypto';
import { existsSync, promises, readFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type {
  Bundle,
  BundleFile,
  BundleOutput,
  FileRole,
  JobSpec,
  Output,
} from 'sequences-video-kit-processor/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ASSET_UID } from '../server/src/constants';
import { signatureOf } from '../server/src/core/signature';
import sequenceController from '../server/src/controllers/sequence';
import streamController from '../server/src/controllers/stream';
import services from '../server/src/services';
import cleanupService from '../server/src/services/cleanup';
import publisherService from '../server/src/services/publisher';
import runnerService from '../server/src/services/runner';
import { makeStrapi, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const AF = '1920-h264';
const NARROW = '1280-h264';
const ASSET_FOLDER = 33;

const OUTPUTS: Output[] = [
  {
    id: AF,
    type: 'af',
    maxWidth: 1920,
    codec: 'h264',
    crf: 23,
    gop: 12,
    chunkBytes: 1048576,
  },
  { id: 'poster', type: 'poster', time: 0, maxWidth: 1920, smallWidth: 854, quality: 80 },
  { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 },
  {
    id: NARROW,
    type: 'af',
    maxWidth: 1280,
    codec: 'h264',
    crf: 23,
    gop: 12,
    chunkBytes: 1048576,
  },
];

const MANIFEST = JSON.stringify({
  codec: 'avc1.640028',
  width: 1920,
  height: 1080,
  fps: 30,
  description: 'AWQAKA==',
  totalFrames: 2,
  chunks: [
    { file: 'c000.bin', size: 6 },
    { file: 'c001.bin', size: 7 },
  ],
  frames: [
    { c: 0, o: 0, l: 6, t: 0, ty: 'key' },
    { c: 1, o: 0, l: 7, t: 33333, ty: 'key' },
  ],
});

const META = { width: 1920, height: 1080, codec: 'avc1.640028', fps: 30, totalFrames: 2 };

let root: string;
let workDir: string;
let bundleDir: string;

beforeEach(async () => {
  await promises.mkdir(TMP, { recursive: true });
  root = await promises.mkdtemp(join(TMP, 'publisher-'));
  workDir = join(root, 'work');
  bundleDir = join(root, 'bundle');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await promises.rm(root, { recursive: true, force: true });
});

/** Writes a file of an output and describes it as the processor does. */
const put = async (
  outputId: string,
  name: string,
  role: FileRole,
  content: string,
  refs?: string[]
): Promise<BundleFile> => {
  await promises.mkdir(join(bundleDir, outputId), { recursive: true });
  await promises.writeFile(join(bundleDir, outputId, name), content);
  return {
    name,
    role,
    bytes: Buffer.byteLength(content),
    sha256: createHash('sha256').update(content).digest('hex'),
    ...(refs && { refs }),
  };
};

/** The manifest comes first, so that the upload order cannot be that of the bundle. */
const afOutput = async (manifest = MANIFEST, id = AF): Promise<BundleOutput> => ({
  id,
  type: 'af',
  status: 'ok',
  meta: META,
  files: [
    await put(id, 'manifest.json', 'af-manifest', manifest, ['c000.bin', 'c001.bin']),
    await put(id, 'c000.bin', 'chunk', 'chunk0'),
    await put(id, 'c001.bin', 'chunk', 'chunk-1'),
  ],
});

const posterOutput = async (): Promise<BundleOutput> => ({
  id: 'poster',
  type: 'poster',
  status: 'ok',
  meta: { width: 1920, height: 1080 },
  // The small one first, so that the entry is found by its name and not by its place.
  files: [
    await put('poster', 'poster-small.webp', 'poster', 'a small poster'),
    await put('poster', 'poster.webp', 'poster', 'a poster'),
  ],
});

const fallbackOutput = async (): Promise<BundleOutput> => ({
  id: 'fallback',
  type: 'mp4',
  status: 'ok',
  meta: { width: 720, height: 406 },
  files: [await put('fallback', 'fallback.mp4', 'fallback', 'a fallback video')],
});

const bundleOf = (...outputs: BundleOutput[]): Bundle => ({
  protocol: 1,
  jobId: '81',
  processor: '0.1.0',
  ffmpeg: '7.1',
  probe: { width: 1920, height: 1080, fps: 50, duration: 7.9, frames: 395, hasAudio: false },
  outputs,
});

const variant = (outputId: string, rev: number, fileIds: number[], extra: Row = {}) => ({
  outputId,
  rev,
  signature: `old-${outputId}-${rev}`,
  folderId: ASSET_FOLDER,
  entryFileId: fileIds[0],
  fileIds,
  meta: {},
  bytes: 1,
  processor: '0.0.9',
  ffmpeg: '6.1.1',
  encodedAt: '2026-11-01T00:00:00.000Z',
  ...extra,
});

const VARIANTS = [
  variant(AF, 1, [11], { retiredAt: '2026-11-02T00:00:00.000Z' }),
  variant(AF, 2, [12]),
  variant('1280-h264', 5, [13]),
  variant('poster', 1, [14, 16], { smallEntryFileId: 16 }),
  variant('fallback', 4, [15]),
];

const setup = () => {
  const fake = makeStrapi({ pluginConfig: { workDir } });
  fake.tables.assets.push({
    id: 1,
    kind: 'sequence',
    slug: 'about',
    status: 'processing',
    folderId: ASSET_FOLDER,
    common: { fps: 30 },
    posterFileId: 14,
    fallbackFileId: 15,
    variants: structuredClone(VARIANTS),
  });
  for (const id of [11, 12, 13, 14, 15, 16]) {
    fake.tables.files.push({ id, name: `old-${id}`, url: `https://cdn/1/old-${id}` });
  }

  /** What the upload service was given, with the content it read at that moment. */
  const uploads: { name: string; folder: number; files: Row; content: string; row: Row }[] = [];
  fake.media.upload.upload.mockImplementation(async ({ data, files }) => {
    const { name, folder } = data.fileInfo;
    const ext = extname(name);
    const stored = `${name.slice(0, -ext.length)}_${randomBytes(5).toString('hex')}${ext}`;
    const row = await fake.query('plugin::upload.file').create({
      data: { name, folder, url: `https://cdn/1/2/${stored}` },
    });
    uploads.push({ name, folder, files, content: readFileSync(files.filepath, 'utf8'), row });
    return [row];
  });

  const job: { id: number; startedAt?: string | Date; spec: JobSpec } = {
    id: 81,
    spec: {
      protocol: 1,
      jobId: '81',
      kind: 'sequence',
      source: {},
      common: { fps: 30 },
      outputs: OUTPUTS,
    } as JobSpec,
  };
  const service = publisherService({ strapi: fake.strapi });
  const asset = () => fake.tables.assets[0];
  const publish = (bundle: Bundle) =>
    service.publish({ asset: { ...asset() } as any, job, bundleDir, bundle });
  const variantOf = (outputId: string, rev: number) =>
    asset().variants.find((item: Row) => item.outputId === outputId && item.rev === rev);
  const fileIds = () => fake.tables.files.map((file) => file.id);

  return { ...fake, service, job, uploads, asset, publish, variantOf, fileIds };
};

/** The revisions of an output that are not retired. */
const liveRevs = (asset: Row, outputId: string): number[] =>
  asset.variants
    .filter((item: Row) => item.outputId === outputId && !item.retiredAt)
    .map((item: Row) => item.rev);

/** What the content API answers for the asset. */
const contentApi = async (strapi: any) => {
  const ctx = { params: { slug: 'about' }, status: 404, body: undefined as any };
  await sequenceController({ strapi }).findOne(ctx);
  return ctx.body;
};

const manifestUrlOf = (body: any, outputId: string): string =>
  body.variants.find((item: Row) => item.id === outputId).manifestUrl;

describe('publisher', () => {
  it('is registered as a service', () => {
    expect(services.publisher).toBe(publisherService);
  });

  it('creates the next revision folder of the output under the asset folder', async () => {
    const { publish, media, uploads, variantOf } = setup();

    await expect(publish(bundleOf(await afOutput()))).resolves.toEqual({
      published: [AF],
      failed: [],
    });

    expect(media.folder.create).toHaveBeenCalledTimes(1);
    expect(media.folder.create).toHaveBeenCalledWith({
      name: `${AF}.r3`,
      parent: ASSET_FOLDER,
    });
    const folder = await media.folder.create.mock.results[0].value;
    expect(uploads.map((upload) => upload.folder)).toEqual([folder.id, folder.id, folder.id]);
    expect(variantOf(AF, 3).folderId).toBe(folder.id);
  });

  it('starts at revision 1 for an output without a variant', async () => {
    const { publish, media, asset } = setup();
    asset().variants = null;

    await publish(bundleOf(await afOutput()));

    expect(media.folder.create).toHaveBeenCalledWith({ name: `${AF}.r1`, parent: ASSET_FOLDER });
    expect(asset().variants).toMatchObject([{ outputId: AF, rev: 1 }]);
  });

  it('uploads the leaves before the manifest', async () => {
    const { publish, uploads } = setup();

    await publish(bundleOf(await afOutput()));

    expect(uploads.map((upload) => upload.name)).toEqual(['c000.bin', 'c001.bin', 'manifest.json']);
    expect(uploads[0].files).toEqual({
      filepath: join(bundleDir, AF, 'c000.bin'),
      originalFilename: 'c000.bin',
      mimetype: 'application/octet-stream',
      size: 6,
    });
  });

  it('uploads a manifest that holds only stored names, from a copy in the work directory', async () => {
    const { publish, uploads } = setup();

    await publish(bundleOf(await afOutput()));

    const [first, second, manifest] = uploads;
    const stored = [first, second].map((upload) => upload.row.url.split('/').pop());
    expect(stored[0]).toMatch(/^c000_[0-9a-f]{10}\.bin$/);
    expect(JSON.parse(manifest.content).chunks.map((chunk: Row) => chunk.file)).toEqual(stored);
    expect(manifest.content).not.toContain('c000.bin');
    expect(manifest.content).not.toContain('c001.bin');
    expect(manifest.content).not.toContain('/');
    expect(manifest.files).toEqual({
      filepath: join(workDir, 'jobs', '81', 'publish', AF, 'manifest.json'),
      originalFilename: 'manifest.json',
      mimetype: 'application/json',
      size: Buffer.byteLength(manifest.content),
    });
    // The bundle is left as it was, and the copies are gone.
    expect(readFileSync(join(bundleDir, AF, 'manifest.json'), 'utf8')).toBe(MANIFEST);
    expect(existsSync(join(workDir, 'jobs', '81', 'publish'))).toBe(false);
  });

  it('records the new variant', async () => {
    const { publish, uploads, variantOf, query } = setup();

    await publish(bundleOf(await afOutput()));

    const added = variantOf(AF, 3);
    const ids = uploads.map((upload) => upload.row.id);
    expect(added).toEqual({
      outputId: AF,
      rev: 3,
      signature: signatureOf(OUTPUTS[0], { fps: 30 }),
      output: OUTPUTS[0],
      // The frames follow the common frame rate: it is recorded to explain a later change.
      fps: 30,
      folderId: expect.any(Number),
      entryFileId: ids[2],
      fileIds: ids,
      meta: META,
      bytes: uploads.reduce((sum, upload) => sum + upload.files.size, 0),
      processor: '0.1.0',
      ffmpeg: '7.1',
      encodedAt: expect.any(String),
    });
    expect(new Date(added.encodedAt).toISOString()).toBe(added.encodedAt);
    expect(query(ASSET_UID).update).toHaveBeenCalledTimes(1);
  });

  it('retires the previous revision of the output and keeps its files', async () => {
    const { publish, variantOf, asset, media, fileIds } = setup();

    await publish(bundleOf(await afOutput()));

    const retired = variantOf(AF, 2);
    expect(new Date(retired.retiredAt).toISOString()).toBe(retired.retiredAt);
    expect(variantOf(AF, 1).retiredAt).toBe('2026-11-02T00:00:00.000Z');
    expect(variantOf('1280-h264', 5)).toEqual(VARIANTS[2]);
    expect(asset().variants).toHaveLength(VARIANTS.length + 1);
    expect(asset()).toMatchObject({ posterFileId: 14, fallbackFileId: 15 });
    expect(media.upload.remove).not.toHaveBeenCalled();
    expect(fileIds()).toEqual(expect.arrayContaining([11, 12]));
  });

  it('publishes a fresh variant without the stale mark of the one it replaces', async () => {
    const { publish, variantOf, asset } = setup();
    for (const item of asset().variants) item.staleReason = 'master';

    await publish(bundleOf(await afOutput(), await posterOutput()));

    expect(asset().variants.filter((item: Row) => !item.retiredAt && item.outputId === AF)).toEqual(
      [expect.not.objectContaining({ staleReason: expect.anything() })]
    );
    const live = asset().variants.filter((item: Row) => item.outputId === 'poster');
    expect(live).toHaveLength(1);
    expect(live[0]).not.toHaveProperty('staleReason');
    // A variant that was not encoded again keeps it.
    expect(variantOf('1280-h264', 5).staleReason).toBe('master');
  });

  it('replaces the poster and the fallback and removes the old files', async () => {
    const { publish, uploads, asset, media, fileIds, variantOf } = setup();

    await expect(publish(bundleOf(await posterOutput(), await fallbackOutput()))).resolves.toEqual({
      published: ['poster', 'fallback'],
      failed: [],
    });

    const [small, poster, fallback] = uploads;
    expect([small.name, poster.name, fallback.name]).toEqual([
      'poster-small.webp',
      'poster.webp',
      'fallback.mp4',
    ]);
    expect(media.folder.create).not.toHaveBeenCalled();
    expect([small.folder, poster.folder, fallback.folder]).toEqual([
      ASSET_FOLDER,
      ASSET_FOLDER,
      ASSET_FOLDER,
    ]);
    expect([small.files.mimetype, poster.files.mimetype, fallback.files.mimetype]).toEqual([
      'image/webp',
      'image/webp',
      'video/mp4',
    ]);
    expect(asset()).toMatchObject({
      posterFileId: poster.row.id,
      fallbackFileId: fallback.row.id,
    });
    // Both files of the earlier poster and its fallback.
    expect(media.upload.remove.mock.calls.map(([file]) => file.id)).toEqual([14, 16, 15]);
    expect(fileIds()).toEqual([11, 12, 13, small.row.id, poster.row.id, fallback.row.id]);
    expect(asset().variants.map((item: Row) => [item.outputId, item.rev])).toEqual([
      [AF, 1],
      [AF, 2],
      ['1280-h264', 5],
      ['poster', 2],
      ['fallback', 5],
    ]);
    expect(variantOf('poster', 2)).toMatchObject({
      signature: signatureOf(OUTPUTS[1], { fps: 30 }),
      output: OUTPUTS[1],
      folderId: ASSET_FOLDER,
      entryFileId: poster.row.id,
      smallEntryFileId: small.row.id,
      fileIds: [small.row.id, poster.row.id],
      bytes: Buffer.byteLength('a poster') + Buffer.byteLength('a small poster'),
    });
    expect(variantOf('fallback', 5)).toMatchObject({
      entryFileId: fallback.row.id,
      fileIds: [fallback.row.id],
    });
    expect(variantOf('fallback', 5)).not.toHaveProperty('smallEntryFileId');
  });

  it('replaces a poster published as one JPEG', async () => {
    const { publish, asset, media, uploads } = setup();
    asset().variants = asset().variants.map((item: Row) =>
      item.outputId === 'poster' ? variant('poster', 1, [14]) : item
    );

    await publish(bundleOf(await posterOutput()));

    expect(media.upload.remove.mock.calls.map(([file]) => file.id)).toEqual([14]);
    expect(asset().posterFileId).toBe(uploads[1].row.id);
  });

  it.each([
    ['poster.webp', 'poster.webp'],
    ['poster-small.webp', 'poster-small.webp'],
  ])('refuses a poster bundle without %s', async (name) => {
    const { publish, media, asset } = setup();
    const output = await posterOutput();
    output.files = output.files!.filter((file) => file.name !== name);

    const result = await publish(bundleOf(output));

    expect(result.published).toEqual([]);
    expect(result.failed).toEqual([{ id: 'poster', error: `the output has no ${name} file` }]);
    expect(media.upload.upload).not.toHaveBeenCalled();
    expect(asset().posterFileId).toBe(14);
  });

  it('keeps a new poster live when the old file cannot be removed', async () => {
    const { publish, uploads, asset, media, strapi } = setup();
    media.upload.remove.mockRejectedValue(new Error('the bucket is away'));

    await expect(publish(bundleOf(await posterOutput()))).resolves.toEqual({
      published: ['poster'],
      failed: [],
    });

    expect(asset().posterFileId).toBe(uploads.find((item) => item.name === 'poster.webp')!.row.id);
    expect(strapi.log.error).toHaveBeenCalledWith(expect.stringContaining('the bucket is away'));
  });

  it('removes the revision folder of a failed output and leaves the live variants', async () => {
    const { publish, media, asset, query, fileIds } = setup();
    const upload = media.upload.upload.getMockImplementation()!;
    media.upload.upload.mockImplementationOnce(upload).mockImplementationOnce(async () => {
      throw new Error('upload refused');
    });

    await expect(publish(bundleOf(await afOutput()))).resolves.toEqual({
      published: [],
      failed: [{ id: AF, error: 'upload refused' }],
    });

    const folder = await media.folder.create.mock.results[0].value;
    expect(media.upload.upload).toHaveBeenCalledTimes(2);
    expect(media.folder.deleteByIds).toHaveBeenCalledWith([folder.id]);
    expect(fileIds()).toEqual([11, 12, 13, 14, 15, 16]);
    expect(asset().variants).toEqual(VARIANTS);
    expect(query(ASSET_UID).update).not.toHaveBeenCalled();
    expect(existsSync(join(workDir, 'jobs', '81', 'publish'))).toBe(false);
  });

  it('continues with the next output after a failed one', async () => {
    const { publish, media, asset } = setup();
    media.upload.upload.mockImplementationOnce(async () => {
      throw new Error('upload refused');
    });
    // The cleanup fails too: the output still reports why it was not published.
    media.folder.deleteByIds.mockRejectedValueOnce(new Error('cannot delete'));

    await expect(publish(bundleOf(await afOutput(), await posterOutput()))).resolves.toEqual({
      published: ['poster'],
      failed: [{ id: AF, error: 'upload refused' }],
    });

    expect(asset().variants.filter((item: Row) => item.outputId === AF)).toEqual(
      VARIANTS.slice(0, 2)
    );
  });

  it('removes the uploaded poster when the asset cannot be written', async () => {
    const { publish, uploads, asset, query, fileIds } = setup();
    query(ASSET_UID).update.mockRejectedValueOnce(new Error('database is locked'));

    await expect(publish(bundleOf(await posterOutput()))).resolves.toEqual({
      published: [],
      failed: [{ id: 'poster', error: 'database is locked' }],
    });

    expect(uploads).toHaveLength(2);
    expect(fileIds()).toEqual([11, 12, 13, 14, 15, 16]);
    expect(asset()).toMatchObject({ posterFileId: 14, variants: VARIANTS });
  });

  it('fails an output whose manifest names an unknown file', async () => {
    const { publish, media, asset, fileIds } = setup();
    const manifest = MANIFEST.replace('c001.bin', 'c002.bin');

    const result = await publish(bundleOf(await afOutput(manifest)));

    expect(result.failed).toEqual([{ id: AF, error: expect.stringContaining('c002.bin') }]);
    expect(media.folder.deleteByIds).toHaveBeenCalledTimes(1);
    expect(fileIds()).toEqual([11, 12, 13, 14, 15, 16]);
    expect(asset().variants).toEqual(VARIANTS);
  });

  const rejections: [string, (output: BundleOutput) => unknown, string][] = [
    ['a different size', (output) => (output.files![2].bytes += 1), 'c001.bin has 7 bytes'],
    ['a different sha256', (output) => (output.files![2].sha256 = '0'.repeat(64)), 'sha256'],
    ['that is missing', () => promises.rm(join(bundleDir, AF, 'c001.bin')), 'c001.bin is missing'],
    ['with an unsafe name', (output) => (output.files![2].name = '../c001.bin'), 'file name'],
  ];

  it.each(rejections)(
    'rejects a file with %s before anything is uploaded',
    async (_case, spoil, message) => {
      const { publish, media, asset } = setup();
      const output = await afOutput();
      await spoil(output);

      const result = await publish(bundleOf(output));

      expect(result).toEqual({
        published: [],
        failed: [{ id: AF, error: expect.stringContaining(message) }],
      });
      expect(media.upload.upload).not.toHaveBeenCalled();
      expect(media.folder.create).not.toHaveBeenCalled();
      expect(asset().variants).toEqual(VARIANTS);
    }
  );

  it('rejects an output that the job does not have, or that has no entry file', async () => {
    const { publish, media } = setup();
    const unknown = { ...(await posterOutput()), id: 'extra' };
    const headless = await afOutput();
    headless.files = headless.files!.slice(1);

    const result = await publish(bundleOf(unknown, headless));

    expect(result.failed).toEqual([
      { id: 'extra', error: expect.stringContaining('the job has no output extra') },
      { id: AF, error: expect.stringContaining('af-manifest') },
    ]);
    expect(media.upload.upload).not.toHaveBeenCalled();
    expect(media.folder.create).not.toHaveBeenCalled();
  });

  it('ignores skipped and failed outputs', async () => {
    const { publish, media, asset } = setup();

    await expect(
      publish(
        bundleOf(
          { id: AF, type: 'af', status: 'skipped', reason: 'wider than the source' },
          { id: 'poster', type: 'poster', status: 'failed', reason: 'ffmpeg exited with 1' }
        )
      )
    ).resolves.toEqual({ published: [], failed: [] });

    expect(media.upload.upload).not.toHaveBeenCalled();
    expect(asset().variants).toEqual(VARIANTS);
  });
});

describe('a re-encode of a live output', () => {
  it('serves r<n> until every file of r<n+1> is stored', async () => {
    const { publish, media, asset, uploads, strapi } = setup();
    const upload = media.upload.upload.getMockImplementation()!;
    const during: unknown[] = [];
    media.upload.upload.mockImplementation(async (input) => {
      const rows = await upload(input);
      // Looked at with this file stored, the last one of the output included.
      const manifestUrl = manifestUrlOf(await contentApi(strapi), AF);
      during.push({ live: liveRevs(asset(), AF), manifestUrl });
      return rows;
    });

    await publish(bundleOf(await afOutput()));

    const before = { live: [2], manifestUrl: 'https://cdn/1/old-12' };
    expect(during).toEqual([before, before, before]);
    expect(liveRevs(asset(), AF)).toEqual([3]);
    const body = await contentApi(strapi);
    expect(manifestUrlOf(body, AF)).toBe(uploads[2].row.url);
    expect(body.variants.filter((item: Row) => item.id === AF)).toHaveLength(1);
    expect(JSON.stringify(body)).not.toMatch(/old-1[12]/);
  });

  it('switches each output on its own, whatever happens to a later one', async () => {
    const { publish, media, asset, variantOf, tables } = setup();
    const upload = media.upload.upload.getMockImplementation()!;
    const seen: number[][] = [];
    media.upload.upload.mockImplementation(async (input) => {
      if (input.files.filepath.includes(NARROW)) {
        seen.push([...liveRevs(asset(), AF), ...liveRevs(asset(), NARROW)]);
        if (input.data.fileInfo.name === 'c001.bin') throw new Error('upload refused');
      }
      return upload(input);
    });

    await expect(
      publish(bundleOf(await afOutput(), await afOutput(MANIFEST, NARROW)))
    ).resolves.toEqual({ published: [AF], failed: [{ id: NARROW, error: 'upload refused' }] });

    expect(seen).toEqual([
      [3, 5],
      [3, 5],
    ]);
    expect(variantOf(AF, 2).retiredAt).toEqual(expect.any(String));
    expect(liveRevs(asset(), AF)).toEqual([3]);
    expect(variantOf(NARROW, 5)).toEqual(VARIANTS[2]);
    expect(variantOf(NARROW, 6)).toBeUndefined();
    expect(tables.folders.map((folder) => folder.name)).toEqual([`${AF}.r3`]);
  });

  it('keeps the retired revision until retiredTtlHours have passed', async () => {
    const { publish, asset, variantOf, tables, strapi, uploads } = setup();
    strapi.dirs = { app: { root: join(root, 'app') } };
    await publish(bundleOf(await afOutput()));
    await publish(bundleOf(await afOutput()));
    const [earlier, current] = [variantOf(AF, 3), variantOf(AF, 4)];
    const after = (hours: number) => new Date(Date.parse(earlier.retiredAt) + hours * 3600000);
    const folderNames = () => tables.folders.map((folder) => folder.name);
    const storedFiles = (folder: number) => tables.files.filter((file) => file.folder === folder);

    await cleanupService({ strapi }).run({ now: after(23) });

    expect(folderNames()).toEqual([`${AF}.r3`, `${AF}.r4`]);
    expect(storedFiles(earlier.folderId)).toHaveLength(3);
    expect(variantOf(AF, 3)).toEqual(earlier);

    await cleanupService({ strapi }).run({ now: after(25) });

    expect(folderNames()).toEqual([`${AF}.r4`]);
    expect(storedFiles(earlier.folderId)).toEqual([]);
    expect(storedFiles(current.folderId)).toHaveLength(3);
    expect(variantOf(AF, 3)).toBeUndefined();
    expect(liveRevs(asset(), AF)).toEqual([4]);
    expect(manifestUrlOf(await contentApi(strapi), AF)).toBe(uploads[5].row.url);
  });
});

describe('a publish resumed after a restart', () => {
  const STARTED = '2026-12-01T12:00:00.000Z';
  const LATER = '2026-12-01T12:05:00.000Z';

  /** Revision 3 of the AF output, as the job that is resumed would have recorded it. */
  const switched = (extra: Row = {}) =>
    variant(AF, 3, [16], {
      signature: signatureOf(OUTPUTS[0], { fps: 30 }),
      encodedAt: LATER,
      ...extra,
    });

  it.each([
    ['a string', STARTED],
    ['a date', new Date(STARTED)],
  ])(
    'skips an output that has switched since the job started, given as %s',
    async (_case, startedAt) => {
      const { publish, job, asset, media, query } = setup();
      job.startedAt = startedAt;
      asset().variants.push(switched());
      const before = structuredClone(asset().variants);

      await expect(publish(bundleOf(await afOutput()))).resolves.toEqual({
        published: [AF],
        failed: [],
      });

      expect(media.upload.upload).not.toHaveBeenCalled();
      expect(media.folder.create).not.toHaveBeenCalled();
      expect(query(ASSET_UID).update).not.toHaveBeenCalled();
      expect(asset().variants).toEqual(before);
    }
  );

  const others: [string, Row, string | undefined][] = [
    ['was recorded before the job started', { encodedAt: '2026-12-01T11:59:59.999Z' }, STARTED],
    ['has another signature', { signature: 'other' }, STARTED],
    ['is retired', { retiredAt: LATER }, STARTED],
    ['belongs to another output', { outputId: NARROW }, STARTED],
    ['meets a job without a start time', {}, undefined],
  ];

  it.each(others)(
    'publishes an output whose recorded variant %s',
    async (_case, extra, startedAt) => {
      const { publish, job, asset, media } = setup();
      job.startedAt = startedAt;
      asset().variants.push(switched(extra));

      await expect(publish(bundleOf(await afOutput()))).resolves.toEqual({
        published: [AF],
        failed: [],
      });

      expect(media.upload.upload).toHaveBeenCalledTimes(3);
      expect(media.folder.create).toHaveBeenCalledTimes(1);
    }
  );
});

describe('a job recovered while publishing', () => {
  /** Leaves the job as a process leaves it that dies during publishing, its bundle complete. */
  const interrupted = async (...outputs: (() => Promise<BundleOutput>)[]) => {
    const context = setup();
    bundleDir = join(workDir, 'jobs', '81', 'bundle');
    const bundle = bundleOf();
    for (const output of outputs) bundle.outputs.push(await output());
    await promises.writeFile(join(bundleDir, 'bundle.json'), JSON.stringify(bundle));
    context.job.startedAt = new Date(Date.now() - 60000).toISOString();
    context.tables.jobs.push({
      ...context.job,
      assetId: 1,
      status: 'publishing',
      mode: 'server',
      attempts: 0,
      cancelRequested: false,
    });
    context.services.publisher = context.service;
    /** What the next process does at its start. */
    const recover = () => runnerService({ strapi: context.strapi }).recover();
    const row = () => context.tables.jobs[0];
    return { ...context, bundle, recover, row };
  };
  const narrowOutput = () => afOutput(MANIFEST, NARROW);

  it('publishes only the outputs that had not switched', async () => {
    const { publish, bundle, recover, row, media, asset, uploads, tables } = await interrupted(
      () => afOutput(),
      posterOutput,
      narrowOutput
    );
    const upload = media.upload.upload.getMockImplementation()!;
    let killed = false;
    media.upload.upload.mockImplementation(async (input) => {
      const { filepath } = input.files;
      if (!killed && filepath.includes(NARROW) && input.data.fileInfo.name === 'c001.bin') {
        killed = true;
        // The process dies here: this upload never ends.
        return new Promise<Row[]>(() => {});
      }
      return upload(input);
    });
    void publish(bundle);
    await vi.waitFor(() => expect(killed).toBe(true));
    const before = structuredClone(asset());
    const stored = uploads.length;

    await recover();

    expect(row()).toMatchObject({ status: 'done', error: null });
    expect(uploads.slice(stored).map((item) => item.name)).toEqual([
      'c000.bin',
      'c001.bin',
      'manifest.json',
    ]);
    expect(liveRevs(asset(), AF)).toEqual([3]);
    expect(liveRevs(asset(), 'poster')).toEqual([2]);
    expect(liveRevs(asset(), NARROW)).toEqual([6]);
    expect(asset().posterFileId).toBe(before.posterFileId);
    expect(asset().status).toBe('ready');
    // The folder of the killed attempt is the cleanup's to remove; no variant names it.
    const referenced = new Set(asset().variants.map((item: Row) => item.folderId));
    expect(
      tables.folders.filter((folder) => referenced.has(folder.id)).map((folder) => folder.name)
    ).toEqual([`${AF}.r3`, `${NARROW}.r6`]);
  });

  it('finishes without publishing when every output had switched', async () => {
    const { publish, bundle, recover, row, media, asset } = await interrupted(
      () => afOutput(),
      posterOutput
    );
    await publish(bundle);
    const before = structuredClone(asset().variants);
    media.upload.upload.mockClear();
    media.folder.create.mockClear();

    await recover();

    expect(row()).toMatchObject({ status: 'done', error: null });
    expect(media.upload.upload).not.toHaveBeenCalled();
    expect(media.folder.create).not.toHaveBeenCalled();
    expect(asset().variants).toEqual(before);
  });

  it.each([
    ['failed', []],
    ['partial', [posterOutput]],
  ])(
    'ends as %s with the reason when an upload fails in the middle of an output',
    async (status, others) => {
      const { recover, row, media, asset, tables } = await interrupted(() => afOutput(), ...others);
      const upload = media.upload.upload.getMockImplementation()!;
      media.upload.upload.mockImplementationOnce(upload).mockImplementationOnce(async () => {
        throw new Error('upload refused');
      });

      await recover();

      expect(row()).toMatchObject({ status, error: `${AF}: upload refused` });
      expect(asset().status).toBe('ready');
      expect(liveRevs(asset(), AF)).toEqual([2]);
      const folder = await media.folder.create.mock.results[0].value;
      expect(folder.name).toBe(`${AF}.r3`);
      expect(media.folder.deleteByIds).toHaveBeenCalledWith([folder.id]);
      expect(tables.folders).toEqual([]);
      expect(tables.files.filter((file) => file.folder === folder.id)).toEqual([]);
    }
  );
});

const HLS: Output = {
  id: 'hls',
  type: 'hls',
  ladder: [
    { height: 480, crf: 26, maxrateKbps: 1200 },
    { height: 720, crf: 24, maxrateKbps: 2800 },
  ],
  small: 480,
  audio: false,
  maxFps: 30,
  segmentSeconds: 2,
};

const playlistOf = (height: number) =>
  [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    `#EXT-X-MAP:URI="v${height}.mp4",BYTERANGE="800@0"`,
    '#EXTINF:2.0,',
    '#EXT-X-BYTERANGE:1000@800',
    `v${height}.mp4`,
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');

const masterOf = (...heights: number[]) =>
  [
    '#EXTM3U',
    ...heights.flatMap((height) => [
      `#EXT-X-STREAM-INF:BANDWIDTH=${height * 1000},RESOLUTION=${height}x${height}`,
      `v${height}.m3u8`,
    ]),
    '',
  ].join('\n');

/** Shaped like the processor's: masters first, so that the upload order cannot be the bundle's. */
const hlsOutput = async (): Promise<BundleOutput> => ({
  id: 'hls',
  type: 'hls',
  status: 'ok',
  meta: { width: 1280, height: 720, fps: 30, codec: 'avc1', bytes: 5, duration: 2, rungs: 2 },
  files: [
    await put('hls', 'master-small.m3u8', 'hls-master', masterOf(480), ['v480.m3u8']),
    await put('hls', 'master.m3u8', 'hls-master', masterOf(480, 720), ['v480.m3u8', 'v720.m3u8']),
    await put('hls', 'v480.m3u8', 'hls-playlist', playlistOf(480), ['v480.mp4']),
    await put('hls', 'v720.m3u8', 'hls-playlist', playlistOf(720), ['v720.mp4']),
    await put('hls', 'v480.mp4', 'media', 'media-480'),
    await put('hls', 'v720.mp4', 'media', 'media-720'),
  ],
});

const streamSetup = () => {
  const context = setup();
  Object.assign(context.asset(), { kind: 'stream', variants: null, slug: 'reel' });
  context.job.spec = { ...context.job.spec, kind: 'stream', outputs: [HLS] } as JobSpec;
  return context;
};

describe('publisher of an hls output', () => {
  it('uploads media, then playlists, then the masters, in one revision folder', async () => {
    const { publish, uploads, media } = streamSetup();

    await expect(publish(bundleOf(await hlsOutput()))).resolves.toEqual({
      published: ['hls'],
      failed: [],
    });

    expect(media.folder.create).toHaveBeenCalledTimes(1);
    expect(media.folder.create).toHaveBeenCalledWith({ name: 'hls.r1', parent: ASSET_FOLDER });
    const folder = await media.folder.create.mock.results[0].value;
    expect(uploads.map((upload) => upload.folder)).toEqual(Array(6).fill(folder.id));
    expect(
      uploads
        .map((upload) => upload.name)
        .slice(0, 2)
        .sort()
    ).toEqual(['v480.mp4', 'v720.mp4']);
    expect(
      uploads
        .map((upload) => upload.name)
        .slice(2, 4)
        .sort()
    ).toEqual(['v480.m3u8', 'v720.m3u8']);
    expect(
      uploads
        .map((upload) => upload.name)
        .slice(4)
        .sort()
    ).toEqual(['master-small.m3u8', 'master.m3u8']);
  });

  it('stores playlists and masters that name only files of the same revision folder', async () => {
    const { publish, uploads } = streamSetup();

    await publish(bundleOf(await hlsOutput()));

    const stored = new Set(uploads.map((upload) => upload.row.url.split('/').pop()));
    const texts = uploads.filter((upload) => upload.name.endsWith('.m3u8'));
    expect(texts).toHaveLength(4);
    for (const { content } of texts) {
      const names = [...content.matchAll(/^[^#\s].*$/gm)].map((match) => match[0]);
      names.push(...[...content.matchAll(/URI="([^"]*)"/g)].map((match) => match[1]));
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        expect(stored.has(name)).toBe(true);
        expect(name).not.toMatch(/[/\\]/);
        expect(name).not.toMatch(/^v\d+\.(mp4|m3u8)$/);
      }
    }
    // The stored master names the stored playlists, which name the stored media.
    const byName = (name: string) => uploads.find((upload) => upload.name === name)!;
    const stem = (name: string) => byName(name).row.url.split('/').pop();
    expect(byName('master.m3u8').content).toContain(stem('v720.m3u8'));
    expect(byName('v720.m3u8').content).toContain(stem('v720.mp4'));
  });

  it('records the master as the entry and the small master next to it', async () => {
    const { publish, uploads, variantOf } = streamSetup();

    await publish(bundleOf(await hlsOutput()));

    const idOf = (name: string) => uploads.find((upload) => upload.name === name)!.row.id;
    expect(variantOf('hls', 1)).toMatchObject({
      entryFileId: idOf('master.m3u8'),
      smallEntryFileId: idOf('master-small.m3u8'),
      fileIds: uploads.map((upload) => upload.row.id),
      signature: signatureOf(HLS, { fps: 30 }),
      output: HLS,
    });
  });

  it('fails an hls output without master-small.m3u8 and stores nothing', async () => {
    const { publish, media, asset } = streamSetup();
    const output = await hlsOutput();
    output.files = output.files!.filter((file) => file.name !== 'master-small.m3u8');

    const result = await publish(bundleOf(output));

    expect(result.published).toEqual([]);
    expect(result.failed).toEqual([{ id: 'hls', error: expect.stringContaining('master-small') }]);
    expect(media.upload.upload).not.toHaveBeenCalled();
    expect(asset().variants).toBeNull();
  });

  it('retires the old revision and keeps its files', async () => {
    const { publish, asset, media, variantOf } = streamSetup();

    await publish(bundleOf(await hlsOutput()));
    await promises.rm(bundleDir, { recursive: true, force: true });
    await publish(bundleOf(await hlsOutput()));

    expect(media.folder.create).toHaveBeenLastCalledWith({ name: 'hls.r2', parent: ASSET_FOLDER });
    expect(variantOf('hls', 1).retiredAt).toEqual(expect.any(String));
    expect(liveRevs(asset(), 'hls')).toEqual([2]);
    expect(media.upload.remove).not.toHaveBeenCalled();
    expect(media.folder.deleteByIds).not.toHaveBeenCalled();
  });

  it('answers the stream endpoint with the stored masters', async () => {
    const { publish, strapi, uploads, asset } = streamSetup();
    asset().probe = { width: 1280, height: 720, fps: 30, duration: 2, frames: 60, hasAudio: false };
    asset().title = 'Reel';
    await publish(bundleOf(await hlsOutput()));

    const ctx = { params: { slug: 'reel' }, status: 404, body: undefined as any };
    await streamController({ strapi }).findOne(ctx);

    const urlOf = (name: string) => uploads.find((upload) => upload.name === name)!.row.url;
    expect(ctx.body).toMatchObject({
      hlsUrl: urlOf('master.m3u8'),
      hlsUrlSmall: urlOf('master-small.m3u8'),
      aspectRatio: '16 / 9',
    });
  });
});
