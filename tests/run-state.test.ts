// Run 状态机（docs/run-state-machine.md）§9 的确定性验收用例：AC-01..AC-16。
// 纯投影，不读时钟；这里直接给 events 数组，不碰文件系统。
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../src/events";
import {
  currentRunStartIndex,
  isRunActive,
  nextRunId,
  runIdOf,
  runStateOf,
} from "../src/agent/run-state";

const user = (content = "hi"): AgentEvent => ({ type: "user_message", content });
const steering = (): AgentEvent =>
  ({ type: "user_message", content: "插话", origin: { kind: "steering", step: 0 } }) as unknown as AgentEvent;
const delta = (text = "x"): AgentEvent => ({ type: "assistant_delta", callId: "c0", text }) as AgentEvent;
const toolCall = (id: string, name: string): AgentEvent =>
  ({ type: "tool_call", id, name, args: {} }) as unknown as AgentEvent;
const toolResult = (callId: string): AgentEvent =>
  ({ type: "tool_result", callId, ok: true, output: "" }) as unknown as AgentEvent;
const verifyResult = (callId: string): AgentEvent =>
  ({ type: "verify_result", callId, ok: true, attempt: 1, maxAttempts: 3, results: [] }) as unknown as AgentEvent;
const clarifyRequested = (callId: string): AgentEvent =>
  ({ type: "clarify_requested", callId, questions: [] }) as unknown as AgentEvent;
const planProposed = (callId: string): AgentEvent =>
  ({ type: "plan_proposed", callId, plan: { files: [], steps: [] } }) as unknown as AgentEvent;
const planApproved = (callId: string): AgentEvent =>
  ({ type: "plan_approved", callId, approved: true }) as unknown as AgentEvent;
const status = (s: "done" | "failed" | "cancelled" | "running"): AgentEvent =>
  ({ type: "agent_status", status: s, ts: 1 }) as unknown as AgentEvent;
const workerToolCall = (id: string): AgentEvent =>
  ({ type: "tool_call", id, name: "read_file", args: {}, agent_id: "w1" }) as unknown as AgentEvent;
const workerStatus = (s: "done" | "failed" | "cancelled"): AgentEvent =>
  ({ type: "agent_status", status: s, agent_id: "w1", ts: 1 }) as unknown as AgentEvent;

describe("run-state 的轮界与 runId（§3）", () => {
  it("没有开轮 user_message → -1 / idle", () => {
    expect(currentRunStartIndex([])).toBe(-1);
    expect(runStateOf([])).toEqual({ phase: "idle", runId: null });
    expect(currentRunStartIndex([delta()])).toBe(-1);
  });

  it("runId = 本会话第 n 个开轮 user_message 的序数（推导值，不落字段；不用数组下标）", () => {
    const events = [delta(), user("a"), delta()];
    expect(currentRunStartIndex(events)).toBe(1);
    expect(runIdOf(events, 1)).toBe("run:1");
    expect(runStateOf(events)).toMatchObject({ phase: "generating", runId: "run:1" });
    expect(nextRunId(events)).toBe("run:2");
  });

  it("最后一个开轮 user_message 定界；steering 不切轮", () => {
    const events = [user("a"), steering(), user("b"), steering()];
    expect(currentRunStartIndex(events)).toBe(2);
    expect(runStateOf(events).runId).toBe("run:2");
  });
});

describe("AC-01..AC-08 状态推导的确定路径", () => {
  it("AC-01 空数组 → idle", () => {
    expect(runStateOf([])).toEqual({ phase: "idle", runId: null });
  });

  it("AC-02 user_message → generating，runId run:1", () => {
    expect(runStateOf([user("hi")])).toEqual({ phase: "generating", runId: "run:1" });
  });

  it("AC-03 assistant_delta → generating", () => {
    expect(runStateOf([user(), delta()])).toMatchObject({ phase: "generating" });
  });

  it("AC-04 未回执 tool_call → executing（带 callId/tool）", () => {
    expect(runStateOf([user(), toolCall("c1", "read_file")])).toEqual({
      phase: "executing", runId: "run:1", callId: "c1", tool: "read_file",
    });
  });

  it("AC-05 同 callId 的 tool_result 收口 → generating", () => {
    expect(runStateOf([user(), toolCall("c1", "read_file"), toolResult("c1")])).toMatchObject({ phase: "generating" });
  });

  it("AC-06 verify 的 tool_call → verifying；verify_result 收口 → generating", () => {
    expect(runStateOf([user(), toolCall("v1", "verify")])).toEqual({ phase: "verifying", runId: "run:1", callId: "v1" });
    expect(runStateOf([user(), toolCall("v1", "verify"), verifyResult("v1")])).toMatchObject({ phase: "generating" });
  });

  it("AC-07 clarify_requested → waiting_input（clarify）；同 callId 的 tool_result 收口", () => {
    expect(runStateOf([user(), clarifyRequested("q1")])).toEqual({
      phase: "waiting_input", runId: "run:1", callId: "q1", kind: "clarify",
    });
    expect(runStateOf([user(), clarifyRequested("q1"), toolResult("q1")])).toMatchObject({ phase: "generating" });
  });

  it("AC-08 plan_proposed → waiting_input（plan）；plan_approved 收口", () => {
    expect(runStateOf([user(), planProposed("p1")])).toEqual({
      phase: "waiting_input", runId: "run:1", callId: "p1", kind: "plan",
    });
    expect(runStateOf([user(), planProposed("p1"), planApproved("p1")])).toMatchObject({ phase: "generating" });
  });
});

