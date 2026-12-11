// PaneDock 单窗格接线判卷（pane-layout 纯函数已随退役行高记忆一并删除，2026-12-06 业主裁）。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readAppSurface } from "./helpers/app-surface";
import { PaneDock } from "../src/renderer/components/PaneDock";

const paneDock = readFileSync(
  fileURLToPath(new URL("../src/renderer/components/PaneDock.tsx", import.meta.url)),
  "utf8",
);

// 2026-10-24 单窗格模式：Grid 纵向堆叠撤下，行高记忆 helpers 保留为纯函数（本文件上半继续判卷），
// 「PaneDock 接线」改为钉单窗格契约（激活派生 / 新开即露出 / 只显示激活块）。
// 2026-10-25：可见性切换 ≠ 条件渲染——所有已开窗格常驻挂载，切标签不杀终端/浏览器/文件树状态。
describe("PaneDock 接线（单窗格模式）", () => {
  it("激活窗格 = 手动聚焦的那个，否则最新打开的一个（新开即露出）", () => {
    expect(paneDock).toContain("const active = focusedPane !== null && props.tabs.includes(focusedPane)");
    expect(paneDock).toContain("props.tabs[props.tabs.length - 1] ?? null");
  });

  it("新开窗格自动激活；激活窗格被关则回落到最新窗格", () => {
    expect(paneDock).toContain("if (added !== undefined) setFocusedPane(added);");
    expect(paneDock).toContain("else if (focusedPane !== null && !props.tabs.includes(focusedPane)) setFocusedPane(null);");
  });

  it("钩子必须在空窗格早退之前（否则 tabs 清空时 hooks 数量变化会崩）", () => {
    expect(paneDock.indexOf("const [focusedPane, setFocusedPane]"))
      .toBeLessThan(paneDock.indexOf("if (props.tabs.length === 0) {"));
  });

  it("SSR 渲染不因 localStorage 缺席抛错；两块都挂载但只有一块 active", () => {
    const html = renderToStaticMarkup(
      <PaneDock tabs={["changes", "plan"]} events={[]} onClose={() => undefined} />,
    );
    expect((html.match(/data-pane=/g) ?? []).length).toBe(2);
    expect((html.match(/data-active="true"/g) ?? []).length).toBe(1);
    expect(html).toMatch(/data-pane="plan" data-active="true"/);
  });
});

describe("TokenPanel 死组件清理", () => {
  it("用量环组件改从 format-tokens 取纯函数；TokenPanel.tsx 已删", () => {
    const meter = readFileSync(
      fileURLToPath(new URL("../src/renderer/components/UsageMeter.tsx", import.meta.url)),
      "utf8",
    );
    expect(meter).toContain('import { formatTokens } from "./format-tokens";');
    // TokenPanel 已整文件下架：全应用不许再 import 它（第 1304 页分类迁移）。
    expect(readAppSurface()).not.toContain("./TokenPanel");
    expect(() => readFileSync(
      fileURLToPath(new URL("../src/renderer/components/TokenPanel.tsx", import.meta.url)),
      "utf8",
    )).toThrow();
  });
});
