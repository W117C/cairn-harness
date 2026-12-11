import type { Dispatch,MutableRefObject,SetStateAction } from 'react';
// useSessionSubscription: extracted without changing event or callback behavior.
import { useCallback,useEffect } from "react";
import type { AgentEvent,AskPayload,ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { isMainSessionTerminalEvent } from "../projections";
import { isSessionEndDistillAsk,type QueuedSend } from "../send-queue";
import { isStaleForActive, runKey } from "./session-identity";
import type { RunStore } from "./run-store";
import type { SurfaceError } from "../surface-error";
import { attachLiveTurnBoundary } from "../derived/stream";
import { createAssistantDeltaBatch } from "./assistant-delta-batch";

interface SessionSubscriptionDeps {
  refreshSessions: () => Promise<void>;
  refreshProviderInfo: () => Promise<void>;
  refreshProviderKeys: () => Promise<void>;
  setProjects: Dispatch<SetStateAction<ProjectRecord[]>>;
  setRegistryNotice: Dispatch<SetStateAction<string | null>>;
  knownSessionIds: MutableRefObject<ReadonlySet<string>>;
  refetching: MutableRefObject<boolean>;
  openPending: MutableRefObject<{ id: string; workspace: string | null; events: AgentEvent[]; } | null>;
  openSeq: MutableRefObject<number>;
  activeIdRef: MutableRefObject<string | null>;
  activeWorkspaceRef: MutableRefObject<string | null>;
  /** 一轮 run 的唯一状态机（2026-12-07 第一批 b）：run_started/run_finished 与活动时间同源。 */
  runStore: RunStore;
  outcomes: MutableRefObject<Map<string, "ok" | "failed">>;
  force: Dispatch<SetStateAction<number>>;
  setEvents: Dispatch<SetStateAction<AgentEvent[]>>;
  sendQueue: MutableRefObject<Map<string, QueuedSend[]>>;
  setLastNotice: (message: string, sessionId?: string | undefined, workspace?: string | null) => void;
  /** 用户拒绝收束（denied）时给错误条；与 setLastNotice 同一个会话键控面。 */
  setLastError: (message: string | SurfaceError, sessionId?: string, workspace?: string | null) => void;
  /** 2026-12-07（运行状态第二批）：按会话的**待批卡列表**（不是单张）。
   *  同会话可同时停多张（不同 run / 不同工具）；单卡会把后到的覆盖先到的。 */
  askById: MutableRefObject<Map<string, AskPayload[]>>;
  setAskBySid: Dispatch<SetStateAction<ReadonlyMap<string, readonly AskPayload[]>>>;
  waitingByAsk: MutableRefObject<Map<string, string>>;
  waitingCounts: MutableRefObject<Map<string, number>>;
}

/** 打开会话的读盘快照还在飞时，只有同一「工作区 + id」的事件能进缓冲。
 *  旧 host 不带 workspace（undefined / 空串）时沿用旧行为；未知归属也照收。 */
export function shouldBufferOpenEvent(input: {
  sessionId: string | undefined;
  eventWorkspace: string | undefined;
  open: { id: string; workspace: string | null } | null;
}): boolean {
  const { sessionId, eventWorkspace, open } = input;
  if (sessionId === undefined || open === null || open.id !== sessionId) return false;
  return eventWorkspace === undefined || eventWorkspace === "" || open.workspace === null || open.workspace === eventWorkspace;
}

export function useSessionSubscription(deps: SessionSubscriptionDeps) {
  const { refreshSessions, refreshProviderInfo, refreshProviderKeys, setProjects, setRegistryNotice, knownSessionIds, refetching, openPending, openSeq, activeIdRef, activeWorkspaceRef, runStore, outcomes, force, setEvents, sendQueue, setLastNotice, setLastError, askById, setAskBySid, waitingByAsk, waitingCounts } = deps;
  // 项目注册表读取（2026-10-30）：失败时侧栏出 notice；外部修好 projects.json 后要能**就地重试**，
  // 不必重启应用。抽成回调供首屏与「重试」共用同一条读法。
  const retryProjects = useCallback(() => {
    void window.agent.listProjects().then((registered) => {
      setProjects(registered);
      setRegistryNotice(null);
    }).catch((err: unknown) => {
      setRegistryNotice(`项目注册表不可用：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [setProjects, setRegistryNotice]);
  useEffect(() => {
    refreshSessions();
    void refreshProviderInfo();
    void refreshProviderKeys();
    retryProjects();
    const activeView = () => JSON.stringify([openSeq.current, activeWorkspaceRef.current, activeIdRef.current]);
    const deltas = createAssistantDeltaBatch<AgentEvent>({
      activeView,
      schedule: (callback) => requestAnimationFrame(callback),
      cancel: (frame) => cancelAnimationFrame(frame),
      commit: (view, batch) => {
        setEvents((prev) => view === activeView() ? [...prev, ...batch] : prev);
      },
    });
    const offEvent = window.agent.onEvent((e) => {
      // Durable messages and run boundaries must arrive after any queued preview text.
      // thinking_delta 与正文 delta 同一处理：长会话实测思考流 15 条/秒、峰值 162 条/100ms，
      // 每条都 setEvents 会让整份事件数组的五个派生 memo 全量重算（61k 事件时 9.1ms/次）。
      if (e.type !== "assistant_delta" && e.type !== "thinking_delta") deltas.flush();
      // 第十八遍：首条消息自动命名（push-only 合成事件，同收束终态先例）——只刷侧栏让新标题
      // 落位；不进事件流（会渲染成怪行）、不点运行灯。
      if ((e as { type?: string }).type === "session_titled") {
        void refreshSessions();
        return;
      }
      const sid = (e as { session_id?: string }).session_id;
      const eventWorkspace = (e as { workspace?: string }).workspace;
      // 同名 id 的另一棵根的迟到事件：不得进当前转录、不得点当前运行灯（推送带 workspace 才判）。
      if (isStaleForActive({
        activeId: activeIdRef.current,
        activeWorkspace: activeWorkspaceRef.current,
        eventSessionId: sid,
        eventWorkspace: (e as { workspace?: string }).workspace,
      })) return;
      // 清单里「已知」按工作区限定；旧 host 不带 workspace 才退回裸 id。
      // 同秒同 id 的另一棵根第一次发事件时必须触发清单刷新，不能被另一根的已知 id 挡住。
      const knownKey = eventWorkspace !== undefined && eventWorkspace !== "" ? runKey(eventWorkspace, sid ?? "") : (sid ?? "");
      if (sid && !knownSessionIds.current.has(knownKey) && !refetching.current) {
        refetching.current = true;
        refreshSessions().finally(() => { refetching.current = false; });
      }
      if (e.type === "turn_boundary") {
        if (sid === activeIdRef.current && openPending.current === null) {
          setEvents((prev) => attachLiveTurnBoundary(prev, e));
        }
        return;
      }
      // 打开会话的读盘快照还没回来：这段窗口内的 live 事件先入缓冲，快照到达后按序合并。
      // 否则 setEvents(快照) 会把这几百毫秒的增量整段覆盖掉（长会话尤其明显）。
      const open = openPending.current;
      if (open !== null && shouldBufferOpenEvent({ sessionId: sid, eventWorkspace, open })) {
        open.events.push(e);
        return;
      }
      // 运行态只认两个合成事件（2026-12-07 第一批 b，push-only，不落盘不进转录）：
      //   run_started  —— 主进程宣告「哪一轮」开始（带 run_id 与 ts）
      //   run_finished —— 同一身份的终态（run_id 不匹配 = 迟到的旧轮，状态机自己拒）
      // 删掉了旧助手 “任何事件给后台会话点灯” 的旁路：那正是无名分状态的来源
      // （没人能回答「这个 running 旗对应哪一轮」）。
      const evWorkspace = (e as { workspace?: string }).workspace ?? activeWorkspaceRef.current;
      const statusKey = sid === undefined ? undefined : runKey(evWorkspace, sid);
      const eventType = (e as { type?: string }).type;
      const deltaSid = sid ?? (e.type === "assistant_delta" ? activeIdRef.current : null);
      const deltaKey = deltaSid === null ? null : runKey(evWorkspace, deltaSid);
      type EndStatus = "done" | "failed" | "cancelled" | "denied";
      const endStatusOf = (raw: unknown): EndStatus => raw === "failed" ? "failed" : raw === "cancelled" ? "cancelled" : raw === "denied" ? "denied" : "done";
      const recordOutcome = (key: string, end: EndStatus): void => {
        // P1 侧栏状态记账（诚实边界）：done ⇒ 对勾、failed ⇒ 红点、cancelled/denied ⇒ 清位
        // （用户主动停的、用户亲手拒的都不冒充完成也不报失败）。
        if (end === "done") outcomes.current.set(key, "ok");
        else if (end === "failed") outcomes.current.set(key, "failed");
        else outcomes.current.delete(key);
      };
      if (sid !== undefined && statusKey !== undefined) {
        if (eventType === "run_started") {
          const runId = (e as { run_id?: unknown }).run_id;
          const startedAt = (e as { ts?: unknown }).ts;
          const changed = runStore.reconcile(statusKey, {
            running: true,
            ...(typeof runId === "string" ? { runId } : {}),
            ...(typeof startedAt === "number" ? { startedAt } : {}),
          });
          if (changed) force((n) => n + 1);
          return; // 合成事件不进转录
        }
        if (eventType === "run_finished") {
          const runId = (e as { run_id?: unknown }).run_id;
          const currentRunId = runStore.runIdOf(statusKey);
          if (typeof runId === "string" && currentRunId !== null && currentRunId !== runId) return;
          const end = endStatusOf((e as { status?: unknown }).status);
          runStore.finish(statusKey, typeof runId === "string" ? runId : null, end);
          recordOutcome(statusKey, end);
          if (end === "denied") {
            // 用户亲手拒绝（不是规则拦截）：本轮已按拒绝收束。给一条结构化提示 + 一个
            // 「换个办法继续」的就地动作（复用「重试上一轮」：重发同一句，模型重新选路）。
            setLastError({
              title: "这一轮按你的拒绝收束",
              body: "你拒绝的操作没有执行。",
              next: "想让它换个做法，直接说你想怎么做；也可以从这里重试上一条。",
              tone: "warning",
              actions: ["retry-last"],
            }, sid, evWorkspace);
          }
          force((n) => n + 1);
          return; // 合成事件不进转录
        }
        // 主会话旧形状的 agent_status（历史/旧宿主）沿用原判据，继续写同一状态机。
        if (eventType === "agent_status" && isMainSessionTerminalEvent(e)) {
          const end = endStatusOf((e as { status?: unknown }).status);
          runStore.finish(statusKey, null, end);
          recordOutcome(statusKey, end);
          force((n) => n + 1);
        } else {
          // 任何其它 live 事件 = 这一轮还有动静（watchdog 的唯一判据；不 force，不重画）。
          runStore.noteActivity(statusKey);
        }
      } else if (deltaKey !== null) {
        runStore.noteActivity(deltaKey);
      }
      if (sid && sid !== activeIdRef.current) {
        return;
      }
      if (e.type === "assistant_delta" || e.type === "thinking_delta") {
        deltas.push(e);
        return;
      }
      setEvents((prev) => [...prev, e]);
    });
    const offAsk = window.agent.onAsk((p) => {
      const sid = p.sessionId ?? "";
      const askWorkspace = p.workspace ?? activeWorkspaceRef.current;
      const askKey = sid === "" ? "" : runKey(askWorkspace, sid);
      // 对话优先跳沉（owner 实证 2026-10-15「记忆沉淀挡住正常对话了」）：队列里还有待发消息
      // ⇒ 这轮收尾的自动沉淀不与对话抢审批，当场拒掉（快销）——distill 的合并审批一次到位，
      // run 收束后队列立即开派；沉淀只是本轮跳过（下次会话收尾再试），notice 明示不暗吞。
      // 手打的记忆写入审批（args 无 trigger）不在此列，照常弹卡。
      // ⚠️ 2026-10-28（第 750 页）：读队列表必须与写**同键**——写方按
      // `runKey(workspace, sid)`（限定键）存，这里此前按**裸 sid** 读 ⇒ 永远读到 undefined
      // ⇒ 这条「对话优先、跳沉」守卫**从不触发** ⇒ 本该被快销的沉淀审批卡照样弹出来，
      // 挡住用户已经排队的下一条消息。
      if (isSessionEndDistillAsk(p) && (sendQueue.current.get(askKey)?.length ?? 0) > 0) {
        void window.agent.decide(p.askId, false, "once", "superseded").catch(() => undefined);
        setLastNotice("已跳过本轮全局记忆写入（你在继续对话；下次收尾再试）", sid, askWorkspace);
        return;
      }
      // 同一会话可停多张卡：按 askId 去重后追加（重发同一张时替换而不是重复）。
      askById.current.set(askKey, [
        ...(askById.current.get(askKey) ?? []).filter((a) => a.askId !== p.askId),
        p,
      ]);
      setAskBySid(new Map(askById.current));
      // P1：等门集会记账（侧栏黄点数据面；归属未知的空串不计）。
      if (sid !== "") {
        waitingByAsk.current.set(p.askId, askKey);
        waitingCounts.current.set(askKey, (waitingCounts.current.get(askKey) ?? 0) + 1);
        force((n) => n + 1);
      }
    });
    const offDone = window.agent.onAskDone((p) => {
      // 只摘这一张（按 askId 反查会话）：另一会话仍停在门上的卡不能被顺手抹掉。
      for (const [key, list] of askById.current) {
        const filtered = list.filter((a) => a.askId !== p.askId);
        if (filtered.length === 0) askById.current.delete(key); else askById.current.set(key, filtered);
      }
      setAskBySid(new Map(askById.current));
      // P1：凭 askId 反查会话减计数（outcome 载荷无 sessionId——反查表是唯一桥梁）。
      const askKey = waitingByAsk.current.get(p.askId);
      if (askKey !== undefined) {
        waitingByAsk.current.delete(p.askId);
        const left = (waitingCounts.current.get(askKey) ?? 1) - 1;
        if (left <= 0) waitingCounts.current.delete(askKey); else waitingCounts.current.set(askKey, left);
        force((n) => n + 1);
      }
    });
    return () => {
      deltas.flush();
      offEvent();
      offAsk();
      offDone();
    };
  }, [refreshSessions, refreshProviderInfo, refreshProviderKeys, retryProjects]);


  return { retryProjects };
}
