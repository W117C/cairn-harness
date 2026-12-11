#!/usr/bin/env node
// 阶段 2 · bug 3 验收探针：开关开/关态在亮暗两套主题下的实际颜色与对比度。
// 用法：node scripts/probe-switch-contrast.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-switch-"));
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
await page.locator(".sp-nav-item", { hasText: "高级" }).first().click();
await page.waitForTimeout(900);

const collect = () => page.evaluate(() => {
  // 关键：必须保留 alpha 并与卡片底合成——关闭态轨道是 10% 透明的黑，
  // 直接按 RGB 算对比度会把「10% 黑」读成「纯黑」，得出「关态比开态更醒目」的反结论。
  const parseRgba = (c) => {
    const m = c.match(/[\d.]+/g)?.map(Number) ?? [];
    if (c.startsWith("color(srgb")) return [m[0] * 255, m[1] * 255, m[2] * 255, m[3] ?? 1];
    return [m[0], m[1], m[2], m[3] ?? 1];
  };
  /** 半透明色叠到不透明底上 → 不透明 RGB。 */
  const flatten = ([r, g, b, a], bg) => [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
  const lum = ([r, g, b]) => {
    const f = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  const hex = ([r, g, b]) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

  const out = { theme: document.documentElement.getAttribute("data-theme"), rows: [] };
  const switches = [...document.querySelectorAll('.sw[role="switch"]')];
  for (const btn of switches.slice(0, 12)) {
    const label = btn.getAttribute("aria-label");
    const on = btn.classList.contains("on");
    // 先取卡片底（必须先算：轨道要叠在它上面）
    const card = btn.closest(".ui-card, .ss-card, .card, section");
    const cardBgRaw = parseRgba(card ? getComputedStyle(card).backgroundColor : getComputedStyle(document.body).backgroundColor);
    const cardBg = flatten(cardBgRaw, [255, 255, 255]);
    const trackRaw = parseRgba(getComputedStyle(btn).backgroundColor);
    const track = flatten(trackRaw, cardBg);
    const knobEl = btn.querySelector(".sw-knob");
    const knobRaw = knobEl ? parseRgba(getComputedStyle(knobEl).backgroundColor) : null;
    const knob = knobRaw ? flatten(knobRaw, track) : null;
    out.rows.push({
      label,
      state: on ? "开" : "关",
      track: hex(track),
      knob: knob ? hex(knob) : null,
      cardBg: hex(cardBg),
      trackVsCard: +ratio(track, cardBg).toFixed(2),
      knobVsTrack: knob ? +ratio(knob, track).toFixed(2) : null,
    });
  }
  return out;
});

const light = await collect();
await page.screenshot({ path: join(DESKTOP, "screenshots/bug3-light.png") });

// 切暗色
await page.evaluate(() => {
  document.documentElement.setAttribute("data-theme", "dark");
  document.documentElement.setAttribute("data-mode", "dark");
  document.body.setAttribute("data-ds-dark-theme", "");
});
await page.waitForTimeout(600);
const dark = await collect();
await page.screenshot({ path: join(DESKTOP, "screenshots/bug3-dark.png") });

console.log(JSON.stringify({ light, dark }, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
