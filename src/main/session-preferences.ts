import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../atomic-write";
import { isDefaultPermissionMode, type PermissionMode } from "../permissions/modes";
import { isSessionSurfaceMode, type SessionSurfaceMode } from "../surface-mode";
import { isSessionPreferenceString } from "./session-metadata";

export interface SessionPreferences { model?: string; thinking?: string; surfaceMode?: SessionSurfaceMode; mode?: PermissionMode }
export interface SessionPreferencesPatch { model?: string | null; thinking?: string | null; surfaceMode?: SessionSurfaceMode | null; mode?: PermissionMode | null }

export const sessionPreferencesPath = (logPath: string): string => `${logPath}.prefs.json`;


/** null = 没有独立偏好（可按归属决定是否沿用旧记录）；{} = 明确跟随默认，不回落旧记录。 */
export async function readSessionPreferences(logPath: string): Promise<SessionPreferences | null> {
  const path = sessionPreferencesPath(logPath);
  let text: string;
  try { text = await readFile(path, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try {
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("根对象非法");
    const record = raw as Record<string, unknown>;
    if (record.version !== 1 || Object.keys(record).some((key) => !["version", "model", "thinking", "surfaceMode", "mode"].includes(key))) {
      throw new Error("version/字段非法");
    }
    if (record.model !== undefined && !isSessionPreferenceString(record.model, 200)) throw new Error("model 非法");
    if (record.thinking !== undefined && !isSessionPreferenceString(record.thinking, 40)) throw new Error("thinking 非法");
    return { ...(record.model !== undefined ? { model: record.model as string } : {}),
      ...(record.thinking !== undefined ? { thinking: record.thinking as string } : {}),
      ...(isSessionSurfaceMode(record.surfaceMode) ? { surfaceMode: record.surfaceMode } : {}),
      // 不可落盘的档位（含手改出来的 full-access）一律不采信 ⇒ 回落默认档。
      // 方向只会更严，不会更宽；与 surfaceMode 同式，不为一个字段炸掉整份偏好。
      ...(isDefaultPermissionMode(record.mode) ? { mode: record.mode } : {}) };
  } catch (error) {
    throw new Error(`会话偏好损坏，已拒绝覆盖: ${path}（${error instanceof Error ? error.message : String(error)}）`);
  }
}

/** 调用方持有会话根的 mutation 锁；旧记录只在首写且归属明确时作为初值，不改旧文件。 */
export async function writeSessionPreferences(
  logPath: string, patch: SessionPreferencesPatch, legacy: SessionPreferences = {},
): Promise<void> {
  const current = await readSessionPreferences(logPath);
  const next: SessionPreferences = current ?? {
    ...(legacy.model !== undefined ? { model: legacy.model } : {}),
    ...(legacy.thinking !== undefined ? { thinking: legacy.thinking } : {}),
    ...(isSessionSurfaceMode(legacy.surfaceMode) ? { surfaceMode: legacy.surfaceMode } : {}),
    ...(isDefaultPermissionMode(legacy.mode) ? { mode: legacy.mode } : {}),
  };
  for (const key of ["model", "thinking", "surfaceMode", "mode"] as const) {
    const value = patch[key];
    if (value === undefined) continue;
    if (value === null) delete next[key];
    else {
      if (key === "surfaceMode") {
        if (!isSessionSurfaceMode(value)) throw new Error("会话 surfaceMode 非法");
        next.surfaceMode = value;
      } else if (key === "mode") {
        // 拒收而不是静默丢弃：调用方以为存下了「完全允许」，重启后却没有 ⇒ 必须当场知道。
        if (!isDefaultPermissionMode(value)) throw new Error("会话权限覆盖不可落盘（完全允许只在本次运行期间有效）");
        next.mode = value;
      } else {
        if (!isSessionPreferenceString(value, key === "model" ? 200 : 40)) throw new Error(`会话 ${key} 非法`);
        next[key] = value;
      }
    }
  }
  await writeFileAtomic(sessionPreferencesPath(logPath), JSON.stringify({ version: 1, ...next }) + "\n");
}