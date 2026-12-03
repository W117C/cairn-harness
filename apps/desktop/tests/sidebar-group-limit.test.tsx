// 侧栏三段式 + 分组 10 条上限（2026-12-03 业主 A）判卷。
//
// 诉状：展开「更早」后任务列表把侧栏撑长，头像与「设置」被挤出窗口。两条独立要求：
//   ① 结构：侧栏分三段 —— 上段（行族）固定、中段（任务列表）吃满剩余高度并自己滚、下段（账户行）固定；
//      技术口径 = 中段 flex: 1 1 auto + min-height: 0 + overflow-y: auto，且从应用壳到列的高度链闭合
//      （根因是 .side 缺 min-height: 0：flex 项默认 auto 的最小尺寸取内容高，
//       实测 848 的窗口里被撑到 1891，.sidenav 于是永远 scrollHeight == clientHeight）。
//   ② 内容：每个分组默认只渲染最近 10 条，超出时组末尾一行「显示更多（N）」，点开该组全部、再点变「收起」；
//      搜索/筛选生效时**不截断**（命中项被藏起来就是搜索在说谎）。
import "./helpers/dom-host-install";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ProjectRecord } from "../../../src/main/ipc-protocol";
import { Sidebar } from "../src/renderer/components/Sidebar";
import { fire, type ElementNode } from "./helpers/dom-host";

const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
const sidebarSrc = readFileSync(fileURLToPath(new URL("../src/renderer/components/Sidebar.tsx", import.meta.url)), "utf8");
const noop = (): void => undefined;
const NOW = Date.now();

/** 取 CSS 规则块正文（`.sel {` 到首个 `}`）。 */
function block(sel: string): string {
  const at = css.indexOf(sel + " {");
  expect(at, `样式缺 ${sel}`).toBeGreaterThan(-1);
  return css.slice(at, css.indexOf("}", at));
}

const PROJECT: ProjectRecord = {
  id: "p1",
  name: "工作区甲",
  path: "/tmp/ws",
  defaultLocation: "/tmp/ws",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};
const PROJECT_B: ProjectRecord = { ...PROJECT, id: "p2", name: "工作区乙", path: "/tmp/ws-b", defaultLocation: "/tmp/ws-b" };

/** 40 天前 ⇒ 恒落「更早」桶：夹具不受运行时刻影响（判卷不摆时钟）。 */
const older = (id: string, workspace = PROJECT.path): { id: string; workspace: string; title: string; mtimeMs: number; lines: number } => ({
  id, workspace, title: `任务 ${id}`, mtimeMs: NOW - 40 * 86_400_000, lines: 1,
});

type SidebarProps = Parameters<typeof Sidebar>[0];

function props(overrides: Partial<SidebarProps>): SidebarProps {
  return {
    projects: [PROJECT],
    sessions: [],
    activeId: null,
    activeWorkspace: null,
    running: new Set<string>(),
    waitingIds: new Set<string>(),
    outcomes: new Map<string, "ok" | "failed">(),
    onOpen: noop,
    onNewTask: noop,
    onOpenPalette: noop,
    onSwitchWorkspace: noop,
    onAddProject: async () => undefined,
    onCloneProject: async () => undefined,
    onOpenNewProjectDialog: noop,
    onUpdateProject: async () => undefined,
    onRelocateProject: async () => undefined,
    onRemoveProject: noop,
    onRevealProject: noop,
    onPickDirectory: async () => null,
    ...overrides,
  } as SidebarProps;
}

const rowsIn = (html: string): number => (html.match(/class="session"/g) ?? []).length;

function elements(node: ElementNode): ElementNode[] {
  return node.childNodes.flatMap((child) => (child.nodeType === 1 ? [child, ...elements(child)] : []));
}

function classOf(node: ElementNode): string {
  return node.getAttribute("class") ?? "";
}

