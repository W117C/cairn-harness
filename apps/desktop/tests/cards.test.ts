import { describe, expect, it } from "vitest";
import { clarifyFormValues, patchHeadline, planFileLines } from "../src/renderer/components/cards";

describe("卡片纯函数", () => {
  it("clarifyFormValues：单选取 label、多选收集数组、自由项取输入", () => {
    const v = clarifyFormValues(
      [{ question: "Q1", options: [{ label: "A" }, { label: "B" }] }, { question: "Q2", multiSelect: true, options: [{ label: "X" }, { label: "Y" }] }, { question: "Q3" }],
      { Q1: "A", Q2: ["X", "Y"], Q3: "自己写" },
    );
    expect(v).toEqual({ Q1: "A", Q2: ["X", "Y"], Q3: "自己写" });
    expect(() => clarifyFormValues([{ question: "Q", options: [{ label: "A" }] }], {})).toThrow(/必答/);
    expect(() => clarifyFormValues([{ question: "称呼", required: true }], {})).toThrow(/必答/);
    expect(clarifyFormValues([{ question: "称呼", required: true }], { 称呼: "周宁" })).toEqual({ 称呼: "周宁" });
  });
  it("planFileLines：path+action+summary 组行", () => {
    expect(planFileLines([{ path: "a.ts", action: "edit", summary: "改窗格" }]))
      .toEqual(["edit  a.ts — 改窗格"]);
  });
  // 渲染进程没有 Node 的 Buffer。补丁解析器若用 Buffer 解码 git 的 C 风格引号路径
  // （非 ASCII 文件名），卡片会在真实渲染器里抛 `Buffer is not defined`——而 Node 测试
  // 永远绿。这里显式摘掉 Buffer，逼解析器走浏览器同源的 TextEncoder/TextDecoder。
  it("patchHeadline：没有 Buffer 的渲染环境也能解码 git 引号路径", () => {
    const patch = [
      'diff --git "a/\\346\\226\\260\\346\\226\\207\\344\\273\\266.md" "b/\\346\\226\\260\\346\\226\\207\\344\\273\\266.md"',
      "--- \"a/\\346\\226\\260\\346\\226\\207\\344\\273\\266.md\"",
      '+++ "b/\\346\\226\\260\\346\\226\\207\\344\\273\\266.md"',
      "@@ -1 +1 @@",
      "-旧",
      "+新",
    ].join("\n");
    const bufferDescriptor = Object.getOwnPropertyDescriptor(globalThis, "Buffer");
    // @ts-expect-error 模拟渲染进程：全局没有 Buffer
    delete globalThis.Buffer;
    try {
      const head = patchHeadline(patch);
      expect(head).toBe("1 个文件 · +1 −1 · 新文件.md");
    } finally {
      if (bufferDescriptor) Object.defineProperty(globalThis, "Buffer", bufferDescriptor);
    }
  });
});
