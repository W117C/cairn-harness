import "./helpers/dom-host-install";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { AccountMenu } from "../src/renderer/components/AccountMenu";
import { AddProjectMenu } from "../src/renderer/components/AddProjectMenu";
import { AppRail } from "../src/renderer/components/AppRail";
import { PageContextSidebar } from "../src/renderer/components/PageContextSidebar";
import { Sidebar } from "../src/renderer/components/Sidebar";
import { PAGE_CONTEXT_ITEMS } from "../src/renderer/navigation";
import { setLocale } from "../src/renderer/state/locale";
import { fire, type ElementNode } from "./helpers/dom-host";

const noop = (): void => undefined;

const SIDEBAR_PROPS = {
  projects: [],
  sessions: [{ id: "s", workspace: "/tmp", title: "Session", mtimeMs: Date.now(), lines: 1 }],
  filter: "all" as const,
  filterCounts: [
    { id: "all" as const, label: "全部", count: 1 },
    { id: "running" as const, label: "运行中", count: 0 },
    { id: "pinned" as const, label: "已置顶", count: 0 },
    { id: "archived" as const, label: "已归档", count: 0 },
    { id: "scheduled" as const, label: "定时任务", count: 0 },
  ],
  activeId: null,
  activeWorkspace: null,
  running: new Set<string>(),
  waitingIds: new Set<string>(),
  outcomes: new Map(),
  onOpen: noop,
  onNewTask: noop,
  onOpenPalette: noop,
  onSwitchWorkspace: noop,
  onAddProject: async () => undefined,
  onCloneProject: async () => undefined,
  onOpenNewProjectDialog: noop,
  onUpdateProject: async () => undefined,
  onRelocateProject: async () => undefined,
  onRemoveProject: async () => undefined,
  onRevealProject: noop,
  onPickDirectory: async () => null,
} satisfies React.ComponentProps<typeof Sidebar>;

function elements(node: ElementNode): ElementNode[] {
  return node.childNodes.flatMap((child) => child.nodeType === 1 ? [child, ...elements(child)] : []);
}

let reportConsoleError: typeof console.error;
beforeEach(() => {
  reportConsoleError = console.error;
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    // Radix warns when its closed menu is server-rendered. These tests assert
    // catalog output, not SSR hydration; keep every other error visible.
    if (String(args[0]).includes("useLayoutEffect does nothing on the server")) return;
    reportConsoleError(...args);
  });
});

afterEach(() => {
  setLocale("zh-CN");
  vi.restoreAllMocks();
});

describe("sidebar active English catalog", () => {
  it("updates mounted filter labels and accessible names after a live locale switch", async () => {
    setLocale("zh-CN");
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    await act(async () => { root = createRoot(host as unknown as HTMLElement); root.render(<Sidebar {...SIDEBAR_PROPS} />); });
    // SessionFilterMenu 是 lazy()：轮询等懒包落地（宏任务几拍后才出现触发钮）。
    for (let attempt = 0; attempt < 10 && elements(host).find((node) => node.getAttribute("class") === "iconbtn side-filter-btn") === undefined; attempt++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
    try {
      const trigger = elements(host).find((node) => node.getAttribute("class") === "iconbtn side-filter-btn");
      expect(trigger).toBeDefined();
      act(() => { fire(trigger as ElementNode, "onClick"); });
      const running = () => elements(host).find((node) => node.getAttribute("data-filter") === "running");
      expect(running()?.getAttribute("aria-label")).toBe("运行中（0）");
      expect(running()?.textContent).toContain("运行中");
      expect(trigger?.getAttribute("aria-label")).toBe("筛选会话：全部");

      act(() => { setLocale("en-US"); });

      expect(trigger?.getAttribute("aria-label")).toBe("Filter sessions: All");
      expect(running()?.getAttribute("aria-label")).toBe("Running (0)");
      expect(running()?.textContent).toContain("Running");
      expect(running()?.textContent).not.toContain("运行中");
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("localizes the official rail and navigation semantics", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<AppRail destination="automation" onOpen={noop} onNewTask={noop} onSettings={noop} badges={{ automation: 2 }} />);
    expect(html).toContain('aria-label="Global navigation"');
    expect(html).toContain(">New</span>");
    expect(html).toContain(">Search</span>");
    expect(html).toContain(">Routines</span>");
    expect(html).toContain(">Customize</span>");
    expect(html).toContain('aria-label="Routines, 2 items"');
  });

  it("localizes account, theme and reduced-motion menu labels", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(<AccountMenu onOpenSettings={noop} theme="dark" onThemeChange={noop} />);
    expect(html).toContain('aria-label="Settings, appearance &amp; usage"');
    // Radix menu content is mounted only when open; its active-catalog keys are
    // covered by locale-runtime's P1 key contract.
    expect(html).toContain('class="avatar"');
  });

  it("localizes page context labels and filters without changing filter ids", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(
      <PageContextSidebar destination="plugins" items={PAGE_CONTEXT_ITEMS.plugins} activeFilter="all" onFilter={noop} />,
    );
    expect(html).toContain('aria-label="Plugins context"');
    expect(html).toContain("All capabilities");
    expect(html).toContain("Favorites");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain("MCP");
  });

  it("localizes relative timestamps in session rows", () => {
    setLocale("en-US");
    const html = renderToStaticMarkup(
      <Sidebar
        projects={[]}
        sessions={[{ id: "s", workspace: "/tmp", title: "Session", mtimeMs: Date.now() - 120_000, lines: 1 }]}
        activeId={null} activeWorkspace={null} running={new Set()} waitingIds={new Set()} outcomes={new Map()}
        onOpen={noop} onNewTask={noop} onOpenPalette={noop} onSwitchWorkspace={noop}
        onAddProject={async () => undefined} onCloneProject={async () => undefined}
        onOpenNewProjectDialog={noop} onUpdateProject={async () => undefined}
        onRelocateProject={async () => undefined} onRemoveProject={async () => undefined}
        onRevealProject={noop} onPickDirectory={async () => null}
      />,
    );
    expect(html).toContain("2 minutes ago");
  });

  it("localizes the project picker trigger and the sidebar empty state", () => {
    setLocale("en-US");
    const picker = renderToStaticMarkup(
      <AddProjectMenu onPickDirectory={async () => null} onAddProject={async () => undefined} onOpenNewProjectDialog={noop} onCloneProject={async () => undefined} activePaths={[]} />,
    );
    expect(picker).toContain("Add project");
    expect(picker).toMatch(/title="Add project \([^)]*opens a folder\)"/);
    const sidebar = renderToStaticMarkup(
      <Sidebar
        projects={[]} sessions={[]} activeId={null} activeWorkspace={null}
        running={new Set()} waitingIds={new Set()} outcomes={new Map()}
        onOpen={noop} onNewTask={noop} onOpenPalette={noop} onSwitchWorkspace={noop}
        onAddProject={async () => undefined} onCloneProject={async () => undefined}
        onOpenNewProjectDialog={noop} onUpdateProject={async () => undefined}
        onRelocateProject={async () => undefined} onRemoveProject={async () => undefined}
        onRevealProject={noop} onPickDirectory={async () => null}
      />,
    );
    expect(sidebar).toContain("No tasks yet");
    expect(sidebar).toContain('aria-label="Session list"');
  });
});
