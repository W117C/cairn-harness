#!/usr/bin/env node
// 阶段 2 · bug 3 探针：核对「高级」页四个开关在 dev / dist 下的实际颜色与状态。
// 用法：node scripts/probe-bug3-switches.mjs [--dist]
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const USE_DIST = process.argv.includes("--dist");
const TARGETS = ["任务结束自动沉淀记忆", "写入后提示跨文件波及", "Prompt 缓存断点", "子代理工具"];

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug3-"));
const env = { ...process.env, CAIRN_DESKTOP_WORKSPACE: resolve(DESKTOP, "../..") };
if (!USE_DIST) env.VITE_DEV_SERVER_URL = "http://localhost:5173";

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env,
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

const report = await page.evaluate((targets) => {
  const out = { theme: document.documentElement.getAttribute("data-theme"), mode: document.documentElement.getAttribute("data-mode"), bodyMode: document.body.getAttribute("data-ds-dark-theme"), switches: [] };
  for (const label of targets) {
    const btn = [...document.querySelectorAll('.sw[role="switch"]')].find((el) => el.getAttribute("aria-label") === label);
    if (!btn) { out.switches.push({ label, missing: true }); continue; }
    const cs = getComputedStyle(btn);
    const knob = btn.querySelector(".sw-knob");
    // 找出所有命中这个按钮的 CSS 规则里、设置 background 的那些
    const hits = [];
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; }
      const walk = (list, media = "") => {
        for (const r of list) {
          if (r.cssRules !== undefined) { walk(r.cssRules, media || r.conditionText || ""); continue; }
          if (r.selectorText === undefined) continue;
          try { if (btn.matches(r.selectorText)) { if (r.style.background !== "" || r.style.backgroundColor !== "") hits.push({ selector: r.selectorText, bg: r.style.background || r.style.backgroundColor, media }); } } catch { /* 复杂选择器跳过 */ }
        }
      };
      walk(rules);
    }
    out.switches.push({
      label,
      className: btn.className,
      ariaChecked: btn.getAttribute("aria-checked"),
      disabled: btn.disabled,
      hasOnClass: btn.classList.contains("on"),
      background: cs.backgroundColor,
      opacity: cs.opacity,
      knobBg: knob === null ? null : getComputedStyle(knob).backgroundColor,
      stateText: btn.parentElement?.querySelector(".sw-state")?.textContent ?? null,
      stateTextClass: btn.parentElement?.querySelector(".sw-state")?.className ?? null,
      matchedBgRules: hits,
    });
  }
  // 令牌实况
  const root = getComputedStyle(document.documentElement);
  out.tokens = {
    "accent-brand": root.getPropertyValue("--accent-brand").trim(),
    "accent-brand-ink": root.getPropertyValue("--accent-brand-ink").trim(),
    "cairn-accent": root.getPropertyValue("--cairn-accent").trim(),
    "text-000": root.getPropertyValue("--text-000").trim(),
    "alpha-selected": root.getPropertyValue("--alpha-selected").trim(),
  };
  return out;
}, TARGETS);

console.log(JSON.stringify({ source: USE_DIST ? "dist" : "dev", ...report }, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
