// A front COPIES this file into its own source and must not import it from the plugin package;
// the copy records the plugin commit it was taken from in a line of its header, so it can be
// compared with the source later. Standalone: no imports, browser types only.
//
// A small player for the one HLS format strapi-sequences-video-kit writes: per rung a single fMP4
// file addressed by byte ranges (EXT-X-MAP + EXT-X-BYTERANGE), and a master listing the rungs.
// It replaces hls.js for these streams (D19 Task 4.10): no generic engine to download before the
// manifests, and the bytes of a range are appended to Media Source Extensions as they arrive, so the
// first frame does not wait for the whole first segment. Where MSE is missing (iPhone Safari), the
// front plays the master natively instead.

export interface Rung {
  uri: string;
  bandwidth: number;
  width: number;
  height: number;
  codecs: string;
}

export interface ByteRange {
  offset: number;
  length: number;
}

export interface MediaPlaylist {
  uri: string;
  map: ByteRange;
  segments: (ByteRange & { duration: number })[];
}

const attr = (line: string, name: string) =>
  new RegExp(`[:,]${name}=("([^"]*)"|[^,]*)`).exec(line)?.[2] ??
  new RegExp(`[:,]${name}=([^,]*)`).exec(line)?.[1];

/** The rungs of a master playlist, ascending by height; URIs resolved against `base`. */
export const parseMaster = (text: string, base: string): Rung[] => {
  const lines = text.split(/\r?\n/);
  const rungs: Rung[] = [];
  lines.forEach((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
    const [width, height] = (attr(line, 'RESOLUTION') ?? '0x0').split('x').map(Number);
    rungs.push({
      uri: new URL(lines[i + 1]!.trim(), base).href,
      bandwidth: Number(attr(line, 'BANDWIDTH')),
      width: width!,
      height: height!,
      codecs: attr(line, 'CODECS') ?? '',
    });
  });
  return rungs.sort((a, b) => a.height - b.height);
};

const range = (value: string, after: number): ByteRange => {
  const [length, offset] = value.split('@');
  return { length: Number(length), offset: offset === undefined ? after : Number(offset) };
};

/** A media playlist of one single-file rung: its init range and its segments' ranges. */
export const parseMediaPlaylist = (text: string, base: string): MediaPlaylist => {
  let uri = '';
  let map: ByteRange = { offset: 0, length: 0 };
  const segments: MediaPlaylist['segments'] = [];
  let duration = 0;
  let next: ByteRange | null = null;
  let end = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#EXT-X-MAP:')) {
      map = range(attr(line, 'BYTERANGE') ?? '0@0', 0);
      uri = new URL(attr(line, 'URI') ?? '', base).href;
      end = map.offset + map.length;
    } else if (line.startsWith('#EXTINF:')) {
      duration = parseFloat(line.slice(8));
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      next = range(line.slice(17), end);
    } else if (line && !line.startsWith('#') && next) {
      segments.push({ ...next, duration });
      end = next.offset + next.length;
      next = null;
    }
  }
  return { uri, map, segments };
};

/**
 * The rung to load next. Rungs up to the first one at least as wide as the player (`boxWidth`
 * device pixels; all of them when none is) are candidates, as hls.js's `capLevelToPlayerSize`
 * does; of those, the tallest whose peak bandwidth the measured throughput carries with a 1.5
 * margin. Before any measurement, and when none qualifies, the smallest.
 */
export const pickRung = (rungs: Rung[], boxWidth: number, bps: number | null): Rung => {
  const cap = rungs.findIndex((r) => r.width >= boxWidth);
  const pool = cap === -1 ? rungs : rungs.slice(0, cap + 1);
  if (bps === null) return pool[0]!;
  return pool.filter((r) => r.bandwidth * 1.5 <= bps).at(-1) ?? pool[0]!;
};

export interface StreamPlayer {
  /** Fetches and appends; a background calls it at once, a player on the first `play`. */
  start(): void;
  destroy(): void;
}

/** Whether this browser can use the MSE path for these codecs; check it before native HLS. */
export const canPlayWithMse = (codecs = 'avc1.64001e') =>
  typeof MediaSource !== 'undefined' &&
  MediaSource.isTypeSupported(`video/mp4; codecs="${codecs}"`);

