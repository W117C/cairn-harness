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
  outcomes: MutableRefObject<Map<string, "ok" | "failed">>;
  streamRows: readonly StreamRow[];
  fileCount: number;
  openPreview: (target: string) => Promise<void>;
}): FinishedWorkView | null {
  const { runningActive, activeId, activeWorkspace, outcomes, streamRows, fileCount, openPreview } = deps;
  const [view, setView] = useState<FinishedWorkView | null>(null);
  const wasRunning = useRef(false);

  useEffect(() => { setView(null); }, [activeId, activeWorkspace]);

  useEffect(() => {
    if (runningActive) {
      wasRunning.current = true;
      setView(null);
      return;
    }
    if (!wasRunning.current || activeId === null || activeWorkspace === null) return;
    wasRunning.current = false;
    if (outcomes.current.get(runKey(activeWorkspace, activeId)) !== "ok") return;
    let cancelled = false;
    const workspace = activeWorkspace;
    const tail = lastAssistantTail(streamRows);
    const files = fileCount;
    void (async () => {
      const diagnosis = await window.agent.projectDiagnose(workspace).catch(() => null);
      if (cancelled) return;
      const canPreview = finishedPreviewDecision(diagnosis) === "preview";
      if (canPreview) await openPreview(workspace);
      if (cancelled) return;
      setView({
        canPreview,
        summary: canPreview
          ? (files > 0 ? "作品已做好，可以直接查看或拿走。" : "页面可以查看。")
          : noVisualSummary(files, tail),
      });
    })();
    return () => { cancelled = true; };
  }, [runningActive, activeId, activeWorkspace, outcomes, streamRows, fileCount, openPreview]);

  return view;
}
