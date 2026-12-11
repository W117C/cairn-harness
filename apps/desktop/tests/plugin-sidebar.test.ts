// 原「mod 侧栏（独立第四列）」判卷。ADR 0021 把插件面板并入右栏的「插件」临时页，
// 第四列整个下架；本文件改写为**新主场**的断言——不是把用例删掉换空断言。
//
// 逐条对应（旧 → 新）：
//   · App 接线：localStorage 持久化 + ⌘⌥M + 条件渲染 <PluginSidebar>
//     → 持久化键仍在；开合改为「开右栏并切到插件页」；不再渲染第四列。
//   · 侧栏组件复用 PluginSurface + 关闭按钮
//     → 面板由 PaneDock 的 plugins 页渲染同一个 PluginSurface（同一个组件，不再有第二份壳）。
//   · Esc 优先关闭侧栏 + 关闭时写回 localStorage
//     → Esc 关闭插件页（并把右栏退回默认页）；写盘仍在同一条 effect。
//   · 宽度可拖 / 280–420 持久化
//     → 不再有独立宽度：宽度就是右栏的比例宽（一条真相）。
//   · 窄窗覆盖层点外部收起
//     → 覆盖层/点外部是右栏自己的事，不再有第二套。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const read = (...parts: string[]): string => readFileSync(join(__dirname, "..", "src", "renderer", ...parts), "utf8");

describe("插件面板 = 右栏「插件」临时页", () => {
  it("第四列已删：组件不在、App 不再渲染、CSS 不再有那一列", () => {
    const app = readAppSurface();
    expect(app).not.toContain("<PluginSidebar");
    expect(app).not.toContain("components/PluginSidebar");
    expect(app).not.toContain("mod-sidebar");
    const css = read("styles.css");
    expect(css).not.toContain(".mod-sidebar {");
    expect(css).not.toContain(".mod-sidebar-resize");
    expect(css).toContain(".shell { display: grid; grid-template-columns: auto minmax(0, 1fr);");
  });

  it("开关走右栏：打开 = 露出右栏并选中插件页，关闭退回默认页", () => {
    const app = readAppSurface();
    expect(app).toContain('setActiveRightTab("plugins")');
    expect(app).toContain("const togglePluginSidebar");
    expect(app).toContain("if (activeRightTab === \"plugins\") setActiveRightTab(RIGHT_DEFAULT_TAB);");
    // 打开时必须露右栏：只切页签而不展开 = 点了没反应。
    expect(app).toContain("setPluginSidebarOpen(true);\n    setActiveRightTab(\"plugins\");\n    revealInspector();");
  });

  it("状态持久化仍在：重启后插件页不复活也不丢失", () => {
    const app = readAppSurface();
    expect(app).toContain('localStorage.getItem("cairn.pluginSidebar")');
    expect(app).toContain('localStorage.setItem("cairn.pluginSidebar", pluginSidebarOpen ? "1" : "0")');
    expect(app).toContain("setPluginSidebarOpen(false)");
  });

  it("Esc 在覆盖层让路之后、仅当插件页此刻在前台可见时关掉它", () => {
    const app = readAppSurface();
    const overlayIdx = app.indexOf("if (h.inspectorOverlay) { e.preventDefault(); h.toggleInspector(); return; }");
    const pluginBranch = 'if (h.pluginSidebarOpen && !h.inspectorCollapsed && h.activeRightTab === "plugins") { e.preventDefault(); h.closePluginSidebar(); return; }';
    const pluginIdx = app.indexOf(pluginBranch);
    expect(overlayIdx).toBeGreaterThan(-1);
    expect(pluginIdx).toBeGreaterThan(overlayIdx);
  });

  it("入口仍在 ⋮ 菜单，且指向右栏面板而不是已删除的第四列", () => {
    const tools = read("components", "WorkbenchTools.tsx");
    expect(tools).toContain('aria-controls="context-right-pane"');
    expect(tools).not.toContain("mod-sidebar");
    expect(tools).toContain("checked={props.pluginSidebarOpen}");
    expect(tools).toContain("onCheckedChange={props.onTogglePluginSidebar}");
    expect(read("components", "context", "ContextPane.tsx")).toContain('id="context-right-pane"');
  });

  it("面板仍是同一个 PluginSurface（右栏里的 plugins 页）", () => {
    const dock = read("components", "PaneDock.tsx");
    expect(dock).toContain('{kind === "plugins" && <PluginSurface');
    expect(dock).toContain("className=\"mod-plugin-surface\"");
    // 窄栏压缩样式仍在（右栏也是 340–420 的窄容器）。
    expect(read("styles.css")).toContain(".mod-plugin-surface .ui-page-head { display: none; }");
  });

  it("命令行可「填入」到 Composer，不直接发送", () => {
    const app = readAppSurface();
    const page = read("components", "PluginsPane.tsx");
    const dock = read("components", "PaneDock.tsx");
    expect(app).toContain("const fillPluginCommand");
    expect(app).toContain("setInjectedText(`/${invoke.replace");
    expect(page).toContain("STR.pluginSurface.fill");
    // 通道：右栏 → PaneDock → PluginSurface.onInvoke，一处转发。
    expect(app).toContain("onPluginInvoke={deps.fillPluginCommand}");
    expect(dock).toContain("onInvoke: props.onPluginInvoke");
  });

  it("同屏只有一个内容区：右栏不再有第二个 PaneDock", () => {
    const inspector = read("panes", "WorkbenchInspector.tsx");
    expect(inspector).not.toContain("pane-dock-zone");
    expect(inspector).not.toContain("externalTabs");
    expect(inspector).toContain("RIGHT_PANE_KINDS");
    expect(inspector).toContain("tempTabs={tempTabs}");
    // 临时页集合来自 skeleton 契约，不是组件里手写的一份。
    expect(inspector).toContain("RIGHT_TEMP_TABS");
  });

  it("关掉临时页 = 关掉那个窗格，并退回默认页", () => {
    const inspector = read("panes", "WorkbenchInspector.tsx");
    expect(inspector).toContain("const closeRightTempTab");
    expect(inspector).toContain('if (kind === "plugins") deps.closePluginSidebar();');
    expect(inspector).toContain("if (rightTabForPane(kind) === activeRightTab) setActiveRightTab(RIGHT_DEFAULT_TAB);");
  });

  it("没有第二套宽度真相：插件页不再有自己的宽度状态", () => {
    const app = readAppSurface();
    expect(app).not.toContain("pluginSidebarWidth");
    expect(app).not.toContain("cairn.pluginSidebarWidth");
    expect(app).toContain("persistInspectorRatio");
  });
});
