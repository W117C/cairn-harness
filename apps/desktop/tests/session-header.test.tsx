import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { SessionHeader, commitHeaderRename } from "../src/renderer/components/SessionHeader";
import { GoalChip } from "../src/renderer/components/GoalChip";
import { WorkProgressStrip } from "../src/renderer/components/WorkProgressStrip";
import { setLocale } from "../src/renderer/state/locale";
import { forbiddenWallpaperModuleReferences, readAppSurface, readAppSurfaceExcept, readRendererFile } from "./helpers/app-surface";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const headerCss = read("../src/renderer/components/session-header.css");

afterEach(() => setLocale("zh-CN"));

const html = renderToStaticMarkup(<SessionHeader
  title="修复登录"
  activeId="s1"
  showCodeTools
  onRename={() => undefined}
  onOpenTerminal={() => undefined}
  onOpenFiles={() => undefined}
/>);

describe("官方 SessionHeader", () => {
  it("标题左对齐且先于工具，没有居中带", () => {
    expect(html).toContain('data-session-header="true"');
    expect(html).toContain('data-cds="Toolbar"');
    expect(html).toContain('data-header-title="true"');
    expect(html).not.toContain("tb-center");
    expect(html).not.toContain("tb-lead");
    expect(html).not.toContain("tb-trail");
    expect(html.indexOf("修复登录")).toBeLessThan(html.indexOf('data-header-tools="true"'));
    expect(html).toContain('aria-label="打开终端"');
    expect(html).toContain('aria-label="打开文件"');
    expect(html).toContain('aria-keyshortcuts="F2"');
  });

  it("Code 模式只把终端/文件留作主图标，Changes 与布局操作进溢出", () => {
    expect(html).toContain('data-code-tool="terminal"');
    expect(html).toContain('data-code-tool="file"');
    expect(html).not.toContain('data-workbench-changes="true"');
    const chat = renderToStaticMarkup(<SessionHeader title="修复登录" activeId="s1" showCodeTools={false} onRename={() => undefined} />);
    expect(chat).not.toContain('aria-label="打开终端"');
    expect(chat).not.toContain('aria-label="打开文件"');
    expect(chat).not.toContain('data-code-tool="terminal"');
    expect(chat).not.toContain('data-code-tool="file"');
    expect(chat).not.toContain('data-workbench-changes="true"');
    expect(chat).toContain('aria-keyshortcuts="F2"');
  });

  it("新任务显示本地化主页标题与 Cairn 标，不提供重命名", () => {
    const home = renderToStaticMarkup(<SessionHeader title="ignored" activeId={null} showCodeTools={false} onRename={() => undefined} />);
    expect(home).toContain("新任务");
    expect(home).toContain("tb-brand");
    expect(home).toContain("cairn-mark");
    expect(home).not.toContain("tb-title");
    expect(home).not.toContain("aria-keyshortcuts=\"F2\"");
    expect(home).not.toContain("ignored");
  });

  it("重命名提交绑定 id，空值/未变 no-op，Escape 与 blur 语义保留", () => {
    const calls: Array<[string, string]> = [];
    const rename = (id: string, name: string): void => { calls.push([id, name]); };
    let ended = 0;
    const done = (): void => { ended += 1; };
    expect(commitHeaderRename({ id: "s1", text: "  新标题  ", originalTitle: "旧标题", onRename: rename, onDone: done })).toBe(true);
    expect(commitHeaderRename({ id: "s1", text: "  ", originalTitle: "旧标题", onRename: rename, onDone: done })).toBe(false);
    expect(commitHeaderRename({ id: "s1", text: "旧标题", originalTitle: "旧标题", onRename: rename, onDone: done })).toBe(false);
    expect(calls).toEqual([["s1", "新标题"]]);
    expect(ended).toBe(3);
    const src = readRendererFile("panes/AppToolbar.tsx");
    expect(src).toContain('e.key === "Escape"');
    expect(src).toContain("onBlur={() => {");
    expect(src).toContain("!isCompositionEnter(e, null)");
    expect(src).toContain("onRename: renameSessionById");
    expect(src).toContain("id: barRenaming.id");
  });

  it("英文运行时同时翻译侧栏 chrome 与详情中的目标/工作状态", () => {
    setLocale("en-US");
    const expanded = renderToStaticMarkup(<SessionHeader title="Fix login" activeId="s1" showCodeTools={false} onRename={() => undefined} />);
    expect(expanded).toContain('aria-label="Collapse sidebar"');
    const collapsed = renderToStaticMarkup(<SessionHeader title="Fix login" activeId="s1" showCodeTools={false} sidebarCollapsed onRename={() => undefined} />);
    expect(collapsed).toContain('aria-label="Expand sidebar"');
    const details = renderToStaticMarkup(<SessionHeader
      title="Fix login"
      activeId="s1"
      showCodeTools={false}
      onRename={() => undefined}
      details={<>
        <GoalChip trace={{ spec: { objective: "Ship login fix", maxTurns: 8, maxUsd: 0 }, turn: 1, stopped: null, paused: null, at: 3 }} onPause={() => undefined} onResume={() => undefined} onClear={() => undefined} onDismiss={() => undefined} />
        {/* ADR 0021：运行状态胶囊已下架，读数只在进度条里；详情弹层仍要能装下它。 */}
        <WorkProgressStrip running elapsedSec={12} steps={3} todos={{ total: 1, done: 0, items: [{ text: "Verify login", state: "pending" }] }} goalVisible={false} goalTrace={null} onPauseGoal={() => undefined} onResumeGoal={() => undefined} onClearGoal={() => undefined} onDismissGoal={() => undefined} />
      </>}
    />);
    expect(details).toContain('aria-label="Goal actions"');
    expect(details).toContain("1/8 turns");
    expect(details).toContain('aria-label="Process"');
    expect(details).toContain("Verify login");
  });

  it("非聊天页显示品牌 chrome，不泄露活动会话改名入口", () => {
    const page = renderToStaticMarkup(<SessionHeader title="技能" activeId="s1" showCodeTools={false} pageMode onRename={() => undefined} />);
    expect(page).toContain("Cairn");
    expect(page).not.toContain("技能");
    expect(page).not.toContain("aria-keyshortcuts=\"F2\"");
    expect(page).not.toContain('data-header-tools="true"');
  });

  it("设置页只留 chrome，不摆会话操作或侧栏开关", () => {
    const settings = renderToStaticMarkup(<SessionHeader title="设置" activeId={null} showCodeTools={false} showToggle={false} settingsOpen onRename={() => undefined} />);
    expect(settings).toContain("设置");
    expect(settings).not.toContain("折叠侧栏");
    expect(settings).not.toContain("展开侧栏");
    expect(settings).not.toContain('data-header-tools="true"');
  });
});

