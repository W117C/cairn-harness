/** 阶段 2 固定任务对照：只记账 token 与耗时，不把某一次读数写成质量结论。 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import type { AgentEvent } from "../events";
import { PROVIDER_ENV_KEYS } from "../providers/env-keys";

export const PRODUCT_QUALITY_TASKS = [
  { id: "intro-page", prompt: "做一页介绍自己的网页" },
  { id: "recolor-title", prompt: "把标题改成蓝色，其他不要动" },
] as const;

export type ProductQualityTask = (typeof PRODUCT_QUALITY_TASKS)[number];

export interface ProductQualityRecord {
  taskId: string;
  prompt: string;
  skipped: boolean;
  reason: string | null;
  elapsedMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  ok: boolean | null;
}

/** 只回答「有没有可用钥匙」，不返回钥匙本身。 */
export function usableProviderKeyPresent(env: NodeJS.ProcessEnv = process.env): boolean {
  return Object.values(PROVIDER_ENV_KEYS).some((name) => {
    const value = env[name];
    return typeof value === "string" && value.trim() !== "";
  });
}

export function skippedQualityRecord(task: ProductQualityTask, reason: string): ProductQualityRecord {
  return {
    taskId: task.id,
    prompt: task.prompt,
    skipped: true,
    reason,
    elapsedMs: null,
    inputTokens: null,
    outputTokens: null,
    ok: null,
  };
}

export function recordQualityFromEvents(
  task: ProductQualityTask,
  events: readonly AgentEvent[],
  elapsedMs: number,
  ok: boolean,
): ProductQualityRecord {
  let inputTokens = 0;
  let outputTokens = 0;
  let sawUsage = false;
  for (const e of events) {
    if (e.type !== "usage") continue;
    sawUsage = true;
    inputTokens += e.inputTokens;
    outputTokens += e.outputTokens;
  }
  return {
    taskId: task.id,
    prompt: task.prompt,
    skipped: false,
    reason: null,
    elapsedMs,
    inputTokens: sawUsage ? inputTokens : 0,
    outputTokens: sawUsage ? outputTokens : 0,
    ok,
  };
}

export async function writeQualityReport(path: string, records: readonly ProductQualityRecord[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ recordedAt: new Date().toISOString(), records }, null, 2) + "\n", "utf8");
}
