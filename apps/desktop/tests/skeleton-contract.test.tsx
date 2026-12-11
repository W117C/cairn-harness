// 桌面骨架契约（ADR 0021）。钉四件事：顶栏按钮集合、右栏页签集合、指挥台层数、中栏保底宽。
//
// 为什么读渲染结果 + 常量而不是读源码文本：骨架的四条规则分别落在四个组件里，
// 单文件 `toContain` 会在组件搬走时静默失效（见 tests/helpers/app-surface.ts 头注释）。
// 组件 props 每次骨架调整都会变，所以这里用一次性的窄 props 面 + 一次 cast——
// 判卷钉的是**渲染出来的控件集合**，props 不匹配会立刻在 DOM 上显形。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "./helpers/render";
import { readAppSurface } from "./helpers/app-surface";
import { fire, reactPropsOf, type ElementNode } from "./helpers/dom-host";
import { HeaderQuickActions } from "../src/renderer/components/HeaderQuickActions";
import { ProjectPicker } from "../src/renderer/components/ProjectPicker";
import { PANE_OPENABLE } from "../src/renderer/components/panes";
import { ContextPane } from "../src/renderer/components/context/ContextPane";
import { WorkProgressStrip } from "../src/renderer/components/WorkProgressStrip";
import { nextChangesHighlight } from "../src/renderer/state/changes-highlight";
import {
  CENTER_MIN_PX,
  COMMAND_DECK_MAX_LAYERS,
  HEADER_QUICK_KINDS,
  RIGHT_DEFAULT_TAB,
  RIGHT_FIXED_TABS,
  RIGHT_TEMP_TABS,
  widthPlanForInspector,
} from "../src/renderer/derived/skeleton";

const read = (...parts: string[]): string =>
  readFileSync(join(__dirname, "..", "src", "renderer", ...parts), "utf8");

function elements(host: HTMLElement, selector: string): Element[] {
  return [...(host as unknown as { querySelectorAll(selector: string): Element[] }).querySelectorAll(selector)];
}

function query(host: HTMLElement, selector: string): ElementNode {
  return (host as unknown as { querySelector(selector: string): ElementNode }).querySelector(selector);
}

/** 顶栏右组：契约是「4 个控件」，不是某个具体组件的 props 形状。 */
const Header = HeaderQuickActions as unknown as (p: Record<string, unknown>) => React.JSX.Element;
/** 指挥台第 ② 层：契约是「门卡在场时收成一行」。 */
const Strip = WorkProgressStrip as unknown as (p: Record<string, unknown>) => React.JSX.Element;
/** 右栏页签条：契约是固定三页 + 可关临时页。 */
const Pane = ContextPane as unknown as (p: Record<string, unknown>) => React.JSX.Element;

const paneBase = {
  open: true,
  title: "Context",
  loading: false,
  error: null,
  onClose: () => {},
  section: "context" as const,
  tab: "changes" as const,
  onSectionChange: () => {},
  onTabChange: () => {},
  onRightTabChange: () => {},
};

describe("ADR 0021 · 骨架常量", () => {
  it("ADR 存在且指向机器面 derived/skeleton.ts", () => {
    const adr = readFileSync(join(__dirname, "..", "..", "..", "docs", "adr", "0021-desktop-skeleton-contract.md"), "utf8");
    expect(adr).toContain("derived/skeleton.ts");
    expect(adr).toContain("中栏保底");
  });

  it("顶栏右侧固定 3 个直达 + 1 个 ⋮（目录/文件/浏览器不再常驻）", () => {
    expect([...HEADER_QUICK_KINDS]).toEqual(["changes", "terminal", "inspector"]);
    expect(HEADER_QUICK_KINDS).not.toContain("outline");
    expect(HEADER_QUICK_KINDS).not.toContain("files");
    expect(HEADER_QUICK_KINDS).not.toContain("browser");
  });

  it("右栏 = 固定三页 + 可关临时页，没有概览，默认落在改动", () => {
    expect([...RIGHT_FIXED_TABS]).toEqual(["changes", "files", "browser"]);
    expect([...RIGHT_TEMP_TABS]).toEqual(["session", "team", "sidechat", "plugins"]);
    expect(RIGHT_FIXED_TABS as readonly string[]).not.toContain("overview");
    expect(RIGHT_DEFAULT_TAB).toBe("changes");
  });

  it("指挥台最多两层；中栏保底 520", () => {
    expect(COMMAND_DECK_MAX_LAYERS).toBe(2);
    expect(CENTER_MIN_PX).toBe(520);
  });
});

