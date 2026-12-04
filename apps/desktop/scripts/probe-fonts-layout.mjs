// 第 9 项字体统一的布局回归：字体换了，容器几何不应位移。
// 量首页与设置页关键容器的 rect，与「字体改前」的读数比对。
// 用法：node scripts/probe-fonts-layout.mjs [--baseline-out <file>]
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const DESKTOP = "/Users/ze/Downloads/Cairn/cairn/apps/desktop";
const profile = mkdtempSync(join(tmpdir(), "cairn-font-layout-"));
const app = await electron.launch({ args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`], cwd: DESKTOP,
  env: { ...process.env, CAIRN_DESKTOP_WORKSPACE: DESKTOP + "/../..", VITE_DEV_SERVER_URL: "http://localhost:5173" }, headless: true, timeout: 120000 });
const page = await app.firstWindow({ timeout: 120000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(1200);
const grab = (sels) => page.evaluate((ss) => {
  const out = {};
  for (const s of ss) { const el = document.querySelector(s); if (!el) { out[s] = null; continue; }
    const r = el.getBoundingClientRect(); out[s] = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; }
  return out;
}, sels);
const home = await grab([".home-stage-greeting", ".composer-card", ".row2 textarea", ".sidenav", ".session-header"]);
await page.locator(".account-settings").first().click(); await page.waitForTimeout(900);
const settings = await grab([".sp-nav-search", ".sp-body", ".ui-page-head", ".sp-nav"]);
const data = { home, settings };
const argIdx = process.argv.indexOf("--baseline-out");
if (argIdx > 0) { writeFileSync(process.argv[argIdx + 1], JSON.stringify(data, null, 1)); console.log("已写基线:", process.argv[argIdx + 1]); }
else {
  const baseFile = join(DESKTOP, "screenshots", "font-layout-baseline.json");
  if (!existsSync(baseFile)) { console.log("无基线文件，先跑 --baseline-out"); }
  else {
    const base = JSON.parse(readFileSync(baseFile, "utf8"));
    let bad = 0;
    for (const scope of ["home", "settings"]) {
      for (const k of Object.keys(data[scope])) {
        const a = base[scope][k], b = data[scope][k];
        if (a === null || b === null) { console.log(`  ${scope}.${k}: 有一侧为 null（a=${JSON.stringify(a)} b=${JSON.stringify(b)}）`); continue; }
        const same = a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
        if (!same) { bad++; console.log(`  ✗ ${scope}.${k}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`); }
        else console.log(`  ✓ ${scope}.${k}: ${JSON.stringify(b)}`);
      }
    }
    console.log(bad === 0 ? "\n全部容器几何一致 —— 字体改动未引起布局位移" : `\n${bad} 个容器几何变化`);
  }
}
await app.close(); try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
