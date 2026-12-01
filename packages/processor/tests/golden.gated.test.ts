/**
 * Compares `svk encode` with the legacy `encode-af.cjs` + `pack-sequence.mjs`. Needs a real ffmpeg
 * and the scripts: run with `SVK_FFMPEG=<path to ffmpeg>` and `SVK_LEGACY_SCRIPTS=<their folder>`.
 */
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Manifest } from '../src/af/chunker';
import { main } from '../src/cli';
import { runFfmpeg } from '../src/ffmpeg/run';
import type { JobSpec } from '../src/protocol';

const DIR = join(__dirname, '..', '.tmp', 'golden');
const INPUT = join(DIR, 'in.mp4');
const TIMEOUT = 120_000;

/** The legacy script runs `ffmpeg` from PATH and writes to the system temp folder. */
const legacyEnv = (ffmpeg: string, tmp: string): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, TEMP: tmp, TMP: tmp, TMPDIR: tmp };
  if (dirname(ffmpeg) !== '.') {
    const key = Object.keys(env).find((name) => name.toUpperCase() === 'PATH') ?? 'PATH';
    env[key] = `${resolve(dirname(ffmpeg))}${delimiter}${env[key]}`;
  }
  return env;
};

const comparable = (manifest: Manifest) => ({
  codec: manifest.codec,
  description: manifest.description,
  totalFrames: manifest.totalFrames,
  fps: manifest.fps,
  width: manifest.width,
  height: manifest.height,
  chunkSizes: manifest.chunks.map((chunk) => chunk.size),
  frames: manifest.frames.map(({ c, o, l, t, ty }) => ({ c, o, l, t, ty })),
});

const readJson = async (path: string): Promise<Manifest> =>
  JSON.parse(await readFile(path, 'utf8'));

describe.skipIf(!process.env.SVK_FFMPEG || !process.env.SVK_LEGACY_SCRIPTS)(
  'golden: svk encode against the legacy scripts',
  () => {
    beforeAll(async () => {
      await rm(DIR, { recursive: true, force: true });
      await mkdir(DIR, { recursive: true });
      await runFfmpeg({
        bin: process.env.SVK_FFMPEG!,
        args: [
          ...['-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=50', '-t', '4'],
          ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', INPUT],
        ],
        totalFrames: 200,
      });
    }, TIMEOUT);

    afterAll(async () => {
      await rm(DIR, { recursive: true, force: true });
    });

    it.each([
      ['h264', 23],
      ['h265', 27],
    ] as const)(
      'writes the same %s manifest',
      async (codec, crf) => {
        const dir = join(DIR, codec);
        const legacyDir = join(dir, 'legacy');
        const outDir = join(dir, 'bundle');
        await mkdir(legacyDir, { recursive: true });

        const scripts = process.env.SVK_LEGACY_SCRIPTS!;
        const options = { cwd: dir, env: legacyEnv(process.env.SVK_FFMPEG!, dir) };
        const node = (args: string[]) => promisify(execFile)(process.execPath, args, options);
        const af = join(dir, 'out.af');
        await node([
          join(scripts, 'encode-af.cjs'),
          ...[INPUT, af, '1280', codec, '12', String(crf), '30'],
        ]);
        await node([join(scripts, 'pack-sequence.mjs'), af, '--out', legacyDir]);

        const spec: JobSpec = {
          protocol: 1,
          jobId: 'golden',
          kind: 'sequence',
          source: {},
          common: { fps: 30 },
          outputs: [
            { id: 'af', type: 'af', maxWidth: 1280, codec, crf, gop: 12, chunkBytes: 1048576 },
          ],
        };
        const specFile = join(dir, 'job.json');
        await writeFile(specFile, JSON.stringify(spec));
        const stderr: string[] = [];
        const io = {
          out: { write: () => true },
          err: { write: (text: string) => stderr.push(text) },
        };
        const code = await main(
          ['encode', '--spec', specFile, '--out', outDir, '--source', INPUT],
          io
        );
        expect(code, stderr.join('')).toBe(0);

        const legacy = comparable(await readJson(join(legacyDir, 'out.json')));
        const ours = comparable(await readJson(join(outDir, 'af', 'manifest.json')));
        // ffmpeg decides the re-timed count; this only rules out comparing two empty manifests.
        expect(legacy.frames.length).toBeGreaterThan(100);
        expect(ours).toEqual(legacy);
      },
      TIMEOUT
    );
  }
);
