import { expect, it } from "vitest";
import { withoutImagePayloads } from "../src/agent/image-budget";
import { createBudgetCharCounter } from "../src/agent/session-provider";
import type { ProviderMessage } from "../src/providers";
import type { GlmToolSpec } from "../src/providers/glm";

it("counts the exact escaped JSON for cached tool results and other message shapes", () => {
  const repeated = "配置🙂\n\\\"\t\0\ud800".repeat(24);
  const canonical = Array.from({ length: 96 }, (_, index): ProviderMessage => ({
    role: "tool", tool_call_id: "结果/call-\"" + index + "\n", content: repeated,
  }));
  const messages: ProviderMessage[] = [
    { role: "system", content: "settings\n" },
    { role: "assistant", content: null, reasoning: { source: "case", content: repeated } },
    ...canonical,
    { role: "tool", tool_call_id: "metadata", content: repeated, ...{ futureField: "计入估算" } },
    { role: "user", content: "图", contentParts: [{ type: "image", dataUrl: "data:image/png;base64,abcd" }] },
  ];
  const tools: GlmToolSpec[] = [
    { type: "function", function: { name: "find", description: "查找\n", parameters: { type: "object" } } },
  ];
  const measure = createBudgetCharCounter();
  const verify = (input: ProviderMessage[], specs?: GlmToolSpec[]) => {
    expect(measure(input, specs)).toBe(JSON.stringify({ messages: withoutImagePayloads(input), tools: specs ?? [] }).length);
  };
  verify(messages.slice(0, 20));
  verify(messages, tools);
  verify(messages, tools);
  canonical[1]!.content = "更新" + repeated.replaceAll("\n", "\x01");
  verify(messages);
  const custom = {
    role: "tool" as const, tool_call_id: "custom", content: "original",
    toJSON: (key: string) => key === "" ? undefined : ["exact", key],
  };
  verify([...messages, custom], tools);
});
