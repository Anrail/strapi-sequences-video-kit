import { extname } from 'node:path';

/** The MIME types of the published files (spec 9.2). */
const TYPES: Record<string, string> = {
  '.bin': 'application/octet-stream',
  '.mp4': 'video/mp4',
  '.json': 'application/json',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

export const mimeFor = (name: string): string => {
  const type = TYPES[extname(name)];
  if (!type) throw new Error(`no MIME type for ${name}`);
  return type;
};
