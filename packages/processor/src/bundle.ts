/** Describes the files of a bundle and writes `bundle.json` (spec section 7.2). */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SvkError } from './errors';
import { validateBundle, type Bundle, type BundleFile, type FileRole } from './protocol';

export const sha256File = async (path: string): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
};

/** The bundle entry of the file `name` in `dir`. */
export const describeFile = async (
  dir: string,
  name: string,
  role: FileRole,
  refs?: string[]
): Promise<BundleFile> => {
  const path = join(dir, name);
  const { size } = await stat(path);
  return { name, role, bytes: size, sha256: await sha256File(path), ...(refs ? { refs } : {}) };
};

export const writeBundle = async (outDir: string, bundle: Bundle): Promise<string> => {
  const result = validateBundle(bundle);
  if (!result.ok) {
    throw new SvkError(`invalid bundle: ${result.errors.join('; ')}`, { retryable: false });
  }
  const path = join(outDir, 'bundle.json');
  await writeFile(path, JSON.stringify(bundle, null, 2));
  return path;
};
