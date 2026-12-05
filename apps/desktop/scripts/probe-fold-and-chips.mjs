// 阶段 4 第 4 项（折叠条原生三角）+ 第 5 项（进化页数值与标签粘连）取证。
//
// 用法：node apps/desktop/scripts/probe-fold-and-chips.mjs [--dev] [--shots <目录>]
//
// 第 4 项判据：summary 的 computed display 仍是 list-item 且 list-style-type 不是 none
//   ⇒ 浏览器画原生三角（粗黑）。另读 ::-webkit-details-marker 的 display。
// 第 5 项判据：.sp-chips / .sp-chip 的 computed display 与 gap
//   ⇒ 若 display 不是 inline-flex、gap 为 0，则标签与值、片与片之间没有分隔。
//
// 关键怀疑：这些规则都写成 `.sp-page .sp-*`，而 .sp-page 是**设置模态**的类；
// 进化/用量在 2026-12-03 改成侧栏目的地后渲染在 .ap-body 里，够不着那些规则。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";
import { projectEpisode } from "../../../src/agent/evolve/episode.ts";
import { MAIN_SESSION_EVENTS, BASE_TS } from "./fixtures/seed-data.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const DEV = argv.includes("--dev") ? "http://localhost:5173" : null;
const SHOTS = argOf("--shots", null);
const WIDTH = Number(argOf("--width", "1280"));

const profile = mkdtempSync(join(tmpdir(), "cairn-fold-profile-"));
const workspace = join(tmpdir(), "cairn-fold-workspace");
rmSync(workspace, { recursive: true, force: true });
mkdirSync(workspace, { recursive: true });
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true });

/* 进化页在隔离 profile 下是空态（没有 episodes），复现不了计数小片与技术详情。
   这里用**产品自己的投影函数** projectEpisode 从 seed 会话事件算出 episodes，
   写进隔离工作区的 .agent/evolve/episodes.jsonl——不手造数据结构，不碰真实配置。
   所以本探针要用 `node --import tsx` 跑（它 import 了 src/ 里的 TS）。 */
const evolveDir = join(workspace, ".agent", "evolve");
mkdirSync(evolveDir, { recursive: true });
const episodeLines = [];
for (let i = 0; i < 3; i += 1) {
  const events = MAIN_SESSION_EVENTS.map((e) => ({ ...e }));
  const record = projectEpisode({
    events, workspace, sessionId: `fixture-evolve-${String(i)}`,
    logPath: join(workspace, ".agent", "sessions", `fixture-evolve-${String(i)}.jsonl`),
    observedAt: BASE_TS + i * 3600_000,
  });
  episodeLines.push(JSON.stringify({ ...record, id: `ep-probe-${String(i)}` }));
}
writeFileSync(join(evolveDir, "episodes.jsonl"), episodeLines.join("\n") + "\n", "utf8");
console.log(`[probe] 投影响 ${episodeLines.length} 条 episode → ${evolveDir}`);

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", CAIRN_DESKTOP_WORKSPACE: workspace, ...(DEV ? { VITE_DEV_SERVER_URL: DEV } : {}), ...built.env },
  headless: true, timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.setViewportSize({ width: WIDTH, height: 900 });
await page.waitForTimeout(1200);

const settle = async () => {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(undefined)))));
  await page.waitForTimeout(400);
};
const shot = async (name) => {
  if (SHOTS === null) return;
  const dir = resolve(DESKTOP, SHOTS);
  mkdirSync(dir, { recursive: true });
  await settle();
  await page.screenshot({ path: join(dir, `${name}.png`) });
  console.log(`  ✓ ${name}.png`);
};

const FOLDS = () => [...document.querySelectorAll("details")].map((d) => {
  const s = d.querySelector("summary");
  if (s === null) return null;
  const r = s.getBoundingClientRect();
  if (r.width < 2) return null;
  const cs = getComputedStyle(s);
  const marker = getComputedStyle(s, "::-webkit-details-marker");
  return {
    details: typeof d.className === "string" ? d.className : "",
    text: (s.textContent ?? "").trim().slice(0, 24),
    display: cs.display, listStyle: cs.listStyleType,
    markerDisplay: marker.display,
    nativeTriangle: cs.display === "list-item" && cs.listStyleType !== "none",
    hasSvg: s.querySelector("svg") !== null,
    inSpPage: d.closest(".sp-page") !== null,
  };
}).filter(Boolean);

const CHIPS = () => {
  const wrap = document.querySelector(".sp-chips");
  const chip = document.querySelector(".sp-chip");
  if (wrap === null || chip === null) return null;
  const wc = getComputedStyle(wrap);
  const cc = getComputedStyle(chip);
  const k = chip.querySelector(".sp-chip-k");
  const v = chip.querySelector(".sp-chip-v");
  const kr = k?.getBoundingClientRect();
  const vr = v?.getBoundingClientRect();
  const chips = [...document.querySelectorAll(".sp-chip")].map((c) => c.getBoundingClientRect());
  return {
    wrapDisplay: wc.display, wrapGap: wc.gap,
    chipDisplay: cc.display, chipGap: cc.gap, chipPad: cc.padding, chipBorder: cc.borderTopWidth, chipBg: cc.backgroundColor,
    labelText: k?.textContent ?? "", valueText: v?.textContent ?? "",
    // 标签右缘与值左缘之间的空隙（0 = 粘连）
    kvGap: kr && vr ? +(vr.left - kr.right).toFixed(1) : null,
    // 相邻两片之间的空隙
    chipGapPx: chips.length >= 2 ? +(chips[1].left - chips[0].right).toFixed(1) : null,
    inSpPage: wrap.closest(".sp-page") !== null,
    rowText: wrap.textContent ?? "",
  };
};

