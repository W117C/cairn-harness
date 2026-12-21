import { runKey } from "./session-identity";
import type { MutableRefObject } from 'react';
// useRunReadings: extracted without changing event or callback behavior.
import { useMemo } from "react";
import type { AgentEvent,AskPayload,ProviderInfo } from "../../../../../src/main/ipc-protocol";
import { countRunSteps,countToolSteps,deriveRunPhase,hasAssistantTextThisRun,pendingClarifyOf,pendingPlanOf,runPhaseLabel } from "../projections";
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
  lastDeltaAt: MutableRefObject<Map<string, number>>;
  selections: MutableRefObject<Map<string, string | null>>;
  providerInfo: ProviderInfo | null;
  activeWorkspace: string | null;
}

export function useRunReadings(deps: RunReadingsDeps) {
  const { sessionErrors, activeId, sessionNotices, runningSet, runStartBySession, events, askBySid, stoppedIds, lastDeltaAt, selections, providerInfo, activeWorkspace } = deps;
  const lastError = sessionErrors.get(activeId ?? "") ?? null;
  const lastNotice = sessionNotices.get(activeId ?? "") ?? null;
  const runningActive = activeId !== null && runningSet.current.has(runKey(activeWorkspace, activeId));
  // 不再有每秒秒表（2026-12-18 业主：输入框不摆等待时间）。
  // runStartBySession 仍供 waitingForModel 判「是否已等太久」，但不再驱动每秒重渲染。
  const pendingClarify = useMemo(() => pendingClarifyOf(events), [events]);
  const pendingPlan = useMemo(() => pendingPlanOf(events), [events]);
  // 只认当前会话那张卡（判定唯一处在 send-queue.askBelongsToSession）；归属未知落 "" 键，照旧显示。
  const askForActive = activeId !== null
    ? askBySid.get(activeId) ?? askBySid.get("") ?? null
    : askBySid.get("") ?? null;
  const hasAsk = askForActive !== null;
  const hasClarify = pendingClarify !== null;
  const hasPlan = pendingPlan !== null;
  const phase = useMemo(
    () => deriveRunPhase(events, hasAsk, hasClarify, hasPlan),
    [events, hasAsk, hasClarify, hasPlan],
  );
  const stopped = activeId !== null && stoppedIds.has(activeId) && !runningActive;
  const hasAnswerText = useMemo(() => hasAssistantTextThisRun(events), [events]);
  const lastDelta = activeId !== null ? (lastDeltaAt.current.get(activeId) ?? 0) : 0;
  // 正文已停 >1.5s，run 还没回 ⇒ 主进程在跑收尾（Stop hook / 安全报告 / 记忆沉淀等），
  // 不是模型还在想。没有时间戳（如重载后接管在跑会话）就不猜，按生成中显示。
  const answerQuiet = hasAnswerText && lastDelta > 0 && Date.now() - lastDelta > 1500;
  // 文案口径在 projections.runPhaseLabel 一处（纯函数，好判卷）：
  // 2026-10-20 独立评审追出 MEDIUM-HIGH——旧实现先判 `finishing`，而 `answerQuiet`
  // （正文停了 >1.5s）**恰好是"工具在跑"的形状** ⇒ 任何超过 1.5s 的构建都被报成"收尾中"。
  const phaseLabel = runPhaseLabel({ phase, stopped, running: runningActive, hasAnswerText, answerQuiet });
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
