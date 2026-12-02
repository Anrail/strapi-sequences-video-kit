import { describe, expect, it } from 'vitest';
import {
  bandwidth,
  masterPlaylist,
  parseMediaPlaylist,
  renameMedia,
  smallMaster,
} from '../src/hls/playlist';

const PLAYLIST = `#EXTM3U
#EXT-X-VERSION:7
#EXT-X-TARGETDURATION:4
#EXT-X-MEDIA-SEQUENCE:0
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-MAP:URI="v480.m4s",BYTERANGE="800@0"
#EXTINF:4.000000,
#EXT-X-BYTERANGE:40000@800
v480.m4s
#EXTINF:4.000000,
#EXT-X-BYTERANGE:20000
v480.m4s
#EXTINF:2.000000,
#EXT-X-BYTERANGE:5000@60800
v480.m4s
#EXT-X-ENDLIST
`;

describe('renameMedia', () => {
  it('changes only the map URI and the segment lines', () => {
    const renamed = renameMedia(PLAYLIST, 'v480.m4s', 'v480.mp4');
    expect(renamed).toBe(PLAYLIST.replaceAll('v480.m4s', 'v480.mp4'));
    expect(renamed.split('\n').filter((l) => l.includes('v480.mp4'))).toHaveLength(4);
  });

  it('leaves other lines alone even when they contain the name', () => {
    const text = '#EXTM3U\n# note v1.m4s\n#EXT-X-MAP:URI="v1.m4s",BYTERANGE="1@0"\nv1.m4s\n';
    expect(renameMedia(text, 'v1.m4s', 'v1.mp4')).toBe(
      '#EXTM3U\n# note v1.m4s\n#EXT-X-MAP:URI="v1.mp4",BYTERANGE="1@0"\nv1.mp4\n'
    );
  });
});

describe('parseMediaPlaylist', () => {
  it('reads ranges, durations and the map', () => {
    expect(parseMediaPlaylist(PLAYLIST)).toEqual({
      uri: 'v480.m4s',
      map: { length: 800, offset: 0 },
      segments: [
        { duration: 4, length: 40000, offset: 800 },
        { duration: 4, length: 20000, offset: 40800 },
        { duration: 2, length: 5000, offset: 60800 },
      ],
    });
  });
});

describe('bandwidth', () => {
  it('gives the peak and the average in bits per second', () => {
    // peak: 40000 * 8 / 4 = 80000; average: 65000 * 8 / 10 = 52000
    expect(bandwidth(parseMediaPlaylist(PLAYLIST))).toEqual({ peak: 80000, average: 52000 });
  });

  it('rounds up', () => {
    const parsed = {
      uri: 'a',
      map: { length: 1, offset: 0 },
      segments: [{ duration: 3, length: 10, offset: 1 }],
    };
    expect(bandwidth(parsed)).toEqual({ peak: 27, average: 27 });
  });
});

const rungs = [
  { playlist: 'v480.m3u8', width: 854, height: 480, fps: 30, codecs: 'avc1.64001e,mp4a.40.2', peak: 900000, average: 700000 },
  { playlist: 'v720.m3u8', width: 1280, height: 720, fps: 30, codecs: 'avc1.64001f', peak: 2000000, average: 1500000 },
]; // prettier-ignore

describe('masterPlaylist', () => {
  it('writes the rungs in ascending height', () => {
    expect(masterPlaylist([rungs[1]!, rungs[0]!])).toBe(
      [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        '#EXT-X-INDEPENDENT-SEGMENTS',
        '#EXT-X-STREAM-INF:BANDWIDTH=900000,AVERAGE-BANDWIDTH=700000,RESOLUTION=854x480,CODECS="avc1.64001e,mp4a.40.2",FRAME-RATE=30.000',
        'v480.m3u8',
        '#EXT-X-STREAM-INF:BANDWIDTH=2000000,AVERAGE-BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="avc1.64001f",FRAME-RATE=30.000',
        'v720.m3u8',
        '',
      ].join('\n')
    );
  });
});

describe('smallMaster', () => {
  it('lists only the rungs up to small', () => {
    const text = smallMaster(rungs, 480);
    expect(text).toContain('v480.m3u8');
    expect(text).not.toContain('v720.m3u8');
    expect(smallMaster(rungs, 720)).toBe(masterPlaylist(rungs));
  });

  it('falls back to the smallest rung', () => {
    const text = smallMaster(rungs, 240);
    expect(text).toBe(masterPlaylist([rungs[0]!]));
  });
});