describe("AC-09 pending ask：runId 对得上才算，且优先于尾扫", () => {
  it("命中 → waiting_approval，盖过未回执 tool_call 的 executing", () => {
    const events = [user(), toolCall("c1", "run_shell")];
    const st = runStateOf(events, { ask: { askId: "a1", runId: "run:1", callId: "c1", tool: "run_shell" } });
    expect(st).toEqual({
      phase: "waiting_approval", runId: "run:1", askId: "a1", callId: "c1", tool: "run_shell",
    });
  });

  it("runId 对不上 → 与不传 pending 完全相同（旧卡不得进状态）", () => {
    const events = [user(), toolCall("c1", "run_shell")];
    const withStale = runStateOf(events, { ask: { askId: "a1", runId: "run:99" } });
    expect(withStale).toEqual(runStateOf(events));
    expect(withStale.phase).not.toBe("waiting_approval");
  });
});

describe("AC-10..AC-13 终态记录与吸收态", () => {
  it("AC-10 done→success / failed→failed / cancelled→cancelled", () => {
    expect(runStateOf([user(), status("done")])).toMatchObject({ phase: "ended", outcome: "success" });
    expect(runStateOf([user(), status("failed")])).toMatchObject({ phase: "ended", outcome: "failed" });
    expect(runStateOf([user(), status("cancelled")])).toMatchObject({ phase: "ended", outcome: "cancelled" });
  });

  it("AC-11 终态之后追加任何事件仍是 ended；新开轮 user_message 才开新 run", () => {
    const end: AgentEvent[] = [user(), status("done")];
    for (const extra of [delta(), toolCall("z1", "read_file"), toolResult("z1"), user("next")]) {
      const st = runStateOf([...end, extra]);
      if (extra.type === "user_message") {
        expect(st.phase).toBe("generating");
        expect(st.runId).toBe("run:2");
      } else {
        expect(st).toMatchObject({ phase: "ended", outcome: "success", runId: "run:1" });
      }
    }
  });

  it("AC-12 steering 的 user_message 不新起 run、不改 phase", () => {
    const before = runStateOf([user()]);
    const after = runStateOf([user(), steering()]);
    expect(after.runId).toBe(before.runId);
    expect(after.phase).toBe(before.phase);
    expect(currentRunStartIndex([user(), steering()])).toBe(0);
  });

  it("AC-13 worker 子流事件不影响主会话 state", () => {
    const plain = [user(), delta()];
    const withWorker = [...plain, workerToolCall("w1"), workerStatus("done")];
    expect(runStateOf(withWorker)).toEqual(runStateOf(plain));
  });
});

describe("AC-14..AC-16 live 与确定性", () => {
  it("AC-14 无终态记录 + live=false → ended(unknown)，不是 generating", () => {
    expect(runStateOf([user()], {}, false)).toEqual({ phase: "ended", runId: "run:1", outcome: "unknown" });
  });

  it("AC-15 live=true 无终态 → 按尾扫推导", () => {
    expect(runStateOf([user(), toolCall("c1", "read_file")], {}, true).phase).toBe("executing");
    expect(runStateOf([user()], {}, true).phase).toBe("generating");
  });

  it("AC-16 同输入两次深相等；改系统时间结果不变（不读钟）", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2020-01-01"));
      const a = runStateOf([user(), delta()]);
      vi.setSystemTime(new Date("2030-01-01"));
      const b = runStateOf([user(), delta()]);
      expect(a).toEqual(b);
      expect(a).toEqual(runStateOf([user(), delta()]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("isRunActive：只有 idle / ended 为 false", () => {
    expect(isRunActive(runStateOf([]))).toBe(false);
    expect(isRunActive(runStateOf([user()]))).toBe(true);
    expect(isRunActive(runStateOf([user(), status("done")]))).toBe(false);
  });
});
