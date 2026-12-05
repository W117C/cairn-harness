// 阶段 4 第 3 项：全站输入框背景普查（阶段 2 bug 2 的同类面）。
//
// 用法：node apps/desktop/scripts/scan-input-bg.mjs [--dev] [--theme light|dark|both] [--shots <目录>]
//
// 判据（与阶段 2 同一形状，决定性口径）：
//   **产品自己声明了 background: transparent，但 computed 仍是不透明底** ⇒ 透明意图被压掉。
// 这正是 bug 2 的根因形状：cairn-theme.css 的全局 input 底色规则特异性 (0,4,2)，
// 压过组件自己的 `.xxx-input { background: transparent }` (0,1,0)。
// 用 CDP CSS.getMatchedStylesForNode 读**生效规则原文**来判，不靠几何猜。
//
// 为什么不用几何判据（试过两版，都会误判）：
//   · 「自身底 != 最近画底祖先的底」：把自带描边的独立字段（本该有 --fill-field 灰底）全算进来，21 条假阳。
//   · 加「自身无描边」后仍漏 / 误：全局 :focus-visible 会给输入框补 6px 圆角，
//     且 .cp-search 只有 border-bottom（borderTopWidth=0）会被当成排版壳跳过。
//   · .agent-settings-textarea 是**有意的浮起底**（2026-12-02 业主第 6 条：不再套带边框的输入框），
//     它没有 transparent 声明，用本判据天然不会被误报。
// 几何读数仍然一并输出，供人工核对容器关系。
//
// 隔离：userData 与工作区都在 mkdtemp / 固定 seed 目录，不碰真实配置。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const DEV = argv.includes("--dev") ? "http://localhost:5173" : null;
const THEME = argOf("--theme", "both");
const SHOTS = argOf("--shots", null);
/** --shots-all：每个面都留图（默认只留有问题的面）。改后取证要能证明「灰块消失」。 */
const SHOTS_ALL = argv.includes("--shots-all");
const WIDTH = Number(argOf("--width", "1280"));

const profile = mkdtempSync(join(tmpdir(), "cairn-inpscan-profile-"));
const workspace = join(tmpdir(), "cairn-inpscan-workspace");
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
await page.setViewportSize({ width: WIDTH, height: 900 });
await page.waitForTimeout(1200);

const settle = async () => {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(undefined)))));
  await page.waitForTimeout(400);
};

