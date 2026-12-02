import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { finished } from 'node:stream/promises';
import { describe, expect, it, vi } from 'vitest';
import { ProbeError } from '../src/errors';
import { detectTools, probe } from '../src/ffmpeg/probe';
import type { SpawnFn } from '../src/ffmpeg/run';

interface Reply {
  stdout?: string;
  stderr?: string;
  code?: number;
  /** The binary cannot be started. */
  missing?: boolean;
}

const fakeSpawn = (reply: (command: string, args: string[]) => Reply) =>
  vi.fn<SpawnFn>((command, args) => {
    const { stdout = '', stderr = '', code = 0, missing = false } = reply(command, args);
    const child = Object.assign(new EventEmitter(), {
      pid: missing ? undefined : 4242,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      kill: () => true,
    });
    setImmediate(() => {
      if (missing)
        child.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }));
      child.stdout.end(stdout);
      child.stderr.end(stderr);
      void Promise.all([finished(child.stdout), finished(child.stderr)]).then(() =>
        child.emit('close', missing ? -2 : code)
      );
    });
    return child;
  });

type Stream = Record<string, unknown>;

const fixtureText = readFileSync(join(__dirname, 'fixtures', 'ffprobe-video.json'), 'utf8');

const fixture = () =>
  JSON.parse(fixtureText) as { streams: Stream[]; format: Record<string, unknown> };

const audioStream: Stream = { index: 1, codec_type: 'audio', codec_name: 'aac' };

const probeJson = (json: unknown) =>
  probe({
    bin: 'ffprobe',
    file: 'in.mp4',
    spawn: fakeSpawn(() => ({ stdout: JSON.stringify(json) })),
  });

/** The fixture with some fields of the video stream replaced; `undefined` removes a field. */
const withVideo = (fields: Stream) => {
  const json = fixture();
  json.streams[0] = { ...json.streams[0], ...fields };
  return json;
};

describe('probe', () => {
  it('asks ffprobe for the streams and the format as JSON', async () => {
    const spawn = fakeSpawn(() => ({ stdout: fixtureText }));
    await probe({ bin: '/usr/bin/ffprobe', file: 'in.mp4', spawn });
    expect(spawn.mock.calls[0]?.slice(0, 2)).toEqual([
      '/usr/bin/ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', 'in.mp4'],
    ]);
  });

  it('reads the video stream and the format', async () => {
    expect(await probeJson(fixture())).toEqual({
      width: 1280,
      height: 720,
      fps: 50,
      duration: 1,
      frames: 50,
      hasAudio: false,
      videoCodec: 'h264',
      bytes: 490855,
    });
  });

  it('rounds a fractional frame rate to 3 decimals', async () => {
    const result = await probeJson(withVideo({ r_frame_rate: '30000/1001' }));
    expect(result.fps).toBe(29.97);
  });

  it('falls back to the average frame rate when r_frame_rate is 0/0', async () => {
    const result = await probeJson(
      withVideo({ r_frame_rate: '0/0', avg_frame_rate: '24000/1001' })
    );
    expect(result.fps).toBe(23.976);
  });

  it('computes the frames from the duration when nb_frames is missing', async () => {
    const result = await probeJson(withVideo({ nb_frames: undefined, duration: '2.500000' }));
    expect(result.frames).toBe(125);
    expect(result.duration).toBe(2.5);
  });

  it('computes the frames from the duration when nb_frames is 0', async () => {
    const result = await probeJson(withVideo({ nb_frames: '0' }));
    expect(result.frames).toBe(50);
  });

  it('falls back to the format duration and to 0 bytes', async () => {
    const json = withVideo({ duration: undefined, nb_frames: undefined });
    json.format = { duration: '4.000000' };
    const result = await probeJson(json);
    expect(result.duration).toBe(4);
    expect(result.frames).toBe(200);
    expect(result.bytes).toBe(0);
  });

  it('takes the first video stream and sees an audio stream', async () => {
    const json = fixture();
    json.streams = [audioStream, json.streams[0]!, { ...json.streams[0], width: 320 }];
    const result = await probeJson(json);
    expect(result.hasAudio).toBe(true);
    expect(result.width).toBe(1280);
  });

  it('throws when there is no video stream', async () => {
    const json = fixture();
    json.streams = [audioStream];
    const failure = await probeJson(json).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ProbeError);
    expect((failure as ProbeError).name).toBe('ProbeError');
    expect((failure as ProbeError).retryable).toBe(false);
    expect((failure as ProbeError).message).toBe('no video stream in in.mp4');
  });

  it('throws with the stderr tail on a non-zero exit', async () => {
    const spawn = fakeSpawn(() => ({
      code: 1,
      stderr: 'in.mp4: Invalid data found when processing input\n',
    }));
    const failure = probe({ bin: 'ffprobe', file: 'in.mp4', spawn });
    await expect(failure).rejects.toBeInstanceOf(ProbeError);
    await expect(failure).rejects.toThrow('Invalid data found when processing input');
  });

  it('throws with the stderr tail on invalid JSON', async () => {
    const spawn = fakeSpawn(() => ({ stdout: '{ "streams": [', stderr: 'truncated output' }));
    const failure = probe({ bin: 'ffprobe', file: 'in.mp4', spawn });
    await expect(failure).rejects.toBeInstanceOf(ProbeError);
    await expect(failure).rejects.toThrow('truncated output');
  });

  it('throws a ProbeError when the binary is missing', async () => {
    const spawn = fakeSpawn(() => ({ missing: true }));
    const failure = probe({ bin: '/missing/ffprobe', file: 'in.mp4', spawn });
    await expect(failure).rejects.toBeInstanceOf(ProbeError);
    await expect(failure).rejects.toThrow('/missing/ffprobe');
  });
});

