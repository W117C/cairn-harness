import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EmptyContext } from "../src/renderer/p2/EmptyContext";
import { pickRecentSessions } from "../src/renderer/derived/recent-sessions";
import { readAppSurface } from "./helpers/app-surface";

const css = readFileSync(fileURLToPath(new URL("../src/renderer/styles.css", import.meta.url)), "utf8");
const appSrc = readAppSurface();

const ITEMS = [
  { id: "s1", title: "修复输出闪烁", workspace: "/tmp/demo-ws" },
  { id: "s2", title: "整理设置分区", workspace: "/tmp/demo-ws" },
  { id: "s3", title: "思考体边缘渐隐", workspace: "/tmp/demo-ws" },
];

describe("EmptyContext：P2 保留组件", () => {
  it("有会话：一行 caption + N 条文本按钮，标题来自 props", () => {
    const html = renderToStaticMarkup(<EmptyContext items={ITEMS} label="最近会话" onOpen={() => {}} />);
    expect(html).toContain('class="empty-context"');
    expect(html).toContain('class="empty-context-label"');
    expect(html).toContain("最近会话");
    expect((html.match(/class="empty-context-item"/g) ?? []).length).toBe(3);
    for (const item of ITEMS) expect(html).toContain(item.title);
  });

  it("无会话：整块不渲染", () => {
    expect(renderToStaticMarkup(<EmptyContext items={[]} label="最近会话" onOpen={() => {}} />)).toBe("");
  });

  it("P1 首页不再挂载 EmptyContext 或最近会话承接行", () => {
    expect(appSrc).not.toContain("<EmptyContext");
    expect(appSrc).not.toContain('className="empty-recent"');
  });
});

describe("pickRecentSessions：只认真实会话（派生层纯函数）", () => {
  const base = { mtimeMs: 0, lines: 1, workspace: "/tmp/demo-ws" };
  const sessions = [
    { ...base, id: "a", title: "较早", mtimeMs: 10 },
    { ...base, id: "b", title: "最新", mtimeMs: 30 },
    { ...base, id: "c", title: "中间", mtimeMs: 20 },
    { ...base, id: "d", title: "第四", mtimeMs: 15 },
    { ...base, id: "e", title: "  ", mtimeMs: 40 },
    { ...base, id: "f", mtimeMs: 50 },
    { ...base, id: "g", title: "归档", mtimeMs: 60, archived: true },
    { ...base, id: "h", title: "别的项目", mtimeMs: 70, workspace: "/tmp/other" },
  ];
  it("按 mtime 降序取 3 条，过滤无标题 / 空白 / 归档 / 别的工作区", () => {
    expect(pickRecentSessions(sessions, "/tmp/demo-ws").map((s) => s.id)).toEqual(["b", "c", "d"]);
  });
  it("workspace=null 不按工作区过滤；空输入回空数组", () => {
    expect(pickRecentSessions([], null)).toEqual([]);
    expect(pickRecentSessions(sessions, null).map((s) => s.id)).toEqual(["h", "b", "c"]);
  });
  it("纯函数：filter 后再 sort，不改调用方的数组顺序", () => {
    const before = sessions.map((s) => s.id);
    pickRecentSessions(sessions, "/tmp/demo-ws");
    expect(sessions.map((s) => s.id)).toEqual(before);
  });
});

describe("CSS：P2 组件样式保留", () => {
  it(".empty-recent 随栈排版", () => {
    expect(css).toMatch(/\.empty-recent\s*\{[^}]*flex:\s*none/);
  });

  it("承接行沿用 --col-max / --reading-pad-x 单源与 rise-in 家族", () => {
    const rule = css.match(/\.empty-context\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("max-width: var(--col-max)");
    expect(rule).toContain("padding: var(--space-md) var(--reading-pad-x) 0");
    expect(rule).toContain("animation: rise-in var(--t-rise-in-long) var(--t-stagger-chip) both");
  });

  it("文本按钮命中区 ≥24px 且有 focus-visible", () => {
    const rule = css.match(/\.empty-context-item\s*\{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("min-height: 24px");
    expect(css).toContain(".empty-context-item:focus-visible");
  });
});
