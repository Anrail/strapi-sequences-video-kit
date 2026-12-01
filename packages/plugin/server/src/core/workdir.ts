import { constants, promises } from 'node:fs';
import { isAbsolute, relative } from 'node:path';

/** `fs.statfs().type` of a Linux tmpfs. */
const TMPFS_MAGIC = 0x01021994;

export interface WorkDirCheck {
  ok: boolean;
  reason?: string;
  freeBytes?: number;
}

export interface WorkDirOptions {
  workDir: string | null | undefined;
  appRoot: string;
  statfs?: (path: string) => Promise<{ type: number; bavail: number; bsize: number }>;
  access?: (path: string, mode: number) => Promise<void>;
}

const failed = (reason: string): WorkDirCheck => ({ ok: false, reason });

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

const isInside = (parent: string, path: string) => {
  const route = relative(parent, path);
  return !route.startsWith('..') && !isAbsolute(route);
};

/** Whether uploads and `server` mode can use the working directory (spec 10.4). */
export const checkWorkDir = async ({
  workDir,
  appRoot,
  statfs = (path) => promises.statfs(path),
  access = (path, mode) => promises.access(path, mode),
}: WorkDirOptions): Promise<WorkDirCheck> => {
  if (!workDir) return failed('workDir is not configured (set SVK_WORK_DIR)');
  const missing = failed(`workDir ${workDir} does not exist`);

  let stats: Awaited<ReturnType<typeof statfs>>;
  try {
    stats = await statfs(workDir);
  } catch (error) {
    if (isMissing(error)) return missing;
    return failed(`workDir ${workDir} cannot be checked: ${(error as Error).message}`);
  }
  try {
    await access(workDir, constants.W_OK);
  } catch (error) {
    return isMissing(error) ? missing : failed(`workDir ${workDir} is not writable`);
  }
  if (stats.type === TMPFS_MAGIC) {
    return failed(`workDir ${workDir} is a tmpfs (memory); use a directory on disk`);
  }
  if (isInside(appRoot, workDir)) {
    return failed(`workDir ${workDir} is inside the project directory`);
  }
  return { ok: true, freeBytes: stats.bavail * stats.bsize };
};
