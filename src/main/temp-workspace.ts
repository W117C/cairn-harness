import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { readdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

export const TEMP_WORKSPACES_DIR = "temp-workspaces";
export const TEMP_WORKSPACE_MARKER = "temp-workspace.json";
export const DEFAULT_WORKS_DIRNAME = "CairnWorks";

/** 默认作品根：用户家目录下的 CairnWorks，Finder 找得到、打得开。 */
export function defaultWorksRoot(home: string = homedir()): string {
  if (typeof home !== "string" || home.trim() === "") {
    throw new Error("defaultWorksRoot home 不能为空");
  }
  return join(home, DEFAULT_WORKS_DIRNAME);
}

/** 路径是否落在默认作品目录或旧版 userData 临时对话目录。 */
export function isDefaultWorkPath(workspacePath: string): boolean {
  if (typeof workspacePath !== "string" || workspacePath.trim() === "") return false;
  const normalized = workspacePath.replace(/\\/g, "/");
  return normalized.includes("/CairnWorks/") || normalized.includes("/temp-workspaces/");
}

export interface TempWorkspaceResult {
  readonly workspace: string;
  readonly temporary: true;
  readonly created: boolean;
}

export function tempWorkspacesRoot(baseDir: string): string {
  if (typeof baseDir !== "string" || baseDir.trim() === "") {
    throw new Error("temp workspace baseDir 不能为空");
  }
  // realpathSync 自己会对缺席路径抛错：先 existsSync 再 realpath 是检查-使用竞态（CodeQL js/file-system-race）。
  let canonicalBase = baseDir;
  try {
    canonicalBase = realpathSync(baseDir);
  } catch {
    // 目录尚不存在：保留原串，由后续 mkdirSync 创建。
  }
  return join(canonicalBase, TEMP_WORKSPACES_DIR);
}

function sanitizeSessionHint(sessionHint: string | undefined): string | null {
  if (typeof sessionHint !== "string") return null;
  const cleaned = sessionHint
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  if (cleaned === "" || cleaned === "." || cleaned === "..") return null;
  return cleaned;
}

/** Create or reuse an isolated temporary workspace under `<baseDir>/temp-workspaces/<id>`.
 *  Prepares `.agent/` and `.agent/sessions/` and writes a temporary marker file. */
export function ensureTempWorkspace(baseDir: string, sessionHint?: string): TempWorkspaceResult {
  const root = tempWorkspacesRoot(baseDir);
  mkdirSync(root, { recursive: true });
  const canonicalRoot = realpathSync(root);

  const hintId = sanitizeSessionHint(sessionHint);
  const id = hintId ?? `ws-${randomUUID().slice(0, 12)}`;
  const candidate = resolve(canonicalRoot, id);
  if (!candidate.startsWith(canonicalRoot + sep)) {
    throw new Error(`非法的临时工作区标识：${String(sessionHint ?? "")}`);
  }

  const agentDir = join(candidate, ".agent");
  const markerPath = join(agentDir, TEMP_WORKSPACE_MARKER);

  mkdirSync(join(agentDir, "sessions"), { recursive: true });
  // 独占创建（O_EXCL）代替「先 existsSync 再写」：判据与写入是同一个原子操作（CodeQL js/file-system-race）。
  let created = false;
  try {
    writeFileSync(
      markerPath,
      JSON.stringify(
        {
          temporary: true,
          createdAt: new Date().toISOString(),
          ...(hintId !== null ? { sessionHint: hintId } : {}),
        },
        null,
        2,
      ) + "\n",
      { encoding: "utf8", flag: "wx" },
    );
    created = true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }

  return {
    workspace: realpathSync(candidate),
    temporary: true,
    created,
  };
}

/** Returns true if `workspacePath` carries Cairn's temporary workspace marker. */
export function isTempWorkspace(workspacePath: string): boolean {
  if (typeof workspacePath !== "string" || workspacePath.trim() === "") return false;
  try {
    const markerPath = join(workspacePath, ".agent", TEMP_WORKSPACE_MARKER);
    const raw = JSON.parse(readFileSync(markerPath, "utf8")) as { temporary?: unknown } | null;
    return raw !== null && typeof raw === "object" && raw.temporary === true;
  } catch {
    return false;
  }
}

/** Reopen only Cairn-owned session roots. Never follow links into another project. */
export async function listTempWorkspaces(baseDir: string): Promise<string[]> {
  const root = tempWorkspacesRoot(baseDir);
  const result: string[] = [];
  try {
    if (await realpath(root) !== root) return [];
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const workspace = join(root, entry.name);
      const marker = join(workspace, ".agent", TEMP_WORKSPACE_MARKER);
      const sessions = join(workspace, ".agent", "sessions");
      if (await realpath(marker).catch(() => null) !== marker || !isTempWorkspace(workspace)) continue;
      if (await realpath(sessions).catch(() => null) === sessions) result.push(workspace);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return result;
}