const ENCODERS = `Encoders:
 V..... = Video
 A..... = Audio
 ------
 V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC (codec h264)
 V....D libx264rgb           libx264 H.264 RGB (codec h264)
 V....D libx265              libx265 H.265 / HEVC (codec hevc)
 V..... libwebp              libwebp WebP image (codec webp)
 V..... libwebp_anim         libwebp WebP image (codec webp)
 A....D aac                  AAC (Advanced Audio Coding)
`;

/** Similar names and descriptions, but none of the four encoders. */
const OTHER_ENCODERS = `Encoders:
 ------
 V....D libx264rgb           libx264 H.264 RGB (codec h264)
 V..... webp_something        not libwebp (codec webp)
 V....D hevc_nvenc           NVIDIA NVENC hevc encoder, not libx265 (codec hevc)
 A....D aac_mf               AAC via MediaFoundation (codec aac)
`;

const tools = (encoders: string, missing: string[] = []) =>
  fakeSpawn((command, args) => {
    if (missing.includes(command)) return { missing: true };
    if (args.includes('-encoders')) return { stdout: encoders };
    return {
      stdout: `${command} version 6.1.1-3ubuntu5 Copyright (c) 2000-2023 the FFmpeg developers\nbuilt with gcc 13\n`,
    };
  });

describe('detectTools', () => {
  it('reads the versions and the encoders', async () => {
    const spawn = tools(ENCODERS);
    expect(await detectTools({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', spawn })).toEqual({
      ffmpeg: { ok: true, path: 'ffmpeg', version: '6.1.1-3ubuntu5' },
      ffprobe: { ok: true, path: 'ffprobe', version: '6.1.1-3ubuntu5' },
      encoders: { libx264: true, libx265: true, libwebp: true, aac: true },
    });
    expect(spawn.mock.calls.map((call) => call.slice(0, 2))).toEqual(
      expect.arrayContaining([
        ['ffmpeg', ['-version']],
        ['ffprobe', ['-version']],
        ['ffmpeg', ['-hide_banner', '-encoders']],
      ])
    );
  });

  it('matches encoder names only', async () => {
    const result = await detectTools({
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      spawn: tools(OTHER_ENCODERS),
    });
    expect(result.encoders).toEqual({ libx264: false, libx265: false, libwebp: false, aac: false });
  });

  it('reports a missing binary as not ok', async () => {
    const result = await detectTools({
      ffmpeg: '/missing/ffmpeg',
      ffprobe: 'ffprobe',
      spawn: tools(ENCODERS, ['/missing/ffmpeg']),
    });
    expect(result.ffmpeg).toEqual({ ok: false, path: '/missing/ffmpeg' });
    expect(result.ffprobe.ok).toBe(true);
    expect(result.encoders).toEqual({ libx264: false, libx265: false, libwebp: false, aac: false });
  });

  it('does not throw when spawn itself throws', async () => {
    const spawn: SpawnFn = () => {
      throw new Error('spawn EINVAL');
    };
    const result = await detectTools({ ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', spawn });
    expect(result.ffmpeg.ok).toBe(false);
    expect(result.ffprobe.ok).toBe(false);
  });
});
