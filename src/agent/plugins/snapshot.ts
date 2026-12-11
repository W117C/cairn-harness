import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { readFilePrefix, sameFileVersion } from "../../fs-safe-read";

const FP_MAX_FILES = 5_000;
const FP_MAX_FILE_BYTES = 8 * 1024 * 1024;
const FP_MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_READ_CONCURRENCY = 4;

/** One content snapshot is both the trust witness and the loader input.
 * The loader never reopens a path after the fingerprint has been computed. */
export interface PluginSnapshot {
  fp: string;
  bounded: boolean;
  files: ReadonlyMap<string, Buffer>;
  /** Every path observed by the walk, including symlinks and files whose
   * bytes did not fit the retention budget. Callers use this to distinguish
   * "not present" from "present but unsafe/incomplete". */
  paths: ReadonlySet<string>;
}

async function readBoundedSnapshot(abs: string): Promise<Buffer | null> {
  let fh: FileHandle;
  try {
    // The file is opened once; fstat and the read use the same handle.
    fh = await open(abs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch {
    return null;
  }
  try {
    const before = await fh.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(FP_MAX_FILE_BYTES)) return null;
    const size = Number(before.size);
    const bytes = await readFilePrefix(fh, Buffer.allocUnsafe(size + 1));
    const after = await fh.stat({ bigint: true });
    return bytes.length === size && sameFileVersion(before, after) ? bytes : null;
  } catch {
    return null;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

function keyOf(root: string, abs: string): string | null {
  const rel = relative(root, abs).split(sep).join("/");
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) return null;
  return rel;
}

/** Read every regular file once and retain the bytes the loader will consume.
 * If a file is over a cap, unreadable, a symlink, or the aggregate snapshot
 * budget is exhausted, `bounded` is set and approval remains impossible.
 * Files that did not fit are deliberately absent: the loader treats their
 * absence as a load failure rather than reopening the live path. */
export async function pluginSnapshot(root: string): Promise<PluginSnapshot> {
  const parts: [string, string][] = [];
  const files = new Map<string, Buffer>();
  const paths = new Set<string>();
  let count = 0;
  let snapshotBytes = 0;
  let bounded = false;
  const pending: { key: string; read: Promise<Buffer | null> }[] = [];

  const settleReads = async (): Promise<void> => {
    if (pending.length === 0) return;
    const contents = await Promise.all(pending.map(({ read }) => read));
    for (let i = 0; i < contents.length; i++) {
      const content = contents[i]!;
      if (content === null) {
        bounded = true;
        continue;
      }
      const { key } = pending[i]!;
      count++;
      parts.push([key, createHash("sha256").update(content).digest("hex")]);
      if (snapshotBytes + content.length > FP_MAX_SNAPSHOT_BYTES) {
        bounded = true;
        continue;
      }
      snapshotBytes += content.length;
      files.set(key, content);
    }
    pending.length = 0;
  };

  // Commit file bytes in walk order. Reserve the file-count slots before
  // opening so a full batch cannot read past the original fingerprint cap.
  const queueRead = async (abs: string, key = keyOf(root, abs)): Promise<void> => {
    if (key === null) {
      bounded = true;
      return;
    }
    pending.push({ key, read: readBoundedSnapshot(abs) });
    if (pending.length === SNAPSHOT_READ_CONCURRENCY || count + pending.length >= FP_MAX_FILES) await settleReads();
  };

  const directoryEntries = async (dir: string) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries !== null) return entries.sort((a, b) => a.name.localeCompare(b.name));
    bounded = true;
    return [];
  };

  const walk = async (dir: string): Promise<void> => {
    if (count >= FP_MAX_FILES) {
      bounded = true;
      return;
    }
    for (const ent of await directoryEntries(dir)) {
      if (count >= FP_MAX_FILES) {
        bounded = true;
        return;
      }
      const abs = join(dir, ent.name);
      const key = keyOf(root, abs);
      if (key === null) bounded = true;
      else paths.add(key);
      if (ent.isSymbolicLink()) {
        bounded = true;
        continue;
      }
      if (ent.isDirectory()) {
        if (ent.name === ".git") await walkGitMeta(abs);
        else await walk(abs);
        continue;
      }
      if (ent.isFile()) await queueRead(abs, key);
    }
  };

  /** `.git` metadata is not included wholesale, but config and hooks can
   * redirect executable behavior, so those files stay in the binding. */
  const walkGitMeta = async (gitDir: string): Promise<void> => {
    const metadata = await directoryEntries(gitDir);
    const configEntry = metadata.find((entry) => entry.name === "config");
    if (configEntry !== undefined) {
      if (configEntry.isFile()) await queueRead(join(gitDir, "config"));
      else bounded = true;
    }
    const hooksEntry = metadata.find((entry) => entry.name === "hooks");
    if (hooksEntry === undefined) return;
    if (!hooksEntry.isDirectory()) {
      bounded = true;
      return;
    }
    const hooksDir = join(gitDir, "hooks");
    for (const ent of await directoryEntries(hooksDir)) {
      if (count >= FP_MAX_FILES) {
        bounded = true;
        return;
      }
      if (ent.isSymbolicLink()) {
        bounded = true;
        continue;
      }
      if (ent.isFile()) await queueRead(join(hooksDir, ent.name));
    }
  };

  await walk(root);
  await settleReads();
  parts.sort(([a], [b]) => {
    if (a < b) return -1;
    return a > b ? 1 : 0;
  });
  return {
    // Tuple encoding preserves filename boundaries, including literal newlines.
    fp: createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32),
    bounded,
    files,
    paths,
  };
}

