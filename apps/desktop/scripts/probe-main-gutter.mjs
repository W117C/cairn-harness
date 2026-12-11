// 阶段 4 第 1 项取证：右侧面板开/关时，主列内容是否仍在安全区内。
//
// 用法：node apps/desktop/scripts/probe-main-gutter.mjs [--dev] [--widths 1440,1280,1100]
//
// 判据（业主 2026-12-05 第 1 条）：主列始终保留统一的左右内边距，面板打开时主列只是变窄。
// 量的是**几何**：每个内容盒的左缘减主列左缘 = 左气沟，主列右缘减内容右缘 = 右气沟。
// 面板开关只应改变主列宽度，不应把气沟压到 0。
//
// 隔离：userData 指到 mkdtemp，工作区指到独立 seed 目录，不碰真实配置。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const DEV = argv.includes("--dev") ? "http://localhost:5173" : null;
const WIDTHS = argOf("--widths", "1440,1280,1100,1000").split(",").map(Number);

const profile = mkdtempSync(join(tmpdir(), "cairn-gutter-profile-"));
const workspace = join(tmpdir(), "cairn-gutter-workspace");
rmSync(workspace, { recursive: true, force: true });
mkdirSync(workspace, { recursive: true });
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true });

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", CAIRN_DESKTOP_WORKSPACE: workspace, ...(DEV ? { VITE_DEV_SERVER_URL: DEV } : {}), ...built.env },
  headless: true, timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(1200);

const settle = async () => {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(undefined)))));
  await page.waitForTimeout(400);
};

/** 量主列与它内部各内容盒的气沟。返回 null 表示该盒当前不存在。 */
const measure = () => page.evaluate(() => {
  const main = document.querySelector(".main");
  if (main === null) return { error: "no .main" };
  const m = main.getBoundingClientRect();
  const cs = getComputedStyle(main);
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (el === null) return null;
    const r = el.getBoundingClientRect();
    if (r.width === 0) return null;
    return { left: +r.left.toFixed(1), right: +r.right.toFixed(1), width: +r.width.toFixed(1),
      gutterL: +(r.left - m.left).toFixed(1), gutterR: +(m.right - r.right).toFixed(1) };
  };
  const pane = document.querySelector(".main-group > [data-panel].pane-panel");
  const paneVisible = pane !== null && getComputedStyle(pane).display !== "none" && pane.getBoundingClientRect().width > 0;
  return {
    main: { left: +m.left.toFixed(1), right: +m.right.toFixed(1), width: +m.width.toFixed(1) },
    colMax: cs.getPropertyValue("--col-max").trim(),
    padX: cs.getPropertyValue("--reading-pad-x").trim(),
    paneVisible,
    paneWidth: paneVisible ? +pane.getBoundingClientRect().width.toFixed(1) : 0,
    composerZone: box(".zone-composer"),
    composerCard: box(".composer-card"),
    reading: box(".reading"),
    firstRow: box(".reading .row"),
    rowText: box(".reading .row.assistant .t") ?? box(".reading .row .t"),
    userMeta: box(".reading .row.user > .meta"),
    empty: box(".main[data-empty='true'] .empty"),
    gate: box(".zone-gate > *"),
    banner: box(".main-banner"),
    spark: box(".reading .row.assistant > .spark"),
    suggestions: box(".post-send-suggestions"),
    emptyBelow: box(".empty-below"),
  };
});

