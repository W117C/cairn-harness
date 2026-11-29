import { useCallback, useRef, useState, type MutableRefObject } from "react";
import { isSessionSurfaceMode, type SessionSurfaceMode } from "../../../../../src/surface-mode";
import { runKey } from "./session-identity";
import { saveSessionPrefs } from "./session-prefs";
import { getStrings } from "./locale";

export interface SessionSurfaceModeState {
  activeSurfaceMode: SessionSurfaceMode;
  pendingSurfaceMode: SessionSurfaceMode;
  selectSurfaceMode: (next: SessionSurfaceMode) => void;
  surfaceModeBySession: MutableRefObject<Map<string, SessionSurfaceMode>>;
}

interface SessionSurfaceModeDeps {
  activeId: string | null;
  activeWorkspace: string | null | undefined;
  setLastError: (message: string, sessionId?: string, workspace?: string | null) => void;
}

/** Per-session surface choice; home owns a pending choice until the first session exists. */
export function useSessionSurfaceMode(deps: SessionSurfaceModeDeps): SessionSurfaceModeState {
  const [pendingSurfaceMode, setPendingSurfaceMode] = useState<SessionSurfaceMode>("code");
  const [, rerender] = useState(0);
  const surfaceModeBySession = useRef(new Map<string, SessionSurfaceMode>());
  const activeSurfaceMode = deps.activeId === null
    ? pendingSurfaceMode
    : surfaceModeBySession.current.get(runKey(deps.activeWorkspace, deps.activeId)) ?? "code";
  const selectSurfaceMode = useCallback((next: SessionSurfaceMode): void => {
    if (!isSessionSurfaceMode(next)) return;
    if (deps.activeId === null) {
      setPendingSurfaceMode(next);
      return;
    }
    const key = runKey(deps.activeWorkspace, deps.activeId);
    surfaceModeBySession.current.set(key, next);
    rerender((revision) => revision + 1);
    void saveSessionPrefs(deps.activeId, { surfaceMode: next }, deps.activeWorkspace ?? undefined).catch((error: unknown) => {
      deps.setLastError(getStrings().surfaceMode.saveFailed.replace("{reason}", error instanceof Error ? error.message : String(error)), deps.activeId ?? undefined, deps.activeWorkspace);
    });
  }, [deps.activeId, deps.activeWorkspace, deps.setLastError]);
  return { activeSurfaceMode, pendingSurfaceMode, selectSurfaceMode, surfaceModeBySession };
}
