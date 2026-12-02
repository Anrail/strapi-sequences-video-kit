/** Reads a source file with ffprobe and checks the tools for `svk doctor` (spec section 6). */
import { ProbeError } from '../errors';
import type { Probe } from '../protocol';
import { collectTail, defaultSpawn, type SpawnFn } from './run';

export type ProbeResult = Probe & { videoCodec: string; bytes: number };

export interface Tool {
  ok: boolean;
  path: string;
  version?: string;
}

export interface Tools {
  ffmpeg: Tool;
  ffprobe: Tool;
  encoders: { libx264: boolean; libx265: boolean; libwebp: boolean; aac: boolean };
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  nb_frames?: string;
}

interface FfprobeJson {
  streams?: FfprobeStream[];
  format?: { duration?: string; size?: string };
}

interface Captured {
  code: number | null;
  stdout: string;
  stderrTail: string;
}

/** Runs a command to its end. Rejects only when the command cannot be started. */
const capture = (bin: string, args: string[], spawn: SpawnFn): Promise<Captured> =>
  new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: 'pipe', windowsHide: true });
    const stdout: Buffer[] = [];
    child.stdout?.on('data', (chunk: Buffer) => stdout.push(chunk));
    const stderrTail = collectTail(child.stderr);
    child.on('error', reject);
    child.on('close', (code) =>
      resolve({ code, stdout: Buffer.concat(stdout).toString('utf8'), stderrTail: stderrTail() })
    );
  });

/** `"30000/1001"` to 29.97; undefined for `0/0` and other unusable values. */
const frameRate = (rate: string | undefined): number | undefined => {
  const [num, den = 1] = (rate ?? '').split('/').map(Number);
  const fps = num! / den;
  return Number.isFinite(fps) && fps > 0 ? Math.round(fps * 1000) / 1000 : undefined;
};

/** A number printed by ffprobe; undefined when it is absent or `N/A`. */
const numeric = (value: string | undefined): number | undefined => {
  const number = Number.parseFloat(value ?? '');
  return Number.isFinite(number) ? number : undefined;
};

export const probe = async ({
  bin,
  file,
  spawn = defaultSpawn,
}: {
  bin: string;
  file: string;
  spawn?: SpawnFn;
}): Promise<ProbeResult> => {
  const args = ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file];
  const result = await capture(bin, args, spawn).catch((error: Error) => {
    throw new ProbeError(`cannot run ${bin}: ${error.message}`);
  });
  const failed = (reason: string) =>
    new ProbeError(`${bin} ${reason} for ${file}: ${result.stderrTail}`);
  if (result.code !== 0) throw failed(`exited with code ${result.code}`);

  let json: FfprobeJson;
  try {
    json = JSON.parse(result.stdout) as FfprobeJson;
  } catch {
    throw failed('printed invalid JSON');
  }

  const streams = json.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  if (!video) throw new ProbeError(`no video stream in ${file}`);

  const fps = frameRate(video.r_frame_rate) ?? frameRate(video.avg_frame_rate) ?? 0;
  const duration = numeric(video.duration) ?? numeric(json.format?.duration) ?? 0;
  const frames = numeric(video.nb_frames) ?? 0;
  return {
    width: video.width ?? 0,
    height: video.height ?? 0,
    fps,
    duration,
    frames: frames > 0 ? frames : Math.round(duration * fps),
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
    videoCodec: video.codec_name ?? '',
    bytes: Math.trunc(numeric(json.format?.size) ?? 0),
  };
};

/** The output of a command, or undefined when it cannot be started or fails. */
const outputOf = async (bin: string, args: string[], spawn: SpawnFn) => {
  try {
    const { code, stdout } = await capture(bin, args, spawn);
    return code === 0 ? stdout : undefined;
  } catch {
    return undefined;
  }
};

const checkTool = async (name: string, path: string, spawn: SpawnFn): Promise<Tool> => {
  const output = await outputOf(path, ['-version'], spawn);
  if (output === undefined) return { ok: false, path };
  const version = new RegExp(`^${name} version (\\S+)`).exec(output)?.[1];
  return { ok: true, path, ...(version === undefined ? {} : { version }) };
};

export const detectTools = async ({
  ffmpeg,
  ffprobe,
  spawn = defaultSpawn,
}: {
  ffmpeg: string;
  ffprobe: string;
  spawn?: SpawnFn;
}): Promise<Tools> => {
  const [ffmpegTool, ffprobeTool, list] = await Promise.all([
    checkTool('ffmpeg', ffmpeg, spawn),
    checkTool('ffprobe', ffprobe, spawn),
    outputOf(ffmpeg, ['-hide_banner', '-encoders'], spawn),
  ]);
  // An encoder line is six flag characters, then the name.
  const names = new Set(
    Array.from((list ?? '').matchAll(/^\s*[VAS][A-Z.]{5}\s+(\S+)/gm), (match) => match[1])
  );
  return {
    ffmpeg: ffmpegTool,
    ffprobe: ffprobeTool,
    encoders: {
      libx264: names.has('libx264'),
      libx265: names.has('libx265'),
      libwebp: names.has('libwebp'),
      aac: names.has('aac'),
    },
  };
};
