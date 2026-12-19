import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { TitleBar } from "../src/renderer/components/TitleBar";
import { readAppSurface } from "./helpers/app-surface";

const CSS = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");

const navigation = { mode: "code" as const, back: undefined, forward: undefined, switchMode: () => undefined };
const html = renderToStaticMarkup(
  <TitleBar navigation={navigation}
    sidebarCollapsed={false}
    onToggleSidebar={() => undefined}
    center={<button className="tb-title" aria-keyshortcuts="F2">你好</button>}
    aside={<span className="goal-chip">目标</span>}
    right={<button className="iconbtn sm" aria-label="进入专注模式">◎</button>}
    context={<span className="tb-workspace">cairn · 本地</span>}
  />,
);

describe("统一工具栏 · 结构", () => {
  it("系统窗口按钮、折叠、历史和双模式在标题前，工作区不与展开的项目列表重复", () => {
    expect(html).toContain('class="tb-left"');
    expect(html).toContain('class="traffic"');
    expect(html).not.toContain('class="tb-workspace"');
    const labels = ["折叠侧栏", "后退", "前进", "Cairn", "Code", "tb-center"];
    const indices = labels.map(label => html.indexOf(label));
    expect(indices[0]).toBeGreaterThan(-1);
    expect(indices).toEqual([...indices].sort((a,b) => a-b));
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  });

  it("标题紧接侧栏，伸缩时保留省略号和面板操作", () => {
    expect(html).toContain('class="tb-center"');
    expect(html).not.toContain('class="tb-lead"');
    expect(html).not.toContain('class="tb-trail"');
    expect(CSS).toMatch(/\.tb-center\s*\{[^}]*flex: 1 1 auto;[^}]*min-width: 0;/);
    expect(CSS).toMatch(/\.tb-title-slot\s*\{[^}]*flex: 0 1 auto;[^}]*overflow: hidden;/);
    expect(CSS).toMatch(/\.tb-title\s*\{[^}]*text-overflow: ellipsis;/);
  });

  it("会话名在中栏主体槽里，目标芯片住右翼（芯片不挤偏标题）", () => {
    const slot = html.indexOf('class="tb-title-slot"');
    const name = html.indexOf('class="tb-title"');
    const chip = html.indexOf('class="goal-chip"');
    expect(slot).toBeGreaterThan(-1);
    expect(name).toBeGreaterThan(slot);
    expect(chip).toBeGreaterThan(name);
  });

  it("焦点序：侧栏开关 → 会话名 → 右组（DOM 序即 Tab 序，不靠 tabindex 倒序）", () => {
    const toggle = html.indexOf("折叠侧栏");
    const slot = html.indexOf("tb-title-slot");
    const right = html.indexOf('class="tb-right"');
    expect(toggle).toBeLessThan(slot);
    expect(slot).toBeLessThan(right);
  });
});

describe("统一工具栏 · 拖拽区与可交互件", () => {
  it("工具栏里的 input/button 一律 no-drag（拖拽区里的输入框打不了字）", () => {
    expect(CSS).toMatch(/\.titlebar button,\s*\.titlebar input\s*\{\s*-webkit-app-region:\s*no-drag;/);
  });

  it("中栏带本体不接管指针（工具栏拖拽区照旧覆盖中栏），可交互件各自接管", () => {
    expect(CSS).toMatch(/\.tb-center\s*\{[^}]*pointer-events:\s*none;/s);
    expect(CSS).toMatch(/\.tb-center \.tb-title,\s*\.tb-center \.tb-rename,\s*\.tb-center \.goal-chip\s*\{\s*pointer-events:\s*auto;/s);
  });

  it("标题栏与侧栏共用宽度，设置页和工作区共用顶栏高度", () => {
    const tokens = readFileSync(new URL("../src/renderer/tokens.css", import.meta.url), "utf8");
    expect(tokens).toContain("--titlebar-height: 44px;");
    expect(CSS).toContain("grid-template-rows: var(--titlebar-height) minmax(0, 1fr)");
    expect(CSS).toMatch(/\.tb-left:has\(\.desktop-mode\)\s*\{[^}]*width: var\(--sidebar-width\)/);
    expect(CSS).toMatch(/\.side-wrap\s*\{[^}]*width: var\(--sidebar-width\)/);
  });
});

describe("设置页返回（2026-10-21，评审后修正）", () => {
  const app = readAppSurface();
  const panel = readFileSync(fileURLToPath(new URL("../src/renderer/components/SettingsPanel.tsx", import.meta.url)), "utf8");

  it("设置打开时工具栏只留 chrome：不摆侧栏开关、也不摆工具栏返回", () => {
    const hidden = renderToStaticMarkup(
      <TitleBar navigation={navigation}
        sidebarCollapsed={false}
        onToggleSidebar={() => undefined}
        showToggle={false}
        center={<span className="tb-brand">设置</span>}
      />,
    );
    expect(hidden).not.toContain("折叠侧栏");
    expect(hidden).not.toContain("展开侧栏");
    expect(hidden).not.toContain("tb-back");
    expect(app).toContain("showToggle={!settingsOpen}");
    expect(app).not.toContain("onBack:");
    expect(CSS).not.toMatch(/\.tb-back\s*{/);
  });

  it("返回在 ModalSurface 内部（工具栏是 sibling，会被 isolateOutside 标成 inert）", () => {
    expect(panel).toContain('className="sp-back"');
    expect(panel).toContain('aria-label={STR.settingsPanel.closeAria}');
    // 返回按钮必须出现在 <ModalSurface> 与 </ModalSurface> 之间
    const surface = panel.indexOf("<ModalSurface");
    const close = panel.indexOf('className="sp-back"');
    const end = panel.indexOf("</ModalSurface>");
    expect(close).toBeGreaterThan(surface);
    expect(close).toBeLessThan(end);
    expect(CSS).toMatch(/\.sp-back\s*{[^}]*border:/s);
  });

  it("设置导航选中图标不再用品牌色（中性用色法）", () => {
    expect(CSS).toMatch(/\.sp-nav-item\.on \.sp-ni-ico\s*{[^}]*text-000/s);
  });
});
