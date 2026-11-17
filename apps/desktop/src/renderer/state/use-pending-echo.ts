// v4.2：用户消息乐观回显的 React 壳。纯函数在 pending-echo.ts；这里只做状态与合并，
// 保持 workbench.ts 在渲染层行数帽（1200）以内。
import { useCallback, useState } from "react";
import type { AgentEvent, RunAttachmentReference } from "../../../../../src/main/ipc-protocol";
import { clearPendingEcho, echoAsEvent, settlePendingEcho, visibleEchoes, type PendingEcho } from "./pending-echo";

export function usePendingEchoes(): {
  pendingEchoes: PendingEcho[];
  optimisticUser: (sessionId: string, workspace: string | null, text: string, attachments: RunAttachmentReference[]) => void;
  settleEcho: (sessionId: string, originKind?: string) => void;
  clearEcho: (sessionId: string, text: string) => void;
} {
  const [pendingEchoes, setPendingEchoes] = useState<PendingEcho[]>([]);
  const optimisticUser = useCallback((sessionId: string, workspace: string | null, text: string, attachments: RunAttachmentReference[]): void => {
    setPendingEchoes((prev) => [...prev, { sessionId, workspace, text, attachments, ts: Date.now() }]);
  }, []);
  const settleEcho = useCallback((sessionId: string, originKind?: string): void => {
    setPendingEchoes((prev) => settlePendingEcho(prev, sessionId, originKind));
  }, []);
  const clearEcho = useCallback((sessionId: string, text: string): void => {
    setPendingEchoes((prev) => clearPendingEcho(prev, sessionId, text));
  }, []);
  return { pendingEchoes, optimisticUser, settleEcho, clearEcho };
}

/** 正常转录路径才拼回显；分叉视图有 rowRefs 对齐面，不掺合。 */
export function mergeStreamEchoes(
  events: AgentEvent[],
  referencedEvents: readonly { event: AgentEvent }[] | null,
  pendingEchoes: readonly PendingEcho[],
  activeId: string | null,
  activeWorkspace: string | null,
): AgentEvent[] {
  if (referencedEvents !== null) return referencedEvents.map((entry) => entry.event);
  const echoes = visibleEchoes(pendingEchoes, activeId, activeWorkspace).map(echoAsEvent);
  return echoes.length === 0 ? events : [...events, ...echoes];
}