/** 页面内取料：所有可见文本类输入框 + 它们最近的「画底/描边」祖先。 */
const SCAN = () => {
  const SKIP = new Set(["checkbox", "radio", "range", "button", "submit", "reset", "file", "color", "image", "hidden"]);
  const alphaOf = (c) => {
    if (c === "transparent") return 0;
    const m = /rgba?\(([^)]+)\)/.exec(c);
    if (m) { const p = m[1].split(/[,\s/]+/).filter(Boolean); return p.length >= 4 ? Number(p[3]) : 1; }
    const srgb = /color\(srgb[^)]*\/\s*([\d.]+)\)/.exec(c);
    if (srgb) return Number(srgb[1]);
    return 1; // oklab/其它函数式颜色：保守当作不透明，交人工看
  };
  const desc = (el) => {
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 3).join(".") : "";
    return el.tagName.toLowerCase() + (cls ? "." + cls : "");
  };
  const out = [];
  let idx = 0;
  for (const el of document.querySelectorAll("input, textarea, select")) {
    const type = (el.getAttribute("type") ?? (el.tagName === "INPUT" ? "text" : "")).toLowerCase();
    if (SKIP.has(type)) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    // 向上找第一个真的画了底或描了边的盒子（跳过纯排版壳）
    let box = null;
    let p = el.parentElement;
    for (let i = 0; i < 8 && p; i += 1) {
      const pc = getComputedStyle(p);
      const radius = parseFloat(pc.borderTopLeftRadius) || 0;
      const border = parseFloat(pc.borderTopWidth) || 0;
      if (radius > 0 || border > 0) {
        const pr = p.getBoundingClientRect();
        box = { sel: desc(p), bg: pc.backgroundColor, radius, border, alpha: alphaOf(pc.backgroundColor),
          w: +pr.width.toFixed(1), h: +pr.height.toFixed(1),
          // 紧包裹 = 容器只比输入框高一点（字段外壳）；卡片会高出几百 px
          tight: pr.height - r.height <= 16 };
        break;
      }
      p = p.parentElement;
    }
    el.setAttribute("data-inpscan", String(idx));
    const myIdx = idx; idx += 1;
    const ownAlpha = alphaOf(cs.backgroundColor);
    const ownRadius = parseFloat(cs.borderTopLeftRadius) || 0;
    const ownBorder = parseFloat(cs.borderTopWidth) || 0;
    out.push({
      idx: myIdx,
      sel: desc(el),
      aria: el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? "",
      type,
      ownBg: cs.backgroundColor, ownAlpha, ownRadius, ownBorder,
      box,
      // 疑点 = 自己**不画字段外壳**（无描边）却带了不透明底，
      // 而外层有一个画了描边 + 圆角的容器。这正是阶段 2 bug 2 的形状：
      // 圆角容器里套一块方形灰底。自带描边的独立字段不适用（它就是字段本身，
      // 实测所有独立字段 border=1，所有容器内输入框 border=0，判别干净）。
      // **不用圆角做判据**：全局 :focus-visible 会给输入框补 --radius-xs(6px)，
      // 聚焦中的侧栏搜索框 r=6 而不是 0，用圆角判会把它漏掉（实测踩过）。
      // 几何分级只作参考，最终判据在 Node 侧用 CDP 读透明声明后覆盖。
      geoLoose: ownAlpha > 0 && ownBorder === 0
        && box !== null && box.radius > 0 && box.border > 0 && box.bg !== cs.backgroundColor,
      x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
    });
  }
  return out;
};

const cdp = await page.context().newCDPSession(page);
await cdp.send("DOM.enable");
await cdp.send("CSS.enable");

/** 读该节点的生效 background 声明链（CDP，原文）。 */
const bgRulesOf = async (idx) => {
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: `[data-inpscan="${idx}"]` });
  if (nodeIds.length === 0) return [];
  const m = await cdp.send("CSS.getMatchedStylesForNode", { nodeId: nodeIds[0] });
  const out = [];
  for (const e of m.matchedCSSRules ?? []) {
    for (const prop of e.rule.style?.cssProperties ?? []) {
      if (!/^background(-color)?$/.test(prop.name) || prop.value === "") continue;
      out.push({ sel: e.rule.selectorList?.text ?? "", origin: e.rule.origin, value: prop.value, important: prop.important === true });
    }
  }
  return out;
};

