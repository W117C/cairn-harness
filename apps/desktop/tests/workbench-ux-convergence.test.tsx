import "./helpers/dom-host-install";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../../src/events";
import { Inspector, officeDeliverablesOf, officePreviewMeta } from "../src/renderer/components/Inspector";
import { PaneDock } from "../src/renderer/components/PaneDock";
import { reactPropsOf, type ElementNode } from "./helpers/dom-host";
import { readAppSurface } from "./helpers/app-surface";

function findNode(root: ElementNode, pred: (n: ElementNode) => boolean): ElementNode | null {
  if (pred(root)) return root;
  for (const child of root.childNodes) {
    const hit = findNode(child, pred);
    if (hit !== null) return hit;
  }
  return null;
}

afterEach(() => {
  (globalThis.document.body as unknown as ElementNode).childNodes.length = 0;
  vi.restoreAllMocks();
});

const RICH_EVENTS = [
  { type: "user_message", content: "生成季度报告并执行测试", ts: 1000 },
  { type: "plan_proposed", callId: "p1", plan: { goal: "生成报告", files: [{ action: "create", path: "report.xlsx", summary: "财务表" }] }, ts: 1100 },
  { type: "todo_updated", items: [{ text: "汇总数据", state: "done" }, { text: "生成 PPT", state: "pending" }], ts: 1160 },
  { type: "tool_call", id: "t2", name: "write_file", args: { path: "report.xlsx" }, ts: 1200 },
  { type: "tool_result", callId: "t2", ok: true, change: "created", snapshotId: "snap-1", output: "工作表: Revenue, Summary\n120 rows, 8 cols", artifact: { kind: "text", path: "report.xlsx", note: "季度财务报表" }, ts: 1300 },
  { type: "agent_spawned", agent_id: "w1", mode: "write", task: "制作汇报幻灯片", role: "analyst", ts: 1350 },
  { type: "agent_result", agent_id: "w1", status: "done", summary: "已生成 deck.pptx", artifacts: { files_changed: ["deck.pptx"], verified: "verified" }, ts: 1400 },
  { type: "verify_result", ok: true, attempt: 1, maxAttempts: 1, results: [{ command: "pnpm check", ok: true, output: "ok" }], ts: 1500 },
] as unknown as AgentEvent[];

describe("Unified right-side Inspector UX convergence", () => {
  it("renders all five tabs (改动 / 任务 / 证据 / 计划 / 时间线) when data exists and quick diff/terminal buttons", () => {
    const html = renderToStaticMarkup(
      <Inspector events={RICH_EVENTS} onOpenPane={() => undefined} onRestore={() => undefined} onClose={() => undefined} />,
    );
    for (const label of ["改动", "任务", "证据", "计划", "时间线"]) {
      expect(html).toContain(`>${label}<`);
    }
    expect(html).toContain('aria-label="停靠打开 Diff 窗格"');
    expect(html).toContain('aria-label="停靠打开终端窗格"');
  });

  it("renders Tasks tab summary and jump action", () => {
    const html = renderToStaticMarkup(
      <Inspector events={RICH_EVENTS} initialTab="tasks" onOpenPane={() => undefined} />,
    );
    expect(html).toContain("待办进度 · 1/2");
    expect(html).toContain("汇总数据");
    expect(html).toContain("制作汇报幻灯片");
    expect(html).toContain("打开任务窗格");
  });

  it("renders Evidence tab with artifact / office preview metadata and Finder/open actions", () => {
    const html = renderToStaticMarkup(
      <Inspector events={RICH_EVENTS} initialTab="evidence" onOpenPane={() => undefined} />,
    );
    expect(html).toContain("report.xlsx");
    expect(html).toContain("Excel 表格 (.xlsx)");
    expect(html).toContain("工作表：Revenue, Summary");
    expect(html).toContain("在 Finder 中显示");
    expect(html).toContain("用默认应用打开");
    expect(html).toContain("验证回执");
    expect(html).toContain("子任务验收");
    expect(html).toContain("交付通过");
  });
});

