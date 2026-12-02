/** Produces one HLS output: a playlist and a media file per rung, and two masters (spec 5). */
import { mkdir, open, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFile, MP4BoxBuffer } from 'mp4box';
import { describeFile } from '../bundle';
import { hlsRungArgs, hlsRungs } from '../ffmpeg/args';
import { runFfmpeg } from '../ffmpeg/run';
import type { BundleFile, BundleOutput, HlsOutput } from '../protocol';
import {
  bandwidth,
  masterPlaylist,
  parseMediaPlaylist,
  renameMedia,
  smallMaster,
  type MasterRung,
} from './playlist';

export interface InitInfo {
  codec: string;
  width: number;
  height: number;
}

/** The video track of the init segment: the first `length` bytes of the media file. */
export const readInit = async (path: string, length: number): Promise<InitInfo> => {
  const handle = await open(path, 'r');
  let bytes: Buffer;
  try {
    bytes = Buffer.alloc(length);
    await handle.read(bytes, 0, length, 0);
  } finally {
    await handle.close();
  }
  return new Promise((resolve, reject) => {
    const file = createFile();
    file.onError = (module, message) => reject(new Error(`${path}: ${module}: ${message}`));
    file.onReady = (info) => {
      const track = info.videoTracks[0];
      if (!track?.video) return reject(new Error(`${path}: no video track in the init segment`));
      resolve({ codec: track.codec, width: track.video.width, height: track.video.height });
    };
    const buffer = new MP4BoxBuffer(bytes.length);
    new Uint8Array(buffer).set(bytes);
    buffer.fileStart = 0;
    file.appendBuffer(buffer);
    file.flush();
    reject(new Error(`${path}: no moov box in the init segment`));
  });
};

export const encodeHls = async ({
  input,
  output,
  source,
  threads,
  nice,
  outDir,
  bin,
  signal,
  onProgress,
  run = runFfmpeg,
  readInitSegment = readInit,
}: {
  input: string;
  output: HlsOutput;
  source: { width: number; height: number; fps: number; duration: number; hasAudio: boolean };
  threads: number;
  nice?: number;
  outDir: string;
  bin: string;
  signal?: AbortSignal;
  onProgress?: (stage: 'encode' | 'pack', percent: number) => void;
  run?: typeof runFfmpeg;
  readInitSegment?: typeof readInit;
}): Promise<BundleOutput> => {
  const dir = join(outDir, output.id);
  await mkdir(dir, { recursive: true });

  const rungs = hlsRungs(output.ladder, source.height);
  const fps = Math.min(source.fps, output.maxFps);
  const audio = output.audio && source.hasAudio;
  const totalFrames = Math.round(source.duration * fps);

  const masterRungs: MasterRung[] = [];
  let topCodec = '';
  for (const [i, rung] of rungs.entries()) {
    const base = `v${rung.height}`;
    await run({
      bin,
      args: hlsRungArgs({
        input,
        rung,
        fps,
        sourceFps: source.fps,
        audio,
        threads,
        playlist: join(dir, `${base}.m3u8`),
        segmentSeconds: output.segmentSeconds,
      }),
      totalFrames,
      nice,
      signal,
      onProgress: (percent) => onProgress?.('encode', ((i + percent / 100) / rungs.length) * 100),
    });
    await rename(join(dir, `${base}.m4s`), join(dir, `${base}.mp4`));
    const playlist = renameMedia(
      await readFile(join(dir, `${base}.m3u8`), 'utf8'),
      `${base}.m4s`,
      `${base}.mp4`
    );
    await writeFile(join(dir, `${base}.m3u8`), playlist);

    const parsed = parseMediaPlaylist(playlist);
    const init = await readInitSegment(join(dir, `${base}.mp4`), parsed.map.length);
    topCodec = init.codec;
    masterRungs.push({
      playlist: `${base}.m3u8`,
      width: init.width,
      height: init.height,
      fps,
      codecs: audio ? `${init.codec},mp4a.40.2` : init.codec,
      ...bandwidth(parsed),
    });
  }

  await writeFile(join(dir, 'master.m3u8'), masterPlaylist(masterRungs));
  await writeFile(join(dir, 'master-small.m3u8'), smallMaster(masterRungs, output.small));

  const smallRungs = masterRungs.filter((rung) => rung.height <= output.small);
  const small = smallRungs.length > 0 ? smallRungs : masterRungs.slice(0, 1);
  const media = (rung: MasterRung) => rung.playlist.replace(/\.m3u8$/, '.mp4');
  const files: BundleFile[] = [];
  for (const rung of masterRungs) files.push(await describeFile(dir, media(rung), 'media'));
  for (const rung of masterRungs) {
    files.push(await describeFile(dir, rung.playlist, 'hls-playlist', [media(rung)]));
  }
  files.push(
    await describeFile(
      dir,
      'master.m3u8',
      'hls-master',
      masterRungs.map((r) => r.playlist)
    )
  );
  files.push(
    await describeFile(
      dir,
      'master-small.m3u8',
      'hls-master',
      small.map((r) => r.playlist)
    )
  );

  const top = masterRungs[masterRungs.length - 1]!;
  const bytes = files.reduce((sum, file) => sum + (file.role === 'media' ? file.bytes : 0), 0);

  return {
    id: output.id,
    type: 'hls',
    status: 'ok',
    meta: {
      width: top.width,
      height: top.height,
      fps,
      codec: topCodec,
      bytes,
      duration: source.duration,
      rungs: masterRungs.map((rung) => rung.height),
    },
    files,
  };
};
