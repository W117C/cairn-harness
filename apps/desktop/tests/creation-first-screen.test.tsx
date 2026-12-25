import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/renderer/components/Composer";
import { WorkbenchTools, toolPanesFor } from "../src/renderer/components/WorkbenchTools";
import { initialDesktopMode } from "../src/renderer/state/desktop-navigation";
import { sessionDisplayTitle } from "../src/renderer/sessions-view";
import { STR } from "../src/renderer/strings";

const composerBase = {
  mode: "default" as const,
  activeId: "s1",
  providerInfo: null,
  pickerValue: null,
  events: [],
  usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
  phaseLabel: "执行工具",
  phase: "tool" as const,
  steps: 0,
  onSend: () => undefined,
  onCancel: () => undefined,
  onModeChange: () => undefined,
  onModelChange: () => undefined,
  onCompact: () => undefined,
  running: false,
  stopped: false,
};

describe("创作主路径首屏", () => {
  it("没存过模式时默认普通模式，已写下的 Code 选择保持不变", () => {
    expect(initialDesktopMode(null)).toBe("cairn");
    expect(initialDesktopMode("")).toBe("cairn");
    expect(initialDesktopMode("cairn")).toBe("cairn");
    expect(initialDesktopMode("code")).toBe("code");
  });

  it("普通模式芯片不露内部模型 id，Code 模式仍显示回落值", () => {
    const cairn = renderToStaticMarkup(<Composer {...composerBase} desktopMode="cairn" pickerValue="deepseek-cheap" />);
    const code = renderToStaticMarkup(<Composer {...composerBase} desktopMode="code" pickerValue="deepseek-cheap" />);
    expect(cairn).toMatch(/class="mp-name"[^>]*>当前模型</);
    expect(cairn).not.toContain("deepseek-cheap");
    expect(code).toMatch(/class="mp-name"[^>]*>deepseek-cheap</);
  });

  it("普通模式会话里不摆用量环，Code 模式仍保留", () => {
    const cairn = renderToStaticMarkup(<Composer {...composerBase} desktopMode="cairn" />);
    const code = renderToStaticMarkup(<Composer {...composerBase} desktopMode="code" />);
    expect(cairn).not.toContain('class="usage-ring"');
    expect(code).toContain('class="usage-ring"');
  });

  it("普通模式工具菜单不列终端，文件和浏览器仍在", () => {
    expect(toolPanesFor("cairn")).toEqual(["file", "browser"]);
    expect(toolPanesFor("code")).toEqual(["file", "terminal", "browser"]);
    const html = renderToStaticMarkup(
      <WorkbenchTools
        hasSession
        paneTabs={[]}
        fileCount={0}
        inspectorOpen={false}
        pluginSidebarOpen={false}
        focusMode={false}
        desktopMode="cairn"
        onOpenPane={() => undefined}
        onToggleInspector={() => undefined}
        onTogglePluginSidebar={() => undefined}
        onToggleFocusMode={() => undefined}
      />,
    );
    expect(html).toContain('aria-label="工作台工具"');
  });

  it("时间戳会话名显示成未命名作品，首条需求落下的标题原样显示", () => {
    expect(sessionDisplayTitle({ id: "会话 2026-12-23 21:00", title: "会话 2026-12-23 21:00" })).toBe(STR.sidebar.sessionEmptyTitle);
    expect(sessionDisplayTitle({ id: "会话 2026-12-23 21:00:01 #2" })).toBe(STR.sidebar.sessionEmptyTitle);
    expect(sessionDisplayTitle({ id: "会话 2026-12-23 21:00", title: "做一页介绍自己的网页" })).toBe("做一页介绍自己的网页");
  });

  it("首次使用说明改成作品区内改文件可撤回，命令仍先问", () => {
    expect(STR.onboarding.pointReview).toContain("命令");
    expect(STR.onboarding.pointReview).not.toContain("写文件和执行命令前默认先询问你");
    expect(STR.onboarding.modeLead).toContain("命令");
  });
});
