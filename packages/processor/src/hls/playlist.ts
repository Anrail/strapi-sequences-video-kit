/** Media and master playlists of the HLS output (spec section 5). Pure text handling. */

export interface ParsedPlaylist {
  /** The media file named by the playlist. */
  uri: string;
  map: { length: number; offset: number };
  segments: { duration: number; length: number; offset: number }[];
}

export interface MasterRung {
  playlist: string;
  width: number;
  height: number;
  fps: number;
  codecs: string;
  peak: number;
  average: number;
}

const MAP_PREFIX = '#EXT-X-MAP:';

/** Replaces the media file name in the map URI and on segment lines; other lines stay as is. */
export const renameMedia = (playlist: string, from: string, to: string): string =>
  playlist
    .split('\n')
    .map((line) => {
      const text = line.trimEnd();
      if (text === from) return to;
      if (line.startsWith(MAP_PREFIX)) return line.replace(`URI="${from}"`, `URI="${to}"`);
      return line;
    })
    .join('\n');

const parseRange = (text: string): { length: number; offset?: number } => {
  const [length, offset] = text.split('@');
  return { length: Number(length), ...(offset === undefined ? {} : { offset: Number(offset) }) };
};

export const parseMediaPlaylist = (text: string): ParsedPlaylist => {
  let uri = '';
  let map: ParsedPlaylist['map'] | undefined;
  const segments: ParsedPlaylist['segments'] = [];
  let duration = 0;
  let range: { length: number; offset?: number } | undefined;
  let end = 0;

  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith(MAP_PREFIX)) {
      const name = /URI="([^"]*)"/.exec(line);
      const bytes = /BYTERANGE="([^"]*)"/.exec(line);
      if (!name || !bytes) throw new Error('EXT-X-MAP needs URI and BYTERANGE');
      const { length, offset = 0 } = parseRange(bytes[1]!);
      uri = name[1]!;
      map = { length, offset };
      end = offset + length;
    } else if (line.startsWith('#EXTINF:')) {
      duration = parseFloat(line.slice('#EXTINF:'.length));
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      range = parseRange(line.slice('#EXT-X-BYTERANGE:'.length));
    } else if (line !== '' && !line.startsWith('#')) {
      if (!range) throw new Error(`segment ${line} has no byte range`);
      const offset = range.offset ?? end;
      segments.push({ duration, length: range.length, offset });
      end = offset + range.length;
      range = undefined;
      uri ||= line;
    }
  }
  if (!map) throw new Error('playlist has no EXT-X-MAP');
  return { uri, map, segments };
};

/** Bits per second: the largest segment, and the whole file. */
export const bandwidth = ({ segments }: ParsedPlaylist): { peak: number; average: number } => {
  const peak = Math.max(0, ...segments.map((s) => Math.ceil((s.length * 8) / s.duration)));
  const bytes = segments.reduce((sum, s) => sum + s.length, 0);
  const seconds = segments.reduce((sum, s) => sum + s.duration, 0);
  return { peak, average: seconds > 0 ? Math.ceil((bytes * 8) / seconds) : 0 };
};

export const masterPlaylist = (rungs: MasterRung[]): string => {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const rung of [...rungs].sort((a, b) => a.height - b.height)) {
    lines.push(
      `#EXT-X-STREAM-INF:BANDWIDTH=${rung.peak},AVERAGE-BANDWIDTH=${rung.average},` +
        `RESOLUTION=${rung.width}x${rung.height},CODECS="${rung.codecs}",` +
        `FRAME-RATE=${rung.fps.toFixed(3)}`,
      rung.playlist
    );
  }
  return `${lines.join('\n')}\n`;
};

/** The rungs up to `small` pixels of height, or only the smallest one when none fits. */
export const smallMaster = (rungs: MasterRung[], small: number): string => {
  const sorted = [...rungs].sort((a, b) => a.height - b.height);
  const fits = sorted.filter((rung) => rung.height <= small);
  return masterPlaylist(fits.length > 0 ? fits : sorted.slice(0, 1));
};
