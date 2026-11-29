import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRail } from "../src/renderer/components/AppRail";
import { keysOf } from "../src/renderer/shortcuts";

// P1 Task 6: the primary rail has exactly the four official rows. Cairn-only
// capabilities remain reachable through Settings → General → CapabilityLinks.
describe("AppRail（单栏顶部行族）", () => {
  const html = (destination: "chat" | "plugins" | "memory" | "automation") =>
    renderToStaticMarkup(
      <AppRail
        destination={destination}
        onOpen={() => undefined}
        onNewTask={() => undefined}
        onSettings={() => undefined}
        badges={{ automation: 3 }}
      />,
    );

  it("renders exactly New, Search, Routines, Customize in official order", () => {
    const h = html("chat");
    expect(h).toContain('aria-label="全局功能"');
    const rows = [...h.matchAll(/<(?:button)[^>]*class="app-rail-item"[^>]*>/g)].map((match) => match[0]);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain('data-row="new"');
    expect(rows[1]).toContain('data-row="search"');
    expect(rows[2]).toContain('data-destination="automation"');
    expect(rows[3]).toContain('data-row="customize"');
    expect(h).not.toContain('data-destination="plugins"');
    expect(h).not.toContain('data-destination="memory"');
  });

  it("uses the official row labels while retaining the durable route types", () => {
    const h = html("chat");
    for (const label of ["新任务", "搜索", "定时任务", "自定义"]) {
      expect(h).toContain(`>${label}</span>`);
    }
    expect(h).not.toContain(">技能</span>");
    expect(h).not.toContain(">记忆</span>");
  });

  it("keeps the New shortcut tied to the shortcut table", () => {
    const h = html("chat");
    expect(h).toContain(`title="新任务（${keysOf("new-session")}）"`);
    expect(h).toContain(`class="app-rail-keys">${keysOf("new-session")}</kbd>`);
  });

  it("keeps Search controlled and distinct from the command palette", () => {
    const closed = html("chat");
    expect(closed).toContain('data-sidebar-search-toggle="true"');
    expect(closed).toContain('aria-label="搜索会话"');
    expect(closed).toContain('aria-expanded="false"');
    const open = renderToStaticMarkup(
      <AppRail destination="chat" onOpen={() => undefined} onNewTask={() => undefined} onSettings={() => undefined} searchOpen />,
    );
    expect(open).toContain('aria-expanded="true"');
  });

  it("marks only a visible durable destination as current", () => {
    for (const destination of ["chat", "plugins", "memory", "automation"] as const) {
      const current = html(destination).match(/aria-current="page"/g) ?? [];
      if (destination === "automation") expect(current, destination).toHaveLength(1);
      else expect(current, destination).toHaveLength(0);
    }
    expect(html("automation")).toMatch(/data-destination="automation"[^>]*aria-current="page"/);
  });

  it("puts Routines badges in the visible row and accessible name", () => {
    const h = html("automation");
    expect(h).toContain('class="app-rail-badge"');
    expect(h).toContain("3");
    expect(h).toContain('aria-label="定时任务，3 项"');
  });
});
