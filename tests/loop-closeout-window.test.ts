import { describe, expect, it } from "vitest";
import { projectContext } from "../src/agent/context";
import { runLoop } from "../src/agent/loop";
import type { AgentEvent } from "../src/events";
import type { ModelOutput, Provider, ProviderMessage } from "../src/providers";
import type { ToolResult } from "../src/tools/base";

const WINDOW = "[harness 交付窗口]";
const FINAL = "[harness 步数收尾]";
const SUMMARY = "[harness 步数上限]";

interface RunOptions {
  maxSteps: number;
  userMessage: string;
  output: (round: number) => ModelOutput | null;
}

async function run(options: RunOptions) {
  const events: AgentEvent[] = [];
  const requests: ProviderMessage[][] = [];
  let threw: Error | null = null;
  const provider: Provider = {
    async *stream(messages) {
      requests.push(messages);
      const output = options.output(requests.length);
      if (output !== null) yield output;
    },
  };

  try {
    await runLoop({
      provider,
      events: { async append(event) { events.push(event); } },
      workspace: "/tmp",
      userMessage: options.userMessage,
      mode: "auto",
      interactive: true,
      maxSteps: options.maxSteps,
      tools: {
        read_file: {
          name: "read_file",
          async run(): Promise<ToolResult> {
            return { ok: true, output: "read" };
          },
        },
      },
    });
  } catch (error) {
    threw = error as Error;
  }
  return { events, requests, threw };
}

function textOf(messages: readonly ProviderMessage[]): string {
  return messages.map((message) => String(message.content ?? "")).join("\n");
}

function windowHintOf(messages: readonly ProviderMessage[]): string {
  return messages
    .map((message) => String(message.content ?? ""))
    .filter((content) => content.includes(WINDOW))
    .join("\n");
}

function call(round: number, name = "read_file"): ModelOutput {
  return {
    type: "tool_call",
    id: "read-" + String(round),
    name,
    args: name === "read_file" ? { path: "source.md" } : {},
  };
}

describe("剩余四步交付窗口", () => {
  it("八步以上只在剩余四步注入一次，正常收尾不增加请求或持久化提示", async () => {
    const { events, requests, threw } = await run({
      maxSteps: 10,
      userMessage: "请生成 `reports/final.md` 并完成真实验证。",
      output: (round) => round <= 6
        ? call(round)
        : { type: "assistant_message", content: "最小成品与验证均已完成。" },
    });

    expect(requests).toHaveLength(7);
    expect(textOf(requests[5]!)).not.toContain(WINDOW);
    const windowHint = textOf(requests[6]!);
    expect(windowHint).toContain(WINDOW);
    expect(windowHint).toContain("仅剩 4 步");
    expect(windowHint).toContain("候选交付：reports/final.md");
    expect(windowHint).toContain("当前状态依次：未找到");
    expect(windowHint).toContain("缺口：有未生成、为空或无法确认的候选");
    expect(windowHintOf(requests[6]!).match(/reports\/final\.md/g)).toHaveLength(1);
    expect(windowHint).toContain("先产出最小成品并预留真实验证与最后一步直接答复");
    expect(windowHint).toContain("已验证且交付齐全时立即答复，停止润色");
    expect(requests.filter((request) => textOf(request).includes(WINDOW))).toHaveLength(1);
    expect(events.some((event) => JSON.stringify(event).includes(WINDOW))).toBe(false);
    expect(projectContext(events).some((message) => String(message.content ?? "").includes(WINDOW))).toBe(false);
    expect(threw).toBeNull();
  });

  it("触发后继续调用工具仍按原预算触顶并失败", async () => {
    const { events, requests, threw } = await run({
      maxSteps: 8,
      userMessage: "必须交付 `reports/final.xlsx`。",
      output: (round) => call(round),
    });

    expect(requests).toHaveLength(8);
    expect(requests.filter((request) => textOf(request).includes(WINDOW))).toHaveLength(1);
    expect(textOf(requests[4]!)).toContain(WINDOW);
    expect(textOf(requests[4]!)).toContain("候选交付：reports/final.xlsx");
    expect(textOf(requests[6]!)).toContain(FINAL);
    expect(events.some((event) =>
      event.type === "assistant_message" && event.content.includes(SUMMARY))).toBe(true);
    expect(events.at(-1)?.type).toBe("error");
    expect(threw?.message).toContain("maxSteps=8");
  });

  it("不足八步、没有真实工具记录或没有明确文件时不触发四步窗口", async () => {
    const shortBudget = await run({
      maxSteps: 7,
      userMessage: "请生成 `reports/final.md`。",
      output: (round) => round <= 3
        ? call(round)
        : { type: "assistant_message", content: "已停止。" },
    });
    expect(shortBudget.requests.some((request) => textOf(request).includes(WINDOW))).toBe(false);

    const noToolRecord = await run({
      maxSteps: 8,
      userMessage: "请生成 `reports/final.md`。",
      output: (round) => round <= 4
        ? call(round, "missing_tool")
        : { type: "assistant_message", content: "已停止。" },
    });
    expect(noToolRecord.requests.some((request) => textOf(request).includes(WINDOW))).toBe(false);

    const noExplicitFile = await run({
      maxSteps: 8,
      userMessage: "请分析当前状态。",
      output: (round) => round <= 4
        ? call(round)
        : { type: "assistant_message", content: "已停止。" },
    });
    expect(noExplicitFile.requests.some((request) => textOf(request).includes(WINDOW))).toBe(false);
  });
});
