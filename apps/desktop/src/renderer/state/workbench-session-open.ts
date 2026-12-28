import { useCallback, useEffect, useRef, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type { AgentEvent, SessionRef, SessionView } from "../../../../../src/events";
import type { AppDestination } from "../app-controls";
import { decideLastSessionRestore, parseLastSession, serializeLastSession, type LastSessionRef } from "../last-session";
import { mergeSessionSnapshot } from "../projections";
import { fromSessionQueueEntries, type QueuedSend } from "../send-queue";
import { findSessionByRef, type WorkspaceSession } from "../sessions-view";
import { toast } from "../toast";
import { runKey } from "./session-identity";

export interface WorkbenchSessionOpenDeps {
  activeId: string | null;
  activeIdRef: MutableRefObject<string | null>;
  activeWorkspace: string | null;
  activeWorkspaceRef: MutableRefObject<string | null>;
  sessions: WorkspaceSession[];
  sessionsLoaded: boolean;
  sessionsRef: MutableRefObject<WorkspaceSession[]>;
  openSeq: MutableRefObject<number>;
  openPending: MutableRefObject<{ id: string; events: AgentEvent[] } | null>;
  runningSet: MutableRefObject<Set<string>>;
  runStartBySession: MutableRefObject<Map<string, number>>;
  queueRevision: MutableRefObject<Map<string, number>>;
  queueDirty: MutableRefObject<Set<string>>;
  queueSeq: MutableRefObject<number>;
  activate: (id: string | null) => void;
  openDestination: (destination: AppDestination) => void;
  touchWorkspace: (path: string | null) => void;
  setActiveWorkspace: Dispatch<SetStateAction<string | null>>;
  setEvents: Dispatch<SetStateAction<AgentEvent[]>>;
  setSessionView: Dispatch<SetStateAction<SessionView | null>>;
  setQueueLocal: (sid: string, list: QueuedSend[]) => void;
  force: Dispatch<SetStateAction<number>>;
}

export function useWorkbenchSessionOpen(deps: WorkbenchSessionOpenDeps) {
  const {
    activeId,
    activeIdRef,
    activeWorkspace,
    activeWorkspaceRef,
    sessions,
    sessionsLoaded,
    sessionsRef,
    openSeq,
    openPending,
    runningSet,
    runStartBySession,
    queueRevision,
    queueDirty,
    queueSeq,
    activate,
    openDestination,
    touchWorkspace,
    setActiveWorkspace,
    setEvents,
    setSessionView,
    setQueueLocal,
    force,
  } = deps;

  const [queueLoading, setQueueLoading] = useState(false);
  const [sessionLoadIssue, setSessionLoadIssue] = useState<{ seq: number; message: string } | null>(null);

  // 工作区上下文上报（2026-10-17）：主进程侧的 diff / 文件窗格 / 回滚 / 快照还原 / 路径动作
  // 优先用「当前活动项目」，不再只认「最近一次 run 的工作区」。
  const selectionSeq = useRef(0);
  const applyWorkspaceContext = useCallback((workspace: string | null): void => {
    const selection = ++selectionSeq.current;
    void window.agent.setWorkspaceContext(workspace ?? "").then((r) => {
      if (r.ok || selection !== selectionSeq.current) return;
      void window.agent.setWorkspaceContext("");
      toast.error(r.error ?? "工作区不可用，已清空窗口上下文");
    });
  }, []);
  useEffect(() => { applyWorkspaceContext(activeWorkspace); }, [activeWorkspace, applyWorkspaceContext]);
  // v33：上报窗口可见会话（通知判「你不在看那个会话」；主页/无会话报 null）。
  useEffect(() => { void window.agent.reportViewing(activeId, activeWorkspace ?? ""); }, [activeId, activeWorkspace]);

  const openSession = useCallback((id: string, workspace?: string) => {
    openDestination("chat");
    activate(id);
    const sessionWs = workspace ?? findSessionByRef(sessionsRef.current, id)?.workspace ?? null;
    touchWorkspace(sessionWs);
    if (sessionWs !== null) setActiveWorkspace(sessionWs);
    void applyWorkspaceContext(sessionWs);
    const seq = ++openSeq.current;
    const failures: string[] = [];
    setSessionLoadIssue(null);
    const pending = { id, events: [] as AgentEvent[] };
    openPending.current = pending;
    setEvents([]);
    setSessionView(null);
    setQueueLoading(true);
    const opened = (window.agent.openSession(id, sessionWs ?? undefined) as Promise<{ events: AgentEvent[]; view?: SessionView; session?: SessionRef; running?: boolean; startedAt?: number }>).then((r) => {
      if (seq !== openSeq.current) return;
      if (openPending.current === pending) openPending.current = null;
      setSessionView(r.view ?? null);
      setEvents(mergeSessionSnapshot(r.events, pending.events));
      if (typeof r.running === "boolean") {
        const runId = runKey(r.session?.workspace ?? sessionWs ?? activeWorkspace, id);
        const was = runningSet.current.has(runId);
        if (r.running) runningSet.current.add(runId); else runningSet.current.delete(runId);
        if (was !== r.running) force((n) => n + 1);
      }
      if (r.running === true && !runStartBySession.current.has(id)) {
        runStartBySession.current.set(id, r.startedAt ?? Date.now());
      }
    }).catch((err: unknown) => {
      if (openPending.current === pending) openPending.current = null;
      failures.push(`会话打开失败：${err instanceof Error ? err.message : String(err)}`);
    });
    const queueKey = runKey(sessionWs ?? activeWorkspace, id);
    const queueReadRevision = queueRevision.current.get(queueKey);
    const queueWasDirty = queueDirty.current.has(queueKey);
    const queued = window.agent.queueGet(id, sessionWs ?? undefined).then(({ items }) => {
      if (seq !== openSeq.current) return;
      if (!queueWasDirty && !queueDirty.current.has(queueKey) && queueRevision.current.get(queueKey) === queueReadRevision) {
        setQueueLocal(queueKey, fromSessionQueueEntries(items, () => ++queueSeq.current));
      }
    }).catch((err: unknown) => {
      failures.push(`发送队列读取失败：${err instanceof Error ? err.message : String(err)}`);
    });
    void Promise.allSettled([opened, queued]).finally(() => {
      if (seq !== openSeq.current) return;
      setSessionLoadIssue(failures.length === 0 ? null : { seq, message: failures.join("\n") });
      setQueueLoading(false);
    });
  }, [activate, applyWorkspaceContext, openDestination, setQueueLocal, touchWorkspace]);

  const sessionLoadError = activeId !== null && sessionLoadIssue?.seq === openSeq.current
    ? sessionLoadIssue.message : null;
  const retrySessionOpen = useCallback(() => {
    const id = activeIdRef.current;
    if (id !== null && !queueLoading) openSession(id, activeWorkspaceRef.current ?? undefined);
  }, [openSession, queueLoading]);

  // 完成通知点击（v21）：主进程已把窗口拉到前台，这里只负责打开目标会话。
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  useEffect(() => {
    return window.agent.onNotificationOpen((payload) => {
      const target = payload as { sessionId?: unknown; workspace?: unknown } | null;
      if (target === null || typeof target !== "object") return;
      if (typeof target.sessionId !== "string" || target.sessionId.trim() === "") return;
      if (activeIdRef.current === target.sessionId) return;
      openSessionRef.current(
        target.sessionId,
        typeof target.workspace === "string" ? target.workspace : undefined,
      );
    });
  }, []);

  // 重启回到上次的会话（2026-10-18）
  const bootLastRef = useRef<LastSessionRef | null>((() => {
    try { return parseLastSession(window.localStorage.getItem("cairn.lastSession.v1")); } catch { return null; }
  })());
  const bootRestored = useRef(false);
  useEffect(() => {
    if (bootRestored.current || !sessionsLoaded) return;
    bootRestored.current = true;
    // 列表返回前已打开会话或切项目进入新对话，启动快照不得覆盖用户的选择。
    if (openSeq.current !== 0) return;
    const decision = decideLastSessionRestore({
      last: bootLastRef.current,
      sessions,
      activeId,
    });
    if (decision.kind === "skip") return;
    if (decision.kind === "restore") { openSession(decision.id, decision.workspace ?? undefined); return; }
    if (decision.kind === "keep") return;
    try { window.localStorage.removeItem("cairn.lastSession.v1"); } catch { /* 存不下则忽略 */ }
  }, [sessionsLoaded, sessions, activeId, openSession]);
  useEffect(() => {
    if (!bootRestored.current) return;
    try {
      if (activeId === null) return;
      const sessionWs = findSessionByRef(sessionsRef.current, activeId, activeWorkspace ?? undefined)?.workspace
        ?? activeWorkspace;
      window.localStorage.setItem(
        "cairn.lastSession.v1",
        serializeLastSession({ id: activeId, workspace: sessionWs ?? null }),
      );
    } catch { /* 存不下则本会话内生效 */ }
  }, [activeId, activeWorkspace, sessionsLoaded, sessions]);

  return {
    queueLoading,
    setQueueLoading,
    sessionLoadError,
    openSession,
    retrySessionOpen,
  };
}
