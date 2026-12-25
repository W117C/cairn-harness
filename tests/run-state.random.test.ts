// Run 状态机 §9 的随机事件序列验收：AC-25..AC-27。
// 不新增依赖：带种子 LCG 在测试里自带；固定 seed 可复现。
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import { isRunActive, runStateOf } from "../src/agent/run-state";

/** 32-bit LCG（Numerical Recipes 常数）。返回 [0,1)。 */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const pick = <T,>(rand: () => number, xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;

function randomEvent(rand: () => number): AgentEvent {
  const k = Math.floor(rand() * 16);
  switch (k) {
    case 0: return { type: "user_message", content: "u" } as AgentEvent;
    case 1: return { type: "user_message", content: "s", origin: { kind: "steering", step: 0 } } as unknown as AgentEvent;
    case 2: return { type: "assistant_delta", callId: "c0", text: "x" } as AgentEvent;
    case 3: return { type: "assistant_message", content: "done" } as AgentEvent;
    case 4: return { type: "tool_call", id: pick(rand, ["c1", "c2", "v1"]), name: "read_file", args: {} } as unknown as AgentEvent;
    case 5: return { type: "tool_call", id: "v1", name: "verify", args: {} } as unknown as AgentEvent;
    case 6: return { type: "tool_result", callId: pick(rand, ["c1", "c2", "v1"]), ok: true, output: "" } as unknown as AgentEvent;
    case 7: return { type: "verify_result", callId: "v1", ok: rand() > 0.4, attempt: 1, maxAttempts: 3, results: [] } as unknown as AgentEvent;
    case 8: return { type: "clarify_requested", callId: "q1", questions: [] } as unknown as AgentEvent;
    case 9: return { type: "plan_proposed", callId: "p1", plan: { files: [], steps: [] } } as unknown as AgentEvent;
    case 10: return { type: "plan_approved", callId: "p1", approved: true } as unknown as AgentEvent;
    case 11: return { type: "agent_status", status: pick(rand, ["done", "failed", "cancelled", "running"] as const), ts: 1 } as unknown as AgentEvent;
    case 12: return { type: "usage", inputTokens: 1, outputTokens: 1 } as unknown as AgentEvent;
    case 13: return { type: "compaction", trigger: "auto", reason: "threshold", summary: "", tokens_before: 1, tokens_after: 1 } as unknown as AgentEvent;
    case 14: return { type: "tool_call", id: "w1", name: "read_file", args: {}, agent_id: "w1" } as unknown as AgentEvent;
    default: return { type: "agent_status", status: "done", agent_id: "w1", ts: 1 } as unknown as AgentEvent;
  }
}

/** 不开新轮的事件池（后缀用）：剔除 user_message 的开轮变体。 */
function randomSuffixEvent(rand: () => number): AgentEvent {
  for (;;) {
    const e = randomEvent(rand);
    if (e.type === "user_message") {
      const origin = (e as { origin?: { kind?: string } }).origin;
      if (origin?.kind === "steering") return e;
      continue;
    }
    return e;
  }
}

describe("AC-25 随机事件序列：全函数、吸收态、pending 不匹配即忽略、纯", () => {
  it("1000 条（seed 0xC41A，长度 0..80）每次都返回合法 phase，不抛", () => {
    const rand = lcg(0xC41A);
    const phases = new Set(["idle", "generating", "waiting_approval", "waiting_input", "executing", "verifying", "ended"]);
    for (let n = 0; n < 1000; n++) {
      const len = Math.floor(rand() * 81);
      const seq: AgentEvent[] = [];
      for (let i = 0; i < len; i++) seq.push(randomEvent(rand));
      const st = runStateOf(seq);
      expect(phases.has(st.phase)).toBe(true);
      expect(typeof isRunActive(st)).toBe("boolean");
      expect(runStateOf(seq)).toEqual(st); // 纯 / 确定
    }
  });

  it("终态记录出现后，任意非开轮后缀保持 ended 与同一 outcome（吸收态）", () => {
    const rand = lcg(0xC41A);
    let checked = 0;
    for (let n = 0; n < 1000; n++) {
      const len = Math.floor(rand() * 40);
      const seq: AgentEvent[] = [];
      for (let i = 0; i < len; i++) seq.push(randomEvent(rand));
      const st = runStateOf(seq);
      if (st.phase !== "ended" || st.outcome === "unknown") continue;
      checked += 1;
      const suffix: AgentEvent[] = [];
      const slen = Math.floor(rand() * 10);
      for (let i = 0; i < slen; i++) suffix.push(randomSuffixEvent(rand));
      const after = runStateOf([...seq, ...suffix]);
      expect(after).toMatchObject({ phase: "ended", outcome: st.outcome });
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("pending.ask.runId 对不上 → 结果与不传 pending 完全相同", () => {
    const rand = lcg(0xC41A);
    for (let n = 0; n < 500; n++) {
      const len = Math.floor(rand() * 40);
      const seq: AgentEvent[] = [];
      for (let i = 0; i < len; i++) seq.push(randomEvent(rand));
      const st = runStateOf(seq);
      const stale = { ask: { askId: "a", runId: "run:999999", callId: "c1", tool: "x" } };
      expect(runStateOf(seq, stale)).toEqual(st);
    }
  });

  it("不修改输入（无隐藏状态）：调用前后序列逐字相同，copy 上重算结果相等", () => {
    const rand = lcg(7);
    for (let n = 0; n < 100; n++) {
      const len = Math.floor(rand() * 30);
      const seq: AgentEvent[] = [];
      for (let i = 0; i < len; i++) seq.push(randomEvent(rand));
      const before = JSON.stringify(seq);
      const a = runStateOf(seq);
      expect(JSON.stringify(seq)).toBe(before);
      expect(runStateOf(seq.slice())).toEqual(a);
    }
  });

  it("isActive 为 false 当且仅当 idle 或 ended", () => {
    const rand = lcg(0xC41A);
    for (let n = 0; n < 200; n++) {
      const len = Math.floor(rand() * 30);
      const seq: AgentEvent[] = [];
      for (let i = 0; i < len; i++) seq.push(randomEvent(rand));
      const st = runStateOf(seq);
      expect(isRunActive(st)).toBe(st.phase !== "idle" && st.phase !== "ended");
    }
  });
});
