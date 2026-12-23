import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type { StreamRow } from "../projections";
import { finishedPreviewDecision, noVisualSummary } from "../derived/finished-preview";
import { runKey } from "./session-identity";

export interface FinishedWorkView {
  summary: string;
  canPreview: boolean;
}

function lastAssistantTail(rows: readonly StreamRow[]): string {
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (row !== undefined && row.kind === "assistant" && row.text.trim() !== "") return row.text;
  }
  return "";
}

/** 一轮成功结束后：可预览就打开成品；空作品不弹失败条。 */
export function useFinishedWork(deps: {
  runningActive: boolean;
  activeId: string | null;
  activeWorkspace: string | null;
  activeIdRef: MutableRefObject<string | null>;
  activeWorkspaceRef: MutableRefObject<string | null>;
  outcomes: MutableRefObject<Map<string, "ok" | "failed">>;
  streamRows: readonly StreamRow[];
  fileCount: number;
  openPreview: (target: string) => Promise<void>;
}): FinishedWorkView | null {
  const { runningActive, activeId, activeWorkspace, activeIdRef, activeWorkspaceRef, outcomes, streamRows, fileCount, openPreview } = deps;
  const outcome = activeId !== null && activeWorkspace !== null
    ? outcomes.current.get(runKey(activeWorkspace, activeId))
    : undefined;
  const [view, setView] = useState<FinishedWorkView | null>(null);
  const runningKey = useRef<string | null>(null);
  const handledKey = useRef<string | null>(null);
  const streamRowsRef = useRef(streamRows);
  const fileCountRef = useRef(fileCount);
  streamRowsRef.current = streamRows;
  fileCountRef.current = fileCount;

  useEffect(() => { setView(null); }, [activeId, activeWorkspace]);

  useEffect(() => {
    const key = activeId !== null && activeWorkspace !== null ? runKey(activeWorkspace, activeId) : null;
    if (runningActive && key !== null) {
      runningKey.current = key;
      handledKey.current = null;
      setView(null);
      return;
    }
    if (key === null || runningKey.current !== key) return;
    if (outcome === "failed") {
      runningKey.current = null;
      return;
    }
    if (outcome !== "ok" || handledKey.current === key) return;
    handledKey.current = key;
    runningKey.current = null;
    let cancelled = false;
    const workspace = activeWorkspace;
    const sessionId = activeId;
    const stillHere = (): boolean =>
      !cancelled && activeIdRef.current === sessionId && activeWorkspaceRef.current === workspace;
    void (async () => {
      const diagnosis = await window.agent.projectDiagnose(workspace).catch(() => null);
      if (!stillHere()) return;
      const canPreview = finishedPreviewDecision(diagnosis) === "preview";
      if (canPreview) await openPreview(workspace);
      if (!stillHere()) return;
      const files = fileCountRef.current;
      const tail = lastAssistantTail(streamRowsRef.current);
      setView({
        canPreview,
        summary: canPreview
          ? (files > 0 ? "作品已做好，可以直接查看或拿走。" : "页面可以查看。")
          : noVisualSummary(files, tail),
      });
    })();
    return () => { cancelled = true; };
  }, [runningActive, activeId, activeWorkspace, activeIdRef, activeWorkspaceRef, outcome, openPreview]);

  return view;
}
