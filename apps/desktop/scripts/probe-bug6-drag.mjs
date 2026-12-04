#!/usr/bin/env node
// 阶段 2 · bug 6 探针：标题栏拖动与点击的真实测试。
// 三件事：
//   1. 空白处拖动 —— 窗口应移动（Electron 的 -webkit-app-region: drag 由系统处理，
//      合成鼠标事件在 Playwright 里不会真的移动窗口，所以这里测「该位置元素的
//      app-region 计算值」+ 真实鼠标按下后是否有 drag 语义）。
//   2. 按钮点击 —— 按钮必须 no-drag，且点击真的触发它的 onClick。
//   3. 「工具」下拉 —— 触发器点击能开菜单；菜单项点击能选；
//      拖动触发器不应把窗口拖走（它是 no-drag）。
// 用法：node scripts/probe-bug6-drag.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug6-"));

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_DESKTOP_WORKSPACE: resolve(DESKTOP, "../.."), VITE_DEV_SERVER_URL: "http://localhost:5173" },
  headless: process.argv.includes("--headed") ? false : true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => {
  const root = document.getElementById("root");
  return root !== null && root.children.length > 0;
}, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(900);

// ── 1. 标题栏上每个元素的 app-region 计算值 ────────────────────────
const regions = await page.evaluate(() => {
  const header = document.querySelector(".session-header");
  if (!header) return { error: "未找到 .session-header" };
  const hr = header.getBoundingClientRect();
  const out = { headerRect: { x: Math.round(hr.x), y: Math.round(hr.y), w: Math.round(hr.width), h: Math.round(hr.height) }, items: [] };
  // 遍历标题栏子树里所有可见元素
  for (const el of header.querySelectorAll("*")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const region = cs.getPropertyValue("-webkit-app-region") || cs.webkitAppRegion || "";
    const cls = typeof el.className === "string" ? el.className : "";
    out.items.push({
      tag: el.tagName.toLowerCase(),
      cls: cls.slice(0, 40),
      region: region || "(继承)",
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      text: (el.textContent ?? "").trim().slice(0, 14),
    });
  }
  return out;
});

console.log("=== 1. 标题栏元素 app-region 计算值 ===");
if (regions.error) { console.log(regions.error); }
else {
  console.log(`标题栏: x=${regions.headerRect.x} y=${regions.headerRect.y} ${regions.headerRect.w}×${regions.headerRect.h}`);
  // 按 region 归类
  const drag = regions.items.filter((i) => i.region === "drag");
  const nodrag = regions.items.filter((i) => i.region === "no-drag");
  const inherit = regions.items.filter((i) => i.region === "(继承)");
  console.log(`\n  drag 元素 ${drag.length} 个:`);
  for (const i of drag) console.log(`    ${i.tag}.${i.cls}  ${i.rect.w}×${i.rect.h}  "${i.text}"`);
  console.log(`\n  no-drag 元素 ${nodrag.length} 个:`);
  for (const i of nodrag) console.log(`    ${i.tag}.${i.cls}  ${i.rect.w}×${i.rect.h}  "${i.text}"`);
  console.log(`\n  继承（无显式声明）${inherit.length} 个:`);
  for (const i of inherit.slice(0, 12)) console.log(`    ${i.tag}.${i.cls}  ${i.rect.w}×${i.rect.h}  "${i.text}"`);

  // 空白处：标题栏里 x 在中间、没有任何子元素覆盖的位置
  const gaps = await page.evaluate(() => {
    const header = document.querySelector(".session-header");
    const hr = header.getBoundingClientRect();
    const covered = [];
    for (const el of header.querySelectorAll("*")) {
      const cs = getComputedStyle(el);
      if (cs.display === "none") continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0) continue;
      covered.push([Math.round(r.x), Math.round(r.x + r.width)]);
    }
    // 找标题栏中线附近未被覆盖的 x
    const y = Math.round(hr.y + hr.height / 2);
    const free = [];
    for (let x = Math.round(hr.x) + 4; x < Math.round(hr.x + hr.width) - 4; x += 8) {
      if (!covered.some(([a, b]) => x >= a && x < b)) free.push(x);
    }
    return { y, freeXs: free.slice(0, 20), freeCount: free.length };
  });
  console.log(`\n  标题栏空白点（y=${gaps.y}）：${gaps.freeCount} 个未被任何子元素覆盖的 x，取样 ${gaps.freeXs.slice(0, 8).join(", ")}`);
  if (gaps.freeXs.length > 0) {
    const px = gaps.freeXs[Math.floor(gaps.freeXs.length / 2)];
    const at = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      if (!el) return null;
      const cs = getComputedStyle(el);
      return { tag: el.tagName.toLowerCase(), cls: typeof el.className === "string" ? el.className : "", region: cs.getPropertyValue("-webkit-app-region") || "(继承)" };
    }, { x: px, y: gaps.y });
    console.log(`  elementFromPoint(${px}, ${gaps.y}) = ${at?.tag}.${at?.cls}  region=${at?.region}`);
  }
}

