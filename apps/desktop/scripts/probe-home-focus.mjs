// 首页焦点探针（2026-12-06 · 验收小修 2 的附带问）。
//
// 问：首页权限芯片那圈深色边框，是产品自动聚焦，还是取证脚本点出来的？
// 判据取 document.activeElement + :focus-visible 匹配，不看截图猜。
// 两种路径各量一次：①冷启动直落首页（真实用户）②走一遍权限段再回首页（脚本路径）。
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-focus-"));
const built = buildSeedFixture({ profileDir: profile, workspaceDir: join(profile, "ws"), clean: true, perm: true });

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: process.env.DEV_URL ?? "http://localhost:5173", ...built.env },
  headless: true, timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForLoadState("domcontentloaded");
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.waitForTimeout(1500);

const read = () => page.evaluate(() => {
  const chip = document.querySelector('[data-perm-chip="true"]');
  const ae = document.activeElement;
  return {
    activeTag: ae?.tagName ?? null,
    activeIsPermChip: ae === chip,
    activeDesc: ae === null ? null : (ae.getAttribute("data-perm-chip") ?? ae.className ?? ae.tagName),
    chipFocusVisible: chip === null ? null : chip.matches(":focus-visible"),
    chipOutline: chip === null ? null : getComputedStyle(chip).outlineWidth,
  };
});

const rows = [{ path: "冷启动直落首页（真实用户路径）", ...(await read()) }];

// 脚本路径：开弹层 → Escape → 回首页
const chip = page.locator('[data-perm-chip="true"]').first();
if ((await chip.count()) > 0) {
  await chip.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(400);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  rows.push({ path: "开弹层后 Escape（焦点归还触发钮）", ...(await read()) });
  const home = page.locator('.app-rail-item[data-row="new"]').first();
  if ((await home.count()) > 0) { await home.click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(900); }
  rows.push({ path: "再点「新任务」回首页（脚本 13-perm-home 的拍法）", ...(await read()) });
}
console.log(JSON.stringify(rows, null, 1));
await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);