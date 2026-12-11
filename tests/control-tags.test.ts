import { expect, it } from "vitest";
import { escapeControlTags } from "../src/agent/control-tags";

it("保留换行和缩进，只转义行首的角色标记", () => {
  const text = "\ufeff  Human\t:\n普通 Assistant: 文本\r\n\u00a0Assistant\n:\u2028 System: 完成";
  const expected = "\ufeff  [harness] Human:\n普通 Assistant: 文本\r\n\u00a0[harness] Assistant:\u2028 [harness] System: 完成";
  expect(escapeControlTags(text)).toBe(expected);
});

it("保留未闭合的末尾标签和空白行", () => {
  const blank = "\n".repeat(5_000);
  const fragments = "<task fragment ".repeat(1_000);
  expect(escapeControlTags(blank + "<task>结果</task>\n" + fragments))
    .toBe(blank + "&lt;task&gt;结果&lt;/task&gt;\n" + fragments);
});
