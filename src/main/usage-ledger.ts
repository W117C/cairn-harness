// 用量账本的**纯投影**（2026-10-21 批 131）：
// 面板（当前会话）与主进程跨会话汇总必须用**同一套**口径，否则两个数字会慢慢分叉。
// 这里只做事件折叠，不碰文件与 Electron——渲染层可直接 import（纯函数，无 Node 依赖）。
import type { AgentEvent } from "../events";
import { isWorkerSubflowEvent } from "../agent/subflow";

/** 六个维度 = 面板展示的六行；token 缺字段当 0（旧日志防御），缓存「没量到」不冒充 0。 */
export interface UsageTotals {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  usageCount: number;
  toolSteps: number;
  rounds: number;
}

export function emptyUsageTotals(): UsageTotals {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, usageCount: 0, toolSteps: 0, rounds: 0 };
}

/** 损坏/旧日志里的无效值不冒充负消耗，也不把 NaN 传播到整份账本。 */
export function isMeasuredTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** A prediction is logged before adoption (which has no usage). Worker compactions
 * are mirrors: only their separate usage event owns the spend. Never expand a fork. */
export function recordedUsage(e: AgentEvent) {
  if (e.type === "usage") return e;
  if (e.type !== "compaction" || isWorkerSubflowEvent(e) || !e.usage
    || typeof e.usage !== "object" || Array.isArray(e.usage)) return undefined;
  return e.usage;
}

/** 把一条事件折进累加器。口径逐条写死，别处不要再算第二遍：
 *  · 用量：主/子 usage 与普通主摘要；缺报不累加，覆盖数在 analytics 中。
 *  · 工具步数：只数主会话 tool_call（worker 的步数在各自子流里，不算进这条对话）。
 *  · 对话轮数：只数主会话 user_message（worker 的任务描述不是用户对这条对话说的话）。 */
export function foldUsageEvent(acc: UsageTotals, e: AgentEvent): void {
  const usage = recordedUsage(e);
  if (usage) {
    acc.usageCount += 1;
    if (!usage.inputMissing && isMeasuredTokenCount(usage.inputTokens)) acc.inputTokens += usage.inputTokens;
    if (!usage.outputMissing && isMeasuredTokenCount(usage.outputTokens)) acc.outputTokens += usage.outputTokens;
    if (isMeasuredTokenCount(usage.cacheReadInputTokens)) acc.cacheReadTokens += usage.cacheReadInputTokens;
    return;
  }
  if (isWorkerSubflowEvent(e)) return;
  if (e.type === "tool_call") acc.toolSteps += 1;
  else if (e.type === "user_message") acc.rounds += 1;
}

export function usageTotals(events: readonly AgentEvent[]): UsageTotals {
  const acc = emptyUsageTotals();
  for (const e of events) foldUsageEvent(acc, e);
  return acc;
}

export function addUsageTotals(target: UsageTotals, delta: UsageTotals): UsageTotals {
  target.inputTokens += delta.inputTokens;
  target.outputTokens += delta.outputTokens;
  target.cacheReadTokens += delta.cacheReadTokens;
  target.usageCount += delta.usageCount;
  target.toolSteps += delta.toolSteps;
  target.rounds += delta.rounds;
  return target;
}
