// docs/run-state-machine.md §9 的审批失效验收：AC-17..AC-24。
// 只覆盖「runId 绑定 + invalidateRun 作废」的新面；既有 AskGate 行为（超时/abort/幂等）
// 在 tests/ask-gate.test.ts 里保持原样。
import { describe, expect, it } from "vitest";
import { AskGate } from "../src/main/ask-gate";

describe("AC-17..AC-24 审批的 run 归属与作废", () => {
  it("AC-17 request 的 runId/callId 进 notify 载荷与 pending 条目", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const gate = new AskGate({ notify: (r) => { seen.push(r as unknown as Record<string, unknown>); } });
    const p = gate.request("run_shell", { command: "true" }, { runId: "run:1", callId: "c1" });
    expect(gate.pendingCount).toBe(1);
    expect(seen[0]).toMatchObject({ runId: "run:1", callId: "c1" });
    gate.invalidateRun("run:1");
    await expect(p).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
  });

  it("AC-18 invalidateRun 作废该 run 的 pending；之后的 decide 返回 false", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const gate = new AskGate({ notify: (r) => { seen.push(r as unknown as Record<string, unknown>); } });
    const p = gate.request("write_file", { path: "a.ts" }, { runId: "run:1" });
    const id = String(seen[0]?.askId);
    expect(gate.invalidateRun("run:1")).toBe(1);
    expect(gate.pendingCount).toBe(0);
    await expect(p).resolves.toEqual({ outcome: "rejected", scope: "once", reason: "run_ended" });
    expect(gate.decide(id, true)).toBe(false);
  });

  it("AC-19 invalidateRun 只碰自己那个 runId", async () => {
    const gate = new AskGate({ timeoutMs: 5_000 });
    const p1 = gate.request("write_file", {}, { runId: "run:1" });
    gate.request("write_file", {}, { runId: "run:2" });
    expect(gate.invalidateRun("run:2")).toBe(1);
    expect(gate.pendingCount).toBe(1);
    expect(gate.invalidateRun("run:1")).toBe(1);
    await expect(p1).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
  });

  it("AC-20 isRunCurrent 为 false 时 decide 返回 false（不改 pending 状态）", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const gate = new AskGate({
      notify: (r) => { seen.push(r as unknown as Record<string, unknown>); },
      isRunCurrent: () => false,
    });
    const p = gate.request("write_file", {}, { runId: "run:1" });
    expect(gate.decide(String(seen[0]?.askId), true)).toBe(false);
    expect(gate.pendingCount).toBe(1);
    gate.invalidateRun("run:1");
    await expect(p).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
  });

  it("AC-21 新 run 一开，旧 run 的 pending 全作废（invalidateOtherRuns）", async () => {
    const gate = new AskGate({ timeoutMs: 5_000 });
    const old = gate.request("write_file", {}, { runId: "run:1" });
    const cur = gate.request("write_file", {}, { runId: "run:2" });
    expect(gate.invalidateOtherRuns("run:2")).toBe(1);
    await expect(old).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
    expect(gate.pendingCount).toBe(1); // run:2 那张还在
    gate.invalidateRun("run:2");
    await expect(cur).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
  });

  it("AC-22 同一 askId 连调 decide 两次：true 然后 false（幂等）", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const gate = new AskGate({ notify: (r) => { seen.push(r as unknown as Record<string, unknown>); } });
    const p = gate.request("write_file", {});
    const id = String(seen[0]?.askId);
    expect(gate.decide(id, true)).toBe(true);
    expect(gate.decide(id, true)).toBe(false);
    await expect(p).resolves.toMatchObject({ outcome: "approved" });
  });

  it("AC-24 没有 runId 的尾工 ask 不被 invalidateRun 拒", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const gate = new AskGate({ timeoutMs: 5_000, notify: (r) => { seen.push(r as unknown as Record<string, unknown>); } });
    const tail = gate.request("remember", { trigger: "session_end_distill" });
    gate.request("write_file", {}, { runId: "run:1" });
    expect(gate.invalidateRun("run:1")).toBe(1);
    expect(gate.pendingCount).toBe(1);
    // 手动收尾，别让 5s 定时器挂着
    expect(gate.decide(String(seen[0]?.askId), false)).toBe(true);
    await expect(tail).resolves.toMatchObject({ outcome: "rejected" });
  });

  it("AC-19b 同一个 runId 跨会话：invalidateRun(runId, sessionA) 不碰 sessionB 的卡", async () => {
    const gate = new AskGate({ timeoutMs: 5_000 });
    const a = gate.request("write_file", {}, { runId: "run:1", sessionId: "A" });
    const b = gate.request("write_file", {}, { runId: "run:1", sessionId: "B" });
    expect(gate.invalidateRun("run:1", "A")).toBe(1);
    expect(gate.pendingCount).toBe(1);
    expect(gate.invalidateRun("run:1", "B")).toBe(1);
    await expect(a).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
    await expect(b).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
  });

  it("invalidateOtherRuns 传 sessionId 时不误杀别的会话", async () => {
    const gate = new AskGate({ timeoutMs: 5_000 });
    const a = gate.request("write_file", {}, { runId: "run:1", sessionId: "A" });
    const b = gate.request("write_file", {}, { runId: "run:2", sessionId: "B" });
    expect(gate.invalidateOtherRuns("run:9", "A")).toBe(1);
    expect(gate.pendingCount).toBe(1);
    gate.invalidateRun("run:2", "B");
    await expect(a).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
    await expect(b).resolves.toMatchObject({ outcome: "rejected", reason: "run_ended" });
  });
});
