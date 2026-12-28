// 原始日志的只读分桶。没有 session replay / parent 指针展开，没有价格猜测。
import type { AgentEvent } from "../events";
import { deepSeekBuckets, deepSeekCost, deepSeekPrices } from "../agent/metering";
import { isWorkerSubflowEvent } from "../agent/subflow";
import type { UsageLedgerActivityPayload, UsageLedgerBucketPayload, UsageLedgerSourcePayload } from "./ipc-protocol";
import { isMeasuredTokenCount, recordedUsage } from "./usage-ledger";

export interface UsageFileAnalytics {
  buckets: UsageLedgerBucketPayload[];
  bySource: UsageLedgerSourcePayload[];
  activity: UsageLedgerActivityPayload[];
}

export interface UsageAnalyticsAccumulator {
  buckets: Map<string, UsageLedgerBucketPayload>;
  bySource: Map<string, UsageLedgerSourcePayload>;
  activity: Map<string | null, UsageLedgerActivityPayload>;
}

export function emptyUsageAnalytics(): UsageAnalyticsAccumulator {
  return { buckets: new Map(), bySource: new Map(), activity: new Map() };
}

export function usageDayKey(timestamp: unknown): string | null {
  if (typeof timestamp !== "number" || !Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function addBucket(previous: UsageLedgerBucketPayload, row: UsageLedgerBucketPayload): void {
  previous.inputTokens += row.inputTokens;
  previous.outputTokens += row.outputTokens;
  previous.cacheReadTokens += row.cacheReadTokens;
  previous.usageCount += row.usageCount;
  previous.workerUsageCount += row.workerUsageCount;
  previous.inputMeasured += row.inputMeasured;
  previous.outputMeasured += row.outputMeasured;
  previous.cacheReadMeasured += row.cacheReadMeasured;
}

function mergeBucket(acc: UsageAnalyticsAccumulator, row: UsageLedgerBucketPayload): void {
  const key = JSON.stringify([row.day, row.model]);
  const previous = acc.buckets.get(key);
  if (previous) addBucket(previous, row);
  else acc.buckets.set(key, { ...row });
}

function mergeSource(acc: UsageAnalyticsAccumulator, row: UsageLedgerSourcePayload): void {
  const key = JSON.stringify([row.day, row.model, row.source]);
  const previous = acc.bySource.get(key);
  if (!previous) { acc.bySource.set(key, { ...row }); return; }
  addBucket(previous, row);
  previous.cacheWriteTokens += row.cacheWriteTokens;
  previous.cacheWriteMeasured += row.cacheWriteMeasured;
  previous.reasoningTokens += row.reasoningTokens;
  previous.reasoningMeasured += row.reasoningMeasured;
  previous.estimatedCount += row.estimatedCount;
  previous.estimatedUsd = previous.estimatedUsd === null || row.estimatedUsd === null
    ? null : previous.estimatedUsd + row.estimatedUsd;
}

/** 一文件一天只计一个活跃会话；worker token 计入，worker 对话/工具不冒充用户轮次。 */
export function foldUsageAnalytics(acc: UsageAnalyticsAccumulator, event: AgentEvent): void {
  const worker = isWorkerSubflowEvent(event);
  const usage = recordedUsage(event);
  const isRound = event.type === "user_message" && !worker;
  const isTool = event.type === "tool_call" && !worker;
  if (!usage && !isRound && !isTool) return;
  const day = usageDayKey(event.ts);
  let activity = acc.activity.get(day);
  if (!activity) {
    activity = { day, sessions: 1, rounds: 0, toolSteps: 0 };
    acc.activity.set(day, activity);
  }
  if (isRound) activity.rounds += 1;
  if (isTool) activity.toolSteps += 1;
  if (!usage || (event.type !== "usage" && event.type !== "compaction")) return;

  const workerSummary = event.type === "usage" && worker && event.workerSummaryModel !== undefined;
  const name = workerSummary ? event.workerSummaryModel : event.model;
  const model = typeof name === "string" && name.trim() !== "" ? name.trim() : null;
  const source = event.type === "compaction" ? "summary"
    : workerSummary ? "worker_summary"
    : event.source ?? (worker ? "worker" : "main");
  const input = !usage.inputMissing && isMeasuredTokenCount(usage.inputTokens);
  const output = !usage.outputMissing && isMeasuredTokenCount(usage.outputTokens);
  const read = usage.cacheReadInputTokens, write = usage.cacheWriteInputTokens, reasoning = usage.reasoningOutputTokens;
  const row = {
    day, model, inputTokens: input ? usage.inputTokens : 0, outputTokens: output ? usage.outputTokens : 0,
    cacheReadTokens: isMeasuredTokenCount(read) ? read : 0, usageCount: 1, workerUsageCount: Number(worker),
    inputMeasured: Number(input), outputMeasured: Number(output), cacheReadMeasured: Number(isMeasuredTokenCount(read)),
  };
  mergeBucket(acc, row);
  // Price each observation before aggregation: another turn's cache hit cannot fill a gap.
  const prices = usage.billingProvider === "deepseek" ? deepSeekPrices(model ?? undefined) : undefined;
  const estimatedUsd = prices ? deepSeekCost(deepSeekBuckets(usage), prices) : null;
  mergeSource(acc, {
    ...row, source, cacheWriteTokens: isMeasuredTokenCount(write) ? write : 0,
    cacheWriteMeasured: Number(isMeasuredTokenCount(write)), reasoningTokens: isMeasuredTokenCount(reasoning) ? reasoning : 0,
    reasoningMeasured: Number(isMeasuredTokenCount(reasoning)), estimatedUsd, estimatedCount: Number(estimatedUsd !== null),
  });
}

export function usageAnalyticsSnapshot(acc: UsageAnalyticsAccumulator): UsageFileAnalytics {
  return cloneUsageAnalytics({ buckets: [...acc.buckets.values()], bySource: [...acc.bySource.values()], activity: [...acc.activity.values()] });
}

export function cloneUsageAnalytics(value: UsageFileAnalytics): UsageFileAnalytics {
  return {
    buckets: value.buckets.map(row => ({ ...row })), bySource: value.bySource.map(row => ({ ...row })),
    activity: value.activity.map(row => ({ ...row })),
  };
}

/** 跨文件归并：只有日志自己的桶入账，不去展开 session_meta 的 parent。 */
export function mergeUsageAnalytics(acc: UsageAnalyticsAccumulator, value: UsageFileAnalytics): void {
  for (const row of value.buckets) mergeBucket(acc, row);
  for (const row of value.bySource) mergeSource(acc, row);
  for (const row of value.activity) {
    const previous = acc.activity.get(row.day);
    if (!previous) { acc.activity.set(row.day, { ...row }); continue; }
    previous.sessions += row.sessions;
    previous.rounds += row.rounds;
    previous.toolSteps += row.toolSteps;
  }
}
