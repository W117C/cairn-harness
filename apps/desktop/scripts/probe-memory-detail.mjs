// 阶段 4 第 1 项（记忆页详情面板气沟）+ 第 6 项（正文 markdown / 关闭钮 / 字节数）取证。
//
// 用法：node apps/desktop/scripts/probe-memory-detail.mjs [--dev] [--shots <目录>]
//
// 为什么自己往隔离工作区补一张记忆卡：scripts/fixtures/seed-data.mjs 的 5 张卡正文都是
// 纯文本，**没有代码围栏**，复现不了业主看到的 ``` 原文上屏。这里在 buildSeedFixture 之后
// 追加一张含围栏 / 列表 / 行内代码的卡（探针自带数据，落在 mkdtemp 工作区，不改仓库 fixture）。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const DEV = argv.includes("--dev") ? "http://localhost:5173" : null;
const SHOTS = argOf("--shots", null);
const WIDTH = Number(argOf("--width", "1280"));

const profile = mkdtempSync(join(tmpdir(), "cairn-mem-profile-"));
const workspace = join(tmpdir(), "cairn-mem-workspace");
rmSync(workspace, { recursive: true, force: true });
mkdirSync(workspace, { recursive: true });
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true });

/* 追加一张「有代码围栏」的项目层记忆卡。modified 与 fixture 同一基准，读数不随钟点漂。 */
const MODIFIED = "2026-12-04T10:00:00.000Z";
const FENCED_BODY = [
  "判卷脚本的跑法固定成一条命令，别每次手拼。",
  "",
  "```bash",
  "pnpm --dir apps/desktop verify",
  "node --import tsx scripts/typecheck.ts",
  "```",
  "",
  "- 先跑覆盖改动面的检查",
  "- 报告要分「已验证 / 未验证 / 存在风险」",
  "",
  "行内代码如 `maxWorkers=2` 也要正常渲染。",
].join("\n");
const memDir = join(workspace, ".agent", "memory");
writeFileSync(join(memDir, "verify-recipe.md"), `---\ntype: project\nmodified: ${MODIFIED}\n---\n${FENCED_BODY}\n`, "utf8");
// 索引也补一行，否则「索引（MEMORY.md）」小节与卡片不一致。
const idxPath = join(memDir, "MEMORY.md");
writeFileSync(idxPath, `- verify-recipe · project · ${MODIFIED} · 判卷脚本的跑法固定成一条命令\n` + readFileSync(idxPath, "utf8"), "utf8");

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

/* 先打开 fixture 会话：**工作区是打开会话时才绑定的**。不先绑工作区，
   记忆页会显示「项目层 0」，项目层卡（含本探针补的围栅卡）一张也看不到。 */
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

/* 进记忆页（能力组默认折叠，先展开） */
let row = page.locator('.app-rail-item[data-row="memory"]').first();
if ((await row.count()) === 0) {
  const cap = page.locator('[data-rail-group="capabilities"] .rail-group-label').first();
  if ((await cap.count()) > 0) { await cap.click(); await page.waitForTimeout(500); }
  row = page.locator('.app-rail-item[data-row="memory"]').first();
}
if ((await row.count()) === 0) { console.log("! 找不到记忆导航项"); await app.close(); process.exit(1); }
await row.click();
await page.waitForTimeout(1500);
await shot("08-memory");

/* 打开含围栏的那张卡 */
const card = page.locator(".memory-card", { hasText: "verify-recipe" }).first();
if ((await card.count()) === 0) { console.log("! 找不到 verify-recipe 记忆卡"); }
else { await card.click(); await page.waitForTimeout(900); }
await shot("08b-memory-detail");

const read = await page.evaluate(() => {
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (el === null) return null;
    const r = el.getBoundingClientRect();
    return { left: +r.left.toFixed(1), right: +r.right.toFixed(1), width: +r.width.toFixed(1) };
  };
  const frame = rect(".page-frame") ?? rect(".ap-page") ?? rect(".ui-page");
  const drawer = rect(".ap-drawer");
  const grid = rect(".memory-grid");
  const body = document.querySelector(".ap-drawer-body");
  const closeBtn = document.querySelector(".ap-drawer-head button");
  const sub = document.querySelector(".ap-drawer-sub");
  const scroll = document.querySelector(".ap-drawer-scroll");
  const cs = scroll === null ? null : getComputedStyle(scroll);
  return {
    frame, drawer, grid,
    gutterL: frame && grid ? +(grid.left - frame.left).toFixed(1) : null,
    gutterR: frame && drawer ? +(frame.right - drawer.right).toFixed(1) : null,
    drawerPadRight: cs === null ? null : cs.paddingRight,
    closeText: closeBtn === null ? null : closeBtn.textContent,
    closeHasSvg: closeBtn === null ? null : closeBtn.querySelector("svg") !== null,
    closeAria: closeBtn === null ? null : closeBtn.getAttribute("aria-label"),
    subText: sub === null ? null : sub.textContent,
    subTitle: sub === null ? null : sub.getAttribute("title"),
    bodyText: body === null ? null : body.innerText,
    hasFenceLiteral: body === null ? null : body.innerText.includes("```"),
    preCount: body === null ? 0 : body.querySelectorAll("pre").length,
    codeCount: body === null ? 0 : body.querySelectorAll("code").length,
    liCount: body === null ? 0 : body.querySelectorAll("li").length,
    cardFootText: document.querySelector(".memory-card-foot")?.textContent ?? null,
  };
});

console.log("\n### 记忆页详情面板几何");
console.log(`  页框 .page-frame  ${JSON.stringify(read.frame)}`);
console.log(`  卡 grid           ${JSON.stringify(read.grid)}  左气沟 ${read.gutterL}`);
console.log(`  详情 .ap-drawer   ${JSON.stringify(read.drawer)}  右气沟 ${read.gutterR}`);
console.log("\n### 第 6 项三个症状");
console.log(`  关闭钮文字        ${JSON.stringify(read.closeText)}  含 svg=${read.closeHasSvg}  aria=${JSON.stringify(read.closeAria)}`);
console.log(`  元信息行          ${JSON.stringify(read.subText)}`);
console.log(`  元信息 title      ${JSON.stringify(read.subTitle)}`);
console.log(`  正文含字面 \`\`\`   ${read.hasFenceLiteral}`);
console.log(`  正文 pre/code/li  ${read.preCount}/${read.codeCount}/${read.liCount}`);
console.log(`  卡脚              ${JSON.stringify(read.cardFootText)}`);
console.log("\n### 正文 innerText\n" + (read.bodyText ?? "").split("\n").slice(0, 24).map((l) => "  | " + l).join("\n"));

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
try { rmSync(workspace, { recursive: true, force: true }); } catch { /* 临时目录 */ }
process.exit(0);