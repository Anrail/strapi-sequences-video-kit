import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  attachStream,
  parseMaster,
  parseMediaPlaylist,
  pickRung,
  type Rung,
} from '../front/stream-player';

const MASTER_URL = 'https://cdn.example.com/media/s/hls/master.m3u8';

const masterText = [
  '#EXTM3U',
  '#EXT-X-VERSION:7',
  '#EXT-X-INDEPENDENT-SEGMENTS',
  '#EXT-X-STREAM-INF:BANDWIDTH=2000000,AVERAGE-BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2",FRAME-RATE=30.000',
  'v720.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=500000,AVERAGE-BANDWIDTH=400000,RESOLUTION=640x360,CODECS="avc1.64001e,mp4a.40.2",FRAME-RATE=30.000',
  'v360.m3u8',
  '#EXT-X-STREAM-INF:BANDWIDTH=900000,AVERAGE-BANDWIDTH=700000,RESOLUTION=854x480,CODECS="avc1.64001e,mp4a.40.2",FRAME-RATE=30.000',
  '../other/v480.m3u8',
  '',
].join('\n');

const mediaText = (file: string) =>
  [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:2',
    '#EXT-X-PLAYLIST-TYPE:VOD',
    `#EXT-X-MAP:URI="${file}",BYTERANGE="800@0"`,
    '#EXTINF:2.000000,',
    '#EXT-X-BYTERANGE:40000@800',
    file,
    '#EXTINF:2.000000,',
    '#EXT-X-BYTERANGE:20000',
    file,
    '#EXTINF:1.500000,',
    '#EXT-X-BYTERANGE:5000@60800',
    file,
    '#EXT-X-ENDLIST',
    '',
  ].join('\n');

describe('parseMaster', () => {
  const rungs = parseMaster(masterText, MASTER_URL);

  it('returns the rungs ascending by height', () => {
    expect(rungs.map((r) => r.height)).toEqual([360, 480, 720]);
  });

  it('resolves URIs against the master URL', () => {
    expect(rungs.map((r) => r.uri)).toEqual([
      'https://cdn.example.com/media/s/hls/v360.m3u8',
      'https://cdn.example.com/media/s/other/v480.m3u8',
      'https://cdn.example.com/media/s/hls/v720.m3u8',
    ]);
  });

  it('keeps a quoted CODECS value whole', () => {
    expect(rungs[2]!.codecs).toBe('avc1.64001f,mp4a.40.2');
  });

  it('does not confuse RESOLUTION, BANDWIDTH and AVERAGE-BANDWIDTH', () => {
    expect(rungs[2]).toMatchObject({ width: 1280, height: 720, bandwidth: 2000000 });
    expect(rungs[0]).toMatchObject({ width: 640, height: 360, bandwidth: 500000 });
  });
});

describe('parseMediaPlaylist', () => {
  const media = parseMediaPlaylist(mediaText('v480.mp4'), 'https://cdn.example.com/a/v480.m3u8');

  it('reads the EXT-X-MAP URI and byte range', () => {
    expect(media.uri).toBe('https://cdn.example.com/a/v480.mp4');
    expect(media.map).toEqual({ length: 800, offset: 0 });
  });

  it('reads segments with an explicit length@offset', () => {
    expect(media.segments[0]).toMatchObject({ length: 40000, offset: 800 });
    expect(media.segments[2]).toMatchObject({ length: 5000, offset: 60800 });
  });

  it('continues after the previous range when the offset is absent', () => {
    expect(media.segments[1]).toMatchObject({ length: 20000, offset: 40800 });
  });

  it('takes the durations from EXTINF', () => {
    expect(media.segments.map((s) => s.duration)).toEqual([2, 2, 1.5]);
  });
});

describe('pickRung', () => {
  const rung = (height: number, width: number, bandwidth: number): Rung => ({
    uri: `v${height}.m3u8`,
    bandwidth,
    width,
    height,
    codecs: 'avc1.64001e',
  });
  const rungs = [rung(360, 640, 500000), rung(480, 854, 900000), rung(720, 1280, 2000000)];
  const fast = 1e9;

  it('takes the smallest rung without a measurement', () => {
    expect(pickRung(rungs, 5000, null).height).toBe(360);
  });

  it('stops at the first rung at least as wide as the box', () => {
    expect(pickRung(rungs, 800, fast).height).toBe(480);
    expect(pickRung(rungs, 854, fast).height).toBe(480);
    expect(pickRung(rungs, 855, fast).height).toBe(720);
  });

  it('uses all rungs when none is as wide as the box', () => {
    expect(pickRung(rungs, 5000, fast).height).toBe(720);
  });

  it('needs the throughput to carry the peak bandwidth with a 1.5 margin', () => {
    expect(pickRung(rungs, 5000, 1350000).height).toBe(480);
    expect(pickRung(rungs, 5000, 1349999).height).toBe(360);
    expect(pickRung(rungs, 5000, 3000000).height).toBe(720);
    expect(pickRung(rungs, 5000, 2999999).height).toBe(480);
  });

  it('falls back to the smallest rung when none qualifies', () => {
    expect(pickRung(rungs, 5000, 100).height).toBe(360);
  });
});

