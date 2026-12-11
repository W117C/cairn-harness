import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuickStarts } from "../src/renderer/p2/QuickStarts";
import { NewSessionHome } from "../src/renderer/components/NewSessionHome";
import { SessionHeader } from "../src/renderer/components/SessionHeader";
import { readAppSurface, readAppShell, readRendererFile } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const appSrc = readAppSurface();
const shellSrc = readAppShell();
const css = read("../src/renderer/styles.css");

describe("QuickStarts（P2 保留组件）", () => {
  it("建议在场、按序、保持无编号行", () => {
    const items = ["继续上次：修登录页", "帮我看看这 3 个没提交的改动", "跑一遍测试，把失败修到绿"];
    const h = renderToStaticMarkup(<QuickStarts items={items} firstRunSub={null} onPick={() => undefined} />);
    expect(h).toContain('class="empty-below"');
    expect((h.match(/class="start"/g) ?? []).length).toBe(3);
    const qs = [...h.matchAll(/class="start-q">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(qs).toEqual(items);
    expect(h).not.toContain('class="start-n"');
    expect(h).not.toMatch(/>0[1-9]</);
    expect(h).not.toContain('class="pill"');
  });

  it("快捷动作保持一条阅读序列，整行可点且 hover 才露箭头", () => {
    const h = renderToStaticMarkup(<QuickStarts items={["理解项目", "运行项目", "制定计划"]} firstRunSub={null} onPick={() => undefined} />);
    expect((h.match(/class="start-icon"/g) ?? []).length).toBe(3);
    expect(css).toMatch(/\.starts\s*{[^}]*display:\s*flex/s);
    expect(css).toMatch(/\.starts\s*{[^}]*flex-direction:\s*column/s);
    expect(css).toMatch(/\.start\s*{[^}]*grid-template-columns:\s*22px minmax\(0, 1fr\) 16px/s);
    expect(css).not.toMatch(/\.starts\s*{[^}]*border-top/s);
    expect(css).not.toMatch(/\.start\s*{[^}]*border-bottom/s);
    expect(css).toMatch(/\.start\s*{[^}]*border-radius:\s*var\(--radius-sm\)/s);
    expect(css).toContain(".start:hover .start-go");
  });

  it("副标题条件：null 不渲染；给了就渲染", () => {
    const none = renderToStaticMarkup(<QuickStarts items={["a"]} firstRunSub={null} onPick={() => undefined} />);
    expect(none).not.toContain("empty-sub");
    const subtitle = "P2 subtitle";
    const withSub = renderToStaticMarkup(<QuickStarts items={["a"]} firstRunSub={subtitle} onPick={() => undefined} />);
    expect(withSub).toContain('class="empty-sub"');
    expect(withSub).toContain(subtitle);
  });
});

describe("P1 首页接线", () => {
  it("使用 NewSessionHome，首页不挂载 greeting、QuickStarts、EmptyContext 或最近会话", () => {
    expect(appSrc).toContain("<NewSessionHome");
    const home = renderToStaticMarkup(<NewSessionHome greeting="g" surfaceMode="code" />);
    expect(home).not.toContain('class="start"');
    expect(home).not.toContain("empty-context");
    expect(appSrc).not.toContain('className="empty-greet"');
    expect(appSrc).not.toContain('className="empty-recent"');
    expect(appSrc).not.toContain("greetingFor(new Date().getHours())");
  });

  it("工作区上下文只出现在会话内工具栏；首页项目选择仍走真实弹层", () => {
    expect(appSrc).not.toContain("workspaceLabel={");
    expect(appSrc).not.toContain('className="ctx-chip"');
    // 2026-12-06：顶栏项目芯片升级为下拉（ProjectPicker header 变体），仍用 tb-workspace 几何。
    expect(appSrc).toContain("<ProjectPicker");
    expect(appSrc).toContain('variant="header"');
    expect(readRendererFile("components/ProjectPicker.tsx")).toContain("tb-workspace tb-workspace-btn");
    expect(appSrc).toContain("<NewSessionHome");
    // 2026-12-01：首页卡片下架 ⇒ 项目弹层从首页容器里搬到了页面级，
    // chipRef 现在绑在弹层的定位锚容器上（定位翻转/限高 + 焦点归还都靠它）。
    expect(appSrc).toContain('ref={chipRef} className="chip-pop-anchor"');
  });

  it("会话名只出现在官方左标题区一处", () => {
    expect(appSrc).toContain('className="tb-title"');
    const rendered = renderToStaticMarkup(<SessionHeader title="修复登录" activeId="s1" showCodeTools onRename={() => undefined} titleContent={<button className="tb-title">修复登录</button>} />);
    expect((rendered.match(/class="tb-title"/g) ?? []).length, rendered).toBe(1);
    expect(appSrc).toContain('data-header-title="true"');
    expect(appSrc).toContain("STR.sessionHeader.newSession");
    expect(appSrc).not.toContain("tb-center");
    expect(appSrc).not.toContain("sidebarBrandVisible");
    expect(appSrc).not.toContain('className="side-brand"');
    expect(appSrc).not.toContain('className="chat-bar"');
  });

  it("项目弹层保留搜索、真实清单、AddProjectMenu 与键盘导航", () => {
    expect(appSrc).toContain("chip-search");
    expect(appSrc).toContain("STR.empty.searchProjects");
    expect(appSrc).toContain("listProjects({ includeRemoved: true, recentFirst: true })");
    expect(appSrc).toContain("<AddProjectMenu");
    expect(appSrc).toContain("STR.empty.dropHint");
    expect(appSrc).toContain("onClick={() => { selectProject(p); }}");
    expect(appSrc).toContain("handleAddProject(project.path)");
    expect(appSrc).toContain("menuNavIndex(e.key, current, items.length)");
  });

  it("空屏只保留 composer-zone 测量与 reduced-motion 下沉动画", () => {
    expect(shellSrc).toContain("composerZoneRef");
    expect(shellSrc).toContain("prevEmptyRect");
    expect(shellSrc).toContain("if (appMotionReduced()) return;");
    expect(shellSrc).toContain("duration: 200");
    expect(shellSrc).toContain("el.animate(");
    expect(shellSrc).not.toContain("emptyData");
    expect(shellSrc).not.toContain("emptyCache");
  });
});

describe("项目选择弹层方向与焦点", () => {
  it("chip 弹层向上开并自称对话框", () => {
    expect(appSrc).toMatch(/<Popover\s+open=\{chipOpen\}\s+up\s+className="chip-pop"/);
    expect(appSrc).toMatch(/<Popover\s+open=\{chipOpen\}\s+up\s+className="chip-pop"\s+id="project-picker"\s+role="dialog"/);
  });

  it("关闭后把焦点归还触发按钮（2026-12-01：触发点从首页卡片搬到了 composer 的「全部项目…」）", () => {
    // 触发按钮由 composer 的环境下拉「全部项目…」项提供 ⇒ Composer 把按钮元素传出来。
    expect(appSrc).toContain("onOpenProjectBrowser={(trigger) => { chipTriggerRef.current = trigger; openChipPopover(); }}");
    expect(appSrc).toContain("chipTriggerRef.current = trigger");
    expect(appSrc).toContain('row?.querySelector<HTMLInputElement>(".chip-search")?.focus()');
    expect(appSrc).toContain("if (lost) chipTriggerRef.current?.focus();");
    // 弹层的定位容器必须带 chipRef —— 弹层从首页容器里搬出来后，定位/限高靠它。
    expect(appSrc).toContain('ref={chipRef} className="chip-pop-anchor"');
    // 旧接线不许复活（首页卡片已下架，没有「选择环境」卡片按钮了）。
    expect(appSrc).not.toContain("pickerTriggerRef={chipTriggerRef}");
    expect(appSrc).not.toContain("onPickerTrigger={rememberChipTrigger}");
  });
});
