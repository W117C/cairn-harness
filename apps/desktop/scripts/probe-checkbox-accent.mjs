#!/usr/bin/env node
// 阶段 2 · 选中态规则验收：原生 checkbox 的 accent-color 改为主文字色后，
// 亮暗两套主题下勾选态是否清晰。
// 可直接测的入口：设置 › 迁移导入（MigrationSection 的条目多选）。
// 用法：node scripts/probe-checkbox-accent.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const OUT = join(DESKTOP, "screenshots");
mkdirSync(OUT, { recursive: true });

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-cb-"));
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
await page.locator(".sp-nav-item", { hasText: "迁移导入" }).first().click();
await page.waitForTimeout(1000);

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

  const out = { theme: document.documentElement.getAttribute("data-theme"), checkboxes: [] };
  const bodyBg = flatten(parseRgba(getComputedStyle(document.body).backgroundColor), [255, 255, 255]);
  for (const cb of document.querySelectorAll('input[type="checkbox"]')) {
    const cs = getComputedStyle(cb);
    const card = cb.closest(".ui-card, .ss-card, .card, section, label") ?? cb.parentElement;
    const cardBg = flatten(parseRgba(getComputedStyle(card).backgroundColor), bodyBg);
    out.checkboxes.push({
      ariaLabel: cb.getAttribute("aria-label") ?? cb.parentElement?.textContent?.trim().slice(0, 24) ?? "",
      checked: cb.checked,
      accentColor: cs.accentColor,
      accentHex: hex(flatten(parseRgba(cs.accentColor), cardBg)),
      cardBg: hex(cardBg),
      // 勾选态 = accent 色实心方块；与卡片底对比
      accentVsCard: ratio(flatten(parseRgba(cs.accentColor), cardBg), cardBg),
      size: `${cs.width} x ${cs.height}`,
      disabled: cb.disabled,
    });
  }
  return out;
});

const light = await measure();
await page.screenshot({ path: join(OUT, "cb-light.png") });

await page.evaluate(() => {
  document.documentElement.setAttribute("data-theme", "dark");
  document.documentElement.setAttribute("data-mode", "dark");
  document.body.setAttribute("data-ds-dark-theme", "");
});
await page.waitForTimeout(600);
const dark = await measure();
await page.screenshot({ path: join(OUT, "cb-dark.png") });

console.log(JSON.stringify({ light, dark }, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