const findings = [];
const seen = new Map();
const scan = async (scene, theme) => {
  await settle();
  const rows = await page.evaluate(SCAN);
  // 决定性判据：产品声明过透明底，但 computed 仍不透明 ⇒ 透明意图被压掉。
  for (const r of rows) {
    r.bgRules = r.ownAlpha > 0 ? await bgRulesOf(r.idx) : [];
    r.transparentDeclared = r.bgRules.some((x) => x.origin === "regular" && /^(transparent|rgba\(0, 0, 0, 0\))$/.test(x.value.trim()));
    r.suspect = r.ownAlpha > 0 && r.transparentDeclared;
    r.review = r.geoLoose === true && !r.suspect;
  }
  const bad = rows.filter((r) => r.suspect);
  const rev = rows.filter((r) => r.review);
  findings.push({ scene, theme, total: rows.length, suspects: bad.length, reviews: rev.length });
  const tag = `${theme} · ${scene}`;
  console.log(`\n### ${tag}  可见输入框 ${rows.length}｜A 类疑点 ${bad.length}｜B 类待判 ${rev.length}`);
  for (const r of rows) {
    const mark = r.suspect ? "✗" : r.review ? "?" : "·";
    console.log(`  ${mark} ${r.sel}  「${r.aria}」  自身底=${r.ownBg} α=${r.ownAlpha} r=${r.ownRadius} border=${r.ownBorder}`);
    console.log(`      容器 ${r.box ? `${r.box.sel} 底=${r.box.bg} r=${r.box.radius} border=${r.box.border} ${r.box.w}×${r.box.h} ${r.box.tight ? "紧包裹" : "松容器"}` : "无"}`);
    if (r.suspect) {
      console.log(`      生效 background 声明：${r.bgRules.map((x) => `${x.sel} → ${x.value}${x.important ? "!" : ""}`).join(" ｜ ")}`);
    }
    if (r.suspect || r.review) {
      const key = `${r.suspect ? "A" : "B"} ${r.sel}|${r.ownBg}|${r.box?.sel ?? ""}`;
      if (!seen.has(key)) seen.set(key, []);
      seen.get(key).push(tag);
    }
  }
  if (SHOTS !== null && (SHOTS_ALL || bad.length > 0 || rev.length > 0)) {
    const dir = resolve(DESKTOP, SHOTS);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `${theme}-${scene.replace(/[^\w\u4e00-\u9fa5]+/g, "_")}.png`);
    await page.screenshot({ path: file });
  }
};

const navTo = async (id, label) => {
  const byId = page.locator(`[data-settings-section="${id}"]`).first();
  const item = (await byId.count()) > 0 ? byId : page.locator(".sp-nav-item", { hasText: label }).first();
  if ((await item.count()) === 0) return false;
  await item.click();
  await page.waitForTimeout(700);
  return true;
};
const openCapabilities = async () => {
  const g = page.locator('[data-rail-group="capabilities"] .rail-group-label').first();
  if ((await g.count()) > 0 && (await g.getAttribute("aria-expanded")) !== "true") { await g.click(); await page.waitForTimeout(450); }
};
const railTo = async (row) => {
  await openCapabilities();
  const item = page.locator(`.app-rail-item[data-row="${row}"]`).first();
  if ((await item.count()) === 0) return false;
  await item.click();
  await page.waitForTimeout(1100);
  return true;
};

const SETTINGS = [
  ["general", "通用"], ["provider", "模型与 Provider"], ["personalization", "个性化"],
  ["shortcuts", "快捷键"], ["network", "联网搜索"], ["mcp", "MCP 服务器"],
  ["subagents", "子 Agent"], ["team", "团队"], ["channels", "渠道"],
  ["permissions", "权限与安全"], ["hooks", "Hooks"], ["advanced", "高级"],
  ["migration", "迁移导入"], ["about", "关于与更新"],
];

const setTheme = async (theme) => {
  await page.evaluate((t) => {
    document.documentElement.setAttribute("data-theme", t);
    document.documentElement.setAttribute("data-mode", t === "dark" ? "dark" : "light");
  }, theme);
  await page.waitForTimeout(500);
};

const themes = THEME === "both" ? ["light", "dark"] : [THEME];

