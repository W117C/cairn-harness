import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRail } from "../src/renderer/components/AppRail";
import { keysOf } from "../src/renderer/shortcuts";

describe("AppRail（收敛后的单栏顶部）", () => {
  const html = (searchOpen = false) =>
    renderToStaticMarkup(
      <AppRail
        onNewTask={() => undefined}
        searchOpen={searchOpen}
        onToggleSearch={() => undefined}
      />,
    );

  it("只渲染新会话与搜索两行", () => {
    const h = html();
    expect(h).toContain('aria-label="全局功能"');
    const rows = [...h.matchAll(/<(?:button)[^>]*class="app-rail-item"[^>]*>/g)].map((match) => match[0]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('data-row="new"');
    expect(rows[1]).toContain('data-row="search"');
    expect(h).not.toContain('data-destination="automation"');
    expect(h).not.toContain('data-row="customize"');
  });

  it("使用官方两行文案，不再常驻展示定时任务与自定义", () => {
    const h = html();
    expect(h).toContain(">新任务</span>");
    expect(h).toContain(">搜索</span>");
    expect(h).not.toContain(">定时任务</span>");
    expect(h).not.toContain(">自定义</span>");
  });

  it("keeps the New shortcut tied to the shortcut table", () => {
    const h = html();
    expect(h).toContain(`title="新任务（${keysOf("new-session")}）"`);
    expect(h).toContain(`class="app-rail-keys">${keysOf("new-session")}</kbd>`);
  });

  it("keeps Search controlled and distinct from the command palette", () => {
    const closed = html();
    expect(closed).toContain('data-sidebar-search-toggle="true"');
    expect(closed).toContain('aria-label="搜索任务"');
    expect(closed).toContain('aria-expanded="false"');
    expect(html(true)).toContain('aria-expanded="true"');
  });
});
