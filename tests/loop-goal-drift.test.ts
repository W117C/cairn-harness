import { describe, expect, it } from "vitest";
import { runLoop } from "../src/agent/loop";
import type { AgentEvent, ToolResultEvent } from "../src/events";

describe("run 内 goal-drift 联锁", () => {
  it("高置信漂移 ⇒ 工具零执行、配对回执带 goal-drift、loop 停止", async () => {
    const log: AgentEvent[] = [];
    let executions = 0;
    let requests = 0;
    await runLoop({
      workspace: "/tmp",
      events: { async append(e) { log.push(e); } },
      userMessage: "把现有功能修绿",
      provider: {
        async *stream() {
          requests += 1;
          yield { type: "assistant_message", content: "其实我们要的是另一个目标。" };
          yield { type: "tool_call", id: "drift-1", name: "read_file", args: { path: "x" } };
        },
      },
      tools: {
        read_file: { name: "read_file", async run() { executions += 1; return { ok: true, output: "x" }; } },
      } as never,
      goalDriftGuard: async () => "paused",
    });
    expect(executions).toBe(0);
    expect(requests).toBe(1);
    const results = log.filter((e): e is ToolResultEvent => e.type === "tool_result");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ callId: "drift-1", ok: false, blockedBy: "goal-drift" });
  });

  it("取消优先于漂移闸：不调用 guard，补 cancelled 回执且不伪造 blockedBy", async () => {
    const log: AgentEvent[] = [];
    const controller = new AbortController();
    let guardCalls = 0;
    let executions = 0;
    await runLoop({
      workspace: "/tmp",
      signal: controller.signal,
      events: {
        async append(e) {
          log.push(e);
          if (e.type === "tool_call" && e.id === "drift-cancel") controller.abort();
        },
      },
      provider: {
        async *stream() {
          yield { type: "assistant_message", content: "范围要改成另一个模块。" };
          yield { type: "tool_call", id: "drift-cancel", name: "read_file", args: {} };
        },
      },
      tools: { read_file: { name: "read_file", async run() { executions += 1; return { ok: true, output: "x" }; } } } as never,
      goalDriftGuard: async () => { guardCalls += 1; return "paused"; },
    });
    expect(guardCalls).toBe(0);
    expect(executions).toBe(0);
    const hit = log.find((e) => e.type === "tool_result" && e.callId === "drift-cancel");
    expect(hit).toMatchObject({ ok: false, output: expect.stringContaining("[cancelled]") });
    expect(hit?.type === "tool_result" && Object.hasOwn(hit, "blockedBy")).toBe(false);
  });

  it("guard 返回 stopped ⇒ 工具零执行、配对回执带 goal-drift、loop 停止", async () => {
    const log: AgentEvent[] = [];
    let executions = 0;
    await runLoop({
      workspace: "/tmp",
      events: { async append(e) { log.push(e); } },
      userMessage: "把现有功能修绿",
      provider: {
        async *stream() {
          yield { type: "assistant_message", content: "其实我们要的是另一个目标。" };
          yield { type: "tool_call", id: "drift-stopped", name: "read_file", args: { path: "x" } };
        },
      },
      tools: {
        read_file: { name: "read_file", async run() { executions += 1; return { ok: true, output: "x" }; } },
      } as never,
      goalDriftGuard: async () => "stopped",
    });
    expect(executions).toBe(0);
    const results = log.filter((e): e is ToolResultEvent => e.type === "tool_result");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({ callId: "drift-stopped", ok: false, blockedBy: "goal-drift" });
  });

  it("requireGreenVerify 下先写后漂移 ⇒ 正常暂停、read_file 零执行且不报质量门", async () => {
    const log: AgentEvent[] = [];
    let readExecutions = 0;
    let requests = 0;
    await expect(runLoop({
      workspace: "/tmp",
      events: { async append(e) { log.push(e); } },
      userMessage: "把现有功能修绿",
      requireGreenVerify: true,
      provider: {
        async *stream() {
          requests += 1;
          if (requests === 1) {
            yield { type: "tool_call", id: "write-1", name: "write_file", args: { path: "x.txt", content: "x" } };
            return;
          }
          yield { type: "assistant_message", content: "其实我们要的是另一个目标。" };
          yield { type: "tool_call", id: "drift-after-write", name: "read_file", args: { path: "x.txt" } };
        },
      },
      tools: {
        write_file: { name: "write_file", async run() { return { ok: true, output: "written" }; } },
        read_file: { name: "read_file", async run() { readExecutions += 1; return { ok: true, output: "x" }; } },
      } as never,
      goalDriftGuard: async () => "paused",
    })).resolves.toBeUndefined();
    expect(readExecutions).toBe(0);
    expect(log.some((e) => e.type === "tool_result" && e.callId === "drift-after-write" && e.blockedBy === "goal-drift")).toBe(true);
    expect(log.some((e) => e.type === "error" && e.message.startsWith("quality gate:"))).toBe(false);
  });

  it("guard 抛错 ⇒ 仍补配对回执并抛出，工具零执行", async () => {
    const log: AgentEvent[] = [];
    let executions = 0;
    await expect(runLoop({
      workspace: "/tmp",
      events: { async append(e) { log.push(e); } },
      provider: {
        async *stream() {
          yield { type: "assistant_message", content: "范围要改成另一个模块。" };
          yield { type: "tool_call", id: "drift-2", name: "read_file", args: {} };
        },
      },
      tools: { read_file: { name: "read_file", async run() { executions += 1; return { ok: true, output: "x" }; } } } as never,
      goalDriftGuard: async () => { throw new Error("pause append failed"); },
    })).rejects.toThrow("pause append failed");
    expect(executions).toBe(0);
    expect(log.some((e) => e.type === "tool_result" && e.callId === "drift-2" && e.blockedBy === "goal-drift")).toBe(true);
  });
});
