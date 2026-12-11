// 「这份原文的位置，模型自己够得着吗」——全仓唯一一份判定（#33，第 71 页）。
//
// 为什么只留一份：两处发射点（skill 尾注、prune 打桩）都要回答同一个问题，而答错的代价一样——
// 把模型指去一条走不通的路（`read_file` 只收工作区相对路径，绝对路径与越界的相对路径都被拒）。
// 同一判断抄两份迟早漂，漂了就是**假承诺**（本仓反复点名的同族病：同一条判据各抄一份）。
// 两句人话仍各自写（第 66 页那条纪律：共用文案里的"下一步"要在每个消费者自己的形状上重测），
// 这里只回答可达性。
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { lstatSync, readdirSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { sameFileVersion } from "../fs-safe-read";

const tryRealpath = (p: string): string | null => {
  try {
    return realpathSync.native(p);
  } catch {
    return null;
  }
};

function allowedRelativePath(path: string): string | null {
  return path === "" || path.startsWith("..") || isAbsolute(path) ? null : path;
}

function relativeThroughExistingAncestor(path: string, workspace: string): string | null {
  const parts: string[] = [];
  for (let current = path;;) {
    const real = tryRealpath(current);
    if (real !== null) return join(relative(workspace, real), ...parts.reverse());
    const parent = dirname(current);
    if (parent === current) return null;
    parts.push(basename(current));
    current = parent;
  }
}

export interface DirectoryFileCache {
  snapshot?: { path: string; version: BigIntStats; files: ReadonlySet<string> };
}

function directoryVersion(path: string): BigIntStats | undefined {
  try {
    const version = statSync(path, { bigint: true });
    const millisecond = 1_000_000n;
    // Coarse or very recent timestamps can repeat across two modifications.
    return version.ctimeNs % millisecond !== 0n && version.ctimeNs + 2n * millisecond < BigInt(Date.now()) * millisecond
      ? version : undefined;
  } catch {
    return undefined;
  }
}

function regularFilesIn(path: string, cache?: DirectoryFileCache): ReadonlySet<string> {
  const version = cache === undefined ? undefined : directoryVersion(path);
  const snapshot = cache?.snapshot;
  if (version !== undefined && snapshot?.path === path && sameFileVersion(version, snapshot.version)) return snapshot.files;
  const files = new Set<string>();
  for (const entry of readdirSync(path, { withFileTypes: true })) if (entry.isFile()) files.add(entry.name);
  if (cache !== undefined) {
    const after = version === undefined ? undefined : directoryVersion(path);
    cache.snapshot = version !== undefined && after !== undefined && sameFileVersion(version, after) && files.size <= 16_384
      ? { path, version, files } : undefined;
  }
  return files;
}

/** Resolve ordinary siblings together. Fall back for symlinks and unverified names in an existing directory. */
export function workspacePathsInDirectory(directory: string, workspace?: string, cache?: DirectoryFileCache): {
  files: ReadonlySet<string>;
  resolve: (name: string) => string | null | undefined;
} | undefined {
  if (workspace === undefined) return undefined;
  const wsReal = tryRealpath(workspace);
  if (wsReal === null) return undefined;
  const dirReal = tryRealpath(directory);
  let files: ReadonlySet<string>;
  try {
    files = regularFilesIn(dirReal ?? directory, dirReal === null ? undefined : cache);
    if (dirReal === null) return undefined;
  } catch (error) {
    if (dirReal !== null || (error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
    files = new Set();
  }
  const prefix = dirReal === null ? relativeThroughExistingAncestor(directory, wsReal) : relative(wsReal, dirReal);
  if (prefix === null) return undefined;
  // The caller joins generated basenames to the directory before opening them.
  const joinsDirectly = dirname(join(directory, "attachment")) === directory;
  const base = prefix === "" ? "" : prefix + sep;
  const resolve = (name: string): string | null | undefined => {
    if (!joinsDirectly) return undefined;
    if (dirReal !== null && !files.has(name)) {
      // A missing entry uses the known parent. Existing aliases or symlinks need the full resolver.
      try {
        if (lstatSync(join(directory, name), { throwIfNoEntry: false }) !== undefined) return undefined;
      } catch {
        return undefined;
      }
    }
    return allowedRelativePath(base + name);
  };
  return { files, resolve };
}

/**
 * 把绝对路径写成**模型的工具真能用**的形式：工作区内的相对路径；否则 `null`。
 *
 * 走 realpath 而不是词面比较：软链工作区（macOS 的 `/var`、`/tmp` 都指回 `/private/var`）按词面会被判成区外，
 * 那是把一条**做得到的**承诺误吞掉——与递假地址同样是缺陷，两个方向都要测。
 * `null` 时调用方必须改口成"模型侧读不到"，不许把原绝对路径递出去。
 */
export function workspaceUsablePath(absPath: string, workspace?: string): string | null {
  if (workspace === undefined) return null; // 不知道工作区 = 无法证明可取 ⇒ fail-closed
  const wsReal = tryRealpath(workspace);
  if (wsReal === null) return null;
  // 目标文件**此刻可能还没落盘**（prune 的形状是先算投影、之后才写附件），而 `realpathSync` 对不存在的路径抛错
  // ⇒ 沿路径向上取最近的已存在祖先，再把我们自己构造的那几段拼回去。
  // 真正的越界读写仍由 `read_file` 自己的 `assertRealContainment` 在打开那一刻兜底（防御纵深）。
  const path = relativeThroughExistingAncestor(absPath, wsReal);
  return path === null ? null : allowedRelativePath(path);
}
