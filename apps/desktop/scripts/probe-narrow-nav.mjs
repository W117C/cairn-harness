// 窄窗导航探针（2026-12-06）：375 宽下哪些入口真的可见可点。
// 用途：权限取证面要在四档宽度都跑得到，而 snapshot 的既有段落假设侧栏在场。
// 只读，不改产品代码。
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const W = Number(process.argv[2] ?? 375);

const profile = mkdtempSync(join(tmpdir(), "cairn-narrow-"));
const workspace = join(tmpdir(), "cairn-narrow-ws");
rmSync(workspace, { recursive: true, force: true });
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: "http://localhost:5173", ...built.env },
  headless: true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForLoadState("domcontentloaded");
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.setViewportSize({ width: W, height: 900 });
await page.waitForTimeout(1500);

const report = await page.evaluate(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
  };
  const pick = (sel) => [...document.querySelectorAll(sel)].filter(vis).map((el) => ({
    sel,
    row: el.getAttribute("data-row"),
    text: (el.textContent ?? "").trim().slice(0, 24),
    cls: el.className?.toString().slice(0, 48),
  }));
  return {
    rail: pick(".app-rail-item"),
    tabbar: pick("[class*=tabbar] button, [class*=tab-bar] button, .mobile-tabs button"),
    sessions: pick(".session"),
    buckets: pick(".s-bucket"),
    newBtns: pick('[data-row="new"]'),
    permChip: pick('[data-perm-chip="true"]'),
    sidebarToggle: pick('[data-sidebar-toggle="true"]'),
    accountSettings: pick(".account-settings"),
    bodyClasses: document.body.className,
    appData: document.querySelector(".app")?.getAttribute("data-sidebar"),
  };
});
console.log(JSON.stringify(report, null, 1));
await app.close();
rmSync(profile, { recursive: true, force: true });
rmSync(workspace, { recursive: true, force: true });
process.exit(0);