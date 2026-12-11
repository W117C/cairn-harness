// 阶段 4 第 8 项取证（**只报告不修改**）：对话页助手行操作图标条与「建议的下一步」三行贴在一起。
//
// 用法：node apps/desktop/scripts/probe-post-send-suggestions.mjs [--dev] [--shots <目录>]
//
// 量什么：
//   · .row.assistant 的**布局盒**高度（只有正文）
//   · .assistant-footer 是 position:absolute 的浮层，挂在 top:100%，占 30px
//   · .post-send-suggestions 的 margin-top 是从**布局盒**底算的，不含那 30px 浮层
//   ⇒ 悬停时操作条与建议行第一行在垂直方向重叠。本脚本把这个重叠量出来。
//
// 为什么要自带剧本：建议行只在「末行是已完成助手消息」时出现
// （derived/post-send-suggestions.ts）。seed 的 LIVE_SCRIPT 末尾是 sleep 300 的 tool_call，
// 永远停在 pending；六个 fixture 会话末行也都不是已完成助手消息（实测逐个试过）。
// 所以这里写一份末事件为 assistant_message 的剧本到隔离 profile，跑完即复现。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const DEV = argv.includes("--dev") ? "http://localhost:5173" : null;
const SHOTS = argOf("--shots", "screenshots/stage4/8-report");

const profile = mkdtempSync(join(tmpdir(), "cairn-sug-profile-"));
const workspace = join(tmpdir(), "cairn-sug-workspace");
rmSync(workspace, { recursive: true, force: true });
mkdirSync(workspace, { recursive: true });
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true });
const scriptPath = join(profile, "probe-script.jsonl");
writeFileSync(scriptPath, JSON.stringify({ type: "assistant_message", content: "已经跑完，结果都绿了。" }) + "\n", "utf8");
built.env.M3A_MAIN_SCRIPT = scriptPath;

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", CAIRN_DESKTOP_WORKSPACE: workspace, ...(DEV ? { VITE_DEV_SERVER_URL: DEV } : {}), ...built.env },
  headless: true, timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(1200);

const dir = resolve(DESKTOP, SHOTS);
mkdirSync(dir, { recursive: true });
const settle = async () => {
  await page.evaluate(() => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(undefined)))));
  await page.waitForTimeout(400);
};

/* 起一场剧本 run 并等它结束 */
await page.locator('.app-rail-item[data-row="new"]').first().click().catch(() => {});
await page.waitForTimeout(900);
const composer = page.locator("[data-composer-input]").first();
await composer.fill("跑一下格式测试");
await page.waitForTimeout(300);
await composer.press("Enter");
let seen = 0;
for (let i = 0; i < 40; i += 1) {
  await page.waitForTimeout(400);
  seen = await page.locator(".post-send-suggestions").count();
  if (seen > 0) break;
}
console.log(`建议行在场: ${seen}`);
if (seen === 0) { console.log("! 建议行没出现——读数不可信"); await app.close(); process.exit(1); }

await page.mouse.move(-10, -10);
await settle();
await page.screenshot({ path: join(dir, "chat-bottom.png") });

const READ = () => {
  const row = [...document.querySelectorAll(".reading .row.assistant")].at(-1);
  const footer = row?.querySelector(".assistant-footer");
  const actions = row?.querySelector(".message-actions");
  const sug = document.querySelector(".post-send-suggestions");
  const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: +b.top.toFixed(1), bottom: +b.bottom.toFixed(1), left: +b.left.toFixed(1), h: +b.height.toFixed(1) }; };
  const rowBox = r(row), footBox = r(footer), sugBox = r(sug);
  const fcs = footer ? getComputedStyle(footer) : null;
  const scs = sug ? getComputedStyle(sug) : null;
  return {
    rowBox, footBox, sugBox,
    footerPosition: fcs?.position, footerTop: fcs?.top, footerOpacity: fcs?.opacity,
    actionsOpacity: actions ? getComputedStyle(actions).opacity : null,
    actionCount: actions ? actions.querySelectorAll("button.row-action").length : 0,
    actionLabels: actions ? [...actions.querySelectorAll("button.row-action")].map((b) => b.getAttribute("aria-label") ?? b.getAttribute("title") ?? "") : [],
    sugMarginTop: scs?.marginTop, sugPaddingTop: scs?.paddingTop, sugBorderTop: scs?.borderTopWidth,
    // 关键读数：浮层底 − 建议行顶。>0 = 垂直重叠。
    overlapPx: footBox && sugBox ? +(footBox.bottom - sugBox.top).toFixed(1) : null,
    gapFromLayoutBox: rowBox && sugBox ? +(sugBox.top - rowBox.bottom).toFixed(1) : null,
    items: [...document.querySelectorAll(".post-send-suggestions .start")].map((s) => ({ text: s.textContent, box: r(s) })),
    ariaLabel: sug?.getAttribute("aria-label") ?? null,
  };
};

console.log("\n### 常态（操作条 opacity:0）");
console.log(JSON.stringify(await page.evaluate(READ), null, 1));

await page.locator(".reading .row.assistant").last().hover().catch(() => {});
await page.waitForTimeout(600);
await page.screenshot({ path: join(dir, "chat-bottom-hover.png") });
console.log("\n### 悬停态（操作条现身）——业主看到的是这一态");
console.log(JSON.stringify(await page.evaluate(READ), null, 1));
console.log(`\n截图 → ${dir}`);

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
try { rmSync(workspace, { recursive: true, force: true }); } catch { /* 临时目录 */ }
process.exit(0);