describe("Office preview helper (.xlsx, .docx, .pptx)", () => {
  it("extracts review metadata for xlsx, docx, and pptx deliverables", () => {
    const xlsxMeta = officePreviewMeta("out/budget.xlsx", [
      { type: "tool_call", id: "c1", name: "read_doc", args: { path: "out/budget.xlsx" } },
      { type: "tool_result", callId: "c1", ok: true, output: "工作表: Q1, Q2\n42 rows, 6 cols" },
    ] as unknown as AgentEvent[]);
    expect(xlsxMeta?.format).toBe("xlsx");
    expect(xlsxMeta?.summary).toContain("Q1, Q2");
    expect(xlsxMeta?.details.some((d) => d.includes("42 rows"))).toBe(true);

    const docxMeta = officePreviewMeta("docs/brief.docx", [
      { type: "tool_call", id: "c2", name: "read_doc", args: { path: "docs/brief.docx" } },
      { type: "tool_result", callId: "c2", ok: true, output: "# 执行摘要\n## 风险评估" },
    ] as unknown as AgentEvent[]);
    expect(docxMeta?.format).toBe("docx");
    expect(docxMeta?.summary).toContain("执行摘要");

    const pptxMeta = officePreviewMeta("slides/review.pptx", [
      { type: "tool_call", id: "c3", name: "run_shell", args: {} },
      { type: "assistant_message", content: "已生成 review.pptx，共 12 页幻灯片" },
    ] as unknown as AgentEvent[]);
    expect(pptxMeta?.format).toBe("pptx");
    expect(pptxMeta?.summary).toContain("12 页");

    expect(officePreviewMeta("src/index.ts", [])).toBeNull();
    expect(officeDeliverablesOf(RICH_EVENTS, "slides/deck.pptx").map((d) => d.format)).toEqual(["pptx", "xlsx"]);
  });

  it("renders office deliverable preview strip in PaneDock file pane with Finder/open actions", () => {
    const html = renderToStaticMarkup(
      <PaneDock
        tabs={["file"]}
        events={RICH_EVENTS}
        fileTarget={{ path: "deck.pptx", seq: 1 }}
        onClose={() => undefined}
      />,
    );
    expect(html).toContain("Office 交付物预览");
    expect(html).toContain("deck.pptx");
    expect(html).toContain("PowerPoint 演示文稿 (.pptx)");
    expect(html).toContain("在 Finder 中显示");
    expect(html).toContain("用默认应用打开");
  });
});

describe("Esc focus restoration with triggerRef", () => {
  it("restores focus to triggerRef.current when Escape is pressed inside Inspector", async () => {
    const triggerBtn = globalThis.document.createElement("button") as unknown as HTMLButtonElement & ElementNode;
    (globalThis.document.body as unknown as ElementNode).appendChild(triggerBtn);
    const focusSpy = vi.spyOn(triggerBtn, "focus");
    const triggerRef = { current: triggerBtn };
    const onClose = vi.fn();

    const host = globalThis.document.createElement("div") as unknown as HTMLElement & ElementNode;
    (globalThis.document.body as unknown as ElementNode).appendChild(host);
    let root: Root | null = null;
    await act(async () => {
      root = createRoot(host as unknown as Element);
      root.render(
        createElement(Inspector, {
          events: RICH_EVENTS,
          onClose,
          onOpenPane: () => undefined,
          triggerRef,
        }) as ReactNode,
      );
    });

    const ispRoot = findNode(host, (n) => {
      const cls = (n.attributes as Record<string, unknown> | undefined)?.class;
      return typeof cls === "string" && cls.split(" ").includes("isp");
    });
    expect(ispRoot).not.toBeNull();
    const handler = reactPropsOf(ispRoot)?.onKeyDown as ((e: unknown) => void) | undefined;
    expect(typeof handler).toBe("function");

    await act(async () => {
      const keyEvent = {
        key: "Escape",
        defaultPrevented: false,
        preventDefault() { keyEvent.defaultPrevented = true; },
        stopPropagation() {},
      };
      handler?.(keyEvent);
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(focusSpy).toHaveBeenCalledTimes(1);
    await act(async () => { root?.unmount(); });
  });

  it("wires triggerRef & Esc focus restoration in state/workbench.ts and split files stay <= 900 lines", () => {
    const surface = readAppSurface();
    expect(surface).toContain("inspectorTriggerRef");
    expect(surface).toContain("closeInspectorAndRestoreFocus");

    const filesToCheck = [
      "apps/desktop/src/renderer/state/workbench.ts",
      "apps/desktop/src/renderer/state/workbench-actions.ts",
      "apps/desktop/src/renderer/state/workbench-session-open.ts",
      "apps/desktop/src/renderer/state/workbench-stream.ts",
      "apps/desktop/src/renderer/panes/WorkbenchView.tsx",
      "apps/desktop/src/renderer/panes/workbench-empty.tsx",
      "apps/desktop/src/renderer/panes/workbench-gate.tsx",
      "apps/desktop/src/renderer/panes/workbench-inspector.tsx",
      "apps/desktop/src/renderer/panes/workbench-modals.tsx",
      "apps/desktop/src/renderer/panes/workbench-types.ts",
    ];
    const rootDir = fileURLToPath(new URL("../../../", import.meta.url));
    for (const rel of filesToCheck) {
      const lines = readFileSync(rootDir + rel, "utf8").split("\n").length;
      expect(lines, `${rel} exceeded 900 lines (${lines})`).toBeLessThanOrEqual(900);
    }
  });
});
