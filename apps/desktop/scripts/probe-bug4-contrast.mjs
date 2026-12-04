#!/usr/bin/env node
// 阶段 2 · bug 4 对比度探针：亮/暗两主题下量焦点环与相邻背景的对比度。
// 焦点环 = outline，颜色 = hsl(var(--cairn-focus-ring) / var(--cairn-focus-ring-alpha))，
// 画在元素外 outline-offset 处 —— 相邻背景是页面底色（--bg-100）与元素自身底色两者，
// 取**更差**的那个作为判据（环必须同时与两侧可区分）。
// 用法：node scripts/probe-bug4-contrast.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug4c-"));

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_DESKTOP_WORKSPACE: resolve(DESKTOP, "../.."), VITE_DEV_SERVER_URL: "http://localhost:5173" },
  headless: true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => {
  const root = document.getElementById("root");
  return root !== null && root.children.length > 0;
}, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(900);

// 进设置 › 权限与安全
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
await page.locator(".sp-nav-item", { hasText: "权限与安全" }).first().click();
await page.waitForTimeout(900);
await page.evaluate(() => {
  document.querySelector(".ss-details > summary")?.scrollIntoView({ block: "center" });
});
await page.waitForTimeout(500);

const measure = async (label) => {
  // 真实键盘 Tab 到目标：:focus-visible 只在键盘交互后匹配，element.focus() 不触发
  for (let i = 0; i < 80; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(60);
    const hit = await page.evaluate(() => document.activeElement?.matches(".ss-details > summary") ?? false);
    if (hit) { console.log(`  [${label}] 第 ${i + 1} 次 Tab 到达目标`); break; }
  }
  await page.waitForTimeout(300);
  return page.evaluate(() => {
  const parse = (s) => {
    if (!s) return null;
    // color(srgb r g b / a) —— Chrome 对部分 token 会输出这个格式
    const c = s.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
    if (c) return { r: +c[1] * 255, g: +c[2] * 255, b: +c[3] * 255, a: c[4] === undefined ? 1 : +c[4] };
    const m = s.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\)/);
    if (!m) return null;
    return { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] };
  };
  const over = (fg, bg) => {
    const a = fg.a;
    return { r: fg.r * a + bg.r * (1 - a), g: fg.g * a + bg.g * (1 - a), b: fg.b * a + bg.b * (1 - a), a: 1 };
  };
  const lum = (c) => {
    const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const el = document.querySelector(".ss-details > summary");
  const cs = getComputedStyle(el);
  const root = getComputedStyle(document.documentElement);

  // 环色：outline 的实际渲染色（含 alpha）叠到页面底色上
  const ringRaw = parse(cs.outlineColor);
  // 相邻背景：环画在元素外 offset 处，紧邻的是**元素外的页面底色**
  // 页面底色取 body 的实际背景
  const bodyBg = parse(getComputedStyle(document.body).backgroundColor);
  // 元素自身底色（环内侧相邻）
  const elBgRaw = parse(cs.backgroundColor);
  const elBg = elBgRaw && elBgRaw.a < 1 ? over(elBgRaw, bodyBg) : (elBgRaw ?? bodyBg);

  const ring = over(ringRaw, bodyBg);

  const alphaVar = root.getPropertyValue("--cairn-focus-ring-alpha").trim();
  const ringVar = root.getPropertyValue("--cairn-focus-ring").trim();

  return {
    theme: document.documentElement.getAttribute("data-theme"),
    outlineWidth: cs.outlineWidth,
    outlineStyle: cs.outlineStyle,
    outlineOffset: cs.outlineOffset,
    boxShadow: cs.boxShadow,
    outlineColorRaw: cs.outlineColor,
    token: { "--cairn-focus-ring": ringVar, "--cairn-focus-ring-alpha": alphaVar },
    bodyBg: bodyBg,
    ringComposited: ring,
    elBg: elBg,
    // 环 vs 环外侧相邻（页面底色）
    ratioVsPageBg: +ratio(ring, bodyBg).toFixed(2),
    // 环 vs 环内侧相邻（元素自身底色）
    ratioVsElBg: +ratio(ring, elBg).toFixed(2),
  };
  });
};

console.log("=== 亮色主题 ===");
console.log(JSON.stringify(await measure("亮色"), null, 1));

// 切暗色
await page.evaluate(() => {
  document.documentElement.setAttribute("data-theme", "dark");
});
await page.waitForTimeout(600);
console.log("\n=== 暗色主题 ===");
console.log(JSON.stringify(await measure("暗色"), null, 1));

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
