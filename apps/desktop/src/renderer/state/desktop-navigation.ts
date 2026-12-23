import { useLayoutEffect, useState } from "react";
import type { AppDestination } from "../app-controls";
import type { WorkspaceSession } from "../sessions-view";

export type DesktopMode = "code" | "cairn";
type Location = { page: AppDestination; id: string | null; workspace: string | null };

function same(a: Location, b: Location): boolean {
  return a.page === b.page && (a.page !== "chat" || (a.id === b.id && a.workspace === b.workspace));
}

/** 只记录已经切换的页面与会话。记录不含转录、草稿或权限，回退也走正常的会话加载流程。 */
export function useDesktopNavigation(page: AppDestination, id: string | null, workspace: string | null,
  sessions: readonly WorkspaceSession[], visit: (location: Location) => void) {
  const [mode, setMode] = useState<DesktopMode>(() => {
    try {
      const saved = localStorage.getItem("cairn.desktop.mode");
      if (saved === "code" || saved === "cairn") return saved;
      return "cairn";
    } catch { return "cairn"; }
  });
  const [history, setHistory] = useState({ entries: [{ page, id, workspace }], index: 0 });
  useLayoutEffect(() => {
    const current = { page, id, workspace };
    setHistory(prev => {
      if (same(prev.entries[prev.index]!, current)) return prev;
      const entries = [...prev.entries.slice(0, prev.index + 1), current].slice(-100);
      return { entries, index: entries.length - 1 };
    });
  }, [page, id, workspace]);

  function step(direction: number) {
    for (let i = history.index + direction; i >= 0 && i < history.entries.length; i += direction) {
      const target = history.entries[i]!;
      if (same(target, history.entries[history.index]!)) continue;
      if (target.page === "chat" && target.id !== null &&
          !sessions.some(s => s.id === target.id && s.workspace === target.workspace && !s.archived)) continue;
      return () => {
        setHistory({ ...history, index: i });
        visit(target);
      };
    }
    return undefined;
  }
  return {
    mode, back: step(-1), forward: step(1),
    switchMode(next: DesktopMode) {
      setMode(next);
      try { localStorage.setItem("cairn.desktop.mode", next); } catch { /* 仍可在本窗口切换 */ }
    },
  };
}

export type DesktopNavigation = ReturnType<typeof useDesktopNavigation>;
