// 业主裁「A 轻度 + B 轻度」落地判卷（2026-11-08 第 1053 页）
//
// 样板（第 1052 页）用的是带 !important 的元素覆盖，只负责「看起来会怎样」；
// 落地必须回到语义 token 单源，且不碰亮色、不碰反白文字、不扩大浮层降层范围。
import { readRendererFile, readWorkbenchStyles } from "./helpers/app-surface";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readWorkbenchStyles();
const tokens = readFileSync(fileURLToPath(new URL("../src/renderer/tokens.css", import.meta.url)), "utf8");
const boot = readFileSync(fileURLToPath(new URL("../src/main/boot-theme.ts", import.meta.url)), "utf8");
const bootTest = readFileSync(fileURLToPath(new URL("./boot-theme.test.ts", import.meta.url)), "utf8");
const landed = css.slice(css.indexOf("第 1053 页 · 业主裁「B 轻度」"));
const theme = readRendererFile("cairn-theme.css");

describe("暗色表面与描边由 Codex 语义令牌供给", () => {
  it("画布、卡片与控件边框使用主题自己的三个角色", () => {
    expect(theme).toContain('html[data-theme="dark"] {');
    expect(theme).toContain("--bg-100: var(--cairn-surface-base)");
    expect(theme).toContain("--bg-000: var(--cairn-surface-card)");
    expect(theme).toContain("--hairline-strong: var(--cairn-border-control)");
  });

  it("输入卡和浮层使用主题表面，两个主题都提供卡片角色", () => {
    expect((css.match(/hsl\(var\(--surface-card, var\(--bg-000\)\)\)/g) ?? []).length).toBe(2);
    expect(theme).toMatch(/\.app \.main \.composer-card\s*\{[^}]*background:\s*hsl\(var\(--bg-000\)\)/s);
    expect(theme).toContain("--cairn-surface-card: 240 6% 9%");
    expect(theme).toContain("--cairn-surface-card: 0 0% 100%");
  });

  it("不改全局 --bg-000：三处反白文字仍拿它当对比色", () => {
    expect((css.match(/color: hsl\(var\(--bg-000\)\)/g) ?? []).length).toBeGreaterThanOrEqual(3);
    expect(css).not.toMatch(/--bg-000:\s*60 2\.4% 18\.4%/);
  });

  it("html 暗色块锁定 Codex 冷中性石墨定值与描边对比", () => {
    expect(tokens).toContain("--bg-100: 240 7% 5.5%");
    expect(tokens).toContain("--hairline-strong: hsl(var(--text-000) / 13%)");
  });

  it("启动底色同步到 #1b1b1b，避免首帧色差（同类调用路径一并修）", () => {
    expect(boot).toContain('? "#1b1b1b" : "#fcfcfb"');
    expect(bootTest).toContain('toBe("#1b1b1b")');
  });
});

describe("B 轻度：菜单背景轻降层", () => {
  it("9% 黑、不吃点击、层级低于弹层，且只在暗色（亮色未验证不报绿）", () => {
    expect(landed).toContain('[data-theme="dark"] body:has(.chip-pop.show)::after');
    expect(css).not.toMatch(/^body:has\(\.chip-pop\.show\)::after \{/m);
    expect(landed).toContain("hsl(0 0% 0% / 9%)");
    expect(landed).toContain("pointer-events: none");
    expect(landed).toContain("z-index: 35");
  });

  it("只覆盖样板验证过的项目菜单，不泛化到 stacking context 更低的浮层", () => {
    expect(css).not.toContain("body:has(.pop.show)::after");
    expect(landed).toContain(".zone-composer 只有 11"); // 范围限制的归因写在 CSS 注释里
  });
});

describe("不照搬样板", () => {
  it("落地段落没有 !important（样板覆盖不可进产品）", () => {
    expect(landed.length).toBeGreaterThan(0);
    expect(landed).not.toContain("!important");
  });
});
