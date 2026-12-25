// Run 状态机（docs/run-state-machine.md）：一次任务（run）的唯一状态投影。
//
// 纯函数：只吃 AgentEvent[]（有效视图）+ pending ask + host 的 live 事实；
// 不读时钟、不做 IO、不留模块级可变态。renderer 的 derived 层与 core 共用这一份。
//
// 状态集（§2）：idle | generating | waiting_approval | waiting_input | executing | verifying | ended。
// 判定顺序（§4）：终态记录 > pending ask（runId 匹配）> clarify/plan > 尾扫工具/验证 > generating。
// ended 是吸收态：终态记录之后的事件（尾工、迟到输出）不改状态；只有下一条开轮 user_message 开新 run。
import type { AgentEvent } from "../events";
import type { ClarifyQuestion, PlanProposal } from "../events";
import { isWorkerSubflowEvent } from "./subflow";

export type RunOutcome = "success" | "failed" | "cancelled" | "unknown";

export type RunState =
  | { phase: "idle"; runId: null }
  | { phase: "generating"; runId: string }
  | { phase: "waiting_approval"; runId: string; askId: string; callId?: string; tool?: string }
  | { phase: "waiting_input"; runId: string; callId: string; kind: "clarify" | "plan" }
  | { phase: "executing"; runId: string; callId: string; tool: string }
  | { phase: "verifying"; runId: string; callId: string }
  | { phase: "ended"; runId: string; outcome: RunOutcome; reason?: string };

/** 主会话的 pending 审批（属于哪一次 run）。runId 对不上 → 状态机当它不存在（§6 R4）。 */
export interface RunPendingAsk {
  askId: string;
  runId: string;
  callId?: string;
  tool?: string;
}

export interface RunPending {
  ask?: RunPendingAsk | null;
}

/** 开轮判据（与 eventsForCurrentRun 同一边界）：主会话 user_message，且不是 steering、
 *  不是 paused bot_dispatch。两处必须共用这一支，不许各写一份。 */
function isRunStartMessage(event: AgentEvent): boolean {
  if (event.type !== "user_message") return false;
  if (isWorkerSubflowEvent(event)) return false;
  if (event.origin?.kind === "steering") return false;
  if (event.origin?.kind === "bot_dispatch" && event.origin.paused === true) return false;
  return true;
}

/** 当前 run 的起点下标（0-based）。没有开轮 user_message → -1（= 还没有 run，idle）。 */
export function currentRunStartIndex(events: readonly AgentEvent[]): number {
  for (let i = events.length - 1; i >= 0; i--) {
    if (isRunStartMessage(events[i]!)) return i;
  }
  return -1;
}

/** runId 是推导值：本会话第 n 个开轮 user_message 的序数（1-based）。不落字段、不用随机 id。
 *  不用事件下标（= JSONL 行号）：renderer 的事件数组会少几行只落盘不推送的事件
 *  （revertTurn 的 file_restored 等），下标会漂、AskPayload.runId 就对不上。 */
export function runIdOf(events: readonly AgentEvent[], startIndex: number): string {
  let n = 0;
  for (let i = 0; i <= startIndex && i < events.length; i++) if (isRunStartMessage(events[i]!)) n += 1;
  return "run:" + String(n);
}

/** 下一个 run 的 id（主进程在开轮前用 preRunEvents 计算，与 runStateOf 的 runIdOf 同源）。 */
export function nextRunId(events: readonly AgentEvent[]): string {
  let n = 0;
  for (const e of events) if (isRunStartMessage(e)) n += 1;
  return "run:" + String(n + 1);
}

/** 主会话终态记录：无 agent_id 的 agent_status，status ∈ done|failed|cancelled。
 *  与 renderer 的 isMainSessionTerminalEvent（derived/session.ts）同一判据。 */
function isMainSessionTerminalRecord(
  event: AgentEvent,
): event is Extract<AgentEvent, { type: "agent_status" }> & { status: "done" | "failed" | "cancelled" } {
  if (event.type !== "agent_status") return false;
  if (isWorkerSubflowEvent(event)) return false;
  return event.status === "done" || event.status === "failed" || event.status === "cancelled";
}

function outcomeOfStatus(status: "done" | "failed" | "cancelled"): RunOutcome {
  return status === "done" ? "success" : status;
}

