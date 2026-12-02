import { describe, expect, it } from 'vitest';

import { mimeFor } from '../server/src/core/mime';
import { rewriteAfManifest, rewritePlaylist, storedName } from '../server/src/core/rewrite';

describe('storedName', () => {
  it('is the last path segment, without the query and the hash', () => {
    expect(storedName('https://cdn/1/2/c000_ab12cd34ef.bin?x=1')).toBe('c000_ab12cd34ef.bin');
    expect(storedName('https://cdn/1/2/c000_ab12cd34ef.bin#t=1')).toBe('c000_ab12cd34ef.bin');
    expect(storedName('/uploads/poster_ab12cd34ef.jpg?next=/a/b')).toBe('poster_ab12cd34ef.jpg');
  });
});

describe('rewriteAfManifest', () => {
  const manifest = {
    codec: 'avc1.640028',
    width: 1920,
    height: 1080,
    fps: 30,
    // Base64 of an avcC box: it holds slashes, which are not paths.
    description: 'AWQAKP/hABlnZAAorNlAeAIn5Q==',
    totalFrames: 2,
    chunks: [
      { file: 'c000.bin', size: 5 },
      { file: 'c001.bin', size: 7 },
    ],
    frames: [
      { c: 0, o: 0, l: 5, t: 0, ty: 'key' },
      { c: 1, o: 0, l: 7, t: 33333, ty: 'key' },
    ],
  };
  const names = new Map([
    ['c000.bin', 'c000_aaaaaaaaaa.bin'],
    ['c001.bin', 'c001_bbbbbbbbbb.bin'],
  ]);

  it('replaces every chunk file and keeps everything else byte for byte', () => {
    const json = JSON.stringify(manifest);

    expect(rewriteAfManifest(json, names)).toBe(
      json
        .replace('"c000.bin"', '"c000_aaaaaaaaaa.bin"')
        .replace('"c001.bin"', '"c001_bbbbbbbbbb.bin"')
    );
  });

  it('serialises without spaces', () => {
    const rewritten = rewriteAfManifest(JSON.stringify(manifest, null, 2), names);

    expect(rewritten).toBe(rewriteAfManifest(JSON.stringify(manifest), names));
    expect(rewritten).not.toMatch(/\s/);
  });

  it('throws on a chunk name that is missing from the map', () => {
    const partial = new Map([['c000.bin', 'c000_aaaaaaaaaa.bin']]);

    expect(() => rewriteAfManifest(JSON.stringify(manifest), partial)).toThrow('c001.bin');
  });

  it('throws when a chunk would name a path', () => {
    for (const stored of ['1/c001.bin', 'https://cdn/c001.bin', '..\\c001.bin']) {
      const paths = new Map([...names, ['c001.bin', stored]]);

      expect(() => rewriteAfManifest(JSON.stringify(manifest), paths)).toThrow('bare file name');
    }
  });

  it('throws on a manifest without a chunk list', () => {
    expect(() => rewriteAfManifest('{"codec":"avc1"}', names)).toThrow('chunks');
  });
});

describe('rewritePlaylist', () => {
  const names = new Map([
    ['v480.mp4', 'v480_aaaaaaaaaa.mp4'],
    ['v480.m3u8', 'v480_bbbbbbbbbb.m3u8'],
    ['v720.m3u8', 'v720_cccccccccc.m3u8'],
  ]);

  const media = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:4',
    '#EXT-X-MAP:URI="v480.mp4",BYTERANGE="800@0"',
    '#EXTINF:4.000000,',
    '#EXT-X-BYTERANGE:1000@800',
    'v480.mp4',
    '#EXTINF:3.900000,',
    '#EXT-X-BYTERANGE:900@1800',
    'v480.mp4',
    '#EXT-X-ENDLIST',
    '',
  ];

  it('replaces the names on URI lines and in URI attributes, and nothing else', () => {
    const expected = media.map((line) => line.replace('v480.mp4', 'v480_aaaaaaaaaa.mp4'));

    expect(rewritePlaylist(media.join('\n'), names)).toBe(expected.join('\n'));
  });

  it('rewrites the playlist names of a master', () => {
    const master = [
      '#EXTM3U',
      '#EXT-X-STREAM-INF:BANDWIDTH=1200000,CODECS="avc1.640028,mp4a.40.2"',
      'v480.m3u8',
      '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="v720.m3u8"',
      '#EXT-X-MEDIA:URI="v480.m3u8",TYPE=AUDIO,X-URI="kept"',
    ].join('\n');

    expect(rewritePlaylist(master, names)).toBe(
      [
        '#EXTM3U',
        '#EXT-X-STREAM-INF:BANDWIDTH=1200000,CODECS="avc1.640028,mp4a.40.2"',
        'v480_bbbbbbbbbb.m3u8',
        '#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=90000,URI="v720_cccccccccc.m3u8"',
        '#EXT-X-MEDIA:URI="v480_bbbbbbbbbb.m3u8",TYPE=AUDIO,X-URI="kept"',
      ].join('\n')
    );
  });

  it('preserves the line endings', () => {
    expect(rewritePlaylist('#EXTM3U\r\nv480.m3u8\r\n\r\nv720.m3u8\n', names)).toBe(
      '#EXTM3U\r\nv480_bbbbbbbbbb.m3u8\r\n\r\nv720_cccccccccc.m3u8\n'
    );
  });

  it('throws on an unknown name', () => {
    expect(() => rewritePlaylist('#EXTM3U\nv1080.m3u8\n', names)).toThrow('v1080.m3u8');
    expect(() => rewritePlaylist('#EXT-X-MAP:URI="v1080.mp4"\n', names)).toThrow('v1080.mp4');
  });

  it('throws when a line would name a path', () => {
    const paths = new Map([['v480.m3u8', 'hls/v480.m3u8']]);

    expect(() => rewritePlaylist('v480.m3u8\n', paths)).toThrow('bare file name');
  });
});

describe('mimeFor', () => {
  it('knows the types of the published files', () => {
    expect(mimeFor('c000.bin')).toBe('application/octet-stream');
    expect(mimeFor('fallback.mp4')).toBe('video/mp4');
    expect(mimeFor('manifest.json')).toBe('application/json');
    expect(mimeFor('master.m3u8')).toBe('application/vnd.apple.mpegurl');
    expect(mimeFor('poster.jpg')).toBe('image/jpeg');
    expect(mimeFor('poster.jpeg')).toBe('image/jpeg');
    expect(mimeFor('poster.webp')).toBe('image/webp');
    expect(mimeFor('poster-small.webp')).toBe('image/webp');
  });

  it('throws on any other name', () => {
    for (const name of ['v480.m4s', 'poster.png', 'bin', 'toString', 'a.constructor']) {
      expect(() => mimeFor(name)).toThrow(name);
    }
  });
});
