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
import services from '../server/src/services';
import publisherService from '../server/src/services/publisher';
import { makeStrapi, type Row } from './helpers/strapi';

const TMP = resolve(__dirname, '..', '.tmp');
const AF = '1920-h264';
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
  { id: 'poster', type: 'poster', time: 0 },
  { id: 'fallback', type: 'mp4', maxWidth: 720, crf: 26 },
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
const afOutput = async (manifest = MANIFEST): Promise<BundleOutput> => ({
  id: AF,
  type: 'af',
  status: 'ok',
  meta: META,
  files: [
    await put(AF, 'manifest.json', 'af-manifest', manifest, ['c000.bin', 'c001.bin']),
    await put(AF, 'c000.bin', 'chunk', 'chunk0'),
    await put(AF, 'c001.bin', 'chunk', 'chunk-1'),
  ],
});

const posterOutput = async (): Promise<BundleOutput> => ({
  id: 'poster',
  type: 'poster',
  status: 'ok',
  meta: { width: 1920, height: 1080 },
  files: [await put('poster', 'poster.jpg', 'poster', 'a poster')],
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
  variant('poster', 1, [14]),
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
  for (const id of [11, 12, 13, 14, 15]) {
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

  const job = {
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

  return { ...fake, uploads, asset, publish, variantOf, fileIds };
};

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

  it('replaces the poster and the fallback and removes the old files', async () => {
    const { publish, uploads, asset, media, fileIds, variantOf } = setup();

    await expect(publish(bundleOf(await posterOutput(), await fallbackOutput()))).resolves.toEqual({
      published: ['poster', 'fallback'],
      failed: [],
    });

    const [poster, fallback] = uploads;
    expect(media.folder.create).not.toHaveBeenCalled();
    expect([poster.folder, fallback.folder]).toEqual([ASSET_FOLDER, ASSET_FOLDER]);
    expect([poster.files.mimetype, fallback.files.mimetype]).toEqual(['image/jpeg', 'video/mp4']);
    expect(asset()).toMatchObject({
      posterFileId: poster.row.id,
      fallbackFileId: fallback.row.id,
    });
    expect(media.upload.remove.mock.calls.map(([file]) => file.id)).toEqual([14, 15]);
    expect(fileIds()).toEqual([11, 12, 13, poster.row.id, fallback.row.id]);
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
      fileIds: [poster.row.id],
      bytes: Buffer.byteLength('a poster'),
    });
    expect(variantOf('fallback', 5)).toMatchObject({
      entryFileId: fallback.row.id,
      fileIds: [fallback.row.id],
    });
  });

  it('keeps a new poster live when the old file cannot be removed', async () => {
    const { publish, uploads, asset, media, strapi } = setup();
    media.upload.remove.mockRejectedValue(new Error('the bucket is away'));

    await expect(publish(bundleOf(await posterOutput()))).resolves.toEqual({
      published: ['poster'],
      failed: [],
    });

    expect(asset().posterFileId).toBe(uploads[0].row.id);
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
    expect(fileIds()).toEqual([11, 12, 13, 14, 15]);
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

    expect(uploads).toHaveLength(1);
    expect(fileIds()).toEqual([11, 12, 13, 14, 15]);
    expect(asset()).toMatchObject({ posterFileId: 14, variants: VARIANTS });
  });

  it('fails an output whose manifest names an unknown file', async () => {
    const { publish, media, asset, fileIds } = setup();
    const manifest = MANIFEST.replace('c001.bin', 'c002.bin');

    const result = await publish(bundleOf(await afOutput(manifest)));

    expect(result.failed).toEqual([{ id: AF, error: expect.stringContaining('c002.bin') }]);
    expect(media.folder.deleteByIds).toHaveBeenCalledTimes(1);
    expect(fileIds()).toEqual([11, 12, 13, 14, 15]);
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
