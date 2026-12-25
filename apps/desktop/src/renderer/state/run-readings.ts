import { runKey } from "./session-identity";
import type { MutableRefObject } from 'react';
// useRunReadings: extracted without changing event or callback behavior.
import { useMemo } from "react";
import type { AgentEvent,AskPayload,ProviderInfo } from "../../../../../src/main/ipc-protocol";
import { countRunSteps,countToolSteps,hasAssistantTextThisRun,legacyRunPhaseOf,pendingClarifyOf,pendingPlanOf,runStateLabel,runStateOf } from "../projections";
import { waitingForModel } from "../derived/model-waiting";
import type { SurfaceError } from "../surface-error";

interface RunReadingsDeps {
  /** 错误条载荷：一句话，或结构化的 SurfaceError（原因/依据/下一步，2026-11-02 真机订正）。 */
  sessionErrors: ReadonlyMap<string, string | SurfaceError>;
  activeId: string | null;
  sessionNotices: ReadonlyMap<string, string>;
  runningSet: MutableRefObject<Set<string>>;
  runStartBySession: MutableRefObject<Map<string, number>>;
  events: AgentEvent[];
  askBySid: ReadonlyMap<string, AskPayload>;
  stoppedIds: ReadonlySet<string>;
  selections: MutableRefObject<Map<string, string | null>>;
  providerInfo: ProviderInfo | null;
  activeWorkspace: string | null;
}

export function useRunReadings(deps: RunReadingsDeps) {
  const { sessionErrors, activeId, sessionNotices, runningSet, runStartBySession, events, askBySid, stoppedIds, selections, providerInfo, activeWorkspace } = deps;
  const lastError = sessionErrors.get(activeId ?? "") ?? null;
  const lastNotice = sessionNotices.get(activeId ?? "") ?? null;
  const hostLive = activeId !== null && runningSet.current.has(runKey(activeWorkspace, activeId));
  // 不再有每秒秒表（2026-12-18 业主：输入框不摆等待时间）。
  // runStartBySession 仍供 waitingForModel 判「是否已等太久」，但不再驱动每秒重渲染。
  const pendingClarify = useMemo(() => pendingClarifyOf(events), [events]);
  const pendingPlan = useMemo(() => pendingPlanOf(events), [events]);
  // 只认当前会话那张卡（判定唯一处在 send-queue.askBelongsToSession）；归属未知落 "" 键，照旧显示。
  const askForActive = activeId !== null
    ? askBySid.get(activeId) ?? askBySid.get("") ?? null
    : askBySid.get("") ?? null;
  // §7 收编：RunState 是唯一状态源（runStateOf 本体在 src/agent/run-state.ts）。
  // pending 审批的归属由 AskPayload.runId 给（缺省 = 不属于任何 run，不得进 waiting_approval）。
  const stateAsk = askForActive !== null && askForActive.runId !== undefined
    ? {
        askId: askForActive.askId,
        runId: askForActive.runId,
        ...(askForActive.callId !== undefined ? { callId: askForActive.callId } : {}),
        ...(askForActive.tool !== undefined ? { tool: String(askForActive.tool) } : {}),
      }
    : null;
  const runState = useMemo(
    () => runStateOf(events, { ask: stateAsk }, hostLive),
    [events, hostLive, askForActive?.askId, askForActive?.runId, askForActive?.callId],
  );
  // 在跑 = 宿主 live 事实 ∧ 事件流还没给终态（终态记录一落，立刻停转）。
  const runningActive = hostLive && runState.phase !== "ended";
  const phase = legacyRunPhaseOf(runState);
  const stopped = activeId !== null && stoppedIds.has(activeId) && !runningActive;
  const hasAnswerText = useMemo(() => hasAssistantTextThisRun(events), [events]);
  const phaseLabel = runStateLabel({ state: runState, stopped, running: hostLive, hasAnswerText });
  const chosen = activeId !== null ? selections.current.get(runKey(activeWorkspace, activeId)) : undefined;
  const pickerValue = chosen !== undefined ? chosen : (providerInfo?.modelId ?? null);
  const chosenCtx = providerInfo?.models.find((model) => model.id === pickerValue)?.ctxWindow;
  const steps = useMemo(() => countToolSteps(events), [events]);
  const runSteps = useMemo(() => countRunSteps(events), [events]);

  const startedAt = runStartBySession.current.get(activeId ?? "");
  const blocked = askForActive !== null || pendingClarify !== null || pendingPlan !== null;
  const modelWaiting = useMemo(() => waitingForModel({ events, running: runningActive, startedAt, blocked }), [events, runningActive, startedAt, blocked]);
  return { lastError, lastNotice, runningActive, modelWaiting, pendingClarify, pendingPlan, askForActive, phase, stopped, phaseLabel, chosen, pickerValue, chosenCtx, steps, runSteps };
}
