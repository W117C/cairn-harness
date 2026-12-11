#!/usr/bin/env node
// 阶段 2 · bug 4 探针：真实聚焦「技术细节」折叠开关（设置 › 权限与安全，.ss-details > summary），
// 量 outline / box-shadow 并裁图。
// 关键：:focus-visible 只在键盘交互后匹配，element.focus() 合成调用不触发，
// 所以必须先鼠标点击别处、再用真实 Tab / 键盘事件让焦点落到目标上。
// 用法：node scripts/probe-bug4-focus.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const OUT = join(DESKTOP, "screenshots");
mkdirSync(OUT, { recursive: true });

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug4-"));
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

const read = () => page.evaluate(() => {
  const el = document.querySelector(".ss-details > summary");
  if (!el) return { error: "未找到 .ss-details > summary" };
  const cs = getComputedStyle(el);
  const r = el.getBoundingClientRect();
  return {
    text: (el.textContent ?? "").trim().slice(0, 20),
    isActiveElement: document.activeElement === el,
    matchesFocusVisible: el.matches(":focus-visible"),
    outline: `${cs.outlineWidth} ${cs.outlineStyle} ${cs.outlineColor}`,
    outlineOffset: cs.outlineOffset,
    boxShadow: cs.boxShadow.slice(0, 120),
    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
  };
});

// 滚到底部让它进视口
await page.evaluate(() => {
  document.querySelector(".ss-details > summary")?.scrollIntoView({ block: "center" });
});
await page.waitForTimeout(600);

const before = await read();
console.log("聚焦前:", JSON.stringify(before, null, 1));

// 真实键盘：把焦点从页面顶部一路 Tab 到 summary。summary 是可聚焦元素，
// 但可能排在很多控件后面 —— 逐步 Tab 直到 activeElement 是它（上限 80 次）。
let reached = false;
for (let i = 0; i < 80; i++) {
  await page.keyboard.press("Tab");
  await page.waitForTimeout(60);
  const isIt = await page.evaluate(() => document.activeElement?.matches(".ss-details > summary") ?? false);
  if (isIt) { reached = true; console.log(`第 ${i + 1} 次 Tab 到达目标`); break; }
}

const after = await read();
console.log("聚焦后:", JSON.stringify(after, null, 1));

if (after.rect && !after.error) {
  const c = after.rect;
  await page.screenshot({
    path: join(OUT, "bug4-focus-real.png"),
    clip: { x: Math.max(0, c.x - 40), y: Math.max(0, c.y - 40), width: Math.min(c.w + 80, 1440 - Math.max(0, c.x - 40)), height: Math.min(c.h + 80, 900 - Math.max(0, c.y - 40)) },
  });
  console.log(`已裁图 → screenshots/bug4-focus-real.png（reached=${reached}）`);
}

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
