import "./helpers/dom-host-install";
import { describe, expect, it } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { ComponentProps } from "react";
import { SessionHeader } from "../src/renderer/components/SessionHeader";
import { Sidebar } from "../src/renderer/components/Sidebar";
import { WorkbenchSidebar } from "../src/renderer/panes/WorkbenchSidebar";
import { runKey } from "../src/renderer/state/session-identity";
import * as chrome from "../src/renderer/state/chrome";
import { fire, type ElementNode } from "./helpers/dom-host";

// 页脚账户位在侧栏（只在 chat 目的地渲染）⇒ 这里给一份最小可渲染的 props。
const CHAT_SIDEBAR = {
  projects: [],
  sessions: [],
  activeId: null,
  activeWorkspace: null,
  running: new Set<string>(),
  waitingIds: new Set<string>(),
  outcomes: new Map(),
} as unknown as ComponentProps<typeof Sidebar>;

function renderSidebar(
  destination: "chat" | "plugins",
  collapsed = false,
  focus = false,
  chat: ComponentProps<typeof Sidebar> = CHAT_SIDEBAR,
): string {
  return renderToStaticMarkup(
    <WorkbenchSidebar
      destination={destination}
      sidebarCollapsed={collapsed}
      focusMode={focus}
      sidebarWidth={304}
      chatSidebar={chat}
      pageItems={[{ id: "all", label: "全部" }]}
      activeFilter="all"
      onFilter={() => undefined}
      onOpenDestination={() => undefined}
      onSettings={() => undefined}
      onNewTask={() => undefined}
      onStartResize={() => undefined}
      onPersistWidth={() => undefined}
      onKeyResize={() => undefined}
    />,
  );
}

function elements(node: ElementNode): ElementNode[] {
  return node.childNodes.flatMap((child) => child.nodeType === 1 ? [child, ...elements(child)] : []);
}

async function mountSidebarShell(initialDestination: import("../src/renderer/app-controls").AppDestination) {
  const host = document.createElement("div") as unknown as ElementNode;
  document.body.appendChild(host as unknown as HTMLElement);
  let root: Root | null = null;
  const opened: import("../src/renderer/app-controls").AppDestination[] = [];
  function Shell(): React.JSX.Element {
    const [destination, setDestination] = useState(initialDestination);
    const [collapsed, setCollapsed] = useState(false);
    return <>
      <button type="button" data-external-collapse="true" onClick={() => setCollapsed(true)}>Focus mode</button>
      <SessionHeader title="Session" activeId="s" showCodeTools={false} onRename={() => undefined}
        sidebarCollapsed={collapsed} onToggleSidebar={() => setCollapsed((value) => !value)} />
      <WorkbenchSidebar
        destination={destination}
        sidebarCollapsed={collapsed}
        focusMode={false}
        sidebarWidth={260}
        chatSidebar={CHAT_SIDEBAR}
        pageItems={[{ id: "all", label: "All" }]}
        activeFilter="all"
        onFilter={() => undefined}
        onOpenDestination={(next) => { opened.push(next); setDestination(next); }}
        onSettings={() => undefined}
        onNewTask={() => undefined}
        onStartResize={() => undefined}
        onPersistWidth={() => undefined}
        onKeyResize={() => undefined}
      />
    </>;
  }
  await act(async () => { root = createRoot(host as unknown as HTMLElement); root.render(<Shell />); });
  return {
    host,
    opened,
    find(predicate: (node: ElementNode) => boolean): ElementNode {
      const found = elements(host).find(predicate);
      if (found === undefined) throw new Error("sidebar shell node not found");
      return found;
    },
    searchToggle(): ElementNode {
      return this.find((node) => node.getAttribute("data-row") === "search");
    },
    searchInput(): ElementNode | undefined {
      return elements(host).find((node) => node.getAttribute("class") === "side-search-input");
    },
    headerToggle(): ElementNode {
      return this.find((node) => node.tagName === "BUTTON" && node.getAttribute("class") === "iconbtn sm");
    },
    async settle(): Promise<void> {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    },
    unmount(): void {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    },
  };
}