describe("① 分组默认只渲染最近 10 条（业主第 3 条）", () => {
  it("单工作区：一个桶 30 条 ⇒ 只渲染 10 行，组末尾一行「显示更多（20）」", () => {
    const html = renderToStaticMarkup(<Sidebar {...props({ projects: [], sessions: Array.from({ length: 30 }, (_, i) => older(`s${i}`)) })} />);
    expect(rowsIn(html)).toBe(10);
    // 单工作区没有工作区标题 ⇒ 截断落在时间桶上（那一层才是用户看见的分组头）。
    expect(html).toContain("显示更多（20）");
    expect(html).toContain('class="s-more-row"');
    // 桶标签仍在（它没被截断逻辑吃掉），且枚数/标签仍是全数语义。
    expect(html).toContain("更早");
  });

  it("多工作区：整组共用一个预算（跨时间桶），多出来的行数写在同一行里", () => {
    const sessions = [
      ...Array.from({ length: 4 }, (_, i) => ({ ...older(`today${i}`), mtimeMs: NOW - 60_000 })),
      ...Array.from({ length: 20 }, (_, i) => older(`old${i}`)),
      ...Array.from({ length: 3 }, (_, i) => older(`b${i}`, PROJECT_B.path)),
    ];
    const html = renderToStaticMarkup(<Sidebar {...props({ projects: [PROJECT, PROJECT_B], sessions })} />);
    // 工作区甲共 24 条 ⇒ 渲染 10 条 + 「显示更多（14）」；工作区乙 3 条不受影响。
    expect(rowsIn(html)).toBe(13);
    expect(html).toContain("显示更多（14）");
  });

  it("搜索生效时不截断：命中项被藏到「显示更多」后面就是搜索在说谎", () => {
    const html = renderToStaticMarkup(
      <Sidebar {...props({ projects: [], sessions: Array.from({ length: 30 }, (_, i) => older(`s${i}`)), searchQuery: "任务" })} />,
    );
    expect(rowsIn(html)).toBe(30);
    expect(html).not.toContain("显示更多");
  });

  it("源码判据：截断开关同时看搜索与筛选（两者都是「用户在做精确查找」）", () => {
    expect(sidebarSrc).toContain('searchOpen || filter !== "all"');
    // 注释必须把理由写清（后被改成「只判搜索」这类回归要被读到）。
    expect(sidebarSrc).toContain("搜索在说谎");
  });
});

describe("②「显示更多」点开=该组全部，再点变「收起」", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("点一次渲染 30 行 + 「收起」，再点回到 10 行 + 「显示更多（20）」", async () => {
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    await act(async () => {
      root = createRoot(host as unknown as HTMLElement);
      root.render(<Sidebar {...props({ projects: [], sessions: Array.from({ length: 30 }, (_, i) => older(`s${i}`)) })} />);
    });
    try {
      const moreRow = (): ElementNode | undefined => elements(host).find((node) => classOf(node) === "s-more-row");
      expect(elements(host).filter((node) => classOf(node) === "session")).toHaveLength(10);
      expect(moreRow()?.textContent).toBe("显示更多（20）");
      expect(moreRow()?.getAttribute("aria-expanded")).toBe("false");

      act(() => { fire(moreRow() as ElementNode, "onClick"); });

      expect(elements(host).filter((node) => classOf(node) === "session")).toHaveLength(30);
      expect(moreRow()?.textContent).toBe("收起");
      expect(moreRow()?.getAttribute("aria-expanded")).toBe("true");

      act(() => { fire(moreRow() as ElementNode, "onClick"); });

      expect(elements(host).filter((node) => classOf(node) === "session")).toHaveLength(10);
      expect(elements(host).find((node) => classOf(node) === "s-more-row")?.textContent).toBe("显示更多（20）");
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });
});

describe("③ 侧栏三段式：中段自己滚，顶/底固定（业主第 1 条）", () => {
  it("中段 = flex: 1 1 auto + min-height: 0 + overflow-y: auto（.sidenav）", () => {
    const nav = block(".sidenav");
    expect(nav).toContain("flex: 1 1 auto");
    expect(nav).toContain("min-height: 0");
    expect(nav).toContain("overflow-y: auto");
  });

  it(".side 补 min-height: 0 —— 缺它时 flex 的自动最小尺寸取内容高，展开分组会把整列顶长", () => {
    // 这是真机实测的根因：没有 min-height: 0 时 .side 量到 1891px（窗口 848），
    // .sidenav 的 scrollHeight 恒等于 clientHeight（不滚），.account-row 的 bottom 在视口外 1193px。
    expect(block(".side")).toContain("min-height: 0");
  });

  it("顶段/底段不参与伸缩（flex: none），高度链从壳一路闭合", () => {
    expect(block(".app-rail")).toContain("flex: none");
    // 2026-12-03：账户行上方那条分隔线改挂在列底容器上（通栏），不再缩在行内边距里。
    expect(block(".app-rail-user")).toContain("flex: none");
    expect(block(".workbench-sidebar")).toContain("height: 100%");
    expect(block(".side-wrap")).toContain("min-height: 0");
  });
});

describe("④ 24px 净距只有一个来源（业主第 5 条）", () => {
  it("行族下内距归零，24px 只剩 .sidenav 的上内距（两个盒子不再叠加）", () => {
    // 旧形态：.app-rail padding-bottom: 6px + .sidenav padding-top: 24px ⇒ 真机量到 30px。
    expect(block(".app-rail")).toContain("padding: 8px 8px 0");
    expect(block(".sidenav")).toContain("padding: 24px");
  });
});

describe("⑤ 分组标题不再是「选中行」的填充底色（业主第 4 条）", () => {
  it("时间桶标签显式透明底；填充只留给选中的会话行", () => {
    expect(block(".s-bucket")).toContain("background: transparent");
    expect(block(".s-more-row")).toContain("background: transparent");
    // 选中态仍必须有可见填充。
    expect(block(".session.active")).toContain("--alpha-selected");
  });
});
