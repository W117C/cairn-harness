import { describe, expect, it } from "vitest";
import {
  basenameOf,
  classifyToolCategory,
  countDiffHunkStats,
  DEFAULT_VISIBLE_CHILDREN,
  deriveVisibleChildren,
  formatCompactToolLabel,
  previewLinesOf,
  summarizeToolGroupActions,
} from "../src/renderer/derived/process-summary";
import { TOOL_OUTPUT_MAX_LINES, truncateOutputLines } from "../src/renderer/derived/tool-output";

describe("process-summary 纯投影（动作动词聚合 / 子项折叠 / 预览）", () => {
  it("动作类别映射准确", () => {
    expect(classifyToolCategory("edit_file")).toBe("edit");
    expect(classifyToolCategory("write_file")).toBe("edit");
    expect(classifyToolCategory("read_file")).toBe("read");
    expect(classifyToolCategory("grep")).toBe("search");
    expect(classifyToolCategory("run_shell")).toBe("command");
    expect(classifyToolCategory("browser_navigate")).toBe("browser");
    expect(classifyToolCategory("spawn_agent")).toBe("agent");
    expect(classifyToolCategory("todo_write")).toBe("plan");
    expect(classifyToolCategory("unknown_custom_tool")).toBe("other");
  });

  it("单类进行中与已完成用不同语义时态", () => {
    const running = summarizeToolGroupActions([
      { tool: "run_shell", pending: true },
      { tool: "run_shell" },
    ]);
    expect(running.phrase).toBe("正在运行命令");
    expect(running.pendingCount).toBe(1);

    const done = summarizeToolGroupActions([
      { tool: "read_file", ok: true },
      { tool: "read_doc", ok: true },
    ]);
    expect(done.phrase).toBe("读取了文件");
    expect(done.categories).toEqual(["read"]);
  });

  it("多类按首见顺序以「 · 」拼接，超过 3 类附「 · 等 N 类」", () => {
    const two = summarizeToolGroupActions([
      { tool: "read_file", ok: true },
      { tool: "run_shell", ok: false },
    ]);
    expect(two.phrase).toBe("读取了文件 · 运行了命令");
    expect(two.failedCount).toBe(1);

    const four = summarizeToolGroupActions([
      { tool: "edit_file", ok: true },
      { tool: "read_file", ok: true },
      { tool: "grep", ok: true },
      { tool: "run_shell", ok: true },
    ]);
    expect(four.phrase).toBe("编辑了文件 · 读取了文件 · 搜索了内容 · 等 4 类");
  });

  it("formatCompactToolLabel 对编辑/读取/搜索/命令/兜底格式化准确", () => {
    expect(basenameOf("/repo/src/components/App.tsx")).toBe("App.tsx");
    expect(formatCompactToolLabel({ tool: "edit_file", summary: "src/a.ts", path: "src/a.ts" })).toEqual({
      prefix: "已编辑",
      target: "a.ts",
      isCommand: false,
    });
    expect(formatCompactToolLabel({ tool: "read_file", summary: "src/b.ts", path: "src/b.ts" })).toEqual({
      prefix: "已读取",
      target: "b.ts",
      isCommand: false,
    });
    expect(formatCompactToolLabel({ tool: "grep", summary: "TODO" })).toEqual({
      prefix: "已搜索",
      target: "TODO",
      isCommand: false,
    });
    expect(formatCompactToolLabel({ tool: "run_shell", summary: "pnpm test", command: "pnpm --dir apps/desktop test" })).toEqual({
      prefix: "",
      target: "pnpm --dir apps/desktop test",
      isCommand: true,
    });
    expect(formatCompactToolLabel({ tool: "web_fetch", summary: "example.com" })).toEqual({
      prefix: "抓取",
      target: "example.com",
      isCommand: false,
    });
  });

  it("deriveVisibleChildren 超过 8 条收起，showAll=true 时展开全部", () => {
    const items = Array.from({ length: 11 }, (_, i) => i);
    const collapsed = deriveVisibleChildren(items, false);
    expect(DEFAULT_VISIBLE_CHILDREN).toBe(8);
    expect(collapsed.visible).toHaveLength(8);
    expect(collapsed.hiddenCount).toBe(3);

    const expanded = deriveVisibleChildren(items, true);
    expect(expanded.visible).toHaveLength(11);
    expect(expanded.hiddenCount).toBe(0);
  });

  it("previewLinesOf 最多取前 3 条真实子项", () => {
    const lines = previewLinesOf([
      { tool: "read_file", summary: "a.ts", path: "src/a.ts" },
      { tool: "edit_file", summary: "b.ts", path: "src/b.ts" },
      { tool: "run_shell", summary: "pnpm test", command: "pnpm test" },
      { tool: "grep", summary: "foo" },
    ]);
    expect(lines).toEqual(["已读取 a.ts", "已编辑 b.ts", "$ pnpm test"]);
  });

  it("countDiffHunkStats 从真实 diff hunks 统计增删行数", () => {
    expect(
      countDiffHunkStats([
        { lines: [{ kind: "ctx" }, { kind: "add" }, { kind: "add" }, { kind: "del" }] },
        { lines: [{ kind: "add" }] },
      ]),
    ).toEqual({ added: 3, removed: 1 });
  });
});

describe("tool-output 行数截断（> 12 行折叠）", () => {
  it("≤ 12 行不截断", () => {
    const twelve = Array.from({ length: TOOL_OUTPUT_MAX_LINES }, (_, i) => `L${i + 1}`).join("\n");
    expect(truncateOutputLines(twelve)).toEqual({
      text: twelve,
      truncated: false,
      totalLines: 12,
      hiddenLines: 0,
    });
  });

  it("> 12 行精确截断前 12 行并统计剩余行数", () => {
    const fifteen = Array.from({ length: 15 }, (_, i) => `L${i + 1}`).join("\n");
    const res = truncateOutputLines(fifteen);
    expect(res.truncated).toBe(true);
    expect(res.totalLines).toBe(15);
    expect(res.hiddenLines).toBe(3);
    expect(res.text.split("\n")).toHaveLength(12);
    expect(res.text.endsWith("L12")).toBe(true);
  });
});
