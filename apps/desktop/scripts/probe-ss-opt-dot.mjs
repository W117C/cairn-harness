#!/usr/bin/env node
// 阶段 2 · 补量：权限与安全页单选圆点（.ss-opt.on .ss-opt-dot）选中态填充色 vs 卡片底对比度。
// 亮暗两个主题各一次，并裁图。
// 用法：node scripts/probe-ss-opt-dot.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const OUT = join(DESKTOP, "screenshots");
mkdirSync(OUT, { recursive: true });

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-dot-"));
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
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
await page.locator(".sp-nav-item", { hasText: "权限与安全" }).first().click();
await page.waitForTimeout(900);
// 滚到第一个权限卡，确保圆点在视口内
await page.evaluate(() => {
  const el = document.querySelector(".ss-opt.on") ?? document.querySelector(".ss-opt");
  if (el) el.scrollIntoView({ block: "center" });
});
await page.waitForTimeout(500);

const measure = () => page.evaluate(() => {
  const parseRgba = (c) => {
    const m = c.match(/[\d.]+/g)?.map(Number) ?? [];
    if (c.startsWith("color(srgb")) return [m[0] * 255, m[1] * 255, m[2] * 255, m[3] ?? 1];
    return [m[0], m[1], m[2], m[3] ?? 1];
  };
  const flatten = ([r, g, b, a], bg) => [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
  const lum = ([r, g, b]) => {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return +((x + 0.05) / (y + 0.05)).toFixed(2); };
  const hex = ([r, g, b]) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

  const bodyBg = flatten(parseRgba(getComputedStyle(document.body).backgroundColor), [255, 255, 255]);
  const grab = (dot, card) => {
    const cs = getComputedStyle(dot);
    const cardBg = flatten(parseRgba(getComputedStyle(card).backgroundColor), bodyBg);
    // 圆点填充 = background + inset box-shadow 两层叠在卡片底上
    const bg = flatten(parseRgba(cs.backgroundColor), cardBg);
    const shadow = cs.boxShadow;
    const shMatch = shadow.match(/rgba?\(([^)]+)\)|color\(srgb ([^)]+)\)/);
    let ring = null;
    if (shMatch) {
      const raw = shMatch[1] ?? shMatch[2];
      const n = raw.split(/[\s,/]+/).map(Number).filter((v) => !Number.isNaN(v));
      const rgba = shMatch[1] ? [n[0], n[1], n[2], n[3] ?? 1] : [n[0] * 255, n[1] * 255, n[2] * 255, n[3] ?? 1];
      ring = flatten(rgba, cardBg);
    }
    // 圆心取样：inset 0 0 0 3.5px 的内阴影会盖住中心，所以中心色 = ring 叠 bg
    const center = ring ? ring : bg;
    return {
      cardBg: hex(cardBg),
      dotBackground: hex(bg),
      dotRing: ring ? hex(ring) : null,
      dotCenter: hex(center),
      centerVsCard: ratio(center, cardBg),
      ringVsCard: ring ? ratio(ring, cardBg) : null,
      boxShadowRaw: shadow,
      borderColor: hex(flatten(parseRgba(cs.borderTopColor), cardBg)),
      borderWidth: cs.borderTopWidth,
      diameter: `${cs.width} x ${cs.height}`,
    };
  };

  const out = { theme: document.documentElement.getAttribute("data-theme"), dots: [] };
  for (const dot of document.querySelectorAll(".ss-opt-dot")) {
    const opt = dot.closest(".ss-opt");
    if (!opt) continue;
    const card = opt.closest(".ui-card, .ss-card, .card, section") ?? opt.parentElement;
    out.dots.push({
      label: opt.textContent?.trim().slice(0, 24) ?? "",
      selected: opt.classList.contains("on"),
      ...grab(dot, card),
    });
  }
  return out;
});

// 裁图：选中与未选中的圆点各取一个，放大 8 倍
const crop = async (tag) => {
  const boxes = await page.evaluate(() => {
    const pick = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
    };
    const onOpt = document.querySelector(".ss-opt.on");
    const offOpt = document.querySelector(".ss-opt:not(.on)");
    return {
      on: onOpt ? (() => { const r = onOpt.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() : null,
      off: offOpt ? (() => { const r = offOpt.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() : null,
    };
  });
  for (const [key, b] of Object.entries(boxes)) {
    if (!b) continue;
    await page.screenshot({
      path: join(OUT, `dot-${tag}-${key}.png`),
      clip: { x: Math.max(0, b.x), y: Math.max(0, b.y), width: Math.min(b.w, 1440 - b.x), height: Math.min(b.h, 900 - b.y) },
    });
  }
  return boxes;
};

const light = await measure();
const lightBoxes = await crop("light");
await page.screenshot({ path: join(OUT, "dot-light-full.png") });

await page.evaluate(() => {
  document.documentElement.setAttribute("data-theme", "dark");
  document.documentElement.setAttribute("data-mode", "dark");
  document.body.setAttribute("data-ds-dark-theme", "");
});
await page.waitForTimeout(600);
const dark = await measure();
const darkBoxes = await crop("dark");
await page.screenshot({ path: join(OUT, "dot-dark-full.png") });

console.log(JSON.stringify({ light, lightBoxes, dark, darkBoxes }, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