// ADR 0019 1:1（官方首屏真机对照 2026-11-19）：单栏 = 顶部行族（AppRail）→ 中段上下文
// （chat 会话列表 / 目的地筛选）→ 底部账户。判卷按这一轮廓钉。
describe("WorkbenchSidebar（单栏）", () => {
  it("不再把 Claude/Code 模式或第二个收起按钮常驻在侧栏顶部", () => {
    const html = renderSidebar("chat");
    expect(html).not.toContain('data-surface-mode-control="true"');
    expect(html).not.toContain('role="radiogroup"');
    expect(html).not.toContain("隐藏侧栏");
    expect(html).not.toContain("团队成员");
    expect(html).not.toContain("添加项目");
    expect(html.indexOf('class="app-rail"')).toBeLessThan(html.indexOf('class="side"'));
  });

  /* 2026-12-05（3.5-3 契约变更）：侧栏中段**恒为全局任务列表**，不再按目的地换成上下文列。
     原判据「目的地页挂上下文列」钉的是旧行为；PAGE_CONTEXT_ITEMS 对全部七个能力目的地都产出 []，
     上下文列已无输入。新契约：两页都不挂上下文列，都挂任务列表，当前页由 aria-current 高亮。 */
  it("两个目的地都渲染收敛后的两行导航；上下文列不再按目的地挂载（3.5-3）", () => {
    expect(renderSidebar("plugins")).not.toContain('aria-label="插件上下文"');
    expect(renderSidebar("chat")).not.toContain('aria-label="插件上下文"');
    for (const destination of ["chat", "plugins"] as const) {
      const html = renderSidebar(destination);
      expect(html, destination).toContain('aria-label="全局功能"');
      expect(html, destination).toContain('data-row="new"');
      expect(html, destination).not.toContain('aria-label="demo-ws"');
    }
  });

  it("会话列在所有目的地都在列内（3.5-3：侧栏形制统一）", () => {
    // 显式逐条断言，不用循环 —— 循环会让 expect 的静态计数下降，掩盖覆盖面变化。
    expect(renderSidebar("chat")).toContain('class="side-wrap"');
    expect(renderSidebar("chat")).toContain('class="side"');
    expect(renderSidebar("plugins")).toContain('class="side-wrap"');
    expect(renderSidebar("plugins")).toContain('class="side"');
    // 当前页导航项高亮仍正确（新增：原契约靠「换列」表达当前页，现在靠 aria-current）
    expect(renderSidebar("plugins")).toContain('data-row="plugins" data-selected="true"');
    expect(renderSidebar("chat")).not.toContain('data-row="plugins" data-selected="true"');
  });

  it("收起 = 整列 CSS 隐藏但保持挂载（收/开有宽度过渡）；专注 = 整列卸载（官方一致）", () => {
    // ADR 0019 1:1 换钉（官方首屏真机对照 2026-11-19）：单栏下收起不再只是藏会话列——
    // 旧「rail 常驻 + 会话列消失」两栏形制随轨下架。列保持挂载让 width 0 过渡生效。
    expect(renderSidebar("chat", true)).toContain('class="side-wrap"');
    expect(renderSidebar("plugins", true)).toContain('class="side-wrap"');
    expect(renderSidebar("chat", false, true)).not.toContain('class="side-wrap"');
    // CSS 那一半（width 0 + visibility 延迟）由 breakpoint-760 / inspector 判卷钉住。
  });

  it("项目组忙碌点按 workspace + session 的限定键读运行/等门态", () => {
    const project = { id: "p", name: "A", path: "/a", createdAt: 0 };
    const session = { id: "same", workspace: "/a", title: "A", mtimeMs: 0, lines: 1 };
    const base = {
      ...CHAT_SIDEBAR,
      // 两个工作区（2026-12-02 业主第 3 条）：单工作区时标题不渲染，忙碌点没有落点。
      projects: [project, { ...project, id: "p2", name: "B", path: "/b" }],
      sessions: [session, { ...session, id: "s-b", workspace: "/b" }],
    } as unknown as ComponentProps<typeof Sidebar>;
    for (const state of [
      { running: new Set([runKey("/a", "same")]), waitingIds: new Set<string>() },
      { running: new Set<string>(), waitingIds: new Set([runKey("/a", "same")]) },
    ]) {
      // 2026-12-02：单工作区时工作区标题不渲染（业主第 3 条），忙碌点挂在标题行上，
      // 所以这条判卷必须给两个工作区才有标题可挂。
      expect(renderSidebar("chat", false, false, { ...base, ...state })).toContain('class="g-dot"');
    }
    expect(renderSidebar("chat", false, false, {
      ...base,
      running: new Set(["same"]),
      waitingIds: new Set<string>(),
    })).not.toContain('class="g-dot"');
  });
});

