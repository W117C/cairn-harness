// 真重启探针（2026-12-06 业主验收项）：
//   ① 任务里选「完全允许」→ 关掉应用 → 重开同一任务 → **回到覆盖前的安全档**
//   ② 任务里选「自动模式」→ 关掉应用 → 重开同一任务 → **覆盖仍在**
//
// 单测证的是机制（不发保存请求 / 主进程拒收）；这条证的是读者真会看到的结果。
// 隔离：profile 与 workspace 都在 tmpdir，不碰真实配置。两次启动共用同一份，才叫「重开」。
import { _electron as electron } from "playwright";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const SESSION = "fixture-perm-plain";

const profile = mkdtempSync(join(tmpdir(), "cairn-perm-restart-"));
const workspace = join(profile, "ws");
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });
const prefsPath = join(workspace, ".agent", "sessions", `${SESSION}.jsonl.prefs.json`);

const launch = async () => {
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
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(1200);
  return { app, page };
};

const openSession = async (page) => {
  for (let i = 0; i < 4; i += 1) {
    const buckets = page.locator(".s-bucket");
    for (let k = 0; k < (await buckets.count()); k += 1) {
      const b = buckets.nth(k);
      if ((await b.getAttribute("aria-expanded")) === "false") { await b.click().catch(() => {}); await page.waitForTimeout(180); }
    }
    const row = page.locator(`.session[data-session-id="${SESSION}"]`).first();
    if ((await row.count()) > 0 && (await row.isVisible().catch(() => false))) {
      await row.click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(1400);
      if ((await page.locator(`.session[data-session-id="${SESSION}"][data-active="true"]`).count()) > 0) return true;
    }
  }
  return false;
};

const chipText = async (page) => (await page.locator('[data-perm-chip="true"]').first().innerText().catch(() => "")).trim();

const pickMode = async (page, mode) => {
  await page.locator('[data-perm-chip="true"]').first().click();
  await page.waitForTimeout(450);
  await page.locator(`.perm-item[data-mode="${mode}"]`).first().click();
  await page.waitForTimeout(350);
  // 危险档有内联确认卡：点「确认切换」才真落档。
  const ok = page.locator(".perm-confirm .mini-btn.danger").first();
  if ((await ok.count()) > 0) { await ok.click(); await page.waitForTimeout(400); }
  await page.waitForTimeout(600);
};

const readPrefs = () => (existsSync(prefsPath) ? JSON.parse(readFileSync(prefsPath, "utf8")) : null);
const out = {};

// ── 第一次启动：选完全允许 ──
let s = await launch();
if (!(await openSession(s.page))) { console.log("FAIL 打不开会话"); process.exit(1); }
out.beforePick = await chipText(s.page);
await pickMode(s.page, "full-access");
out.afterPickFull = await chipText(s.page);
out.sidecarAfterFull = readPrefs();
await s.app.close();

// ── 第二次启动（同一 profile/workspace）= 重开应用 ──
s = await launch();
await openSession(s.page);
out.afterRestartFull = await chipText(s.page);
// 同一轮里再验自动模式覆盖应当保留
await pickMode(s.page, "auto");
out.afterPickAuto = await chipText(s.page);
out.sidecarAfterAuto = readPrefs();
await s.app.close();

// ── 第三次启动 ──
s = await launch();
await openSession(s.page);
out.afterRestartAuto = await chipText(s.page);
await s.app.close();

out.verdict = {
  完全允许重启后不保留: out.afterRestartFull !== out.afterPickFull && !String(out.afterRestartFull).includes("完全允许"),
  完全允许没写进sidecar: !(out.sidecarAfterFull && out.sidecarAfterFull.mode === "full-access"),
  自动模式覆盖重启后保留: String(out.afterRestartAuto).includes("自动模式"),
  自动模式写进了sidecar: out.sidecarAfterAuto?.mode === "auto",
};
console.log(JSON.stringify(out, null, 1));
process.exit(Object.values(out.verdict).every(Boolean) ? 0 : 1);