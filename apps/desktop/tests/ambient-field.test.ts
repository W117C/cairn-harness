// 氛围层判卷（2026-12-08）：粒子画布 + 角落辉光。
//
// 钉的是**会伤到用户**的那几件事，不是「有没有这个组件」：
//   ① 粒子数有硬上限（装饰不是演示；越界就该换离屏 sprite 批绘）；
//   ② 三件套暂停齐全（visibilitychange / IntersectionObserver / 非激活态）——缺一个就是常驻烧 CPU；
//   ③ DPR 封顶 + setTransform（否则高分屏上粒子糊成一片或填充率爆炸）；
//   ④ 两层都是负层 + 不吃指针，且 `.main` 真的是层叠上下文（负层才有地方落）；
//   ⑤ 减弱动效不在本层另开媒体查询（全局只有一块），画布循环由 JS 侧停成静帧；
//   ⑥ 亮暗两套主题都定义了氛围令牌（少一套 ⇒ 另一套主题下整层失效）。
import { describe, expect, it } from "vitest";
import { readRendererFile } from "./helpers/app-surface";
import {
  AMBIENT_ATTR,
  DEFAULT_AMBIENT_TIER,
  ambientEnabled,
  ambientParticleCount,
  normalizeAmbientTier,
  type AmbientTier,
} from "../src/renderer/state/ambient";