// ── 2. 按钮点击：真实鼠标点击，验证 onClick 真的触发 ────────────────
console.log("\n=== 2. 按钮真实点击 ===");
// 侧栏切换按钮
const sidebarBtn = page.locator('[data-sidebar-toggle="true"]');
if ((await sidebarBtn.count()) > 0) {
  const before = await page.evaluate(() => document.querySelector(".sidenav, .side-wrap")?.getBoundingClientRect().width ?? null);
  await sidebarBtn.click();
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => document.querySelector(".sidenav, .side-wrap")?.getBoundingClientRect().width ?? null);
  console.log(`  侧栏切换按钮：点击前宽 ${before} → 点击后宽 ${after}  ${before !== after ? "✓ 点击生效" : "✗ 点击无效"}`);
}

// ── 3. 「工具」下拉：点击开菜单、点菜单项、拖动触发器 ────────────────
console.log("\n=== 3. 「工具」下拉 ===");
const trigger = page.locator('[data-workbench-tools-trigger="true"]');
const tInfo = await trigger.evaluate((el) => {
  const cs = getComputedStyle(el);
  return { region: cs.getPropertyValue("-webkit-app-region") || "(继承)", rect: (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; })() };
});
console.log(`  触发器 region=${tInfo.region}  ${tInfo.rect.w}×${tInfo.rect.h}  ${tInfo.region === "no-drag" ? "✓ no-drag" : "✗ 应为 no-drag"}`);

// 3a. 点击开菜单
await trigger.click();
await page.waitForTimeout(700);
const menuOpen = await page.locator('[data-workbench-menu="true"]').count();
console.log(`  点击触发器 → 菜单${menuOpen > 0 ? "已打开 ✓" : "未打开 ✗"}`);

if (menuOpen > 0) {
  const items = await page.evaluate(() => {
    const m = document.querySelector('[data-workbench-menu="true"]');
    return [...m.querySelectorAll('.menu-item')].map((e) => {
      const cs = getComputedStyle(e);
      return { text: (e.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 22), region: cs.getPropertyValue("-webkit-app-region") || "(继承)", role: e.getAttribute("role") };
    });
  });
  console.log(`  菜单项 ${items.length} 个:`);
  for (const i of items) console.log(`    region=${i.region}  role=${i.role}  "${i.text}"`);

  // 3b. 点第一个菜单项
  const first = page.locator('[data-workbench-menu="true"] .menu-item').first();
  const firstText = (await first.textContent())?.trim().replace(/\s+/g, " ").slice(0, 22) ?? "";
  await first.click();
  await page.waitForTimeout(900);
  const menuAfter = await page.locator('[data-workbench-menu="true"]').count();
  console.log(`  点击菜单项「${firstText}」→ 菜单${menuAfter === 0 ? "已关闭 ✓（选择生效）" : "仍开着 ✗"}`);
}