/** 最后一个 clarify_requested，且其后无同 callId 的 tool_result（澄清门的答复按原工具 id 挂回）。
 *  只看最后一个请求：其后已收口 ⇒ null（更早的未决请求不追溯，与门的串行语义一致）。 */
export function pendingClarifyOf(events: readonly AgentEvent[]): { callId: string; questions: ClarifyQuestion[] } | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (isWorkerSubflowEvent(e) || e.type !== "clarify_requested") continue;
    const closed = events.slice(i + 1).some((r) => r.type === "tool_result" && r.callId === e.callId);
    return closed ? null : { callId: e.callId, questions: e.questions };
  }
  return null;
}

/** 最后一个 plan_proposed，且其后无同 callId 的 plan_approved（批准与拒绝都算决议收口）。 */
export function pendingPlanOf(events: readonly AgentEvent[]): { callId: string; plan: PlanProposal } | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (isWorkerSubflowEvent(e) || e.type !== "plan_proposed") continue;
    const closed = events.slice(i + 1).some((r) => r.type === "plan_approved" && r.callId === e.callId);
    return closed ? null : { callId: e.callId, plan: e.plan };
  }
  return null;
}

/** UI 判「在跑」的唯一布尔：phase 不是 idle / ended。 */
export function isRunActive(state: RunState): boolean {
  return state.phase !== "idle" && state.phase !== "ended";
}

/**
 * 一次 run 的唯一状态推导（§4 的优先级，先中先赢）。
 *
 * @param events 与 UI 同一份有效视图（effectiveEvents 之后）；函数自己筛 worker 子流。
 * @param pending 主会话 pending 审批（内存态，不进日志）。runId 不在本 run 的 → 忽略。
 * @param live 这一场此刻是否真有一个 run 在跑（主进程 runControllers / openSession.running 的同一事实）。
 *             无终态记录且 !live ⇒ ended(unknown)：旧日志或崩溃残留，不转圈。
 */
export function runStateOf(
  events: readonly AgentEvent[],
  pending: RunPending = {},
  live = true,
): RunState {
  const start = currentRunStartIndex(events);
  if (start < 0) return { phase: "idle", runId: null };
  const runId = runIdOf(events, start);
  const runEvents = events.slice(start);

  // 1. 终态记录一锤定音（第一条即定；其后的尾工/迟到事件全不看 = 吸收态）。
  for (let i = start; i < events.length; i++) {
    const e = events[i]!;
    if (isMainSessionTerminalRecord(e)) {
      return {
        phase: "ended",
        runId,
        outcome: outcomeOfStatus(e.status),
        ...(e.reason !== undefined ? { reason: e.reason } : {}),
      };
    }
  }

  // 2. 无终态记录且不 live：旧日志 / 崩溃残留 ⇒ 不转圈。
  if (!live) return { phase: "ended", runId, outcome: "unknown" };

  // 3. 该 run 的 pending 审批（runId 不匹配 = 旧卡/别人的卡，忽略）。
  const ask = pending.ask ?? null;
  if (ask !== null && ask.runId === runId) {
    return {
      phase: "waiting_approval",
      runId,
      askId: ask.askId,
      ...(ask.callId !== undefined ? { callId: ask.callId } : {}),
      ...(ask.tool !== undefined ? { tool: ask.tool } : {}),
    };
  }

  // 4. clarify / plan 等待（只看本 run 起点之后：上一 run 未收口的请求不污染新 run）。
  const clarify = pendingClarifyOf(runEvents);
  if (clarify !== null) return { phase: "waiting_input", runId, callId: clarify.callId, kind: "clarify" };
  const plan = pendingPlanOf(runEvents);
  if (plan !== null) return { phase: "waiting_input", runId, callId: plan.callId, kind: "plan" };

  // 5. 尾扫：未回执的 tool_call（verify 单列）；否则 generating。
  const seenResults = new Set<string>();
  for (let i = events.length - 1; i >= start; i--) {
    const e = events[i]!;
    if (isWorkerSubflowEvent(e)) continue;
    if (e.type === "tool_result" || e.type === "verify_result") { seenResults.add(e.callId); continue; }
    if (e.type === "tool_call" && !seenResults.has(e.id)) {
      if (e.name === "verify") return { phase: "verifying", runId, callId: e.id };
      return { phase: "executing", runId, callId: e.id, tool: e.name };
    }
    if (e.type === "assistant_delta" && seenResults.size === 0) break;
  }
  return { phase: "generating", runId };
}
