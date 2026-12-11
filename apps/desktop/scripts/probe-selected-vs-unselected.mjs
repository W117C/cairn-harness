#!/usr/bin/env node
// 阶段 2 · bug 3 附带扫描（只报告，不改代码）：
// 实测「选中态 vs 未选中态」在真实渲染里的颜色差，判定是否「分不清」。
//
// 为什么必须实测：CSS 里写 hsl(var(--accent-brand) / 8%)，而 --accent-brand 已被
// cairn-theme.css 重定向到中性选中色。静态读 CSS 看不出最终色差。
//
// 判据：
//   - 选中态与未选中态的背景/边框/文字 ΔE 或对比度
//   - 选中的可见差异是否只剩「位置/字重/圆点」这类非颜色线索（那就是靠形状而非颜色）
//
// 用法：node scripts/probe-selected-vs-unselected.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-sel-"));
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

// 收集：每个「有选中态兄弟」的控件，量选中 vs 未选中的实际颜色
const probe = () => page.evaluate(() => {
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
  const deltaE = (a, b) => {
    // 简化的 RGB 欧氏距离归一化到 0-100，够判「是否同一色」
    const d = Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
    return +(d / 441.67 * 100).toFixed(1);
  };
  const hex = ([r, g, b]) => "#" + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");

  // 每组：选中态选择器 + 未选中态选择器 + 说明
  const GROUPS = [
    { name: "权限单选 .ss-opt", on: ".ss-opt.on", off: ".ss-opt:not(.on)", section: "权限与安全" },
    { name: "主题分段 .theme-opt", on: ".theme-opt.on", off: ".theme-opt:not(.on)", section: "个性化" },
    { name: "插件标签页 .plugin-tabs button", on: '.plugin-tabs button[aria-current="page"]', off: ".plugin-tabs button:not([aria-current])", section: null },
    { name: "记忆卡 .memory-card", on: ".memory-card.on", off: ".memory-card:not(.on)", section: null },
    { name: "模型编辑 chip .th-edit-chip", on: '.th-edit-chip[aria-checked="true"]', off: ".th-edit-chip:not([aria-checked])", section: null },
    { name: "原生 checkbox/radio", on: 'input[type="checkbox"]:checked', off: 'input[type="checkbox"]:not(:checked)', section: null },
  ];

  const out = [];
  for (const g of GROUPS) {
    const onEl = document.querySelector(g.on);
    const offEl = document.querySelector(g.off);
    if (!onEl || !offEl) { out.push({ name: g.name, found: false, onFound: !!onEl, offFound: !!offEl }); continue; }
    const pageBg = flatten(parseRgba(getComputedStyle(document.body).backgroundColor), [255, 255, 255]);
    const grab = (el) => {
      const cs = getComputedStyle(el);
      return {
        bg: flatten(parseRgba(cs.backgroundColor), pageBg),
        border: flatten(parseRgba(cs.borderTopColor), pageBg),
        color: flatten(parseRgba(cs.color), pageBg),
        fontWeight: cs.fontWeight,
        borderWidth: cs.borderTopWidth,
      };
    };
    const a = grab(onEl), b = grab(offEl);
    out.push({
      name: g.name,
      found: true,
      on: { bg: hex(a.bg), border: hex(a.border), color: hex(a.color), fontWeight: a.fontWeight, borderWidth: a.borderWidth },
      off: { bg: hex(b.bg), border: hex(b.border), color: hex(b.color), fontWeight: b.fontWeight, borderWidth: b.borderWidth },
      diff: {
        bgDeltaE: deltaE(a.bg, b.bg),
        borderDeltaE: deltaE(a.border, b.border),
        colorDeltaE: deltaE(a.color, b.color),
        bgContrast: ratio(a.bg, b.bg),
        borderContrast: ratio(a.border, b.border),
        fontWeightChanged: a.fontWeight !== b.fontWeight,
        borderWidthChanged: a.borderWidth !== b.borderWidth,
      },
    });
  }
  return out;
});

const go = async (section) => {
  if (section === null) return;
  await page.locator(".account-settings").first().click().catch(() => {});
  await page.waitForTimeout(700);
  await page.locator(".sp-nav-item", { hasText: section }).first().click().catch(() => {});
  await page.waitForTimeout(700);
};

const results = [];
const missing = [];
const SECTIONS = ["通用","个性化","快捷键","模型与 Provider","联网搜索","MCP 服务器","子 Agent","团队","渠道","权限与安全","Hooks","高级","迁移导入","关于与更新"];
await page.locator(".account-settings").first().click();
await page.waitForTimeout(800);
for (const section of SECTIONS) {
  const nav = page.locator(".sp-nav-item", { hasText: section }).first();
  if ((await nav.count()) === 0) { missing.push({ section, reason: "导航项不存在" }); continue; }
  await nav.click().catch(() => {});
  await page.waitForTimeout(650);
  const r = await probe();
  for (const item of r) {
    if (item.found) results.push({ ...item, where: section });
    else if (!missing.some((m) => m.name === item.name)) missing.push({ name: item.name, reason: "该分区无此控件" });
  }
}
console.log(JSON.stringify({ theme: "light", results, missing }, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
