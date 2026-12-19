// CQ-1 锚点估算尺的两条确定性闸：
// ① 校准：B12 长会话上「最近主会话 usage.inputTokens + 其上一次边界之后追加事件的 estimateTextTokens」
//    预测下一次 provider 实报 inputTokens，中位偏差 ∈ [0.95,1.05]，每个比值 max(r,1/r) ≤ 1.25；
// ② 作废：锚点后压缩 / 回退 / prune 换了 / 无 usage / 零值 usage / 首条 usage 前无边界 一律回落
//    全量投影文本尺（返回 null）。
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import type { ContextMessage } from "../src/agent/context";
import { anchoredContextTokens, estimateContextTextTokens } from "../src/agent/compaction";
import { estimateTextTokens } from "../src/agent/text-budget";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const loadJsonl = (rel: string): AgentEvent[] =>
  readFileSync(resolve(ROOT, rel), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as AgentEvent);

const user = (content: string): AgentEvent => ({ type: "user_message", content });
const say = (content: string): AgentEvent => ({ type: "assistant_message", content });
const usage = (inputTokens: number, extra: Record<string, unknown> = {}): AgentEvent =>
  ({ type: "usage", inputTokens, outputTokens: 1, ...extra }) as AgentEvent;
const toks = (e: AgentEvent): number => estimateTextTokens(JSON.stringify(e));

describe("anchoredContextTokens：B12 长会话校准", () => {
  it("相邻主会话 usage 对：锚点预测 / 实报 中位 ∈ [0.95,1.05]，单个比值偏差 ≤ 25%", () => {
    const events = loadJsonl("fixtures/goal-drift/real-long-run-B12.events.jsonl");
    const usageIdx: number[] = [];
    events.forEach((e, i) => {
      if (e.type === "usage" && e.agent_id === undefined &&
        (e.source === undefined || e.source === "main") && e.inputTokens > 0) usageIdx.push(i);
    });
    const ratios: number[] = [];
    // 实盘顺序：tool_call → tool_result → usage（usage 是一步最后一条，值是这一步**请求时**的输入）。
    // 请求 k+1 的 prompt = usage_k.inputTokens + 第 k 步响应/回执 ⇒ 在 usage_k 刚落盘那一刻估算。
    for (let k = 1; k + 1 < usageIdx.length; k++) {
      const predicted = anchoredContextTokens(events.slice(0, usageIdx[k]! + 1));
      const real = (events[usageIdx[k + 1]!] as Extract<AgentEvent, { type: "usage" }>).inputTokens;
      expect(predicted, `第 ${String(k)} 对必有锚点`).not.toBeNull();
      ratios.push(predicted! / real);
    }
    ratios.sort((a, b) => a - b);
    expect(ratios.length).toBeGreaterThanOrEqual(20);
    // 实测 n=25：min 0.992，median 1.000，max 1.062（前 6 对受 provider 早期计数噪声影响）。
    // 「只累锚点之后」的错位窗口在这份规整夹具上靠相邻步长相近也能碰巧中位 1.000，极值却摊到
    // [0.81,1.19]；窗口按实盘顺序对齐后尾部收进 6%。
    const median = ratios[ratios.length >> 1]!;
    expect(median).toBeGreaterThanOrEqual(0.95);
    expect(median).toBeLessThanOrEqual(1.05);
    for (const r of ratios) expect(Math.max(r, 1 / r), `ratio ${r.toFixed(3)}`).toBeLessThanOrEqual(1.25);
  });
});

