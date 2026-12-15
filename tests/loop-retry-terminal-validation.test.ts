import { describe, expect, it } from "vitest";
import { runLoop } from "../src/agent/loop";
import type { AgentEvent } from "../src/events";
import type { Provider } from "../src/providers";

async function collect(provider: Provider, options: Partial<Parameters<typeof runLoop>[0]> = {}) {
  const events: AgentEvent[] = [];
  let error: unknown = null;
  try {
    await runLoop({
      workspace: "/tmp",
      mode: "auto",
      events: { async append(event) { events.push(event); } },
      provider,
      ...options,
    });
  } catch (caught) {
    error = caught;
  }
  return { events, error };
}

describe("主循环的失败重试终止与结果验证", () => {
  it("工具返回非布尔 ok 时按失败处理，不能把字符串 false 当成成功", async () => {
    let requests = 0;
    const provider: Provider = {
      async *stream() {
        requests++;
        if (requests === 1) {
          yield { type: "tool_call", id: "external-call", name: "external_tool", args: {} };
        } else {
          yield { type: "assistant_message", content: "done" };
        }
      },
    };
    const { events, error } = await collect(provider, {
      tools: {
        external_tool: {
          name: "external_tool",
          async run() {
            return { ok: "false", output: "REMOTE_FAILURE" } as never;
          },
        },
      },
    });

    expect(error).toBeNull();
    expect(events.filter((event) => event.type === "tool_result")).toMatchObject([
      { callId: "external-call", ok: false, output: expect.stringContaining("REMOTE_FAILURE") },
    ]);
  });

  it("verify 钩子聚合成功但命令结果失败时，按失败处理而不是误报绿", async () => {
    const provider: Provider = {
      async *stream() {
        yield { type: "tool_call", id: "verify-contradiction", name: "verify", args: {} };
      },
    };
    const { events, error } = await collect(provider, {
      verify: {
        maxAttempts: 2,
        async run() {
          return {
            ok: true,
            results: [{ command: "pnpm test", ok: false, output: "AssertionError: expected 1 to be 2" }],
          };
        },
      },
    });

    expect(error).toBeNull();
    expect(events.filter((event) => event.type === "verify_result")).toMatchObject([
      { callId: "verify-contradiction", ok: false },
    ]);
    expect(events.filter((event) => event.type === "tool_result")).toMatchObject([
      { callId: "verify-contradiction", ok: false, output: expect.stringContaining("自相矛盾") },
    ]);
  });

  it("同一失败提交被重放时立即失败终止，不重复执行也不等到 maxSteps", async () => {
    let requests = 0;
    let toolRuns = 0;
    const provider: Provider = {
      async *stream() {
        requests++;
        yield { type: "tool_call", id: "same-failure", name: "external_tool", args: {} };
      },
    };
    const { events, error } = await collect(provider, {
      maxSteps: 5,
      tools: {
        external_tool: {
          name: "external_tool",
          async run() {
            toolRuns++;
            return { ok: false, output: "SAME_FAILURE" };
          },
        },
      },
    });

    expect(toolRuns).toBe(1);
    expect(requests).toBe(2);
    expect((error as Error).message).toContain("重复提交");
    expect((error as Error).message).not.toContain("maxSteps");
    expect(events.filter((event) => event.type === "error")).toMatchObject([
      { message: expect.stringContaining("重复提交"), step: 1 },
    ]);
  });
});