describe("ADR 0021 · 宽度让路", () => {
  it("放得下不动 → 挤破保底先收左侧栏 → 仍不够改覆盖层", () => {
    const need = 520 + 340 + 4;
    expect(widthPlanForInspector(need, 260)).toEqual({ collapseSidebar: false, overlay: false });
    expect(widthPlanForInspector(need - 100, 260)).toEqual({ collapseSidebar: true, overlay: false });
    expect(widthPlanForInspector(400, 260)).toEqual({ collapseSidebar: true, overlay: true });
    // 左侧栏已经收起（宽 0）⇒ 没有可让的东西，只能改覆盖层。
    expect(widthPlanForInspector(700, 0)).toEqual({ collapseSidebar: true, overlay: true });
  });
});

describe("ADR 0021 · 顶栏 4 个控件", () => {
  it("渲染出的直达控件等于契约集合，且总数恰好 4（含 ⋮）", () => {
    const host = document.createElement("div");
    render(
      <Header
        hasSession
        fileCount={2}
        diffStats={{ added: 3, removed: 1 }}
        activeRightTab="changes"
        inspectorOpen
        terminalOpen={false}
        moreMenu={<button type="button" className="sh-quick-btn" data-workbench-tools-trigger="true">⋮</button>}
        onOpenRightTab={() => {}}
        onToggleTerminal={() => {}}
        onToggleInspector={() => {}}
      />,
      host,
    );
    expect(elements(host, "[data-header-quick]").map((node) => node.getAttribute("data-header-quick")))
      .toEqual([...HEADER_QUICK_KINDS]);
    expect(elements(host, ".sh-quick-btn").length).toBe(4);
  });

  it("⋮ 菜单不再重复「显示/隐藏右栏」，改为「目录」", () => {
    // 单文件否定断言在这里成立，因为同一条契约的正面（顶栏那枚开关）在上面按面读；
    // 开关若搬进 ⋮，上面那条会红，不会空过。
    const tools = read("components", "WorkbenchTools.tsx");
    expect(tools).not.toContain("onToggleInspector");
    expect(tools).toContain("onToggleOutline");
    expect(tools).toContain("STR.sessionHeader.outline");
  });
});

describe("ADR 0021 · 右栏页签", () => {
  it("页签条只画固定三页；概览页不存在", () => {
    const host = document.createElement("div");
    render(<Pane {...paneBase} rightTab="changes"><div>workbench</div></Pane>, host);
    expect(elements(host, "[data-right-tab]").map((node) => node.getAttribute("data-right-tab")))
      .toEqual([...RIGHT_FIXED_TABS]);
    expect(host.querySelector('[data-right-tab="overview"]')).toBeNull();
  });

  it("临时页带自己的关闭钮，关闭只关这一页", () => {
    const host = document.createElement("div");
    let closed = "";
    render(
      <Pane
        {...paneBase}
        rightTab="plugins"
        tempTabs={[{ kind: "plugins", label: "插件", onClose: () => { closed = "plugins"; } }]}
      >
        <div>workbench</div>
      </Pane>,
      host,
    );
    expect(elements(host, "[data-right-tab]").map((node) => node.getAttribute("data-right-tab")))
      .toEqual([...RIGHT_FIXED_TABS, "plugins"]);
    expect(query(host, '[data-right-tab="plugins"]')?.getAttribute("aria-selected")).toBe("true");
    fire(query(host, '[data-right-tab-close="plugins"]'), "onClick");
    expect(closed).toBe("plugins");
  });

  it("只有一个内容区：嵌入窗格不再画第二套页签条", () => {
    const surface = readAppSurface();
    expect(surface).toContain("showActiveActions");
    // 第二套页签条 = 非嵌入模式的 PaneDock；右栏现在只允许嵌入那一个。
    expect(surface).toContain("inPopout");
    expect(surface).not.toContain('className="pane-dock-zone"');
  });
});

