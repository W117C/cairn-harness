// 首页工具栏品牌标（2026-11-07 第 1041 页；2026-11-20 ADR 0019 P3 首刀换钉）。
// 判据钉行为，不钉源码字符串：ADR 0019 1:1 单栏化（官方首屏真机对照 2026-11-19）把侧栏
// brandline 随头部行下架——品牌标只在标题栏，工作区无会话时中栏恒补一枚，同屏恰好一处。
import { afterEach, describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { renderAppToolbar } from "../src/renderer/panes/AppToolbar";
import { setLocale } from "../src/renderer/state/locale";

type ToolbarDeps = Parameters<typeof renderAppToolbar>[0];

const deps: ToolbarDeps = {
  settingsOpen: false,
  activeId: null,
  activeWorkspace: null,
  activeProjectLabel: null,
  barRenaming: null,
  setBarRenaming: () => undefined,
  sessions: [],
  renameSessionById: async () => undefined,
  sessionTitle: "",
  goalTrace: null,
  dismissedGoals: new Map<string, number>(),
  goalAct: () => undefined,
  activeIdRef: { current: null },
  activeWorkspaceRef: { current: null },
  setDismissedGoals: () => undefined,
  outlineTurns: [],
  outlineOpen: false,
  setOutlineOpen: () => undefined,
  paneTabs: [],
  onOpenPane: () => undefined,
  inspectorOpen: false,
  onToggleInspector: () => undefined,
  fileCount: 0,
  pluginSidebarOpen: false,
  togglePluginSidebar: () => undefined,
  focusMode: false,
  toggleFocusMode: () => undefined,
};

afterEach(() => setLocale("zh-CN"));

describe("SessionHeader 首页标题装配", () => {
  it("工作区无会话 ⇒ 标题由 SessionHeader 单点渲染，AppToolbar 不重复品牌", () => {
    const html = renderToStaticMarkup(<>{renderAppToolbar(deps).toolbarCenter}</>);
    expect(html).toBe("");
    expect(deps.activeId).toBeNull();
  });

  it("GoalChip 与工作状态进入同一详情槽，Outline 仍是直接会话工具", () => {
    const toolbar = renderAppToolbar({
      ...deps,
      activeId: "s1",
      activeWorkspace: "/w",
      activeProjectLabel: "W",
      sessionTitle: "修登录",
      goalTrace: { spec: { objective: "完成登录修复", maxTurns: 8, maxUsd: 0 }, turn: 1, stopped: null, paused: null, at: 3 },
      running: true,
      phaseLabel: "执行工具",
      elapsedSec: 12,
      runSteps: 3,
      todos: { total: 2, done: 1, items: [{ text: "复现登录失败", state: "done" }, { text: "修复并验证", state: "pending" }] },
      outlineTurns: [{ round: 1, text: "定位" }, { round: 2, text: "修复" }],
    });
    // ADR 0021：顶栏不再有目标胶囊 / 运行状态胶囊（它们只在输入区上方那条里），
    // 只剩一枚「在跑」小点。旧断言读的 toolbarAside 已随那两条胶囊一起下架。
    expect("toolbarAside" in toolbar).toBe(false);
    const right = renderToStaticMarkup(<>{toolbar.toolbarRight}</>);
    expect(right).toContain('data-header-running="true"');
    expect(right).not.toContain("tb-workpill");
    expect(right).not.toContain("goal-chip");
    expect(right).not.toContain("完成登录修复");
    expect(right).not.toContain("1/2");
  });

  it("英文运行时翻译重命名、工作区、目录与演示入口", () => {
    setLocale("en-US");
    const base = { ...deps, activeId: "s1", activeWorkspace: "/w", activeProjectLabel: "Workspace", sessionTitle: "Fix login", onSelectProject: () => undefined };
    const renaming = renderToStaticMarkup(<>{renderAppToolbar({ ...base, barRenaming: { id: "s1", text: "Fix login" } }).toolbarCenter}</>);
    expect(renaming).toContain('aria-label="Rename session"');
    const context = renderToStaticMarkup(<>{renderAppToolbar(base).toolbarContext}</>);
    // 2026-12-06：顶栏项目芯片从只读 span 升级为下拉，aria 跟选择器同一份词表。
    expect(context).toContain('aria-label="Choose session project"');
    expect(context).toContain('aria-haspopup="menu"');
    expect(context).toContain("Workspace");
    const title = renderToStaticMarkup(<>{renderAppToolbar(base).toolbarCenter}</>);
    expect(title).toContain('title="Fix login · Click or press F2 to rename"');
    const right = renderToStaticMarkup(<>{renderAppToolbar({ ...base, outlineTurns: [{ round: 1, text: "one" }, { round: 2, text: "two" }], demo: true }).toolbarRight}</>);
    // ADR 0021：轮次大纲从顶栏常驻按钮收进 ⋮ 菜单；顶栏只留 改动 / 终端 / 右栏 / ⋮。
    expect(right).not.toContain('aria-label="Conversation outline"');
    expect(right).toContain('data-header-quick="changes"');
    expect(right).toContain('data-header-quick="terminal"');
    expect(right).toContain('data-header-quick="inspector"');
    expect(right).not.toContain('data-header-quick="outline"');
    // 2026-12-03 业主 E 条：顶栏不再画演示胶囊（演示状态只由输入框的模型胶囊体现）。
    expect(right).not.toContain("演示模式");
    expect(right).not.toContain('title="Conversation outline (jump to any turn)"');
    // 演示的说明文案不再由顶栏承担（它随胶囊一起下架），但仍必须在中英两版里可用。
    expect(right).not.toContain("Demo responses are prerecorded");
  });

  it("会话内 ⇒ 中栏是会话名，不再印品牌", () => {
    const html = renderToStaticMarkup(
      <>{renderAppToolbar({ ...deps, activeId: "s1", activeWorkspace: "/w", activeProjectLabel: "W", sessionTitle: "修左栏" }).toolbarCenter}</>,
    );
    expect(html).not.toContain("tb-brand");
  });
});
