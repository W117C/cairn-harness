// 第 1157 页：筛选元数据从静态 find 改为一次建表，Sidebar 与筛选菜单共用。
// 2026-11-29 迁移（台账第 1342 页）：P1 双语运行时后，筛选标签改走 useStrings 的
// filter 词表（菜单项与触发钮都随 locale 即时切换）；sessions-view 的查询表仍是
// 唯一事实源，侧栏 re-export 共用。
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const src = readAppSurface();

describe("sessionFilterInfo", () => {
  it("Sidebar/菜单都走同一查询", () => {
    expect(src).toContain("const SESSION_FILTER_BY_ID = new Map(SESSION_FILTERS.map((f) => [f.id, f] as const));");
    expect(src).toContain("STR.filter[props.filter]");
    expect(src).toContain("STR.filter[f.id]");
    expect(src).toContain('export { SESSION_FILTERS, SESSION_FILTER_NOTE, filterSessions, matchSession, type SessionFilterId } from "../sessions-view";');
  });
});
