import { describe, expect, it } from 'vitest';
import { hlsRungArgs, hlsRungs } from '../src/ffmpeg/args';

const rung = { height: 720, crf: 23, maxrateKbps: 3000 };

describe('hlsRungArgs', () => {
  it('builds the list of spec section 5 with audio and threads', () => {
    expect(
      hlsRungArgs({
        input: 'in.mp4',
        rung,
        fps: 30,
        sourceFps: 30,
        audio: true,
        threads: 2,
        playlist: 'out/v720.m3u8',
        segmentSeconds: 2,
      })
    ).toEqual([
      '-i', 'in.mp4',
      '-vf', 'scale=-2:720',
      '-c:v', 'libx264',
      '-profile:v', 'high',
      '-preset', 'medium',
      '-crf', '23',
      '-maxrate', '3000k',
      '-bufsize', '6000k',
      '-pix_fmt', 'yuv420p',
      '-g', '60',
      '-keyint_min', '60',
      '-sc_threshold', '0',
      '-map_metadata', '-1',
      '-threads', '2',
      '-c:a', 'aac', '-b:a', '128k', '-ac', '2',
      '-f', 'hls',
      '-hls_time', '2',
      '-hls_playlist_type', 'vod',
      '-hls_segment_type', 'fmp4',
      '-hls_flags', 'single_file',
      '-y', 'out/v720.m3u8',
    ]); // prettier-ignore
  });

  it('sets -r only when the source is faster than maxFps', () => {
    const base = { input: 'i', rung, audio: false, threads: 0, playlist: 'p', segmentSeconds: 2 };
    const capped = hlsRungArgs({ ...base, fps: 30, sourceFps: 60 });
    expect(capped[capped.indexOf('-r') + 1]).toBe('30');
    expect(hlsRungArgs({ ...base, fps: 30, sourceFps: 30 })).not.toContain('-r');
    expect(hlsRungArgs({ ...base, fps: 24, sourceFps: 24 })).not.toContain('-r');
  });

  it('uses a GOP of two seconds', () => {
    const base = { input: 'i', rung, audio: false, threads: 0, playlist: 'p', segmentSeconds: 2 };
    const at30 = hlsRungArgs({ ...base, fps: 30, sourceFps: 30 });
    expect(at30[at30.indexOf('-g') + 1]).toBe('60');
    expect(at30[at30.indexOf('-keyint_min') + 1]).toBe('60');
    const at25 = hlsRungArgs({ ...base, fps: 25, sourceFps: 25 });
    expect(at25[at25.indexOf('-g') + 1]).toBe('50');
    expect(at25[at25.indexOf('-keyint_min') + 1]).toBe('50');
  });

  it('drops the audio with -an and omits threads at 0', () => {
    const args = hlsRungArgs({
      input: 'i',
      rung,
      fps: 30,
      sourceFps: 30,
      audio: false,
      threads: 0,
      playlist: 'p',
      segmentSeconds: 2,
    });
    expect(args).toContain('-an');
    expect(args).not.toContain('-c:a');
    expect(args).not.toContain('-threads');
  });
});

describe('hlsRungs', () => {
  const r = (height: number) => ({ height, crf: 23, maxrateKbps: height * 4 });

  it('drops rungs taller than the source and sorts', () => {
    expect(hlsRungs([r(1080), r(480), r(720)], 720).map((x) => x.height)).toEqual([480, 720]);
  });

  it('keeps the smallest rung, clamped to an even source height', () => {
    expect(hlsRungs([r(720), r(480)], 361)).toEqual([{ ...r(480), height: 360 }]);
  });

  it('keeps the first of duplicate heights', () => {
    const first = { height: 480, crf: 20, maxrateKbps: 1 };
    const out = hlsRungs([first, { ...first, crf: 30 }, r(720)], 1080);
    expect(out).toEqual([first, r(720)]);
    // Clamping can create a duplicate too.
    expect(hlsRungs([r(480), r(720)], 400).map((x) => x.height)).toEqual([400]);
  });
});
