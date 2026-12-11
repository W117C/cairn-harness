import { lstat, mkdir, open, readFile, rm, unlink, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { processLiveness } from "../process-liveness";

type ReleaseWarning = (path: string, error: unknown) => void;

export async function releaseLockFile(path: string, file: FileHandle, warn?: ReleaseWarning): Promise<void> {
  try {
    const owned = await file.stat();
    const named = await lstat(path);
    if (owned.dev === named.dev && owned.ino === named.ino) await unlink(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") warn?.(path, error);
  } finally {
    await file.close().catch(() => undefined);
  }
}

/** Create one lock file exclusively, and release that same file if publishing its record fails. */
export async function tryCreateLockFile(
  path: string,
  record: string,
  options: { mode?: number; sync?: boolean; warn?: ReleaseWarning } = {},
): Promise<FileHandle | null> {
  let file: FileHandle;
  try {
    file = await open(path, "wx", options.mode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw error;
  }
  try {
    await file.writeFile(record);
    if (options.sync === true) await file.sync();
    return file;
  } catch (error) {
    await releaseLockFile(path, file, options.warn);
    throw error;
  }
}

export function parseProcessLockPid(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/u.test(text)) return null;
  const pid = Number(text);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

async function deadLockOwner(path: string): Promise<boolean> {
  const raw = await readFile(path, "utf8").catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  });
  return processLiveness(parseProcessLockPid(raw)) === "dead";
}

type ProcessLockOptions = { mode?: number; warn?: ReleaseWarning };

/** A second lock serializes recovery, so an earlier read cannot remove a new owner's lock. */
export async function tryCreateProcessLockFile(path: string, options: ProcessLockOptions = {}): Promise<FileHandle | null> {
  const pid = String(process.pid);
  const file = await tryCreateLockFile(path, pid, options);
  if (file !== null || !(await deadLockOwner(path))) return file;
  const recoveryPath = path + ".recovery";
  const recovery = await tryCreateLockFile(recoveryPath, pid, options);
  if (recovery === null) return null;
  try {
    if (!(await deadLockOwner(path))) return null;
    await rm(path, { force: true });
    return await tryCreateLockFile(path, pid, options);
  } finally {
    await releaseLockFile(recoveryPath, recovery, options.warn);
  }
}

/** Acquire the file across processes, keeping it held until the operation settles. */
export async function withProcessLockFile<T>(
  path: string,
  operation: () => Promise<T>,
  options: ProcessLockOptions & { unavailableMessage: string },
): Promise<T> {
  const deadline = Date.now() + 5_000;
  await mkdir(dirname(path), { recursive: true });
  for (;;) {
    const file = await tryCreateProcessLockFile(path, options);
    if (file !== null) {
      try {
        return await operation();
      } finally {
        await releaseLockFile(path, file, options.warn);
      }
    }
    if (Date.now() >= deadline) throw new Error(options.unavailableMessage);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
