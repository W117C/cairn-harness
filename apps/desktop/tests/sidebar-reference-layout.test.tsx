// 参考版式批（2026-12-22）：会话行菜单、侧栏视图菜单、后台命令头部行。
// 三份参考的共同读法：分组 + 右侧键帽/箭头、低频项进子菜单、危险项独立成组。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionFilterMenu } from "../src/renderer/components/SessionFilterMenu";
import { STR } from "../src/renderer/strings";

const read = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const sidebar = read("../src/renderer/components/Sidebar.tsx");
const filterCss = read("../src/renderer/components/sidebar-filter.css");
const bgCss = read("../src/renderer/components/background-commands.css");

describe("会话行菜单：键帽、分组与「更多」子菜单", () => {
  const menu = sidebar.slice(sidebar.indexOf("<DropdownMenu.Content"), sidebar.indexOf("</DropdownMenu.Content>"));

  it("五个常用项带真键帽（P/R/F/A/⌫），并各自真落动作", () => {
    for (const k of ["P", "R", "F", "A", "Backspace"]) {
      expect(menu).toContain(`aria-keyshortcuts="${k}"`);
    }
    expect(menu).toContain('e.key.toLowerCase()');
    expect(menu).toContain('k === "p"');
    expect(menu).toContain('k === "r"');
    expect(menu).toContain('k === "f"');
    expect(menu).toContain('k === "a"');
    expect(menu).toContain('e.key === "Backspace" || e.key === "Delete"');
  });

  it("分组：归档/删除在分隔线之下，删除整行危险色", () => {
    const sep = menu.indexOf('<DropdownMenu.Separator className="menu-sep" />');
    expect(sep).toBeGreaterThan(-1);
    expect(menu.indexOf("STR.sessionMenu.archive")).toBeGreaterThan(sep);
    expect(menu).toContain('className="menu-item danger-text" aria-keyshortcuts="Backspace"');
  });

  it("低频项收进「更多」子菜单，不再平铺撑高菜单", () => {
    const more = menu.slice(menu.indexOf("STR.sessionMenu.more"));
    expect(menu).toContain("<DropdownMenu.SubTrigger");
    for (const s of ["STR.sessionMenu.preview", "STR.sessionMenu.wtIsolate", "STR.sessionMenu.wtMerge", "STR.sessionMenu.openInCli"]) {
      expect(more).toContain(s);
    }
  });

  it("键帽样式：标签占满、键帽贴右缘（styles.css）", () => {
    const styles = read("../src/renderer/styles.css");
    expect(styles).toMatch(/\.menu-item > \.mi-kbd\s*\{[^}]*margin-left: auto/s);
    expect(styles).toMatch(/\.menu-item > \.mi-label\s*\{[^}]*flex: 1 1 auto/s);
  });
});

describe("视图菜单：排序 / 筛选两支飞出子菜单 + 恢复默认", () => {
  const base = {
    sort: "recent" as const,
    onSort: () => undefined,
    filter: "all" as const,
    filterCounts: [{ id: "all" as const, label: STR.filter.all, count: 2 }],
    density: "comfortable" as const,
    onChangeFilter: () => undefined,
    onChangeDensity: () => undefined,
  };

  it("两支分组行带当前值；子菜单选项仍在（含 data-sort-choice / data-filter 锚）", () => {
    const h = renderToStaticMarkup(<SessionFilterMenu {...base} />);
    expect(h).toContain(STR.filter.sortBy);
    expect(h).toContain(STR.filter.title);
    expect(h).toContain(STR.filter.sortRecent);
    // 子菜单悬停/点开才挂 DOM（SSR 关态看不见）⇒ 锚点读源文。
    const src = read("../src/renderer/components/SessionFilterMenu.tsx");
    expect(src).toContain("data-sort-choice");
    expect(src).toContain("data-filter");
  });

  it("恢复默认：已是默认值时置灰（disabled），改过排序后可用", () => {
    expect(renderToStaticMarkup(<SessionFilterMenu {...base} />)).toContain(STR.filter.reset);
    expect(renderToStaticMarkup(<SessionFilterMenu {...base} />)).toMatch(/disabled[^>]*>[^<]*/);
    const changed = renderToStaticMarkup(<SessionFilterMenu {...base} sort="title" />);
    expect(changed).not.toMatch(/<button[^>]*disabled[^>]*>[\s\S]*?恢复默认/);
  });

  it("子菜单向右飞出且不被菜单外框裁掉（overflow: visible）", () => {
    expect(filterCss).toMatch(/\.side-filter-sub\s*\{[^}]*left: calc\(100% \+ 4px\)/s);
    expect(filterCss).toMatch(/\.side-filter-item\s*\{[^}]*position: relative/s);
    expect(filterCss).toMatch(/\.side-filter-menu\s*\{[^}]*overflow: visible/s);
  });
});

describe("后台命令头部行", () => {
  it("等宽类别 + 粗体命令 + 状态，左对齐成一行", () => {
    const src = read("../src/renderer/components/BackgroundCommands.tsx");
    expect(src).toContain('className="bg-head"');
    expect(src).toContain('className="bg-kind"');
    expect(bgCss).toMatch(/\.bg-head code\s*\{[^}]*font-weight: var\(--fw-medium\)/s);
    expect(bgCss).toMatch(/\.bg-kind\s*\{[^}]*font-family/s);
  });
});
