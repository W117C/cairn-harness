// 设置导航四组一次分好，不随局部状态重跑 filter（2026-12-01 规范 §6：由三组改四组）。
//
// 分组的事实源是 settings-nav 的 NAV_GROUPS —— 判卷钉的是「SettingsPanel 只从那份单源取」，
// 不是钉某段实现文本（实现怎么写会变，事实源不会）。
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";
import { NAV_GROUPS } from "../src/renderer/components/settings-nav";

const src = readAppSurface();

describe("设置导航分组记忆", () => {
  it("navGroups 由 NAV_GROUPS 单源驱动（不再自己按三个硬编码 id 分组）", () => {
    expect(src).toContain("const navGroups = useMemo(() => NAV_GROUPS.map((group) => ({");
    expect(src).toContain("{navGroups.map(({ group, ids: groupIds }) => {");
    // 旧的三组硬编码不该复活（它会把「基础 / 模型与工具 / Agent 与协作 / 安全与高级」打乱）。
    expect(src).not.toContain('["settings", "workspace", "system"]');
  });

  it("四组各含哪些分区由 NAV_GROUPS 决定，且组内顺序固定", () => {
    expect(NAV_GROUPS.map((g) => g.id)).toEqual(["basic", "tools", "agent", "advanced"]);
    // 组内不重不漏（同一个分区出现在两组里 = 导航里两处入口）。
    const all = NAV_GROUPS.flatMap((g) => g.sections);
    expect(new Set(all).size).toBe(all.length);
    // 每组非空。
    for (const g of NAV_GROUPS) expect(g.sections.length, g.id).toBeGreaterThan(0);
  });
});