describe("ADR 0021 · 指挥台两层", () => {
  it("门卡在场时进度条收成一行（没有目标行、没有清单）", () => {
    const host = document.createElement("div");
    render(
      <Strip
        compact
        running
        elapsedSec={12}
        steps={3}
        todos={{ done: 1, total: 4, items: [{ text: "写 ADR", state: "done" }, { text: "改右栏", state: "pending" }] }}
        goalVisible
        goalTrace={{ spec: { objective: "把骨架收干净", maxTurns: 8, maxUsd: 2 }, turn: 1, stopped: null, paused: null, at: 1 }}
        onPauseGoal={() => {}}
        onResumeGoal={() => {}}
        onClearGoal={() => {}}
        onDismissGoal={() => {}}
      />,
      host,
    );
    expect(host.querySelector("[data-work-progress-strip]")).not.toBeNull();
    expect(host.querySelector(".wps-goal")).toBeNull();
    expect(host.querySelector(".wps-list")).toBeNull();
    expect(host.querySelector(".wps-toggle")?.getAttribute("aria-expanded")).toBe("false");
  });

  it("覆盖层是面不是列：Esc / 顶栏开关都是「关掉它」", () => {
    const surface = readAppSurface();
    // Esc 分支在停止本轮之前（覆盖层盖住内容，先撤面）。
    expect(surface).toContain("if (h.inspectorOverlay) { e.preventDefault(); h.toggleInspector(); return; }");
    // 覆盖层里面板本来就是 0 宽：toggle 认这个态，否则会被当成「要打开」重新露出来。
    expect(surface).toContain("if (inspectorOverlay) {\n      setInspectorOverlay(false);");
    expect(surface).toContain('data-inspector-overlay="true"');
  });

  it("中栏 Panel 的保底读契约常量，不是自己写 420", () => {
    const surface = readAppSurface();
    expect(surface).toContain("minSize={CENTER_MIN_PX}");
    expect(surface).not.toContain("minSize={420}");
  });
});

