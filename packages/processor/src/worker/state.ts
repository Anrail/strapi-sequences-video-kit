/** The per-job directory of `svk run`: lease, spec, source and bundle (D21 item 8). */
import { isDeepStrictEqual } from 'node:util';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha256File } from '../bundle';
import { validateBundle, type Bundle, type JobSpec } from '../protocol';

export interface SavedLease {
  lease: string;
  jobId: string;
  server: string;
}

/** `<work-dir>/runs/<host>-<jobId>`; the host is made safe for a directory name. */
export const runDirOf = (workDir: string, server: string, jobId: string): string => {
  const host = new URL(server).host.toLowerCase().replace(/[^a-z0-9.-]/g, '_');
  return join(workDir, 'runs', `${host}-${jobId}`);
};

const readJson = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return undefined;
  }
};

export const removeDir = (path: string) =>
  rm(path, { recursive: true, force: true, maxRetries: 3 });

/** The saved lease when it is for this job and server. */
export const readLease = async (
  dir: string,
  jobId: string,
  server: string
): Promise<string | undefined> => {
  const saved = (await readJson(join(dir, 'lease.json'))) as Partial<SavedLease> | undefined;
  if (
    saved &&
    typeof saved.lease === 'string' &&
    saved.lease !== '' &&
    saved.jobId === jobId &&
    saved.server === server
  ) {
    return saved.lease;
  }
  return undefined;
};

export const writeLease = async (dir: string, saved: SavedLease): Promise<void> => {
  await mkdir(dir, { recursive: true });
  const path = join(dir, 'lease.json');
  // A file that exists keeps its mode, so it goes first.
  await rm(path, { force: true });
  await writeFile(path, JSON.stringify(saved), { mode: 0o600 });
};

export const deleteLease = (dir: string) => rm(join(dir, 'lease.json'), { force: true });

export const readSpec = async (dir: string): Promise<JobSpec | undefined> =>
  (await readJson(join(dir, 'spec.json'))) as JobSpec | undefined;

export const writeSpec = async (dir: string, spec: JobSpec): Promise<void> => {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'spec.json'), JSON.stringify(spec, null, 2));
};

/**
 * The bundle in `<dir>/bundle` when it can be uploaded as it is: `bundle.json` is valid, the saved
 * spec equals `spec` and every file of every ok output is there with its size and sha256.
 */
export const reusableBundle = async (dir: string, spec: JobSpec): Promise<Bundle | undefined> => {
  const bundleDir = join(dir, 'bundle');
  const found = validateBundle(await readJson(join(bundleDir, 'bundle.json')));
  if (!found.ok || !isDeepStrictEqual(await readSpec(dir), spec)) return undefined;
  for (const output of found.bundle.outputs.filter((item) => item.status === 'ok')) {
    for (const file of output.files ?? []) {
      const path = join(bundleDir, output.id, file.name);
      try {
        if ((await stat(path)).size !== file.bytes || (await sha256File(path)) !== file.sha256) {
          return undefined;
        }
      } catch {
        return undefined;
      }
    }
  }
  return found.bundle;
};
