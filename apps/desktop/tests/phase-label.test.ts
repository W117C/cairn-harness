// 状态条文案（runStateLabel）：只认 RunState（docs/run-state-machine.md §7 收编）。
// 旧的 5 布尔 runPhaseLabel 已删（含 Date.now 的 1.5s「安静窗」）；这里钉 state → 人话 那张表。
import { describe, expect, it } from "vitest";
import { runStateLabel, runStateOf } from "../src/renderer/projections";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { readAppSurface } from "./helpers/app-surface";

const ev = (partial: Record<string, unknown>) => partial as unknown as AgentEvent;
const user = ev({ type: "user_message", content: "hi" });

const base = { stopped: false, running: true, hasAnswerText: false };

describe("状态条文案（runStateLabel）", () => {
  it("未回执的 tool_call ⇒ 「执行工具」", () => {
    const state = runStateOf([user, ev({ type: "tool_call", id: "t", name: "run_shell", args: {} })]);
    expect(runStateLabel({ ...base, state })).toBe("执行工具");
  });

  it("未回执的 verify ⇒ 「验证中」", () => {
    const state = runStateOf([user, ev({ type: "tool_call", id: "v", name: "verify", args: {} })]);
    expect(runStateLabel({ ...base, state })).toBe("验证中");
  });

  it("三道门在场 ⇒ 各自的等待文案", () => {
    const ask = runStateOf([user], { ask: { askId: "a1", runId: "run:1" } });
    expect(runStateLabel({ ...base, state: ask })).toBe("等待审批");
    const clarify = runStateOf([user, ev({ type: "clarify_requested", callId: "q1", questions: [] })]);
    expect(runStateLabel({ ...base, state: clarify })).toBe("等待澄清");
    const plan = runStateOf([user, ev({ type: "plan_proposed", callId: "p1", plan: { goal: "g", files: [] } })]);
    expect(runStateLabel({ ...base, state: plan })).toBe("等待方案");
  });

  it("已停止压过一切", () => {
    expect(runStateLabel({ ...base, state: runStateOf([user]), stopped: true })).toBe("已停止");
  });

  it("思考中：有正文 ⇒ 「生成中」；没有 ⇒ 「思考中」", () => {
    const state = runStateOf([user]);
    expect(runStateLabel({ ...base, state, hasAnswerText: true })).toBe("生成中");
    expect(runStateLabel({ ...base, state, hasAnswerText: false })).toBe("思考中");
  });

  it("idle 但宿主在跑（事件还没到）⇒ 看正文；不在跑 ⇒ 就绪；ended ⇒ 就绪", () => {
    const idle = runStateOf([]);
    expect(runStateLabel({ ...base, state: idle, hasAnswerText: false })).toBe("思考中");
    expect(runStateLabel({ ...base, state: idle, hasAnswerText: true })).toBe("收尾中");
    expect(runStateLabel({ ...base, state: idle, running: false })).toBe("就绪");
    const ended = runStateOf([user, ev({ type: "agent_status", status: "done" })]);
    expect(runStateLabel({ ...base, state: ended })).toBe("就绪");
  });

  it("接线：run-readings 用 runStateOf / runStateLabel，不再有 answerQuiet", () => {
    const app = readAppSurface();
    expect(app).toContain("runStateLabel({ state: runState, stopped, running: hostLive, hasAnswerText })");
    expect(app).toContain("runStateOf(events, { ask: stateAsk }, hostLive)");
    expect(app, "状态条不该再读 Date.now 的安静窗").not.toContain("answerQuiet");
  });
});
