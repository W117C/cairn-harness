// 危险权限档确认（2026-10-31）：composer 菜单已有内联确认；命令面板的循环此前直达
// auto/full-access。这里把「待确认态 + 确认后落盘」收成一条，workbench 只做接线。
import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { PermissionMode } from "../../../../../src/main/ipc-protocol";
import { runKey } from "./session-identity";
import { MODE_LABEL, permissionNeedsConfirm } from "../permission-labels";

export interface PermissionConfirmApi {
  permissionConfirm: PermissionMode | null;
  setPermissionConfirm: (mode: PermissionMode | null) => void;
  apply: (next: PermissionMode) => void;
  cycle: (next: PermissionMode) => void;
}

export function usePermissionConfirm(input: {
  /** 当前**生效**档（含任务覆盖与对话强制只读）：二次确认比的是它，不是默认档。 */
  mode: PermissionMode;
  setMode: Dispatch<SetStateAction<PermissionMode>>;
  activeId: string | null;
  activeWorkspace: string | null;
  runningSet: { readonly current: ReadonlySet<string> };
  setLastNotice: (message: string, sessionId?: string, workspace?: string | null) => void;
  setLastError: (message: string, sessionId?: string, workspace?: string | null) => void;
  /** 任务级覆盖写入口（有任务时走它，不写全局）。 */
  selectSessionMode: (next: PermissionMode) => void;
}): PermissionConfirmApi {
  const [permissionConfirm, setPermissionConfirm] = useState<PermissionMode | null>(null);

  const apply = useCallback((next: PermissionMode): void => {
    const runningHere = input.activeId !== null && input.runningSet.current.has(runKey(input.activeWorkspace, input.activeId));
    const info = MODE_LABEL[next];
    // 有任务 ⇒ 写**本任务覆盖**，不动全局默认档（2026-12-06 业主裁定）。
    // 完全允许由 selectSessionMode 保证不落盘；确认闸仍是这一道，不另开一条。
    if (input.activeId !== null) {
      input.selectSessionMode(next);
      input.setLastNotice(`本任务权限已切到「${info.label}」（${info.desc}）${runningHere ? "——本轮仍在原档下跑，下一条消息起生效" : ""}`, input.activeId, input.activeWorkspace);
      return;
    }
    // 首页（还没有任务）⇒ 芯片编辑的是默认档。
    void window.agent.setSettings({ mode: next }).then(() => {
      input.setMode(next);
      const info = MODE_LABEL[next];
      input.setLastNotice(`权限档已切到「${info.label}」（${info.desc}）${runningHere ? "——本轮仍在原档下跑，下一条消息起生效" : ""}`);
    }).catch((err: unknown) => {
      input.setLastError(`权限档保存失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [input.activeId, input.activeWorkspace, input.runningSet, input.selectSessionMode, input.setLastError, input.setLastNotice, input.setMode]);

  const cycle = useCallback((next: PermissionMode): void => {
    if (permissionNeedsConfirm(input.mode, next)) {
      setPermissionConfirm(next);
      return;
    }
    apply(next);
  }, [apply, input.mode]);

  return { permissionConfirm, setPermissionConfirm, apply, cycle };
}
