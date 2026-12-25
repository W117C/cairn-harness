// mod 侧栏（G1 覆盖式首版，2026-10-21）：⌘⌥M 开合，最小 280px，复用 PluginSurface。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const read = (...parts: string[]): string => readFileSync(join(__dirname, "..", "src", "renderer", ...parts), "utf8");

describe("mod 侧栏", () => {
  it("App 接线：状态持久化 + ⌘⌥B + 统一右栏 plugins 标签页", () => {
    const app = readAppSurface();
    expect(app).toContain('localStorage.setItem("cairn.pluginSidebar", paneTabs.includes("plugins") ? "1" : "0")');
    expect(app).toContain("h.togglePluginSidebar()");
    expect(app).toContain('kind === "plugins"');
    expect(app).toContain("onInvokePlugin={fillPluginCommand}");
    expect(app).toContain('aria-label="插件侧栏"');
    expect(app).toContain('aria-controls="pane-plugins"');
    expect(app).toContain('checked={props.pluginSidebarOpen}');
    expect(app).toContain('onCheckedChange={props.onTogglePluginSidebar}');
    expect(app).toContain('onTogglePluginSidebar={togglePluginSidebar}');
  });

  it("统一右栏 plugins 标签页复用 PluginSurface，并有关闭按钮", () => {
    const dock = read("components", "PaneDock.tsx");
    expect(dock).toContain('id="pane-plugins"');
    expect(dock).toContain("<PluginSurface");
    expect(dock).toContain("onInvoke: props.onInvokePlugin");
    expect(dock).toContain("props.onClose(kind)");
    expect(dock).toContain("关闭${PANE_META[kind].label}窗格");
  });

  it("Esc 优先关闭侧栏，且关闭时写回 localStorage", () => {
    const app = readAppSurface();
    expect(app).toContain("if (h.pluginSidebarOpen) { e.preventDefault(); h.closePluginSidebar(); return; }");
    expect(app).toContain('localStorage.setItem("cairn.pluginSidebar", paneTabs.includes("plugins") ? "1" : "0")');
    expect(app).toContain('closePane("plugins")');
  });

  it("命令行可「填入」到 Composer，不直接发送", () => {
    const app = readAppSurface();
    const page = read("components", "PluginsPane.tsx");
    expect(app).toContain("const fillPluginCommand");
    expect(app).toContain("setInjectedText(`/${invoke.replace");
    expect(page).toContain("STR.pluginSurface.fill");
  });

  it("统一右栏宽度可调（320–650）并持久化", () => {
    const app = readAppSurface();
    const inspector = read("panes", "workbench-inspector.tsx");
    expect(app).toContain('localStorage.getItem("cairn.inspector.width")');
    expect(app).toContain('localStorage.setItem("cairn.inspector.width"');
    expect(inspector).toContain("<Separator className=\"pane-handle\" aria-label=\"调整检查器宽度\" />");
    expect(inspector).toContain("minSize={320}");
    expect(inspector).toContain("maxSize={650}");
  });

  it("窄窗覆盖层点遮罩收起，宽窗不抢点击", () => {
    const inspector = read("panes", "workbench-inspector.tsx");
    const css = read("styles.css");
    expect(inspector).toContain('className="panel-shade"');
    expect(inspector).toContain("onClick={closeInspectorAndRestoreFocus}");
    expect(css).toContain(".panel-shade");
    expect(css).toContain("@media (max-width: 1120px)");
  });

  it("统一右栏 plugins 面板位于主布局内且保留窄窗断点", () => {
    const css = read("styles.css");
    expect(css).toContain(".mod-plugin-surface .page-frame");
    expect(css).toContain(".shell { display: grid; grid-template-columns: auto minmax(0, 1fr) auto;");
    expect(css).toContain("@media (max-width: 1120px)");
    expect(css).toContain("position: fixed; top: var(--titlebar-height); right: 0; bottom: 0; z-index: 70;");
  });
});
