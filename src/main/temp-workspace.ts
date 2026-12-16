import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export const TEMP_WORKSPACES_DIR = "temp-workspaces";
export const TEMP_WORKSPACE_MARKER = "temp-workspace.json";

export interface TempWorkspaceResult {
  readonly workspace: string;
  readonly temporary: true;
  readonly created: boolean;
}

export function tempWorkspacesRoot(baseDir: string): string {
  if (typeof baseDir !== "string" || baseDir.trim() === "") {
    throw new Error("temp workspace baseDir 不能为空");
  }
  const canonicalBase = existsSync(baseDir) ? realpathSync(baseDir) : baseDir;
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
  const existed = existsSync(markerPath);

  mkdirSync(join(agentDir, "sessions"), { recursive: true });
  if (!existed) {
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
      "utf8",
    );
  }

  return {
    workspace: realpathSync(candidate),
    temporary: true,
    created: !existed,
  };
}

/** Returns true if `workspacePath` carries Cairn's temporary workspace marker. */
export function isTempWorkspace(workspacePath: string): boolean {
  if (typeof workspacePath !== "string" || workspacePath.trim() === "") return false;
  try {
    const markerPath = join(workspacePath, ".agent", TEMP_WORKSPACE_MARKER);
    if (!existsSync(markerPath)) return false;
    const raw = JSON.parse(readFileSync(markerPath, "utf8")) as { temporary?: unknown } | null;
    return raw !== null && typeof raw === "object" && raw.temporary === true;
  } catch {
    return false;
  }
}