for (const theme of themes) {
  await setTheme(theme);

  /* 首页 */
  await page.locator('.app-rail-item[data-row="new"]').first().click().catch(() => {});
  await page.waitForTimeout(800);
  await scan("首页", theme);

  /* 侧栏搜索任务（点顶部「搜索」行展开） */
  await page.locator('[data-sidebar-search-toggle="true"]').first().click().catch(() => {});
  await page.waitForTimeout(600);
  await scan("侧栏搜索任务", theme);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  /* 命令面板 */
  await page.keyboard.press("Meta+k");
  await page.waitForTimeout(700);
  if ((await page.locator(".cp-input").count()) > 0) await scan("命令面板", theme);
  else console.log("\n! 命令面板没打开（⌘K 未生效）——该面未扫");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);

  /* 插件侧栏 */
  const trig = page.locator('[data-workbench-tools-trigger="true"]').first();
  if ((await trig.count()) > 0) {
    await trig.click(); await page.waitForTimeout(400);
    const item = page.locator('[data-workbench-menu] [aria-controls="mod-sidebar"]').first();
    if ((await item.count()) > 0) {
      await item.click(); await page.waitForTimeout(1100);
      await scan("插件侧栏", theme);
      const close = page.locator("#mod-sidebar button[aria-label]").first();
      if ((await close.count()) > 0) { await close.click().catch(() => {}); await page.waitForTimeout(500); }
    } else { await page.keyboard.press("Escape"); }
  }

  /* 能力页与看板 */
  for (const row of ["skills", "plugins", "memory", "worktrees", "automation", "evolve", "usage"]) {
    if (await railTo(row)) await scan(`页-${row}`, theme);
  }

  /* 记忆详情抽屉（先绑工作区：打开 fixture 会话） */
  await page.locator('.app-rail-item[data-row="new"]').first().click().catch(() => {});
  await page.waitForTimeout(600);
  const buckets = page.locator(".s-bucket");
  for (let i = 0; i < (await buckets.count()); i += 1) {
    const b = buckets.nth(i);
    if ((await b.getAttribute("aria-expanded")) === "false") { await b.click(); await page.waitForTimeout(160); }
  }
  for (let a = 0; a < 3; a += 1) {
    await page.locator(".session", { hasText: "测试失败排查" }).first().click().catch(() => {});
    await page.waitForTimeout(1300);
    if ((await page.locator('.session[data-session-id="fixture-main"][data-active="true"]').count()) > 0) break;
  }
  await scan("对话页", theme);
  if (await railTo("memory")) {
    const card = page.locator(".memory-card").first();
    if ((await card.count()) > 0) { await card.click(); await page.waitForTimeout(800); await scan("记忆详情", theme); }
  }

  /* 设置各分区 */
  await page.locator(".account-settings").first().click();
  await page.waitForTimeout(900);
  await scan("设置-搜索框", theme);
  for (const [id, label] of SETTINGS) {
    if (await navTo(id, label)) await scan(`设置-${id}`, theme);
  }

  /* Provider 自定义表单 */
  if (await navTo("provider", "模型与 Provider")) {
    const add = page.locator(".pv-add").first();
    if ((await add.count()) > 0) { await add.click(); await page.waitForTimeout(800); await scan("设置-自定义供应商表单", theme); }
  }
  /* MCP 添加表单 */
  if (await navTo("mcp", "MCP 服务器")) {
    const add = page.locator("button", { hasText: "添加服务器" }).first();
    if ((await add.count()) > 0) { await add.click(); await page.waitForTimeout(800); await scan("设置-MCP添加表单", theme); }
  }
  /* Hooks 添加表单 */
  if (await navTo("hooks", "Hooks")) {
    const add = page.locator("button", { hasText: "添加" }).first();
    if ((await add.count()) > 0) { await add.click().catch(() => {}); await page.waitForTimeout(800); await scan("设置-Hooks添加表单", theme); }
  }
  for (let i = 0; i < 4; i += 1) {
    if ((await page.locator(".sp-page").count()) === 0) break;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
}

console.log("\n═══ 疑点汇总（按 输入框类名 + 自身底色 + 容器 去重）═══");
if (seen.size === 0) console.log("  无");
for (const [key, where] of seen) {
  console.log(`  ${key}`);
  console.log(`      出现在 ${where.length} 个面：${where.slice(0, 6).join("、")}${where.length > 6 ? " …" : ""}`);
}
const totalSuspect = findings.reduce((n, f) => n + f.suspects, 0);
const totalReview = findings.reduce((n, f) => n + f.reviews, 0);
console.log(`\n共扫 ${findings.length} 个面｜可见输入框读数 ${findings.reduce((n, f) => n + f.total, 0)} 条｜A 类疑点 ${totalSuspect} 条｜B 类待判 ${totalReview} 条`);

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
try { rmSync(workspace, { recursive: true, force: true }); } catch { /* 临时目录 */ }
process.exit(0);