describe('attachStream', () => {
  type Request = { url: string; range: string | null; signal: AbortSignal };
  let requests: Request[];
  let appended: Uint8Array[];
  let sourceBuffers: number;
  let clock: number;
  let video: ReturnType<typeof makeVideo>;
  let revoked: string[];
  let players: { destroy(): void }[] = [];

  const makeVideo = () => ({
    src: '',
    clientWidth: 1280,
    currentTime: 0,
    buffered: { length: 0, start: () => 0, end: () => 0 },
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    removeAttribute: vi.fn(),
    load: vi.fn(),
  });

  const idle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await idle();
    expect(done()).toBe(true);
  };
  const ranges = () => requests.filter((r) => r.range).map((r) => r.range);

  beforeEach(() => {
    requests = [];
    appended = [];
    sourceBuffers = 0;
    clock = 0;
    revoked = [];
    video = makeVideo();

    class FakeSourceBuffer {
      updating = false;
      private listeners: (() => void)[] = [];
      addEventListener(_: string, listener: () => void) {
        this.listeners.push(listener);
      }
      appendBuffer(bytes: Uint8Array) {
        appended.push(bytes);
        this.updating = true;
        setTimeout(() => {
          this.updating = false;
          const listeners = this.listeners;
          this.listeners = [];
          listeners.forEach((listener) => listener());
        }, 0);
      }
      remove() {}
    }
    class FakeMediaSource {
      static isTypeSupported = () => true;
      readyState = 'open';
      duration = 0;
      addEventListener(_: string, listener: () => void) {
        setTimeout(listener, 0);
      }
      addSourceBuffer() {
        sourceBuffers++;
        return new FakeSourceBuffer();
      }
      endOfStream() {
        this.readyState = 'ended';
      }
    }
    vi.stubGlobal('MediaSource', FakeMediaSource);
    vi.stubGlobal('window', { devicePixelRatio: 1 });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => {
      revoked.push(url);
    });
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { signal: AbortSignal; headers?: { Range: string } }) => {
        const range = init.headers?.Range ?? null;
        requests.push({ url, range, signal: init.signal });
        clock += 100; // every request takes 0.1 s
        if (!range) {
          const body = url.endsWith('master.m3u8')
            ? masterText
            : mediaText(url.split('/').pop()!.replace('.m3u8', '.mp4'));
          return new Response(body);
        }
        const [from, to] = range.slice(6).split('-').map(Number) as [number, number];
        const bytes = new Uint8Array(to - from + 1);
        const half = Math.floor(bytes.length / 2);
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(bytes.slice(0, half));
              controller.enqueue(bytes.slice(half));
              controller.close();
            },
          })
        );
      })
    );
  });

  afterEach(() => {
    players.forEach((player) => player.destroy());
    players = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const attach = () => {
    const player = attachStream(video as unknown as HTMLVideoElement, MASTER_URL, {
      bufferAhead: 10,
    });
    players.push(player);
    return player;
  };

  it('fetches the master and the first media playlist before start()', async () => {
    attach();
    await until(() => requests.length >= 2);
    await idle();

    expect(requests.map((r) => r.url)).toEqual([
      MASTER_URL,
      'https://cdn.example.com/media/s/hls/v360.m3u8',
    ]);
    expect(video.src).toBe('blob:fake');
  });

  it('appends nothing before start()', async () => {
    attach();
    await until(() => requests.length >= 2);
    for (let i = 0; i < 10; i++) await idle();

    expect(ranges()).toEqual([]);
    expect(appended).toHaveLength(0);
    expect(sourceBuffers).toBe(0);
  });

  it('asks for the init range and segment 0 in one request after start()', async () => {
    const player = attach();
    await until(() => requests.length >= 2);
    player.start();
    await until(() => ranges().length >= 1);

    expect(ranges()[0]).toBe('bytes=0-40799');
    expect(requests.filter((r) => r.url.endsWith('v360.mp4')).length).toBeGreaterThanOrEqual(1);
  });

  it('appends each chunk of the body as it arrives', async () => {
    const player = attach();
    player.start();
    await until(() => appended.length >= 2);

    expect(appended[0]!.byteLength + appended[1]!.byteLength).toBe(40800);
    expect(appended).toHaveLength(2);
  });

  it('fetches the init range of a new rung separately, then its segment', async () => {
    const player = attach();
    player.start();
    await until(() => ranges().length >= 3);

    // 40800 bytes in 0.1 s is 3.3 Mbit/s: the 720 rung (2 Mbit/s peak) now qualifies.
    expect(ranges().slice(0, 3)).toEqual(['bytes=0-40799', 'bytes=0-799', 'bytes=40800-60799']);
    const urls = requests.filter((r) => r.range).map((r) => r.url.split('/').pop());
    expect(urls.slice(0, 3)).toEqual(['v360.mp4', 'v720.mp4', 'v720.mp4']);
  });

  it('aborts the fetches and revokes the object URL on destroy()', async () => {
    const player = attach();
    player.start();
    await until(() => ranges().length >= 1);
    player.destroy();

    expect(requests.every((r) => r.signal.aborted)).toBe(true);
    expect(revoked).toEqual(['blob:fake']);
    expect(video.removeAttribute).toHaveBeenCalledWith('src');
  });
});