export function snapshotFileKey(root: string, abs: string): string | null {
  return keyOf(root, abs);
}

export function snapshotReadBytes(
  root: string,
  abs: string,
  snapshot: PluginSnapshot,
): Buffer | null {
  const key = snapshotFileKey(root, abs);
  return key === null ? null : snapshot.files.get(key) ?? null;
}

export function snapshotReadText(
  root: string,
  abs: string,
  snapshot: PluginSnapshot,
): string | null {
  return snapshotReadBytes(root, abs, snapshot)?.toString("utf8") ?? null;
}

export function snapshotHasFile(
  root: string,
  abs: string,
  snapshot: PluginSnapshot,
): boolean {
  return snapshotReadBytes(root, abs, snapshot) !== null;
}

export function snapshotHasEntry(
  root: string,
  abs: string,
  snapshot: PluginSnapshot,
): boolean {
  const key = snapshotFileKey(root, abs);
  return key !== null && snapshot.paths.has(key);
}

const snapshotDirectories = new WeakMap<PluginSnapshot, Map<string, Set<string>>>();

function directoryChildren(root: string, abs: string, snapshot: PluginSnapshot): ReadonlySet<string> | undefined {
  const key = snapshotFileKey(root, abs);
  if (key === null) return undefined;
  let directories = snapshotDirectories.get(snapshot);
  if (directories === undefined) {
    directories = new Map();
    for (const file of snapshot.files.keys()) {
      let child = file;
      for (;;) {
        const slash = child.lastIndexOf("/");
        const parent = slash < 0 ? "" : child.slice(0, slash);
        const name = child.slice(slash + 1);
        const siblings = directories.get(parent);
        if (siblings !== undefined) {
          siblings.add(name);
          break;
        }
        directories.set(parent, new Set([name]));
        if (parent === "") break;
        child = parent;
      }
    }
    snapshotDirectories.set(snapshot, directories);
  }
  return directories.get(key);
}

export function snapshotIsDirectory(
  root: string,
  abs: string,
  snapshot: PluginSnapshot,
): boolean {
  return directoryChildren(root, abs, snapshot) !== undefined;
}

export function snapshotListDirectory(
  root: string,
  abs: string,
  snapshot: PluginSnapshot,
): string[] {
  return [...(directoryChildren(root, abs, snapshot) ?? [])].sort((a, b) => a.localeCompare(b));
}
