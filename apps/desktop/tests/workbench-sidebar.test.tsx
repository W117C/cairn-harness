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
  surfaceMode: "claude" | "code" = "code",
  pendingSurfaceMode: "claude" | "code" = "code",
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
      surfaceMode={surfaceMode}
      pendingSurfaceMode={pendingSurfaceMode}
      selectSurfaceMode={() => undefined}
      toggleSidebar={() => undefined}
      onNewTask={() => undefined}
      onStartResize={() => undefined}
      onPersistWidth={() => undefined}
      onKeyResize={() => undefined}
    />,
  );
}

function modeButton(html: string, mode: "claude" | "code"): string {
  const tag = html.match(new RegExp(`<button[^>]*data-surface-mode="${mode}"[^>]*>`))?.[0];
  expect(tag, `${mode} radio button`).toBeDefined();
  return tag ?? "";
}

function elements(node: ElementNode): ElementNode[] {
  return node.childNodes.flatMap((child) => child.nodeType === 1 ? [child, ...elements(child)] : []);
}

async function mountSidebarShell(initialDestination: "chat" | "plugins" | "memory" | "automation") {
  const host = document.createElement("div") as unknown as ElementNode;
  document.body.appendChild(host as unknown as HTMLElement);
  let root: Root | null = null;
  const opened: Array<"chat" | "plugins" | "memory" | "automation"> = [];
  function Shell(): React.JSX.Element {
    const [destination, setDestination] = useState(initialDestination);
    const [collapsed, setCollapsed] = useState(false);
    return <>
      <button type="button" data-external-collapse="true" onClick={() => setCollapsed(true)}>Focus mode</button>
      <SessionHeader title="Session" activeId="s" codeMode={false} onRename={() => undefined}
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
        surfaceMode="code"
        pendingSurfaceMode="code"
        selectSurfaceMode={() => undefined}
        toggleSidebar={() => setCollapsed((value) => !value)}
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
  it("Mode and Hide sidebar controls precede the four-row navigation rail", () => {
    const html = renderSidebar("chat");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('role="radio"');
    expect(html).toContain('aria-checked="true"');
    expect(html).toContain("隐藏侧栏");
    expect(html.indexOf('role="radiogroup"')).toBeLessThan(html.indexOf('class="app-rail"'));
    expect(html.indexOf("隐藏侧栏")).toBeLessThan(html.indexOf('class="app-rail"'));
  });

  it("uses the session mode for an active session and the pending mode on home", () => {
    const active = renderSidebar("chat", false, false, { ...CHAT_SIDEBAR, activeId: "s" } as ComponentProps<typeof Sidebar>, "claude", "code");
    const home = renderSidebar("chat", false, false, CHAT_SIDEBAR, "claude", "code");
    expect(modeButton(active, "claude")).toContain('aria-checked="true"');
    expect(modeButton(active, "code")).toContain('aria-checked="false"');
    expect(modeButton(home, "code")).toContain('aria-checked="true"');
    expect(modeButton(home, "claude")).toContain('aria-checked="false"');
  });

  it("两个目的地都渲染全局行族；目的地上下文只在目的地页挂载", () => {
    expect(renderSidebar("plugins")).toContain('aria-label="插件上下文"');
    expect(renderSidebar("chat")).not.toContain('aria-label="插件上下文"');
    for (const destination of ["chat", "plugins"] as const) {
      const html = renderSidebar(destination);
      expect(html, destination).toContain('aria-label="全局功能"');
      expect(html, destination).toContain('data-row="new"');
      expect(html, destination).not.toContain('aria-label="demo-ws"');
    }
  });

  it("会话列按目的地挂载：chat 在列内、目的地页换成上下文列", () => {
    expect(renderSidebar("chat")).toContain('class="side-wrap"');
    expect(renderSidebar("chat")).toContain('class="side"');
    expect(renderSidebar("plugins")).toContain('class="side-wrap"');
    expect(renderSidebar("plugins")).not.toContain('class="side"');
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
      projects: [project],
      sessions: [session],
    } as unknown as ComponentProps<typeof Sidebar>;
    for (const state of [
      { running: new Set([runKey("/a", "same")]), waitingIds: new Set<string>() },
      { running: new Set<string>(), waitingIds: new Set([runKey("/a", "same")]) },
    ]) {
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

  it("Hide sidebar moves focus to the visible header Show sidebar control after collapse renders", async () => {
    const view = await mountSidebarShell("chat");
    try {
      const hide = view.find((node) => node.getAttribute("class") === "surface-mode-hide");
      hide.focus();
      expect(document.activeElement).toBe(hide);
      act(() => { fire(hide, "onClick"); });
      await view.settle();
      const show = view.headerToggle();
      expect(show.getAttribute("aria-label")).toBe("展开侧栏");
      expect(document.activeElement).toBe(show);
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
      expect((html.match(/class="avatar"/g) ?? []).length).toBe(1);
      expect(html).not.toContain('avatar-label');
      expect(html).not.toContain('side-foot');
      expect(html).not.toContain('provider-dot');
    }
  });
});