describe("SessionHeader 几何与拖拽", () => {
  it("42px 实色不透明紧凑主壳，所有交互子件 no-drag", () => {
    expect(headerCss).toContain("--session-header-height: 42px;");
    expect(headerCss).toMatch(/\.session-header\s*\{[^}]*height:\s*var\(--session-header-height\)/s);
    expect(headerCss).toMatch(/\.session-header\s*\{[^}]*background:\s*hsl\(var\(--shell-canvas\)\)/s);
    expect(headerCss).toMatch(/\.session-header\s*\{[^}]*backdrop-filter:\s*none/s);
    expect(headerCss).toMatch(/\.session-header button,\s*\.session-header input\s*\{[^}]*-webkit-app-region:\s*no-drag/s);
    expect(headerCss).not.toMatch(/backdrop-filter:\s*blur/);
    expect(headerCss).not.toContain("--cw-");
    expect(headerCss).not.toContain(".tb-center");
  });

  it("所有依赖头高的主壳覆盖层共用同一几何事实源", () => {
    const styles = readRendererFile("styles.css");
    const plugins = readRendererFile("components/plugins/plugins.css");
    for (const css of [styles, plugins]) {
      expect(css).not.toMatch(/(?:top|inset):\s*38px/);
      expect(css).toContain("var(--session-header-height)");
    }
    expect(headerCss).toContain("max-height: min(560px, calc(100vh - var(--session-header-height) - 20px));");
  });

  // 2026-12-02：同上 —— 读整个 app 面，并发下 5s 不够（单跑 ~715ms）。
  it("主壳严格实色，没有 wallpaper/vibrancy 运行入口", { timeout: 20_000 }, () => {
    const wallpaper = readRendererFile("state/wallpaper.ts");
    expect(wallpaper).toContain("export function wallpaperViewOf");
    expect(wallpaper).toContain("export function useWallpaperFailed");
    const app = readAppSurfaceExcept(["state/wallpaper.ts"]);
    expect(forbiddenWallpaperModuleReferences(app)).toEqual([]);
    expect(app).not.toContain("<WallpaperLayer");
    const entry = readRendererFile("main.tsx");
    const imports = [...entry.matchAll(/import "([^"]+\.css)";/g)].map((m) => m[1]);
    expect(imports.indexOf("./codex-palette.css")).toBe(0);
    expect(imports.indexOf("./components/session-header.css")).toBeLessThan(imports.indexOf("./cairn-theme.css"));
    expect(imports.at(-1)).toBe("./cairn-theme.css");
  });

  it("WorkbenchView 使用真实 surfaceMode 缝，TitleBar 已退役", () => {
    const app = readAppSurface();
    expect(app).toContain("<SessionHeader");
    expect(app).toContain("showCodeTools={false}");
    expect(app).not.toContain('codeMode={surfaceMode');
    expect(app).not.toContain("<ComposerDeveloperToolsMenu");
    expect(app).toContain("onSurfaceModeChange={deps.selectSurfaceMode}");
    expect(app).toContain("surfaceMode,");
    expect(app).toContain('pageMode={destination !== "chat"}');
    expect(app).not.toContain("<TitleBar");
    expect(app).not.toContain("tb-center");
    expect(app).not.toContain("className=\"titlebar\"");
  });

  it("详情关闭回调稳定，父层重渲染不会重挂 dismiss effect", () => {
    const header = readRendererFile("components/SessionHeader.tsx");
    expect(header).toContain("const close = useCallback(() => setOpen(false), []);");
    expect(header).toContain("usePopoverDismiss(open, close, rootRef, triggerRef);");
  });

  it("详情弹层右对齐优先并带横向视口夹取，图标区分于工具菜单", () => {
    expect(headerCss).toContain(".pop.down.sh-details-pop");
    expect(headerCss).toContain("left: auto;");
    expect(headerCss).toContain("right: 0;");
    expect(headerCss).toContain("transform-origin: top right;");
    expect(headerCss).toMatch(/\.sh-details-pop\s+\.ws-panel\s*\{[^}]*width:\s*auto;/s);
    const header = readRendererFile("components/SessionHeader.tsx");
    expect(header).toContain("fitPopover(triggerRef.current, DETAILS_POPOVER_WIDTH)");
    const rendered = renderToStaticMarkup(
      <SessionHeader
        title="任务"
        activeId="s1"
        showCodeTools={false}
        onRename={() => undefined}
        details={<WorkProgressStrip running elapsedSec={5} steps={0} todos={null} goalVisible={false} goalTrace={null} onPauseGoal={() => undefined} onResumeGoal={() => undefined} onClearGoal={() => undefined} onDismissGoal={() => undefined} />}
      />,
    );
    expect(rendered).toContain("lucide-activity");
    expect(rendered).not.toContain("lucide-ellipsis");
  });
});
