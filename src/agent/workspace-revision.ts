import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { promisify } from "node:util";
import { openContainedFile } from "../tools/base";

const execGit = promisify(execFile);
const MAX_FILES = 25_000;
const MAX_BYTES = 512 * 1024 * 1024;
const SNAPSHOT_TIMEOUT_MS = 15_000;
const FILE_CONCURRENCY = 8;
const utf8 = new TextDecoder("utf-8", { fatal: true });

export type WorkspaceRevision =
  | { kind: "captured"; digest: string }
  | { kind: "unavailable"; reason: string };

function unavailable(reason: string): WorkspaceRevision {
  return { kind: "unavailable", reason };
}

// Untracked Cairn runtime files change as we append the verification receipt.
// Tracked files are always included, even when their paths match this list.
function isRuntimeFile(path: string): boolean {
  return path.startsWith(".agents/wt-") ||
    /^\.agent\/(?:sessions|snapshots|memory|schedules)(?:\/|$)/u.test(path) ||
    path === ".agent/evolution.json" || path === ".agent/evolution-ledger.jsonl" ||
    path === ".agent/evolve/episodes.jsonl";
}

export async function captureWorkspaceRevision(workspace: string, signal?: AbortSignal): Promise<WorkspaceRevision> {
  const deadline = AbortSignal.timeout(SNAPSHOT_TIMEOUT_MS);
  const activeSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  // Inherit PATH, but never let a caller's Git index or repository overrides change the snapshot root.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const git = async (root: string, args: string[]): Promise<string> => {
    const { stdout } = await execGit("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, ...args], {
      env, signal: activeSignal, encoding: "buffer", maxBuffer: 4 * 1024 * 1024,
    });
    return utf8.decode(stdout);
  };
  let root: string;
  try {
    root = await realpath(workspace);
    const gitRoot = await git(root, ["rev-parse", "--show-toplevel"]);
    if (await realpath(gitRoot.replace(/\r?\n$/u, "")) !== root) return unavailable("当前工作区并非 Git 项目根");
  } catch {
    return unavailable("无法确认当前 Git 项目根");
  }
  const listFiles = async () => {
    const [cached, other] = await Promise.all([
      git(root, ["ls-files", "--cached", "-z"]),
      git(root, ["ls-files", "--others", "--exclude-standard", "-z"]),
    ]);
    const tracked = new Set(cached.split("\0").filter(Boolean));
    const paths = [...new Set([...tracked, ...other.split("\0").filter((path) => path !== "" && !isRuntimeFile(path))])].sort();
    if (paths.length > MAX_FILES) throw new Error("snapshot file limit");
    return { tracked, paths };
  };
  const sameState = (a: Stats, b: Stats): boolean =>
    a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mode === b.mode &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
  const stateOf = (file: string) => lstat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  try {
    const { tracked, paths } = await listFiles();
    let totalBytes = 0;
    const entries: Array<{ path: string; abs: string; digest: string | null; state: Stats | null }> = [];
    for (let start = 0; start < paths.length; start += FILE_CONCURRENCY) {
      const batch = await Promise.all(paths.slice(start, start + FILE_CONCURRENCY).map(async (path) => {
        activeSignal.throwIfAborted();
        if (isAbsolute(path) || path.includes("\\") || path.split("/").some((part) => part === ".." || part === "." || part === "")) {
          throw new Error("unsupported Git path");
        }
        const abs = resolve(root, path);
        const state = await stateOf(abs);
        if (state === null && tracked.has(path)) return { path, abs, digest: null, state };
        if (state === null || !state.isFile()) throw new Error("unstable or unsupported Git file");
        // Use the same containment and inode checks as read_file.
        const opened = await openContainedFile(root, abs, "验收版本");
        try {
          if (opened.path !== abs || !sameState(state, opened.stat)) throw new Error("file identity changed");
          totalBytes += state.size;
          if (totalBytes > MAX_BYTES) throw new Error("snapshot byte limit");
          const hash = createHash("sha256");
          const buffer = Buffer.allocUnsafe(Math.min(state.size, 64 * 1024));
          for (let offset = 0; offset < state.size;) {
            activeSignal.throwIfAborted();
            const { bytesRead } = await opened.fh.read(buffer, 0, Math.min(state.size - offset, buffer.length), offset);
            if (bytesRead === 0) throw new Error("file shortened");
            hash.update(buffer.subarray(0, bytesRead));
            offset += bytesRead;
          }
          if (!sameState(state, await opened.fh.stat())) throw new Error("file changed while reading");
          return { path, abs, digest: hash.digest("hex"), state };
        } finally {
          await opened.fh.close();
        }
      }));
      entries.push(...batch);
    }

    const after = await listFiles();
    if (after.paths.length !== paths.length || paths.some((path, index) => path !== after.paths[index] || tracked.has(path) !== after.tracked.has(path))) {
      return unavailable("采集验收版本时项目文件清单发生变化");
    }
    for (let start = 0; start < entries.length; start += FILE_CONCURRENCY) {
      const stable = await Promise.all(entries.slice(start, start + FILE_CONCURRENCY).map(async (entry) => {
        activeSignal.throwIfAborted();
        const state = await stateOf(entry.abs);
        return entry.state === null ? state === null : state !== null && sameState(entry.state, state);
      }));
      if (stable.includes(false)) return unavailable("采集验收版本时项目文件发生变化");
    }
    activeSignal.throwIfAborted();
    const identity = entries.map(({ path, digest, state }) => [path, digest, state?.mode ?? null]);
    return { kind: "captured", digest: createHash("sha256").update(JSON.stringify(identity)).digest("hex") };
  } catch {
    return unavailable("无法完整核对 Git 项目文件（读取失败、范围不支持或超过采集上限）");
  }
}