describe("WorkbenchSidebar live navigation and focus", () => {
  it.each(["plugins", "memory", "automation"] as const)("Search opens chat and focuses the real session input from %s", async (destination) => {
    const view = await mountSidebarShell(destination);
    try {
      expect(view.searchInput()).toBeUndefined();
      await act(async () => { fire(view.searchToggle(), "onClick"); });
      await view.settle();
      expect(view.opened).toEqual(["chat"]);
      expect(view.searchToggle().getAttribute("aria-expanded")).toBe("true");
      expect(view.searchInput()).toBeDefined();
      expect(document.activeElement).toBe(view.searchInput());
    } finally { view.unmount(); }
  });

  it("Search still toggles closed on chat without navigating", async () => {
    const view = await mountSidebarShell("chat");
    try {
      await act(async () => { fire(view.searchToggle(), "onClick"); });
      await view.settle();
      expect(view.searchInput()).toBeDefined();
      expect(document.activeElement).toBe(view.searchInput());
      await act(async () => { fire(view.searchToggle(), "onClick"); });
      expect(view.searchToggle().getAttribute("aria-expanded")).toBe("false");
      expect(view.searchInput()).toBeUndefined();
      expect(view.opened).toEqual([]);
    } finally { view.unmount(); }
  });

  it("does not steal focus when collapse is initiated outside the sidebar", async () => {
    const view = await mountSidebarShell("chat");
    try {
      const trigger = view.find((node) => node.getAttribute("data-external-collapse") === "true");
      trigger.focus();
      expect(document.activeElement).toBe(trigger);
      act(() => { fire(trigger, "onClick"); });
      await view.settle();
      expect(view.headerToggle().getAttribute("aria-label")).toBe("展开侧栏");
      expect(document.activeElement).toBe(trigger);
    } finally { view.unmount(); }
  });
});

describe("侧栏宽度读取", () => {
  const readWidth = (raw: string | null): number => {
    const read = (chrome as unknown as { sidebarWidthFromStorage?: (value: string | null) => number }).sidebarWidthFromStorage;
    if (read === undefined) throw new Error("sidebarWidthFromStorage is not implemented");
    return read(raw);
  };

  it("defaults to the measured 260px width", () => {
    expect(readWidth(null)).toBe(260);
    expect(readWidth("not-a-number")).toBe(260);
    expect(readWidth("0")).toBe(260);
  });

  it("clamps legacy localStorage values into 240–368px", () => {
    expect(readWidth("100")).toBe(240);
    expect(readWidth("304")).toBe(304);
    expect(readWidth("999")).toBe(368);
  });
});

describe("用户头像固定在单栏底部", () => {
  it.each(["chat", "plugins"] as const)("%s 的展开与收起态都保留唯一头像菜单", (destination) => {
    for (const collapsed of [false, true]) {
      const html = renderSidebar(destination, collapsed);
      expect((html.match(/class="app-rail-user"/g) ?? []).length, `${destination} collapsed=${collapsed}`).toBe(1);
      expect(html).toContain('aria-haspopup="menu"');
      expect(html).toContain('aria-label="设置、外观与用量"');
      expect(html).toContain('lucide-circle-user');
      // 2026-12-02 业主第 5 条：左下角是**一整行**（头像 + 名称 + 设置图标）。
      // 名称没有真实来源时不渲染，所以这里钉的是「整行 + 设置图标」都在。
      expect((html.match(/class="account-row"/g) ?? []).length).toBe(1);
      expect((html.match(/class="account-settings"/g) ?? []).length).toBe(1);
      expect(html).not.toContain('avatar-label');
      expect(html).not.toContain('side-foot');
      expect(html).not.toContain('provider-dot');
    }
  });
});
