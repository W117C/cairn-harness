#!/usr/bin/env node
// 阶段 2 · 第 9 项字体统一探针。
// 三件事：
//   A. 首页问候语「今天想让 Agent 做什么？」的中英文**实际渲染字体**与字重
//      —— 用 canvas measureText 逐字体比对宽度，判定每个字符落到哪个字体。
//   B. 全站正文 / 大标题 / 代码的 font-family 与 font-weight 实测分布。
//   C. 衬线栈是否只有一处真相（styles.css:2419 与 home-stage.css:53 是否重复硬编码）。
// 用法：node scripts/probe-fonts.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-probe-fonts-"));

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
await page.waitForTimeout(1200);

// ── A. 首页问候语逐字符字体归属 ────────────────────────────────────
const greeting = await page.evaluate(() => {
  const el = document.querySelector(".home-stage-greeting");
  if (!el) return { error: "未找到 .home-stage-greeting" };
  const cs = getComputedStyle(el);
  const text = el.textContent ?? "";
  const stack = cs.fontFamily;
  const size = cs.fontSize;
  const weight = cs.fontWeight;

  // 逐字符判定：把该字符分别用「候选字体」和「通用兜底」量宽，
  // 与元素实际渲染宽度比对，找出实际命中的字体。
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d");
  const candidates = stack.split(",").map((s) => s.trim().replace(/^["']|["']$/g, ""));
  const measure = (ch, family) => {
    ctx.font = `${weight} ${size} ${family}`;
    return ctx.measureText(ch).width;
  };
  // 实际渲染宽度：用 Range 量单个字符
  const node = [...el.childNodes].find((n) => n.nodeType === 3) ?? el.firstChild;
  const actualWidth = (i) => {
    if (!node || node.nodeType !== 3) return null;
    const r = document.createRange();
    r.setStart(node, i); r.setEnd(node, i + 1);
    const rects = r.getClientRects();
    // Range 宽度含 letter-spacing，量墨迹宽要减掉它，否则每个字都差 1px
    const ls = parseFloat(cs.letterSpacing) || 0;
    return rects.length ? rects[0].width - ls : null;
  };

  const perChar = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch.trim() === "") continue;
    const actual = actualWidth(i);
    const widths = candidates.map((f) => ({ family: f, w: +measure(ch, `"${f}"`).toFixed(2) }));
    // 命中判定：与实测宽度最接近的候选（±0.6px 容差）
    let hit = null;
    if (actual !== null) {
      let best = Infinity;
      for (const c of widths) {
        const d = Math.abs(c.w - actual);
        if (d < best) { best = d; hit = c.family; }
      }
      if (best > 0.6) hit = `(未精确匹配, 最近=${hit}, 差${best.toFixed(2)}px)`;
    }
    perChar.push({ ch, isCJK: /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(ch), actual: actual === null ? null : +actual.toFixed(2), hit, widths });
  }
  return { text, stack, size, weight, letterSpacing: cs.letterSpacing, candidates, perChar };
});

console.log("=== A. 首页问候语逐字符字体归属 ===");
if (greeting.error) console.log(greeting.error);
else {
  console.log(`文本: "${greeting.text}"`);
  console.log(`font-family: ${greeting.stack}`);
  console.log(`font-size: ${greeting.size}  font-weight: ${greeting.weight}  letter-spacing: ${greeting.letterSpacing}`);
  console.log("\n逐字符:");
  for (const c of greeting.perChar) {
    console.log(`  "${c.ch}" ${c.isCJK ? "中文" : "拉丁"}  实测宽 ${c.actual}  → ${c.hit}`);
  }
  const cjkHits = new Set(greeting.perChar.filter((c) => c.isCJK).map((c) => c.hit));
  const latHits = new Set(greeting.perChar.filter((c) => !c.isCJK).map((c) => c.hit));
  console.log(`\n中文命中字体集合: ${[...cjkHits].join(" | ")}`);
  console.log(`拉丁命中字体集合: ${[...latHits].join(" | ")}`);
}

// ── A2. CDP 权威读数：实际渲染用的平台字体 ─────────────────────────
// 逐字符宽度法对 CJK 不可靠（全宽字符宽度都等于字号，区分不了字体），
// 所以用 CSS.getPlatformFontsForNode —— 它直接报渲染时真正用到的字体名与字形数。
const cdp = await page.context().newCDPSession(page);
await cdp.send("DOM.enable");
await cdp.send("CSS.enable");
const { root: docRoot } = await cdp.send("DOM.getDocument", { depth: 0 });
const platformFonts = async (sel) => {
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: docRoot.nodeId, selector: sel });
  if (!nodeIds.length) return { sel, error: "未找到" };
  const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId: nodeIds[0] });
  return { sel, fonts: fonts.map((f) => ({ familyName: f.familyName, glyphCount: f.glyphCount, isCustomFont: f.isCustomFont })) };
};
console.log("\n=== A2. CDP 实际渲染字体（权威）===");
for (const sel of [".home-stage-greeting", ".tb-brand", ".side-search-input", "textarea"]) {
  const r = await platformFonts(sel);
  if (r.error) { console.log(`  ${sel}: ${r.error}`); continue; }
  console.log(`  ${sel}:`);
  for (const f of r.fonts) console.log(`      ${f.familyName}  字形数=${f.glyphCount}  自定义字体=${f.isCustomFont}`);
}

// ── B. 全站正文 / 标题 / 代码字体分布 ──────────────────────────────
const dist = await page.evaluate(() => {
  const buckets = new Map();
  const add = (key, el) => {
    const cs = getComputedStyle(el);
    const k = `${key}||${cs.fontFamily}||${cs.fontWeight}||${cs.fontSize}`;
    const cur = buckets.get(k) ?? { key, family: cs.fontFamily, weight: cs.fontWeight, size: cs.fontSize, count: 0, sample: "" };
    cur.count++;
    if (!cur.sample) cur.sample = (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 18);
    buckets.set(k, cur);
  };
  for (const el of document.querySelectorAll("h1, h2, h3")) add("标题", el);
  for (const el of document.querySelectorAll("p, span, div, li, td")) {
    if (el.children.length > 0) continue;
    const t = (el.textContent ?? "").trim();
    if (t.length < 2) continue;
    add("正文", el);
  }
  for (const el of document.querySelectorAll("code, pre, kbd")) add("代码", el);
  for (const el of document.querySelectorAll("button")) add("按钮", el);
  for (const el of document.querySelectorAll("input, textarea")) add("输入", el);
  return [...buckets.values()].sort((a, b) => b.count - a.count);
});

console.log("\n=== B. 首页字体分布（族 × 字重 × 字号）===");
for (const d of dist) {
  console.log(`  ${d.key} ×${String(d.count).padStart(3)}  w=${d.weight} ${d.size}  "${d.sample}"`);
  console.log(`      ${d.family.slice(0, 110)}`);
}

// ── C. 设置页大标题字体 ────────────────────────────────────────────
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
const settingsFonts = await page.evaluate(() => {
  const out = [];
  for (const sel of [".ui-page-title", ".sp-title", ".sp-nav-item", ".sp-body"]) {
    const el = document.querySelector(sel);
    if (!el) continue;
    const cs = getComputedStyle(el);
    out.push({ sel, family: cs.fontFamily, weight: cs.fontWeight, size: cs.fontSize });
  }
  return out;
});
console.log("\n=== C. 设置页标题与正文字体 ===");
for (const f of settingsFonts) {
  console.log(`  ${f.sel}  w=${f.weight} ${f.size}`);
  console.log(`      ${f.family.slice(0, 110)}`);
}

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