/** Plays `masterUrl` in `video` through MSE, keeping `bufferAhead` seconds loaded. */
export const attachStream = (
  video: HTMLVideoElement,
  masterUrl: string,
  { bufferAhead }: { bufferAhead: number }
): StreamPlayer => {
  const abort = new AbortController();
  const { signal } = abort;
  const source = new MediaSource();
  const objectUrl = URL.createObjectURL(source);
  video.src = objectUrl;
  const opened = new Promise<void>((resolve) =>
    source.addEventListener('sourceopen', () => resolve(), { once: true })
  );
  // The manifests are tiny: fetched at once, whatever the mode, so playback starts with no wait.
  const text = (url: string) => fetch(url, { signal }).then((r) => r.text());
  const master = text(masterUrl).then((t) => parseMaster(t, masterUrl));
  const playlists = new Map<string, Promise<MediaPlaylist>>();
  const playlist = (rung: Rung) => {
    if (!playlists.has(rung.uri)) {
      playlists.set(
        rung.uri,
        text(rung.uri).then((t) => parseMediaPlaylist(t, rung.uri))
      );
    }
    return playlists.get(rung.uri)!;
  };
  void master.then((rungs) => rungs[0] && playlist(rungs[0])).catch(() => {});

  let buffer: SourceBuffer | null = null;
  let codecs = '';
  let current: string | null = null;
  let index = 0;
  let bps: number | null = null;
  let started = false;

  const updated = () =>
    new Promise<void>((resolve) =>
      buffer!.addEventListener('updateend', () => resolve(), { once: true })
    );
  const append = async (bytes: Uint8Array<ArrayBuffer>) => {
    if (buffer!.updating) await updated();
    try {
      buffer!.appendBuffer(bytes);
    } catch (error) {
      if ((error as DOMException).name !== 'QuotaExceededError') throw error;
      // Full: drop what has been played, then try once more.
      buffer!.remove(0, Math.max(0, video.currentTime - 2));
      await updated();
      buffer!.appendBuffer(bytes);
    }
    await updated();
  };
  /** Streams one byte range into the buffer, chunk by chunk; returns the bytes per second. */
  const load = async (uri: string, from: number, to: number) => {
    const began = performance.now();
    const response = await fetch(uri, { signal, headers: { Range: `bytes=${from}-${to - 1}` } });
    const reader = response.body!.getReader();
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      await append(value);
    }
    const seconds = (performance.now() - began) / 1000;
    return seconds > 0.05 ? (received * 8) / seconds : null;
  };
  const ahead = () => {
    const ranges = video.buffered;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= video.currentTime + 0.1 && video.currentTime < ranges.end(i)) {
        return ranges.end(i) - video.currentTime;
      }
    }
    return 0;
  };
  const wait = () =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (signal.aborted || ahead() < bufferAhead) {
          video.removeEventListener('timeupdate', check);
          video.removeEventListener('seeking', check);
          resolve();
        }
      };
      video.addEventListener('timeupdate', check);
      video.addEventListener('seeking', check);
    });

  const run = async () => {
    const rungs = await master;
    await opened;
    let media = await playlist(rungs[0]!);
    source.duration = media.segments.reduce((sum, s) => sum + s.duration, 0);
    while (!signal.aborted) {
      if (index >= media.segments.length) {
        if (source.readyState === 'open' && !buffer!.updating) source.endOfStream();
        await wait(); // a seek back (the loop, or the visitor) moves `index`
        continue;
      }
      const rung = pickRung(rungs, video.clientWidth * (window.devicePixelRatio || 1), bps);
      media = await playlist(rung);
      const segment = media.segments[index]!;
      let from = segment.offset;
      if (current !== rung.uri) {
        const type = `video/mp4; codecs="${rung.codecs}"`;
        if (!buffer) buffer = source.addSourceBuffer(type);
        else if (rung.codecs !== codecs && 'changeType' in buffer) buffer.changeType(type);
        codecs = rung.codecs;
        current = rung.uri;
        // The init range sits right before the first segment: one request carries both.
        if (media.map.offset + media.map.length === segment.offset) from = media.map.offset;
        else await load(media.uri, media.map.offset, media.map.offset + media.map.length);
      }
      bps = (await load(media.uri, from, segment.offset + segment.length)) ?? bps;
      index++;
      if (ahead() >= bufferAhead) await wait();
    }
  };

  // A seek to a time that is not buffered (a loop after eviction, or a visitor's seek) refetches.
  video.addEventListener('seeking', () => {
    void master.then(async () => {
      const media = current ? await playlists.get(current) : null;
      if (!media) return;
      let t = 0;
      const at = media.segments.findIndex((s) => (t += s.duration) > video.currentTime);
      // The first frame of a file starts a few hundredths after 0: a loop back to 0 is buffered.
      const buffered = [...Array(video.buffered.length).keys()].some(
        (i) =>
          video.buffered.start(i) - 0.25 <= video.currentTime &&
          video.currentTime < video.buffered.end(i)
      );
      if (!buffered && at >= 0) index = at;
    });
  });

  return {
    start() {
      if (started) return;
      started = true;
      run().catch((error) => {
        if (!signal.aborted) console.warn('[svk-stream]', error);
      });
    },
    destroy() {
      abort.abort();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
    },
  };
};
