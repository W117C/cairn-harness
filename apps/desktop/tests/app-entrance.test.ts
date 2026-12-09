// 应用壳入场编排判卷（2026-12-08）。
//
// 钉的是三件事：
//   ① 入场只在 `html[data-enter="run"]` 窗口内生效，且到点必须摘掉（否则之后每次挂载都重播）；
//   ② 收起态侧栏不许被 `both` 顶成可见（展开态才跑）；
//   ③ 主区入场只许淡入、不许位移（位移会改 getBoundingClientRect，窗口刚开时的几何读数会漂）。
// 任何一条都能造红：把选择器里的 `[data-enter="run"]` 去掉、把 expanded 条件去掉、
// 或给 .main 的关键帧加 translate，本判卷立刻红。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRendererFile } from "./helpers/app-surface";
import { ENTRANCE_ATTR, ENTRANCE_ATTR_VALUE, ENTRANCE_MS, beginEntrance } from "../src/renderer/state/app-entrance";

const css = readRendererFile("entrance.css");
const entry = readRendererFile("main.tsx");
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "");

describe("应用壳入场", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("起跑写根属性，到点摘掉（之后挂载的元素不再重播）", () => {
    // 桌面判卷跑在 node 环境（没有 jsdom）：用最小替身接住根属性读写。
    const attrs = new Map<string, string>();
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (k: string, v: string) => { attrs.set(k, v); },
        removeAttribute: (k: string) => { attrs.delete(k); },
      },
    });
    vi.stubGlobal("window", { setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms) });
    beginEntrance();
    expect(attrs.get(ENTRANCE_ATTR)).toBe(ENTRANCE_ATTR_VALUE);
    vi.advanceTimersByTime(ENTRANCE_MS - 1);
    expect(attrs.get(ENTRANCE_ATTR)).toBe(ENTRANCE_ATTR_VALUE);
    vi.advanceTimersByTime(2);
    expect(attrs.has(ENTRANCE_ATTR)).toBe(false);
  });

  it("main.tsx 在 render 之前起跑（与启动屏淡出同时起步）", () => {
    expect(entry).toContain('import { beginEntrance } from "./state/app-entrance";');
    expect(entry.indexOf("beginEntrance();")).toBeGreaterThan(-1);
    expect(entry.indexOf("beginEntrance();")).toBeLessThan(entry.indexOf("createRoot("));
  });

  it("三条入场规则全部锁在 html[data-enter=\"run\"] 之下", () => {
    const body = strip(css);
    const rules = [...body.matchAll(/^([^@\s][^{]*)\{[^}]*animation:[^}]*\}/gm)].map((m) => m[1]!.trim());
    expect(rules.length).toBe(3);
    for (const selector of rules) {
      expect(selector, `规则未锁在入场窗口内：${selector}`).toContain('html[data-enter="run"]');
    }
    expect(body).toContain("html[data-enter=\"run\"] .session-header");
    expect(body).toContain("html[data-enter=\"run\"] .main");
  });

  it("侧栏入场只在展开态跑（收起态本来 opacity:0，both 会把它顶成可见）", () => {
    const body = strip(css);
    expect(body).toContain('.app[data-sidebar="expanded"] .side-wrap');
    expect(body).not.toMatch(/html\[data-enter="run"\]\s+\.side-wrap\s*\{/);
  });

  it("主区入场只淡入不位移（几何读数不许漂）", () => {
    const body = strip(css);
    const fade = /@keyframes enter-fade\s*\{([\s\S]*?)\}/.exec(body)?.[1] ?? "";
    expect(fade).toContain("opacity");
    expect(fade).not.toContain("transform");
    const mainRule = /html\[data-enter="run"\]\s+\.main\s*\{([^}]*)\}/.exec(body)?.[1] ?? "";
    expect(mainRule).toContain("animation: enter-fade");
  });

  it("不在本文件另开减弱动效媒体查询（全局只有一块）", () => {
    expect(strip(css)).not.toContain("prefers-reduced-motion");
    expect(strip(css)).not.toContain("data-reduce-motion");
  });
});
