/** Needs a real ffmpeg: run with `SVK_FFMPEG=<path to ffmpeg>`. */
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeJob } from '../src/encode';
import { probe } from '../src/ffmpeg/probe';
import { runFfmpeg } from '../src/ffmpeg/run';
import { bandwidth, parseMediaPlaylist } from '../src/hls/playlist';
import { validateBundle, type JobSpec } from '../src/protocol';

const execFileAsync = promisify(execFile);
const TMP = join(__dirname, '..', '.tmp');

const spec = (audio: boolean): JobSpec => ({
  protocol: 1,
  jobId: audio ? 'hls-audio' : 'hls-silent',
  kind: 'stream',
  source: {},
  outputs: [
    {
      id: 'stream',
      type: 'hls',
      ladder: [
        { height: 480, crf: 25, maxrateKbps: 1200 },
        { height: 720, crf: 23, maxrateKbps: 2500 },
        { height: 1080, crf: 22, maxrateKbps: 5000 },
      ],
      small: 480,
      audio,
      maxFps: 30,
      segmentSeconds: 2,
    },
    { id: 'poster', type: 'poster', maxWidth: 1920, smallWidth: 854, quality: 80 },
  ],
});

describe.skipIf(!process.env.SVK_FFMPEG)('hls output', () => {
  const bin = process.env.SVK_FFMPEG!;
  let dir: string | undefined;
  let source = '';

  beforeAll(async () => {
    await mkdir(TMP, { recursive: true });
    dir = await mkdtemp(join(TMP, 'hls-'));
    source = join(dir, 'source.mp4');
    await runFfmpeg({
      bin,
      args: [
        '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30',
        '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
        '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-y', source,
      ], // prettier-ignore
      totalFrames: 180,
    });
  }, 120_000);

  afterAll(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  const run = async (audio: boolean) => {
    const outDir = join(dir!, audio ? 'audio' : 'silent');
    await mkdir(outDir, { recursive: true });
    const result = await encodeJob({
      spec: spec(audio),
      outDir,
      sourcePath: source,
      tools: { ffmpeg: bin, ffprobe: process.env.SVK_FFPROBE ?? 'ffprobe', ffmpegVersion: 'test' },
    });
    const stream = result.bundle!.outputs.find((output) => output.id === 'stream')!;
    return { outDir, folder: join(outDir, 'stream'), result, stream };
  };

  it('writes the playlists, media files and masters', async () => {
    const { outDir, folder, result, stream } = await run(true);
    expect(result.status).toBe('ok');
    expect(stream.status).toBe('ok');
    expect(validateBundle(result.bundle)).toEqual({ ok: true, bundle: result.bundle });

    expect(stream.files!.map(({ name, role, refs }) => ({ name, role, refs }))).toEqual([
      { name: 'v480.mp4', role: 'media', refs: undefined },
      { name: 'v720.mp4', role: 'media', refs: undefined },
      { name: 'v480.m3u8', role: 'hls-playlist', refs: ['v480.mp4'] },
      { name: 'v720.m3u8', role: 'hls-playlist', refs: ['v720.mp4'] },
      { name: 'master.m3u8', role: 'hls-master', refs: ['v480.m3u8', 'v720.m3u8'] },
      { name: 'master-small.m3u8', role: 'hls-master', refs: ['v480.m3u8'] },
    ]);
    expect(stream.meta).toMatchObject({ width: 1280, height: 720, fps: 30, rungs: [480, 720] });
    expect(stream.meta!.codec).toMatch(/^avc1\./);

    const names = (await readdir(folder)).sort();
    expect(names).toEqual([
      'master-small.m3u8',
      'master.m3u8',
      'v480.m3u8',
      'v480.mp4',
      'v720.m3u8',
      'v720.mp4',
    ]);
    expect(names.some((name) => name.endsWith('.m4s'))).toBe(false);

    for (const rung of ['v480', 'v720']) {
      const text = await readFile(join(folder, `${rung}.m3u8`), 'utf8');
      const uris = text
        .split('\n')
        .flatMap((line) => [...line.matchAll(/URI="([^"]+)"/g)].map((m) => m[1]!))
        .concat(text.split('\n').filter((line) => line !== '' && !line.startsWith('#')));
      expect(uris.length).toBeGreaterThan(1);
      for (const uri of uris) expect(names).toContain(uri);

      const parsed = parseMediaPlaylist(text);
      expect(parsed.uri).toBe(`${rung}.mp4`);
      let next = parsed.map.offset + parsed.map.length;
      expect(parsed.segments[0]!.offset).toBe(next);
      for (const segment of parsed.segments) {
        expect(segment.offset).toBe(next);
        next += segment.length;
      }
      expect(next).toBeLessThanOrEqual((await stat(join(folder, `${rung}.mp4`))).size);
    }

    const master = await readFile(join(folder, 'master.m3u8'), 'utf8');
    expect(master).toContain('v480.m3u8');
    expect(master).toContain('v720.m3u8');
    expect(master.match(/mp4a\.40\.2/g)).toHaveLength(2);
    expect(master).toContain('RESOLUTION=1280x720');
    const small = await readFile(join(folder, 'master-small.m3u8'), 'utf8');
    expect(small).toContain('v480.m3u8');
    expect(small).not.toContain('v720.m3u8');
    expect(await readdir(join(outDir, 'poster'))).toEqual(['poster-small.webp', 'poster.webp']);

    await rm(join(TMP, 'hls-sample'), { recursive: true, force: true });
    await cp(outDir, join(TMP, 'hls-sample'), { recursive: true });
  }, 180_000);

  it('cuts three segments of two seconds per rung, each starting on a keyframe', async () => {
    const { folder, stream } = await run(false);
    expect(stream.status).toBe('ok');
    const ffprobe = process.env.SVK_FFPROBE ?? 'ffprobe';

    for (const rung of ['v480', 'v720']) {
      const text = await readFile(join(folder, `${rung}.m3u8`), 'utf8');
      expect(text).toContain('#EXT-X-TARGETDURATION:2\n');
      const { segments } = parseMediaPlaylist(text);
      expect(segments).toHaveLength(3);
      for (const segment of segments) expect(segment.duration).toBeCloseTo(2, 1);

      // The keyframes of the whole file: one at 0, 2 and 4 s (plus the encoder delay), so each segment opens on one.
      const { stdout } = await execFileAsync(ffprobe, [
        '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time,key_frame',
        '-of', 'csv=p=0', join(folder, `${rung}.mp4`),
      ]); // prettier-ignore
      const keyframes = stdout
        .split('\n')
        .map((line) => line.trim().split(','))
        .filter(([key]) => key === '1')
        .map(([, time]) => Math.round(Number(time) * 100) / 100);
      // The first frame sits at the encoder delay (a few frames), the rest 2 s apart.
      expect(keyframes).toHaveLength(3);
      expect(keyframes[0]).toBeLessThan(0.15);
      expect(keyframes[1]! - keyframes[0]!).toBeCloseTo(2, 1);
      expect(keyframes[2]! - keyframes[0]!).toBeCloseTo(4, 1);
    }

    // The masters' bandwidth comes from the two-second segments of the playlists.
    const master = await readFile(join(folder, 'master.m3u8'), 'utf8');
    const bandwidths = [...master.matchAll(/:BANDWIDTH=(\d+),AVERAGE-BANDWIDTH=(\d+)/g)];
    expect(bandwidths.length).toBeGreaterThan(0);
    for (const rung of ['v480', 'v720']) {
      const parsed = parseMediaPlaylist(await readFile(join(folder, `${rung}.m3u8`), 'utf8'));
      const { peak, average } = bandwidth(parsed);
      expect(bandwidths.map((match) => [Number(match[1]), Number(match[2])])).toContainEqual([
        peak,
        average,
      ]);
    }
  }, 180_000);

  it('writes no audio with audio: false', async () => {
    const { folder, stream } = await run(false);
    expect(stream.status).toBe('ok');
    expect(await readFile(join(folder, 'master.m3u8'), 'utf8')).not.toContain('mp4a');
    const result = await probe({
      bin: process.env.SVK_FFPROBE ?? 'ffprobe',
      file: join(folder, 'v480.mp4'),
    });
    expect(result.hasAudio).toBe(false);
  }, 180_000);
});