describe("ADR 0021 · 骨架审查加固项", () => {
  it("一轮结束且有改动时只高亮顶栏「改动」按钮，已在改动页或无改动不高亮", () => {
    expect(nextChangesHighlight({ key: "s1", running: true }, { key: "s1", running: false, fileCount: 2, changesVisible: false }, false)).toBe(true);
    expect(nextChangesHighlight({ key: "s1", running: true }, { key: "s1", running: false, fileCount: 2, changesVisible: true }, false)).toBe(false);
    expect(nextChangesHighlight({ key: "s1", running: true }, { key: "s1", running: false, fileCount: 0, changesVisible: false }, false)).toBe(false);
    expect(nextChangesHighlight({ key: "s1", running: false }, { key: "s2", running: false, fileCount: 2, changesVisible: false }, true)).toBe(false);

    const host = document.createElement("div");
    render(
      <Header
        hasSession
        fileCount={2}
        changesHighlight
        activeRightTab="files"
        inspectorOpen={false}
        terminalOpen={false}
        moreMenu={<button type="button" className="sh-quick-btn">⋮</button>}
        onOpenChanges={() => {}}
        onToggleTerminal={() => {}}
        onToggleInspector={() => {}}
      />,
      host,
    );
    expect(query(host, '[data-header-quick="changes"]').getAttribute("data-highlight")).toBe("true");
    render(
      <Header
        hasSession
        fileCount={2}
        changesHighlight
        activeRightTab="changes"
        inspectorOpen
        terminalOpen={false}
        moreMenu={<button type="button" className="sh-quick-btn">⋮</button>}
        onOpenChanges={() => {}}
        onToggleTerminal={() => {}}
        onToggleInspector={() => {}}
      />,
      host,
    );
    expect(query(host, '[data-header-quick="changes"]').getAttribute("data-highlight")).toBeNull();
  });

  it("指挥台不单挂 BackgroundCommands：统一并入 WorkProgressStrip", () => {
    const surface = readAppSurface();
    expect(surface).not.toMatch(/<BackgroundCommands(?![A-Za-z])/);
    expect(surface).toContain("<BackgroundCommandsList");
  });

  it("右栏弹出动作按当前激活页决定且受 PANE_OPENABLE 约束（session 预览不弹出）", () => {
    expect(PANE_OPENABLE).toContain("changes");
    expect(PANE_OPENABLE).not.toContain("session");
    const surface = readAppSurface();
    expect(surface).toContain('const popoutKind: PaneKind | null = activeRightTab === "changes" ? "changes" : activeKind;');
    expect(surface).toContain("popoutKind !== null && PANE_OPENABLE.includes(popoutKind)");
  });

  it("ContextPane 含临时页时键盘 ←/→ 可跨固定页与临时页巡航", () => {
    const host = document.createElement("div");
    let selected = "changes";
    render(
      <ContextPane
        {...paneBase}
        rightTab="changes"
        onRightTabChange={(next) => { selected = next; }}
        tempTabs={[{ kind: "plugins", label: "插件", onClose: () => {} }]}
      >
        <div>workbench</div>
      </ContextPane>,
      host,
    );
    const tabs = elements(host, "[data-right-tab]") as unknown as ElementNode[];
    expect(tabs).toHaveLength(4);
    const firstKeyDown = reactPropsOf(tabs[0])?.onKeyDown as ((event: unknown) => void) | undefined;
    firstKeyDown?.({ key: "ArrowLeft", currentTarget: tabs[0], preventDefault(): void {} });
    expect(selected).toBe("plugins");
    const lastKeyDown = reactPropsOf(tabs[3])?.onKeyDown as ((event: unknown) => void) | undefined;
    lastKeyDown?.({ key: "ArrowRight", currentTarget: tabs[3], preventDefault(): void {} });
    expect(selected).toBe("changes");
  });

  it("覆盖层态重调与关闭：左栏已收时 700px 走覆盖层，openRightTab 认覆盖层关掉它", () => {
    expect(widthPlanForInspector(700, 0)).toEqual({ collapseSidebar: true, overlay: true });
    const surface = readAppSurface();
    expect(surface).toContain("const open = inspectorOverlay || (ref !== null && !ref.isCollapsed());");
    expect(surface).toContain("const reclaimableSidebar = sidebarCollapsed ? 0 : sidebarWidthRef.current;");
  });

  it("长工具摘要单行省略不把耗时挤出列外；首页芯片样式不泄漏到下拉菜单项", () => {
    const processCss = read("components", "stream-process.css");
    expect(processCss).toMatch(/\.toolcluster \.tool-group-label\s*\{[^}]*text-overflow:\s*ellipsis/s);
    expect(processCss).toMatch(/\.toolcluster \.tool-group-label\s*\{[^}]*min-width:\s*0/s);
    expect(processCss).toMatch(/\.toolcluster \.tool-group-duration\s*\{[^}]*flex:\s*none/s);

    const homeCss = read("components", "home-stage.css");
    expect(homeCss).toContain('[data-composer-control="environment"] button:not(.menu-item)');

    const host = document.createElement("div");
    render(
      <ProjectPicker
        label="本机"
        activePath={null}
        open
        onSelect={() => {}}
        onToggle={() => {}}
        onClose={() => {}}
      />,
      host,
    );
    const localRow = host.querySelector(".pp-row.on");
    expect(localRow).not.toBeNull();
    expect(localRow?.querySelector(".check")?.textContent).toBe("✓");
  });
});