const reportFolds = async (scene) => {
  await settle();
  const rows = await page.evaluate(FOLDS);
  console.log(`\n### ${scene}  可见折叠条 ${rows.length}`);
  for (const r of rows) {
    console.log(`  ${r.nativeTriangle ? "✗ 原生三角" : "· 无三角"}  details.${r.details || "(无类)"} 「${r.text}」`);
    console.log(`      display=${r.display} list-style=${r.listStyle} marker=${r.markerDisplay} 自带 svg=${r.hasSvg} 在 .sp-page 内=${r.inSpPage}`);
  }
};

const openCapabilities = async () => {
  const g = page.locator('[data-rail-group="capabilities"] .rail-group-label').first();
  if ((await g.count()) > 0 && (await g.getAttribute("aria-expanded")) !== "true") { await g.click(); await page.waitForTimeout(450); }
};
const railTo = async (row) => {
  await openCapabilities();
  const item = page.locator(`.app-rail-item[data-row="${row}"]`).first();
  if ((await item.count()) === 0) return false;
  await item.click(); await page.waitForTimeout(1200);
  return true;
};
const navTo = async (id, label) => {
  const byId = page.locator(`[data-settings-section="${id}"]`).first();
  const item = (await byId.count()) > 0 ? byId : page.locator(".sp-nav-item", { hasText: label }).first();
  if ((await item.count()) === 0) return false;
  await item.click(); await page.waitForTimeout(700);
  return true;
};

/* 先打开 fixture 会话绑工作区：进化页未绑项目时只渲染「先在当前窗口打开一个项目」，
   计数小片与技术详情那两块根本不存在（实测踩过）。 */
const buckets = page.locator(".s-bucket");
for (let i = 0; i < (await buckets.count()); i += 1) {
  const b = buckets.nth(i);
  if ((await b.getAttribute("aria-expanded")) === "false") { await b.click(); await page.waitForTimeout(180); }
}
for (let a = 0; a < 4; a += 1) {
  await page.locator(".session", { hasText: "测试失败排查" }).first().click().catch(() => {});
  await page.waitForTimeout(1500);
  if ((await page.locator('.session[data-session-id="fixture-main"][data-active="true"]').count()) > 0) break;
}

/* ── 进化页（侧栏目的地，不在设置模态里） ───────────────────────── */
if (await railTo("evolve")) {
  await reportFolds("进化页（侧栏目的地）");
  await shot("11-evolve");
  const chips = await page.evaluate(CHIPS);
  console.log("\n### 第 5 项：进化页计数小片");
  if (chips === null) console.log("  ! 页面上没有 .sp-chips（可能报告为空态）");
  else {
    console.log(`  在 .sp-page 内=${chips.inSpPage}`);
    console.log(`  .sp-chips display=${chips.wrapDisplay} gap=${chips.wrapGap}`);
    console.log(`  .sp-chip  display=${chips.chipDisplay} gap=${chips.chipGap} padding=${chips.chipPad} border=${chips.chipBorder} bg=${chips.chipBg}`);
    console.log(`  标签「${chips.labelText}」右缘 → 值「${chips.valueText}」左缘 = ${chips.kvGap}px（0 = 粘连）`);
    console.log(`  相邻两片间距 = ${chips.chipGapPx}px`);
    console.log(`  整行文本 = ${JSON.stringify(chips.rowText)}`);
  }
  // 展开技术详情，看折叠体是否也没有样式
  const tech = page.locator(".sp-tech > summary").first();
  if ((await tech.count()) > 0) { await tech.click(); await page.waitForTimeout(500); await shot("11b-evolve-tech-open"); }
}

/* ── 设置 › MCP 添加页（高级配置） ─────────────────────────────── */
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
if (await navTo("mcp", "MCP 服务器")) {
  const add = page.locator("button", { hasText: "添加服务器" }).first();
  if ((await add.count()) > 0) {
    await add.click(); await page.waitForTimeout(800);
    await reportFolds("设置 › MCP 添加页");
    await shot("12-mcp-advanced");
    const adv = page.locator(".integrations-advanced > summary").first();
    if ((await adv.count()) > 0) { await adv.click(); await page.waitForTimeout(500); await shot("12b-mcp-advanced-open"); }
  }
}
/* ── 设置 › 权限与安全（技术细节） ─────────────────────────────── */
if (await navTo("permissions", "权限与安全")) {
  await page.evaluate(() => { const el = document.querySelector(".sp-body"); if (el) el.scrollTop = el.scrollHeight; });
  await page.waitForTimeout(500);
  await reportFolds("设置 › 权限与安全");
  await shot("13-permissions-details");
}
/* ── 设置 › 通用 / 联网 / 子 Agent（同类折叠条，只报告） ─────────── */
for (const [id, label] of [["general", "通用"], ["network", "联网搜索"], ["subagents", "子 Agent"], ["provider", "模型与 Provider"]]) {
  if (await navTo(id, label)) await reportFolds(`设置 › ${label}`);
}

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
try { rmSync(workspace, { recursive: true, force: true }); } catch { /* 临时目录 */ }
process.exit(0);