const css = readRendererFile("components/ambient-field.css");
const comp = readRendererFile("components/AmbientField.tsx");
const theme = readRendererFile("cairn-theme.css");
const entry = readRendererFile("main.tsx");
const strip = (s: string): string => s.replace(/\/\*[\s\S]*?\*\//g, "");

describe("氛围层", () => {
  it("粒子数按档位封顶（关 0 / 微 36 / 活 84）", () => {
    expect(ambientParticleCount("off")).toBe(0);
    expect(ambientParticleCount("subtle")).toBe(36);
    expect(ambientParticleCount("lively")).toBe(84);
    // 上限不许超过「单帧 arc 逐粒画」还划算的量级（>1000 才需要离屏 sprite 批绘）。
    expect(ambientParticleCount("lively")).toBeLessThan(200);
    expect(ambientEnabled("off")).toBe(false);
    expect(ambientEnabled("subtle")).toBe(true);
  });

  it("非法/缺失档位回缺省（缺省是「微」，不是「关」）", () => {
    expect(normalizeAmbientTier(undefined)).toBe(DEFAULT_AMBIENT_TIER);
    expect(normalizeAmbientTier("nope")).toBe(DEFAULT_AMBIENT_TIER);
    expect(normalizeAmbientTier(null)).toBe(DEFAULT_AMBIENT_TIER);
    expect(normalizeAmbientTier("lively")).toBe("lively");
    expect(DEFAULT_AMBIENT_TIER satisfies AmbientTier).toBe("subtle");
  });

  it("根属性名与其它窗口级偏好同款（写属性，不加 class）", () => {
    expect(AMBIENT_ATTR).toBe("data-ambient");
  });

  it("三件套暂停齐全，且清理时全部摘掉", () => {
    expect(comp).toContain('document.addEventListener("visibilitychange"');
    expect(comp).toContain("new IntersectionObserver");
    expect(comp).toContain("window.cancelAnimationFrame");
    expect(comp).toContain('document.removeEventListener("visibilitychange"');
    expect(comp).toContain("io.disconnect()");
    // 非激活态不许继续跑循环。
    expect(comp).toMatch(/if \(raf !== 0 \|\| !active \|\| document\.visibilityState !== "visible"\) return;/);
  });

  it("恢复时不跳变：elapsed 累加、起跑时重置 last", () => {
    expect(comp).toContain("elapsed += dt;");
    expect(comp).toContain("last = performance.now();");
    expect(comp).not.toContain("draw(now,");
  });

  it("尺寸变化盯画布自身（侧栏收放 / 检查器拖宽不触发 window.resize）", () => {
    expect(comp).toContain("new ResizeObserver");
    expect(comp).toContain("boxWatcher.observe(cv);");
    expect(comp).not.toContain('window.addEventListener("resize"');
  });

  it("DPR 封顶 2 且 resize 时 setTransform（不是只改 style 宽高）", () => {
    expect(comp).toContain("const MAX_DPR = 2;");
    expect(comp).toContain("Math.min(window.devicePixelRatio || 1, MAX_DPR)");
    expect(comp).toContain("ctx.setTransform(dpr, 0, 0, dpr, 0, 0);");
  });

  it("粒子状态放定长 Float32Array + 精灵预渲染（循环内零对象分配）", () => {
    expect(comp).toContain("new Float32Array(count)");
    // 墨色按 alpha 桶预渲染成精灵，循环里只按下标 drawImage（不逐帧拼 fillStyle 串）。
    expect(comp).toContain("sprites = hues.flatMap");
    expect(comp).toContain("ctx.drawImage(sprite");
    expect(comp).not.toMatch(/ctx\.fillStyle = `hsl/);
    // 中心渐隐：粒子只铺四周，不压输入区与问候语。
    expect(strip(css)).toContain("mask-image: radial-gradient");
  });

  it("减弱动效 ⇒ 只画一帧静止散布（不跑循环）", () => {
    expect(comp).toContain("const still = appMotionReduced();");
    expect(comp).toContain("if (still) {");
    // 静帧也必须跟着画布尺寸重画（否则被拉伸成椭圆）。
    expect(comp).toContain("boxWatcher.observe(cv);");
  });

  it("两层都是负层、不吃指针，且 .main 是层叠上下文（负层才有地方落）", () => {
    const body = strip(css);
    expect(body).toContain(".main { isolation: isolate; }");
    expect(body).toMatch(/\.ambient-aura,\s*\.ambient-field\s*\{[^}]*z-index: -1;[^}]*pointer-events: none;/);
    expect(body).toContain('.ambient-aura[data-active="true"]');
    expect(body).toContain('.ambient-field[data-active="true"]');
  });

  it("辉光画在 ::before 上并自带呼吸（外层管淡入淡出，两层不打架）", () => {
    const body = strip(css);
    expect(body).toContain(".ambient-aura::before");
    expect(body).toContain("animation: ambient-breathe 14s var(--ease-in-out) infinite;");
    // 渐变必须挂在 ::before 上：挂在外层会和 data-active 的 opacity 过渡抢同一个属性。
    expect(body).not.toMatch(/\.ambient-aura\s*\{[^}]*radial-gradient/);
    // 非激活态必须停掉呼吸动画（隐藏的整屏图层不许继续占合成器）。
    expect(body).toContain('.ambient-aura[data-active="false"]::before { animation: none; }');
    // 挂载即播的淡入：mount 时 data-active 已是 true，transition 无「变化前样式」可过渡。
    expect(body).toContain("animation: ambient-in var(--t-slow) backwards;");
    expect(body).toContain("@keyframes ambient-in");
  });

  it("本层不另开减弱动效媒体查询（全局只有一块）", () => {
    expect(strip(css)).not.toContain("prefers-reduced-motion");
    expect(strip(css)).not.toContain("data-reduce-motion");
  });

  it("亮暗两套主题都定义氛围令牌（少一套 ⇒ 该主题下整层失效）", () => {
    for (const mode of ["dark", "light"] as const) {
      const start = theme.indexOf(`html[data-theme="${mode}"] {`);
      expect(start, `缺少 ${mode} 块`).toBeGreaterThan(-1);
      const block = theme.slice(start, theme.indexOf("\n}", start));
      for (const name of ["--ambient-a", "--ambient-b", "--ambient-a-alpha", "--ambient-b-alpha", "--ambient-ink-a", "--ambient-ink-b"]) {
        expect(block, `${mode} 缺少 ${name}`).toContain(`${name}:`);
      }
    }
  });

  it("样式在 cairn-theme 之前载入（不破坏「theme 压底」接线）", () => {
    const at = (needle: string): number => entry.indexOf(needle);
    expect(at('"./components/ambient-field.css"')).toBeGreaterThan(-1);
    expect(at('"./components/ambient-field.css"')).toBeLessThan(at('"./cairn-theme.css"'));
  });
});
