// 窗口宽度下限探针（2026-12-06 · 第二批第 1 项前置核对）。
//
// 问什么：BrowserWindow.minWidth = 880（index.ts:1877），window-state MIN_WIDTH 同值。
// 那么 setViewportSize(375/560/720) 到底得到什么？CSS 视口与 OS 窗口是否一致？
// 不一致 ⇒ 那些宽度不是真实用户场景，验收不该拿它们当判据。
//
// 只读，不改产品代码。一次跑完五个宽度。
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-floor-"));

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: process.env.DEV_URL ?? "http://localhost:5173" },
  headless: true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForLoadState("domcontentloaded");
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.waitForTimeout(1000);

const rows = [];
for (const w of [375, 560, 720, 880, 1280]) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(700);
  const m = await page.evaluate(() => {
    const rail = document.querySelector(".session");
    const b = rail?.getBoundingClientRect();
    return {
      inner: window.innerWidth,
      outer: window.outerWidth,
      mainRight: (() => { const e = document.querySelector(".main"); return e === null ? null : +e.getBoundingClientRect().right.toFixed(0); })(),
      mainWidth: (() => { const e = document.querySelector(".main"); return e === null ? null : +e.getBoundingClientRect().width.toFixed(0); })(),
      firstRow: b === undefined ? null : { x: +b.left.toFixed(0), w: +b.width.toFixed(0) },
    };
  });
  rows.push({ requested: w, ...m, cssMatchesRequest: m.inner === w });
}
console.log(JSON.stringify(rows, null, 1));
await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);