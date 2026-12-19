// CQ-3 留存尺：一次真实的阈值压缩之后，下一轮模型看得见的东西里必须还有
// ①验收声明（Task Acceptance Contract 信封）②方案（plan_proposed/plan_approved 事件受护）
// ③待办（todo_updated 受护）④改过的文件（## Relevant Files 兜底）⑤走过的死路（## Tried & Rejected 兜底）。
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import { findEffectiveVerifyDeclaration } from "../src/events/verify-declaration";
import { projectContext } from "../src/agent/context";
import {
  DEFAULT_COMPACTION_CONFIG,
  createMockSummarizer,
  keepFirstSet,
  runCompaction,
} from "../src/agent/compaction";

const GOAL = "修复 src/fixed.ts 的排序 bug，让 pnpm test 全绿";
const CONFIG = {
  ...DEFAULT_COMPACTION_CONFIG,
  inputLimit: 2_000,
  maxOutputReserve: 100,
  tailMinTokens: 5,
  tailMaxTokens: 10,
  summaryCapTokens: 2_000,
  retryBackoffMs: 1,
};

const user = (content: string): AgentEvent => ({ type: "user_message", content });
const say = (content: string): AgentEvent => ({ type: "assistant_message", content });
const call = (id: string, name: string, args: Record<string, unknown>): AgentEvent => ({ type: "tool_call", id, name, args });
const ok = (callId: string, output: string): AgentEvent => ({ type: "tool_result", callId, ok: true, output });
const fail = (callId: string, output: string, meta: Record<string, unknown> = {}): AgentEvent =>
  ({ type: "tool_result", callId, ok: false, output, ...meta }) as AgentEvent;

const EVENTS: AgentEvent[] = [
  { type: "session_meta", verify: { commands: ["pnpm test"] } } as AgentEvent, // 1 验收声明
  user(GOAL), // 2
  {
    type: "plan_proposed",
    callId: "p1",
    plan: {
      goal: GOAL,
      files: [{ path: "src/fixed.ts", action: "edit", summary: "改比较器" }],
      approach: "先写回归测试再改比较器",
    },
  } as AgentEvent, // 3
  { type: "plan_approved", callId: "p1", approved: true } as AgentEvent, // 4
  {
    type: "todo_updated",
    callId: "td1",
    items: [{ text: "补回归测试", state: "done" }, { text: "改比较器", state: "pending" }],
  } as AgentEvent, // 5
  call("r1", "read_file", { path: "src/fixed.ts" }), // 6
  ok("r1", "x".repeat(4_000)), // 7
  call("sh1", "run_shell", { command: "pnpm vitest run tests/sort.test.ts" }), // 8
  fail("sh1", "FAIL tests/sort.test.ts\nAssertionError: expected [1,2] to equal [2,1]", { exitCode: 1 }), // 9
  call("e1", "edit_file", { path: "src/fixed.ts", content: "y".repeat(3_000) }), // 10
  ok("e1", "已改 src/fixed.ts"), // 11
  say("修完，等验证"), // 12
];

describe("CQ-3 压缩留存尺", () => {
  it("一次强制阈值压缩后：验收契约仍在投影里，方案 / 待办 / 改过的文件 / 失败尝试都在", async () => {
    const outcome = await runCompaction({
      events: EVENTS,
      trigger: "auto",
      reason: "threshold",
      config: CONFIG,
      summarizer: createMockSummarizer("## Objective\n- " + GOAL + "\n## Work State\n### Active\n- 等验证"),
    });
    if (!outcome.ok) throw new Error("应压缩成功: " + outcome.why);

    const compressed = new Set(outcome.event.compressed_event_ids);
    // 固定回注名单：验收声明(1)、用户消息(2)、方案(3,4)、待办(5) 一个都不许进压缩集
    for (const id of [1, 2, 3, 4, 5]) expect(compressed.has(id), `事件 ${id} 受护`).toBe(false);
    // 反证：大块工具对确实被压了，否则上面的「没被压」是空断言。两边都得进压缩集：
    // tool_call/tool_result 是原子单元，对半拆会留下悬空调用。
    for (const id of [6, 7, 8, 9, 10, 11]) expect(compressed.has(id), `工具对事件 ${id} 应被压缩`).toBe(true);

    const after = [...EVENTS, outcome.event];
    // ① 验收声明：压缩后声明仍能读回，Task Acceptance Contract 信封回到投影
    expect(findEffectiveVerifyDeclaration(after)?.declaration.commands).toEqual(["pnpm test"]);
    const projected = projectContext(after).map((m) => String(m.content ?? "")).join("\n");
    expect(projected).toContain("Task Acceptance Contract");
    expect(projected).toContain("pnpm test");
    // ② 方案 / ③ 待办：事件仍在流里（压缩不删事件）且不在摘除集
    expect(after.some((e) => e.type === "plan_proposed")).toBe(true);
    expect(after.some((e) => e.type === "todo_updated")).toBe(true);
    // ④ 改过的文件 / ⑤ 失败尝试：摘要确定性兜底段必须出现
    expect(outcome.event.summary).toContain("## Relevant Files");
    expect(outcome.event.summary).toContain("src/fixed.ts");
    expect(outcome.event.summary).toContain("## Tried & Rejected");
    expect(outcome.event.summary).toContain("pnpm vitest run tests/sort.test.ts");
    expect(outcome.event.summary).toContain("FAIL tests/sort.test.ts");
  });

  it("keepFirstSet 只种子化有效声明；session_meta_update 有效声明同样受护，坏声明与 worker 伪造不种子化", () => {
    const keep = keepFirstSet(EVENTS);
    for (const id of [1, 2, 3, 4, 5]) expect(keep.has(id), `事件 ${id} 受护`).toBe(true);
    const bad = keepFirstSet([{ type: "session_meta", verify: { commands: [] } } as AgentEvent, user("任务")]);
    expect(bad.has(1)).toBe(false);
    const updated = keepFirstSet([
      { type: "session_meta_update", patch: {}, verify: { commands: ["pnpm test"] } } as AgentEvent,
      user("任务"),
    ]);
    expect(updated.has(1)).toBe(true);
    const forged = keepFirstSet([
      { type: "session_meta_update", patch: {}, verify: { commands: ["pnpm test"] }, agent_id: "w1" } as AgentEvent,
      user("任务"),
    ]);
    expect(forged.has(1)).toBe(false);
  });
});
