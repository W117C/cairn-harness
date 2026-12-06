// 任务级权限覆盖（2026-12-06 业主裁定）。与 useSessionSurfaceMode 同形：
// 一张按 runKey 存的内存表 + 一个写入口，生效档由 permissions/effective 单一出口算。
//
// **完全允许只活在这张表里**：它不落 sidecar（主进程也拒收），所以重开应用后
// 该任务回到覆盖前的安全档。这是结构性保证，不是「读回来再降级」的运行时补丁。
// 自动模式等三档的覆盖照常持久化——重开同一个任务恢复它，那是同一任务，不是继承。
import { useCallback, useRef, type MutableRefObject } from "react";
import { isDefaultPermissionMode, type PermissionMode } from "../../../../../src/permissions/modes";
import { getStrings } from "./locale";
import { runKey } from "./session-identity";
import { saveSessionPrefs } from "./session-prefs";

export interface SessionPermissionModeState {
  modeBySession: MutableRefObject<Map<string, PermissionMode>>;
  /** 本任务的覆盖；缺席 = 跟随默认档。首页（无任务）恒缺席。 */
  activeOverride: PermissionMode | undefined;
  /** 切本任务的档。首页不调这里（首页芯片编辑的是默认档，由调用方分流）。 */
  selectSessionMode: (next: PermissionMode) => void;
}

export function useSessionPermissionMode(deps: {
  activeId: string | null;
  activeWorkspace: string | null;
  force: (updater: (n: number) => number) => void;
  setLastError: (message: string, sessionId?: string, workspace?: string | null) => void;
}): SessionPermissionModeState {
  const { activeId, activeWorkspace, force, setLastError } = deps;
  const modeBySession = useRef(new Map<string, PermissionMode>());
  const activeOverride = activeId === null ? undefined : modeBySession.current.get(runKey(activeWorkspace, activeId));

  const selectSessionMode = useCallback((next: PermissionMode): void => {
    if (activeId === null) return;
    modeBySession.current.set(runKey(activeWorkspace, activeId), next);
    force((n) => n + 1);
    // 完全允许：只改内存，不发保存请求。发了会被主进程拒收并弹一条错误条，
    // 而用户其实什么都没做错——这一档本来就不该落盘。
    if (!isDefaultPermissionMode(next)) return;
    void saveSessionPrefs(activeId, { mode: next }, activeWorkspace ?? undefined).catch((error: unknown) => {
      // 取活动文案目录（不是写死中文）；失败当刻才读，跟当前语言走。
      const STR = getStrings();
      setLastError(
        STR.permissions.overrideSaveFailed.replace("{reason}", error instanceof Error ? error.message : String(error)),
        activeId,
        activeWorkspace,
      );
    });
  }, [activeId, activeWorkspace, force, setLastError]);

  return { modeBySession, activeOverride, selectSessionMode };
}