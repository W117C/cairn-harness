#!/usr/bin/env node
// 阶段 3.6-2 验收探针：composer 聚焦边框。
// **在真实 dev 窗口（headed，不经截图脚本）里跑**，等过渡落定后再读 computed。
// 三件事：① 亮色实测颜色与对比度；② 键盘 Tab 与鼠标点击两条路径；③ 不与按钮焦点环叠双重边框。
// 用法：node scripts/probe-composer-focus.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cf-p-"));
const ws = mkdtempSync(join(tmpdir(), "cf-w-"));
const built = buildSeedFixture({ profileDir: profile, workspaceDir: ws, clean: true });

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, VITE_DEV_SERVER_URL: "http://localhost:5173", ...built.env },
  headless: false, // 真实窗口：不冻结时钟、不跑 settle()
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(1500);

/** 读边框 + 对比度。调用前必须已等过渡落定（transition .12s，这里等 400ms）。 */
const measure = () => page.evaluate(() => {
  const parse = (s) => {
    const c = s.match(/color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)/);
    if (c) return { r: +c[1] * 255, g: +c[2] * 255, b: +c[3] * 255, a: c[4] === undefined ? 1 : +c[4] };
    const o = s.match(/oklab\(([\d.-]+)\s+([\d.-]+)\s+([\d.-]+)(?:\s*\/\s*([\d.]+))?\)/);
    if (o) return { oklab: true, raw: s };
    const m = s.match(/rgba?\(([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\)/);
    return m ? { r: +m[1], g: +m[2], b: +m[3], a: m[4] === undefined ? 1 : +m[4] } : null;
  };
  const over = (f, bg) => ({ r: f.r * f.a + bg.r * (1 - f.a), g: f.g * f.a + bg.g * (1 - f.a), b: f.b * f.a + bg.b * (1 - f.a) });
  const lum = (c) => { const f = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };

  const card = document.querySelector(".composer-card");
  const cs = getComputedStyle(card);
  const pageBg = parse(getComputedStyle(document.body).backgroundColor);
  const bc = parse(cs.borderTopColor);
  const composited = bc && !bc.oklab ? over(bc, pageBg) : null;
  // 内部 textarea 是否也画了框（双重边框检查）
  const ta = document.querySelector("[data-composer-input]");
  const tcs = ta ? getComputedStyle(ta) : null;
  return {
    theme: document.documentElement.getAttribute("data-theme"),
    focused: card.matches(":focus-within"),
    borderColor: cs.borderTopColor,
    borderWidth: cs.borderTopWidth,
    pageBg: pageBg && !pageBg.oklab ? `rgb(${Math.round(pageBg.r)},${Math.round(pageBg.g)},${Math.round(pageBg.b)})` : String(getComputedStyle(document.body).backgroundColor),
    contrast: composited ? +ratio(composited, pageBg).toFixed(2) : null,
    innerOutline: tcs ? `${tcs.outlineWidth} ${tcs.outlineStyle}` : null,
    innerBoxShadow: tcs ? (tcs.boxShadow === "none" ? "none" : "有") : null,
    cardOutline: `${cs.outlineWidth} ${cs.outlineStyle}`,
  };
});

console.log("=== 未聚焦 ===");
console.log(JSON.stringify(await measure()));

// ① 鼠标点击聚焦
const box = await page.locator("[data-composer-input]").boundingBox();
await page.mouse.click(box.x + 40, box.y + 20);
await page.waitForTimeout(400); // 等 transition .12s 落定
console.log("\n=== 鼠标点击聚焦（等 400ms 落定）===");
console.log(JSON.stringify(await measure()));

// 失焦
await page.mouse.click(700, 120);
await page.waitForTimeout(400);

// ② 键盘 Tab 聚焦：从文档起点 Tab 到 textarea
let reached = false;
for (let i = 0; i < 60; i++) {
  await page.keyboard.press("Tab");
  await page.waitForTimeout(50);
  if (await page.evaluate(() => document.activeElement?.matches("[data-composer-input]") ?? false)) { reached = true; break; }
}
await page.waitForTimeout(400);
console.log(`\n=== 键盘 Tab 聚焦（到达=${reached}，等 400ms 落定）===`);
console.log(JSON.stringify(await measure()));

// ③ 按钮焦点环是否与卡片边框叠成双重框：Tab 到 composer 内的按钮
// Tab 直到落在卡片内的**按钮**上（textarea 之后可能还有若干可聚焦项）
for (let i = 0; i < 25; i++) {
  await page.keyboard.press("Tab");
  await page.waitForTimeout(60);
  const hit = await page.evaluate(() => {
    const el = document.activeElement;
    const card = document.querySelector(".composer-card");
    return el.tagName === "BUTTON" && card.contains(el);
  });
  if (hit) break;
}
await page.waitForTimeout(400);
const btnState = await page.evaluate(() => {
  const el = document.activeElement;
  const card = document.querySelector(".composer-card");
  const cs = getComputedStyle(el);
  const ccs = getComputedStyle(card);
  return {
    active: el.tagName + "." + (typeof el.className === "string" ? el.className : ""),
    insideCard: card.contains(el),
    btnOutline: `${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}`,
    cardStillFocused: card.matches(":focus-within"),
    cardBorder: ccs.borderTopColor,
  };
});
console.log("\n=== Tab 到下一个控件（双重边框检查）===");
console.log(JSON.stringify(btnState));

await app.close();
rmSync(profile, { recursive: true, force: true });
rmSync(ws, { recursive: true, force: true });
process.exit(0);
