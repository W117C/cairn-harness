#!/usr/bin/env node
// 阶段 2 · bug 4 控件焦点统一性探针。
// 两件事：
//   A. 六类典型控件（按钮 / 输入框 / 开关 / <summary> / 侧栏条目 / 下拉菜单项）
//      在真实键盘 Tab 聚焦后的 outline 实测值 —— 检查是否统一为 1px。
//   B. 鼠标点击 vs 键盘 Tab：确认 :focus-visible 只在键盘路径出现。
// 用法：node scripts/probe-bug4-controls.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const OUT = join(DESKTOP, "screenshots");
mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug4k-"));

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

const readActive = () => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return { cls: "(body)", text: "", note: "无焦点" };
  const cs = getComputedStyle(el);
  const cls = typeof el.className === "string" ? el.className : "";
  return {
    tag: el.tagName.toLowerCase(),
    cls,
    text: (el.textContent ?? "").trim().slice(0, 16),
    focusVisible: el.matches(":focus-visible"),
    outline: `${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}`,
    offset: cs.outlineOffset,
    boxShadow: cs.boxShadow === "none" ? "none" : cs.boxShadow.slice(0, 60),
  };
});

// ── A. 六类控件的键盘焦点实测 ────────────────────────────────────────
// 每类给一个选择器；用真实 Tab 走到它（不合成 focus()）。
const TARGETS = [
  { kind: "按钮（首页工具栏）", sel: '[data-workbench-tools-trigger="true"]' },
  { kind: "按钮（设置页 .ui-btn）", sel: ".ui-btn" },
  { kind: "输入框（设置搜索）", sel: ".sp-nav-search-input" },
  { kind: "输入框（.ui-search）", sel: ".ui-search > input" },
  { kind: "开关（.sw）", sel: ".sw" },
  { kind: "<summary> 折叠条", sel: ".ss-details > summary" },
  { kind: "侧栏条目（.sp-nav-item）", sel: ".sp-nav-item" },
  { kind: "下拉菜单项（.menu-item）", sel: '[data-workbench-menu="true"] .menu-item' },
];

const results = [];
const tabUntil = async (sel, max = 120) => {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    await page.waitForTimeout(45);
    const hit = await page.evaluate((s) => {
      const a = document.activeElement;
      return a !== null && a !== document.body && a.matches(s);
    }, sel);
    if (hit) return i + 1;
  }
  return -1;
};

// 首页：工具栏按钮
for (const t of TARGETS) {
  if (t.kind.startsWith("下拉")) continue;
  if (t.sel === ".ui-search > input" || t.sel === ".ui-btn" || t.sel === ".sw" || t.sel === ".sp-nav-item" || t.sel === ".ss-details > summary" || t.sel === ".sp-nav-search-input") continue;
  const n = await tabUntil(t.sel);
  results.push({ kind: t.kind, tabCount: n, ...(await readActive()) });
}

// 进设置页
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
await page.locator(".sp-nav-item", { hasText: "权限与安全" }).first().click();
await page.waitForTimeout(900);
await page.evaluate(() => {
  document.querySelector(".ss-details > summary")?.scrollIntoView({ block: "center" });
});
await page.waitForTimeout(400);

// 从页面顶部重新开始 Tab（点一下非交互区让焦点回到文档起点）
await page.mouse.click(700, 12);
await page.waitForTimeout(200);

for (const t of TARGETS) {
  if (t.kind.startsWith("按钮（首页") || t.kind.startsWith("下拉")) continue;
  const n = await tabUntil(t.sel);
  results.push({ kind: t.kind, tabCount: n, ...(await readActive()) });
}

// 下拉菜单项：打开菜单后键盘方向键选中
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await page.locator(".sp-back, button[aria-label*='返回']").first().click().catch(() => {});
await page.waitForTimeout(700);
await page.locator('[data-workbench-tools-trigger="true"]').click();
await page.waitForTimeout(600);
await page.keyboard.press("ArrowDown");
await page.waitForTimeout(300);
results.push({ kind: "下拉菜单项（.menu-item）", tabCount: "ArrowDown", ...(await readActive()) });

console.log("=== A. 六类控件键盘焦点实测 ===\n");
for (const r of results) {
  const ok = r.outline?.startsWith("1px solid");
  console.log(`${ok ? "✓" : "✗"} ${r.kind}`);
  console.log(`    tab=${r.tabCount}  focus-visible=${r.focusVisible}`);
  console.log(`    outline=${r.outline}  offset=${r.offset}`);
  console.log(`    box-shadow=${r.boxShadow}`);
  console.log(`    元素: ${r.tag}.${r.cls}  "${r.text}"`);
}

// ── B. 鼠标点击 vs 键盘 Tab ─────────────────────────────────────────
console.log("\n=== B. 鼠标点击 vs 键盘 Tab（:focus-visible 是否只在键盘出现）===\n");
// 回设置 › 权限与安全
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
await page.locator(".sp-nav-item", { hasText: "权限与安全" }).first().click();
await page.waitForTimeout(900);
await page.evaluate(() => {
  document.querySelector(".ss-details > summary")?.scrollIntoView({ block: "center" });
});
await page.waitForTimeout(400);

const rect = await page.evaluate(() => {
  const r = document.querySelector(".ss-details > summary").getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
});
// 鼠标真实点击
await page.mouse.click(rect.x + 20, rect.y + rect.h / 2);
await page.waitForTimeout(500);
const afterClick = await readActive();
console.log("鼠标点击「技术细节」后：");
console.log(`    focus-visible=${afterClick.focusVisible}  outline=${afterClick.outline}`);
console.log(`    ${afterClick.focusVisible ? "✗ 鼠标点击也触发了焦点环 —— 需要修" : "✓ 鼠标点击不出焦点环"}`);

// 键盘 Tab
await page.mouse.click(700, 12);
await page.waitForTimeout(200);
const n = await tabUntil(".ss-details > summary");
const afterTab = await readActive();
console.log(`\n键盘 Tab（第 ${n} 次）到「技术细节」后：`);
console.log(`    focus-visible=${afterTab.focusVisible}  outline=${afterTab.outline}  offset=${afterTab.offset}`);
console.log(`    ${afterTab.focusVisible ? "✓ 键盘出焦点环" : "✗ 键盘不出焦点环"}`);

if (afterTab.focusVisible) {
  const c = rect;
  await page.screenshot({
    path: join(OUT, "bug4-after.png"),
    clip: { x: Math.max(0, c.x - 40), y: Math.max(0, c.y - 40), width: Math.min(c.w + 80, 1440 - Math.max(0, c.x - 40)), height: Math.min(c.h + 80, 900 - Math.max(0, c.y - 40)) },
  });
  console.log("\n已裁图 → screenshots/bug4-after.png");
}

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
