// 减少动态下的 JS 滚动（2026-10-18）：CSS 的 scroll-behavior 管不到显式 smooth 的 scrollTo/scrollIntoView；
// 回底钮、⌘↑/⌘↓、目录跳转都得跟着降级，否则“减少动态”只关掉了一半。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { shouldReduceMotion } from "../src/renderer/state/motion-pref";
import { scrollBehavior } from "../src/renderer/useStickyScroll";
import { readAppShell } from "./helpers/app-surface";

const app = readAppShell();
const hook = readFileSync(fileURLToPath(new URL("../src/renderer/useStickyScroll.ts", import.meta.url)), "utf8");

describe("scrollBehavior", () => {
  it("非 smooth 原样返回；无 matchMedia 环境原样返回", () => {
    expect(scrollBehavior("auto")).toBe("auto");
    expect(scrollBehavior("instant")).toBe("instant");
    const g = globalThis as unknown as { window?: unknown };
    const had = "window" in g;
    const prev = g.window;
    delete g.window;
    expect(scrollBehavior("smooth")).toBe("smooth");
    if (had) g.window = prev;
  });

  it("reduce 时 smooth 降级为 auto；未开启时不降级", () => {
    const g = globalThis as unknown as { window?: { matchMedia: (q: string) => { matches: boolean } } };
    const had = "window" in g;
    const prev = g.window;
    g.window = { matchMedia: () => ({ matches: true }) };
    expect(scrollBehavior("smooth")).toBe("auto");
    g.window = { matchMedia: () => ({ matches: false }) };
    expect(scrollBehavior("smooth")).toBe("smooth");
    if (had) g.window = prev; else delete g.window;
  });

  it("应用内减弱动效即时覆盖系统默认，关闭后恢复平滑滚动", () => {
    const root = { dataset: { reduceMotion: "true" } };
    const media = { matches: false };
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("window", { matchMedia: () => media });
    try {
      expect(shouldReduceMotion()).toBe(true);
      expect(scrollBehavior("smooth")).toBe("auto");
      expect(scrollBehavior("instant")).toBe("instant");
      root.dataset.reduceMotion = "";
      expect(shouldReduceMotion()).toBe(false);
      expect(scrollBehavior("smooth")).toBe("smooth");
      media.matches = true;
      expect(shouldReduceMotion()).toBe(true);
      expect(scrollBehavior("smooth")).toBe("auto");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("接线：三个滚动方法 + App 的两处 scrollIntoView 都走它", () => {
    expect(hook.match(/behavior: scrollBehavior\(behavior\)/g)?.length).toBe(3);
    expect(app.match(/scrollBehavior\("smooth"\)/g)?.length).toBe(2);
    const find = readFileSync(fileURLToPath(new URL("../src/renderer/components/FindBar.tsx", import.meta.url)), "utf8");
    expect(find).toContain('behavior: scrollBehavior("smooth")');
  });
});