const rows = [];
const record = (scene, width, data) => {
  rows.push({ scene, width, ...data });
  const fmt = (b) => b === null ? "—" : `x=${b.left} w=${b.width} 气沟 ${b.gutterL}/${b.gutterR}`;
  console.log(`\n### ${scene} @ ${width}  主列 x=${data.main.left} w=${data.main.width}  右面板=${data.paneVisible ? data.paneWidth + "px" : "关"}  --col-max=${data.colMax} pad-x=${data.padX}`);
  console.log(`  输入区 .zone-composer   ${fmt(data.composerZone)}`);
  console.log(`  输入卡 .composer-card   ${fmt(data.composerCard)}`);
  console.log(`  阅读列 .reading         ${fmt(data.reading)}`);
  console.log(`  首条消息 .row           ${fmt(data.firstRow)}`);
  console.log(`  正文 .t                 ${fmt(data.rowText)}`);
  console.log(`  用户行署名（日期）      ${fmt(data.userMeta)}`);
  if (data.empty !== null) console.log(`  空态 .empty             ${fmt(data.empty)}`);
  if (data.gate !== null) console.log(`  门卡 .zone-gate > *     ${fmt(data.gate)}`);
  if (data.banner !== null) console.log(`  横幅 .main-banner       ${fmt(data.banner)}`);
  if (data.spark !== null) console.log(`  品牌标 .spark           ${fmt(data.spark)}`);
  if (data.suggestions !== null) console.log(`  建议行 .post-send-sugg  ${fmt(data.suggestions)}`);
  if (data.emptyBelow !== null) console.log(`  起手行 .empty-below     ${fmt(data.emptyBelow)}`);
};

/* ── 场景 A：首页（空态），插件面板 关 / 开 ───────────────────────────── */
const openPlugins = async () => {
  await page.locator('[data-workbench-tools-trigger="true"]').first().click();
  await page.waitForTimeout(400);
  await page.locator('[data-workbench-menu] [aria-controls="mod-sidebar"]').first().click();
  await page.waitForTimeout(1200);
};
const closePlugins = async () => {
  const close = page.locator("#mod-sidebar button[aria-label]").first();
  if ((await close.count()) > 0) { await close.click().catch(() => {}); await page.waitForTimeout(600); }
};

for (const w of WIDTHS) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(700);
  await settle();
  record("首页 · 面板关", w, await measure());
  await openPlugins();
  await settle();
  record("首页 · 插件面板开", w, await measure());
  await closePlugins();
  await settle();
}

/* ── 场景 B：对话页，右侧面板 关 / 开 ────────────────────────────────── */
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(600);
const buckets = page.locator(".s-bucket");
for (let i = 0; i < (await buckets.count()); i += 1) {
  const b = buckets.nth(i);
  if ((await b.getAttribute("aria-expanded")) === "false") { await b.click(); await page.waitForTimeout(180); }
}
const mainRow = page.locator('.session', { hasText: "测试失败排查" }).first();
let opened = false;
for (let a = 0; a < 4 && !opened; a += 1) {
  await mainRow.click().catch(() => {});
  await page.waitForTimeout(1500);
  opened = (await page.locator('.session[data-session-id="fixture-main"][data-active="true"]').count()) > 0;
}
if (!opened) console.log("\n! 主会话没打开——对话页场景不可信");
// 悬停用户行让署名条现身（它是 opacity:0 的浮层，但占位几何一直在）
await page.evaluate(() => { const el = document.querySelector(".stream"); if (el) el.scrollTop = 0; });
await page.waitForTimeout(500);
// 门卡要量到：走应用自己的推送通道注入审批（与 snapshot.mjs 同一手法，不改产品代码）。
// 不带 sentAt ⇒ 不渲染等待秒表，读数恒定。
await app.evaluate(({ BrowserWindow }, payload) => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win) win.webContents.send("agent:ask", payload);
}, { askId: "gutter-ask", tool: "run_shell", args: { command: "pnpm vitest run" }, reason: "执行前需要你确认。", risk: "high", riskReasons: ["会覆盖已保存的快照"] });
await page.waitForTimeout(900);

for (const w of WIDTHS) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(700);
  await settle();
  record("对话页 · 面板关", w, await measure());
  // 右侧面板：工具菜单第一项（「改动」）
  await page.locator('[data-workbench-tools-trigger="true"]').first().click();
  await page.waitForTimeout(400);
  await page.locator('[data-workbench-menu="true"] [role="menuitem"]').first().click();
  await page.waitForTimeout(1200);
  await settle();
  record("对话页 · 右面板开", w, await measure());
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const close = page.locator(".pane-panel button[aria-label]").first();
  if ((await close.count()) > 0) { await close.click().catch(() => {}); await page.waitForTimeout(600); }
  await settle();
}

console.log(`\n共 ${rows.length} 组读数`);
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
try { rmSync(workspace, { recursive: true, force: true }); } catch { /* 临时目录 */ }
process.exit(0);