// 3c. 拖动触发器：no-drag 的元素上拖动不应移动窗口
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const winBefore = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  return w ? { x: w.getBounds().x, y: w.getBounds().y } : null;
});
const tr = tInfo.rect;
await page.mouse.move(tr.x + tr.w / 2, tr.y + tr.h / 2);
await page.mouse.down();
await page.mouse.move(tr.x + tr.w / 2 + 120, tr.y + tr.h / 2 + 40, { steps: 8 });
await page.mouse.up();
await page.waitForTimeout(500);
const winAfter = await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  return w ? { x: w.getBounds().x, y: w.getBounds().y } : null;
});
console.log(`  拖动触发器 120px：窗口 ${JSON.stringify(winBefore)} → ${JSON.stringify(winAfter)}  ${JSON.stringify(winBefore) === JSON.stringify(winAfter) ? "✓ 窗口未动（no-drag 生效）" : "✗ 窗口被拖走"}`);
const menuAfterDrag = await page.locator('[data-workbench-menu="true"]').count();
console.log(`  拖动后菜单${menuAfterDrag === 0 ? "未打开 ✓（拖动不等于点击）" : "被打开 ✗"}`);

// 3e. 键盘路径：Enter / Space 仍应能开菜单（Radix onKeyDown 未改）
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
await trigger.focus();
await page.waitForTimeout(200);
await page.keyboard.press("Enter");
await page.waitForTimeout(600);
const kbOpen = await page.locator('[data-workbench-menu="true"]').count();
console.log(`  键盘 Enter 开菜单：${kbOpen > 0 ? "✓ 打开" : "✗ 未打开"}`);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
await trigger.focus();
await page.keyboard.press("Space");
await page.waitForTimeout(600);
const kbOpen2 = await page.locator('[data-workbench-menu="true"]').count();
console.log(`  键盘 Space 开菜单：${kbOpen2 > 0 ? "✓ 打开" : "✗ 未打开"}`);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// 3f. 微位移点击（2px，低于阈值）仍应开菜单 —— 防止把手抖当拖动
const tr2 = tInfo.rect;
await page.mouse.move(tr2.x + tr2.w / 2, tr2.y + tr2.h / 2);
await page.mouse.down();
await page.mouse.move(tr2.x + tr2.w / 2 + 2, tr2.y + tr2.h / 2 + 1);
await page.mouse.up();
await page.waitForTimeout(600);
const tinyOpen = await page.locator('[data-workbench-menu="true"]').count();
console.log(`  微位移点击（2px）：${tinyOpen > 0 ? "✓ 仍开菜单（阈值未误杀点击）" : "✗ 未开菜单"}`);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// 3d. 拖动空白处：应移动窗口（真实鼠标拖动，Electron 系统级处理）
const gapX = regions.error ? 700 : (await page.evaluate(() => {
  const header = document.querySelector(".session-header");
  const hr = header.getBoundingClientRect();
  const covered = [];
  for (const el of header.querySelectorAll("*")) {
    const cs = getComputedStyle(el);
    if (cs.display === "none") continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    covered.push([Math.round(r.x), Math.round(r.x + r.width)]);
  }
  const y = Math.round(hr.y + hr.height / 2);
  for (let x = Math.round(hr.x) + 4; x < Math.round(hr.x + hr.width) - 4; x += 8) {
    if (!covered.some(([a, b]) => x >= a && x < b)) return x;
  }
  return null;
}));
if (gapX !== null) {
  const gy = await page.evaluate(() => {
    const hr = document.querySelector(".session-header").getBoundingClientRect();
    return Math.round(hr.y + hr.height / 2);
  });
  const w0 = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { x: w.getBounds().x, y: w.getBounds().y }; });
  await page.mouse.move(gapX, gy);
  await page.mouse.down();
  await page.mouse.move(gapX + 150, gy + 60, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  const w1 = await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { x: w.getBounds().x, y: w.getBounds().y }; });
  const moved = w0.x !== w1.x || w0.y !== w1.y;
  console.log(`  拖动空白处（${gapX},${gy}）150px：窗口 ${JSON.stringify(w0)} → ${JSON.stringify(w1)}  ${moved ? "✓ 窗口移动（drag 生效）" : "✗ 窗口未动（drag 失效）"}`);
}

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
