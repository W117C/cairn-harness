#!/usr/bin/env node
// 阶段 2 探针：读运行时的开关颜色 / 输入框背景 / 焦点框 / 标题栏拖动区 / 按钮层级。
// 用法：node scripts/probe-controls.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-probe3-"));

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  headless: true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => {
  const root = document.getElementById("root");
  return root !== null && root.children.length > 0;
}, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);

const out = {};

/* ── 1. 开关：开 / 关两态的实际背景色 ── */
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
await page.locator(".sp-nav-item", { hasText: "通用" }).first().click();
await page.waitForTimeout(700);
out.switches = await page.evaluate(() => {
  const list = [...document.querySelectorAll('.sw[role="switch"]')];
  return list.slice(0, 12).map((el) => {
    const s = getComputedStyle(el);
    return {
      label: el.getAttribute("aria-label"),
      on: el.classList.contains("on"),
      ariaChecked: el.getAttribute("aria-checked"),
      background: s.backgroundColor,
      width: s.width,
      height: s.height,
      opacity: s.opacity,
    };
  });
});
out.tokens = await page.evaluate(() => {
  const cs = getComputedStyle(document.documentElement);
  const pick = (n) => cs.getPropertyValue(n).trim();
  return {
    "accent-brand": pick("--accent-brand"),
    "accent-brand-ink": pick("--accent-brand-ink"),
    "text-000": pick("--text-000"),
    "alpha-selected": pick("--alpha-selected"),
    "bg-000": pick("--bg-000"),
    "bg-100": pick("--bg-100"),
    "clay": pick("--clay"),
    theme: document.documentElement.getAttribute("data-theme"),
  };
});

/* ── 2. 输入框：首页任务输入框 / 插件搜索 / 设置搜索 ── */
out.inputs = await page.evaluate(() => {
  const probe = (selector) => {
    const el = document.querySelector(selector);
    if (el === null) return null;
    const s = getComputedStyle(el);
    const parent = el.parentElement;
    const ps = parent === null ? null : getComputedStyle(parent);
    return {
      selector,
      input: { background: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopColor}`, borderRadius: s.borderRadius, padding: s.padding, height: s.height },
      parent: ps === null ? null : { className: String(parent.className), background: ps.backgroundColor, border: `${ps.borderTopWidth} ${ps.borderTopColor}`, borderRadius: ps.borderRadius, padding: ps.padding },
    };
  };
  return {
    settingsSearch: probe(".sp-nav-search input, .sp-nav-search-input, .sp-search input"),
    settingsSearchWrap: probe(".sp-nav-search"),
  };
});
// 插件搜索
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
const railGroup = page.locator('[data-rail-group="capabilities"] .rail-group-label').first();
if ((await railGroup.count()) > 0 && (await railGroup.getAttribute("aria-expanded")) !== "true") {
  await railGroup.click();
  await page.waitForTimeout(300);
}
const pluginsNav = page.locator('.app-rail-item[data-row="plugins"]').first();
if ((await pluginsNav.count()) > 0) {
  await pluginsNav.click();
  await page.waitForTimeout(900);
  out.inputs.pluginSearch = await page.evaluate(() => {
    const el = document.querySelector(".ui-search input");
    if (el === null) return null;
    const s = getComputedStyle(el);
    const parent = el.parentElement;
    const ps = parent === null ? null : getComputedStyle(parent);
    return {
      input: { background: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopColor}`, borderRadius: s.borderRadius, padding: s.padding },
      parent: ps === null ? null : { className: String(parent.className), background: ps.backgroundColor, border: `${ps.borderTopWidth} ${ps.borderTopColor}`, borderRadius: ps.borderRadius, padding: ps.padding },
    };
  });
  // 插件页重复标题 + 卡片高度
  out.pluginPage = await page.evaluate(() => {
    const heads = [...document.querySelectorAll(".ui-page-title, h1, h2")].map((el) => ({
      tag: el.tagName, className: String(el.className), text: (el.textContent ?? "").trim().slice(0, 30),
      rect: (() => { const r = el.getBoundingClientRect(); return { top: Math.round(r.top), height: Math.round(r.height) }; })(),
    }));
    const cards = [...document.querySelectorAll(".ap-card")].map((el) => {
      const r = el.getBoundingClientRect();
      return { text: (el.textContent ?? "").trim().slice(0, 40), height: Math.round(r.height), width: Math.round(r.width), padding: getComputedStyle(el).padding };
    });
    return { heads, cards };
  });
}

