// 偏好状态簇：权限档与 Ctrl+Tab 状态 + useChrome 外观状态 + 启动面首读。
// 主题/字号/UI 尺寸仍由 useChrome 持有；这里只组合，不新增读写或持久化。
import { useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import type { PermissionMode } from "../../../../../src/main/ipc-protocol";
import type { TextSizeSetting, UiSizeSetting } from "../../../../../src/main/settings";
import type { ThemePref } from "../theme";
import { useWorkbenchBootstrap } from "./use-workbench-bootstrap";

export interface WorkbenchPreferences {
  mode: PermissionMode;
  setMode: Dispatch<SetStateAction<PermissionMode>>;
  modeRef: MutableRefObject<PermissionMode>;
  themePref: ThemePref;
  setThemePref: Dispatch<SetStateAction<ThemePref>>;
  changeTheme: (next: ThemePref) => void;
  textSize: TextSizeSetting;
  setTextSize: Dispatch<SetStateAction<TextSizeSetting>>;
  uiSize: UiSizeSetting;
  setUiSize: Dispatch<SetStateAction<UiSizeSetting>>;
  ctrlTabCycle: boolean;
  setCtrlTabCycle: Dispatch<SetStateAction<boolean>>;
  templates: { id: string; name: string; description: string; runKind: "static" | "vite" }[];
}

interface WorkbenchPreferencesDeps {
  setLastError: (message: string) => void;
  setLastNotice: (message: string) => void;
  themePref: ThemePref;
  setThemePref: Dispatch<SetStateAction<ThemePref>>;
  changeTheme: (next: ThemePref) => void;
  textSize: TextSizeSetting;
  setTextSize: Dispatch<SetStateAction<TextSizeSetting>>;
  uiSize: UiSizeSetting;
  setUiSize: Dispatch<SetStateAction<UiSizeSetting>>;
}

export function useWorkbenchPreferences(deps: WorkbenchPreferencesDeps): WorkbenchPreferences {
  const {
    setLastError, setLastNotice,
    themePref, setThemePref, changeTheme,
    textSize, setTextSize,
    uiSize, setUiSize,
  } = deps;
  // M4-4：权限档从 settings 读；send 透传。
  const [mode, setMode] = useState<PermissionMode>("default");
  // 排队消息在派发那一刻读档位，避免运行中切档后仍执行旧档。
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // §3.6/§7.3.3：Ctrl+Tab 会话循环开关（设置页可关；缺省开）。
  const [ctrlTabCycle, setCtrlTabCycle] = useState(true);
  const { templates } = useWorkbenchBootstrap({
    setMode, setThemePref, setCtrlTabCycle, setTextSize, setUiSize, setLastError, setLastNotice,
  });
  return {
    mode, setMode, modeRef,
    themePref, setThemePref, changeTheme,
    textSize, setTextSize,
    uiSize, setUiSize,
    ctrlTabCycle, setCtrlTabCycle,
    templates,
  };
}
