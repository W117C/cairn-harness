import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import { lstat, mkdir, open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { ToolError } from "./base";

const WAIT_SECONDS = "5";
const FD = "3";

export function fileWriteKey(path: string): string {
  // An absent path has no on-disk spelling yet. Use one lock for case aliases
  // on the platforms where the default filesystem is case-insensitive.
  return process.platform === "darwin" || process.platform === "win32"
    ? path.normalize("NFC").toLowerCase()
    : path;
}

async function lockDirectory(): Promise<string> {
  const uid = process.getuid?.();
  if (uid === undefined) throw new ToolError("当前平台无法核实文件写入锁");
  // The directory must be shared by GUI and CLI even when their TMPDIR differs.
  const path = join("/tmp", "cairn-file-write-" + String(uid));
  await mkdir(path, { mode: 0o700, recursive: true });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw new ToolError("Cairn 文件写入锁目录不可安全使用");
  }
  return path;
}

async function acquireFileWriteLock(file: FileHandle, signal?: AbortSignal): Promise<void> {
  const mac = process.platform === "darwin";
  const child = spawn(
    mac ? "/usr/bin/lockf" : "/usr/bin/flock",
    mac ? ["-s", "-t", WAIT_SECONDS, FD] : ["-x", "-w", WAIT_SECONDS, "-E", "75", FD],
    { stdio: ["ignore", "ignore", "ignore", file.fd], signal },
  );
  // flock(2) attaches the lock to the inherited open file description. Node
  // keeps it held after the helper exits, and the OS releases it on Node exit.
  const [code] = await once(child, "close");
  if (code === 75) throw new ToolError("目标文件正由另一操作保存，本次未开始写入，请稍后重试");
  if (code !== 0) throw new ToolError("系统未能获取文件写入锁，本次未开始写入");
}

/** Holds locks only around preflight, commit, and any rollback. */
export async function withFileWriteLocks<T>(
  paths: readonly string[],
  signal: AbortSignal | undefined,
  write: () => Promise<T>,
): Promise<T> {
  if (process.platform !== "darwin" && process.platform !== "linux") {
    throw new ToolError("当前平台不支持 Cairn 的跨进程文件写入锁");
  }
  signal?.throwIfAborted();
  const directory = await lockDirectory();
  const handles: FileHandle[] = [];
  // Every multi-file edit gets the same lock order, even for reverse-order patches.
  const keys = [...new Set(paths.map(fileWriteKey))].sort();
  try {
    for (const key of keys) {
      signal?.throwIfAborted();
      const file = await open(
        join(directory, createHash("sha256").update(key).digest("hex")),
        constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
        0o600,
      );
      handles.push(file);
      if (!(await file.stat()).isFile()) throw new ToolError("无效的 Cairn 文件写入锁");
      await acquireFileWriteLock(file, signal);
    }
    signal?.throwIfAborted();
    return await write();
  } finally {
    // Keep the lock files in place. Removing a file can split waiters across
    // two different inodes. Closing these handles releases the locks.
    await Promise.all(handles.map((file) => file.close().catch(() => undefined)));
  }
}