/* ── 3. 首页输入框 ── */
const newBtn = page.locator('.app-rail-item[data-row="new"]').first();
if ((await newBtn.count()) > 0) {
  await newBtn.click();
  await page.waitForTimeout(700);
  out.inputs.homeComposer = await page.evaluate(() => {
    const el = document.querySelector("textarea, .composer textarea, [data-composer-input]");
    if (el === null) return null;
    const s = getComputedStyle(el);
    const chain = [];
    let p = el.parentElement;
    while (p !== null && chain.length < 4) {
      const ps = getComputedStyle(p);
      chain.push({ className: String(p.className), background: ps.backgroundColor, border: `${ps.borderTopWidth} ${ps.borderTopColor}`, borderRadius: ps.borderRadius });
      p = p.parentElement;
    }
    return { tag: el.tagName, className: String(el.className), input: { background: s.backgroundColor, border: `${s.borderTopWidth} ${s.borderTopColor}`, borderRadius: s.borderRadius, padding: s.padding }, chain };
  });
}

/* ── 4. 标题栏拖动区 ── */
out.titlebar = await page.evaluate(() => {
  const all = [...document.querySelectorAll("*")].filter((el) => {
    const v = getComputedStyle(el).webkitAppRegion;
    return v === "drag" || v === "no-drag";
  });
  const byRegion = { drag: [], "no-drag": [] };
  for (const el of all) {
    const v = getComputedStyle(el).webkitAppRegion;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    byRegion[v].push({
      tag: el.tagName, className: String(el.className).slice(0, 60),
      rect: { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) },
    });
  }
  return { dragCount: byRegion.drag.length, noDragCount: byRegion["no-drag"].length, drag: byRegion.drag.slice(0, 10), noDrag: byRegion["no-drag"].slice(0, 20) };
});

/* ── 5. 「技术细节」展开条的焦点框 ── */
await page.locator(".account-settings").first().click();
await page.waitForTimeout(800);
await page.locator(".sp-nav-item", { hasText: "关于与更新" }).first().click();
await page.waitForTimeout(700);
/* 2026-12-05（阶段 3.6-4）：focus 与读值分开 —— outline-color 有 .06s 过渡，
   focus() 后立刻读会拿到起始值。先 focus，等 400ms 落定再读。 */
await page.evaluate(() => { document.querySelector("details > summary")?.focus(); });
await page.waitForTimeout(400);
out.techDetails = await page.evaluate(() => {
  const el = document.querySelector("details > summary");
  if (el === null) return { error: "找不到 details > summary" };
  const s = getComputedStyle(el);
  return {
    tag: el.tagName,
    text: (el.textContent ?? "").trim().slice(0, 30),
    outline: `${s.outlineWidth} ${s.outlineStyle} ${s.outlineColor}`,
    outlineOffset: s.outlineOffset,
    boxShadow: s.boxShadow,
    border: `${s.borderTopWidth} ${s.borderTopColor}`,
  };
});
// 全局 focus-visible 规则
out.focusRules = await page.evaluate(() => {
  const found = [];
  for (const sheet of document.styleSheets) {
    let rules;
    try { rules = sheet.cssRules; } catch { continue; }
    for (const rule of rules) {
      if (rule.selectorText !== undefined && rule.selectorText.includes("focus-visible")) {
        found.push({ selector: rule.selectorText, css: rule.style.cssText.slice(0, 200) });
      }
    }
  }
  return found.slice(0, 30);
});

console.log(JSON.stringify(out, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