describe("anchoredContextTokens：增量与作废", () => {
  it("锚点 = 最近主会话 usage.inputTokens + 上一主 usage 之后事件的 estimateTextTokens（跳过 usage 与 worker 子流）", () => {
    const step1 = say("第一步");
    const step2 = say("第二步中文");
    const worker = { type: "assistant_message", content: "子流正文", agent_id: "w1" } as AgentEvent;
    // 实盘顺序：step1 → usage(1000) → step2 → usage(2000)
    expect(anchoredContextTokens([user("任务"), step1, usage(1000), step2, usage(2000)]))
      .toBe(2000 + toks(step2));
    // worker 子流事件不入窗口；worker usage 既不是锚点也不当边界
    expect(anchoredContextTokens([user("任务"), step1, usage(1000), step2, worker, usage(2000)]))
      .toBe(2000 + toks(step2));
    expect(anchoredContextTokens([user("任务"), step1, usage(1000), usage(9000, { agent_id: "w1" }), step2, usage(2000)]))
      .toBe(2000 + toks(step2));
    expect(anchoredContextTokens([user("任务"), step1, usage(1000), step2, usage(2000), usage(9000, { agent_id: "w1" })]))
      .toBe(2000 + toks(step2));
    // 摘要 / 预测 usage 既不是锚点也不作废，且不入窗口
    expect(anchoredContextTokens([user("任务"), step1, usage(1000), usage(5, { source: "summary" }), step2, usage(2000)]))
      .toBe(2000 + toks(step2));
    expect(anchoredContextTokens([user("任务"), step1, usage(1000), step2, usage(2000), usage(5, { source: "compaction_prediction" })]))
      .toBe(2000 + toks(step2));
    // 锚点之后的事件（如新 user_message）也计入增量
    expect(anchoredContextTokens([user("任务"), step1, usage(1000), step2, usage(2000), user("又问")]))
      .toBe(2000 + toks(step2) + toks(user("又问")));
    // 首条主 usage 之前找不到边界 ⇒ 无法切分开场事件与首步输出，返回 null 让调用方回落全量投影
    expect(anchoredContextTokens([user("任务"), step1, usage(1000)])).toBeNull();
    expect(anchoredContextTokens([user("任务"), usage(1000, { agent_id: "w1" })])).toBeNull();
  });

  it("作废条件一律返回 null（调用方回落全量投影尺）", () => {
    const base: AgentEvent[] = [user("任务"), say("一"), usage(1000), say("二"), usage(2000)];
    expect(anchoredContextTokens(base)).toBe(2000 + toks(say("二")));
    expect(anchoredContextTokens(base, { pruneChanged: true })).toBeNull();
    const compaction = {
      type: "compaction", trigger: "auto", reason: "threshold", compressed_event_ids: [2],
      summary: "s", summary_offset: 3, tokens_before: 10, tokens_after: 1,
    } as AgentEvent;
    expect(anchoredContextTokens([...base, compaction])).toBeNull(); // 锚点后主会话压缩
    expect(anchoredContextTokens([...base, { type: "session_rewind" } as unknown as AgentEvent])).toBeNull();
    // worker 子流的压缩事件不改主投影 ⇒ 不作废主锚点
    expect(anchoredContextTokens([...base, { ...(compaction as object), agent_id: "w1" } as AgentEvent]))
      .toBe(2000 + toks(say("二")));
    // 零值 usage 作废，代不了早先的锚点（不许退回到更旧的 usage 上猜）
    expect(anchoredContextTokens([...base, usage(0)])).toBeNull();
    // 主会话 compaction / session_rewind 也能当窗口前界：其后的 usage 是新前缀的实报
    expect(anchoredContextTokens([user("任务"), say("一"), usage(1000), compaction, say("二"), usage(2000)]))
      .toBe(2000 + toks(say("二")));
    expect(anchoredContextTokens([user("任务"), say("一"), usage(1000),
      { type: "session_rewind" } as unknown as AgentEvent, say("二"), usage(2000)]))
      .toBe(2000 + toks(say("二")));
    // 换模型不作废：锚点只认 inputTokens，不看 model
    expect(anchoredContextTokens([user("任务"), say("一"), usage(1000, { model: "m-a" }), say("二"), usage(2000, { model: "m-b" })]))
      .toBe(2000 + toks(say("二")));
    // 摘要 usage 不是锚点；无 usage 也回落
    expect(anchoredContextTokens([user("任务"), usage(5, { source: "summary" })])).toBeNull();
    expect(anchoredContextTokens([user("任务")])).toBeNull();
  });

  it("回落尺与最终硬闸同尺（estimateTextTokens；开销字符仍按 4 字/token）", () => {
    const msgs: ContextMessage[] = [{ role: "user", content: "中文消息" }];
    expect(estimateContextTextTokens(msgs)).toBe(estimateTextTokens(JSON.stringify(msgs)));
    expect(estimateContextTextTokens(msgs, { systemChars: 400, memoryChars: 40 }))
      .toBe(estimateTextTokens(JSON.stringify(msgs)) + 110);
  });
});
