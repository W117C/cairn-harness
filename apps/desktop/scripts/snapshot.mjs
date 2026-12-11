#!/usr/bin/env node
// 阶段 0 截图工具：Playwright 的 Electron 支持（_electron.launch）驱动真实应用，逐页截图。
//
// 用法：
//   pnpm --dir apps/desktop snapshot                 # 全部页面 → screenshots/
//   pnpm --dir apps/desktop snapshot --only home     # 只截某几个（逗号分隔）
//   pnpm --dir apps/desktop snapshot --out screenshots/baseline
//   pnpm --dir apps/desktop snapshot --headed        # 看着它点（调试用）
//
// 为什么不复用仓库里的 smoke 脚本：那些是 `electron scripts/xxx.cjs`（在主进程里自己
// 建 BrowserWindow），没有页面对象，取不到选择器/滚动/键盘。这里要「点开这个菜单再截」，
// 需要 Playwright 的 page 句柄。
//
// 隔离口径（重要）：脚本把 Electron 的 userData 指到 mkdtemp 临时目录，**不碰用户真实
// 配置**（~/Library/Application Support/cairn-desktop）。副作用是：截图里没有用户的
// 真实项目、真实插件、真实密钥——首页是空态、插件面板可能「还没有插件」。
// 需要真实内容时用 `--real-profile`（会读写真实 userData，慎用）。

import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";
import { FIXED_NOW } from "./fixtures/seed-data.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");

/* ── 参数 ─────────────────────────────────────────────────────────────── */

const argv = process.argv.slice(2);
const argOf = (name, fallback = null) => {
  const index = argv.indexOf(name);
  return index >= 0 && argv[index + 1] !== undefined ? argv[index + 1] : fallback;
};
const flag = (name) => argv.includes(name);

const OUT = resolve(DESKTOP, argOf("--out", "screenshots"));
const ONLY = argOf("--only");
const HEADED = flag("--headed");
const REAL_PROFILE = flag("--real-profile");
/** --seed：注入 fixtures/seed-data.mjs 的稳定测试数据（离线、可重复、不碰真实数据）。 */
const SEED = flag("--seed");
/** --perm：追加权限取证面（对话模式 / 自动模式覆盖 / 弹层 / 首页长模型 id）。
 *  默认 seed 字节不变，旧基线仍可比。 */
const PERM = flag("--perm");
/** --stress：三种真实压力场景（2026-12-07 业主第 4 项）——240 模型供应商 /
 *  六段思考长对话 / 隐藏目录多且深的项目。默认 seed 字节不变。 */
const STRESS = flag("--stress");
/** 连正在跑的 vite dev server（默认截 dist）。业主平时跑的是 `pnpm dev`，两者可能不同步。 */
/** --dev-url：指向另一个 dev server（例如改动前 worktree 的 5174）。
 *  没有它就只能拿 dist 当「改动前」，而基线口径是 --dev——两边必须同模式才可比。 */
const DEV_URL = argOf("--dev-url") ?? (flag("--dev") ? "http://localhost:5173" : null);
/** --width / --height：视口。默认 1440×900（历史基线构图）。
 *  阶段 4 第 1 项的缺陷只在主列被右面板压到 680 以下时现形（1280 窗），
 *  所以取证要能在别的宽度重跑同一套页面，而不是另写一份截图脚本。 */
const VIEW_W = Number(argOf("--width", "1440"));
const VIEW_H = Number(argOf("--height", "900"));
const ONLY_SET = ONLY === null ? null : new Set(ONLY.split(",").map((s) => s.trim()).filter(Boolean));
const want = (name) => ONLY_SET === null || ONLY_SET.has(name);

/* ── 设置分区（与 settings-nav.tsx 的 SECTIONS 同序；这里只取 id 与中文名做文件名） ── */

const SETTINGS_SECTIONS = [
  { id: "general", label: "通用" },
  { id: "provider", label: "模型与 Provider" },
  { id: "personalization", label: "个性化" },
  { id: "shortcuts", label: "快捷键" },
  { id: "network", label: "联网搜索" },
  { id: "mcp", label: "MCP 服务器" },
  { id: "subagents", label: "子 Agent" },
  { id: "team", label: "团队" },
  { id: "channels", label: "渠道" },
  { id: "permissions", label: "权限与安全" },
  { id: "hooks", label: "Hooks" },
  { id: "advanced", label: "高级" },
  { id: "migration", label: "迁移导入" },
  { id: "about", label: "关于与更新" },
];

/* ── 启动 ─────────────────────────────────────────────────────────────── */

mkdirSync(OUT, { recursive: true });

// dist 是 vite build 的产物（file:// 起壳）。**只有不用 --dev 时才要求它存在**。
// 为什么默认仍是 dist：截图要可复现——dist 是固定产物，dev server 的 HMR 会让两次截图不同。
// 但要复现「业主看到的那个界面」必须用 --dev（他平时跑的是 pnpm dev）。
if (DEV_URL === null) {
  const distIndex = join(DESKTOP, "dist", "index.html");
  try {
    readFileSync(distIndex, "utf8");
  } catch {
    console.error("找不到 dist/index.html —— 先跑 `pnpm --dir apps/desktop build`，或用 --dev 连 dev server。");
    process.exit(1);
  }
}

// --seed 下用固定 profile 名：userData 路径会出现在设置页文案里，随机名会破坏可重复性。
const profile = REAL_PROFILE ? null
  : SEED ? join(tmpdir(), "cairn-seed-profile")
  : mkdtempSync(join(tmpdir(), "cairn-snapshot-profile-"));
if (SEED && profile !== null) { rmSync(profile, { recursive: true, force: true }); mkdirSync(profile, { recursive: true }); }

/* --seed：在隔离 profile + **独立工作区**里落 fixture。
   工作区也放临时目录，绝不指向真实项目（否则会在别人的 .agent/sessions 里写文件）。 */
let seedEnv = {};
let seedWorkspace = null;
if (SEED) {
  if (REAL_PROFILE) {
    console.error("[snapshot] --seed 与 --real-profile 互斥：fixture 必须落在隔离面");
    process.exit(1);
  }
  // **固定目录名**：工作区名会显示在标题栏 chip 上，随机 mkdtemp 名会让每次截图不同。
  // 用固定路径 + 每次清空，兼顾可重复与隔离（仍在 tmpdir 下，不碰真实项目）。
  seedWorkspace = join(tmpdir(), "cairn-seed-workspace");
  rmSync(seedWorkspace, { recursive: true, force: true });
  mkdirSync(seedWorkspace, { recursive: true });
  const built = buildSeedFixture({ profileDir: profile, workspaceDir: seedWorkspace, clean: true, perm: PERM, stress: STRESS });
  seedEnv = built.env;
  console.log(`[snapshot] seed fixture: ${built.written.length} 个文件`);
  console.log(`[snapshot] seed 工作区: ${seedWorkspace}`);
}

const env = {
  ...process.env,
  // 截图要稳定：关掉会动的东西（壁纸轮换/动画）不影响界面结构，但会让 diff 噪声变大。
  CAIRN_SNAPSHOT: "1",
  // main/index.ts:1508 —— 有 VITE_DEV_SERVER_URL 就 loadURL，否则 loadFile(dist)。
  ...(DEV_URL === null ? {} : { VITE_DEV_SERVER_URL: DEV_URL }),
  // 工作区：隔离 profile 下不指就落 repoRoot（与业主平时一致）。显式给是为了可复现。
  CAIRN_DESKTOP_WORKSPACE: argOf("--workspace", resolve(DESKTOP, "../..")),
  // seed 的工作区/记忆根/市场源必须压过上面的默认值，所以放最后。
  ...seedEnv,
};
// 关键：Electron 的 userData 由 app.setPath 决定，而本仓的 main 只在 CAIRN_SMOKE=1 时
// 隔离 userData。用命令行开关覆盖 userData 目录（Electron 原生支持），不改产品代码。
const electronArgs = [DESKTOP, "--no-sandbox"];
if (profile !== null) electronArgs.push(`--user-data-dir=${profile}`);

console.log(`[snapshot] 启动 Electron（${HEADED ? "有头" : "无头"}）…`);
console.log(`[snapshot] 界面来源: ${DEV_URL ?? "dist（构建产物）"}`);
console.log(`[snapshot] userData: ${profile ?? "真实配置（--real-profile）"}`);

const app = await electron.launch({
  args: electronArgs,
  cwd: DESKTOP,
  env,
  headless: !HEADED,
  timeout: 120_000,
});

const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForLoadState("domcontentloaded");
// 渲染层是 React 懒挂载（App 是 lazy + Suspense fallback={null}），root 有内容才算起来了。
await page.waitForFunction(() => {
  const root = document.getElementById("root");
  return root !== null && root.children.length > 0;
}, null, { timeout: 60_000 });
await page.waitForTimeout(1200);

/* ── 工具 ─────────────────────────────────────────────────────────────── */

const shots = [];
/**
 * 截图前先做两件“去抖动”——否则两次跑同一份代码也会 diff（实测 2026-12-04）：
 *   ① 鼠标移到视口外：Playwright 的 click 会把指针留在被点元素上，
 *      `.ss-opt:hover` / `.ui-btn:hover` 等悬停态会被拍进去；且鼠标停在滚动容器上
 *      会让 `.sp-body:hover::-webkit-scrollbar-thumb` 显形。
 *   ② 强制合成一帧：等滚动条淡入动画与 React 提交都落定。
 */
const settle = async () => {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(undefined)))));
  await page.waitForTimeout(350);
};
/** 窄窗安全点击（2026-12-06）：元素在 DOM 里但不可见时**跳过并出声**，不硬等 30s 超时。
 *  既有段落假设侧栏在场；375/560 下 rail 组、设置入口、新任务按钮都不可见，
 *  裸 click() 会抛 TimeoutError 把整轮取证打断（实测）。返回是否真的点了。 */
const clickIfVisible = async (loc, label = "") => {
  if ((await loc.count()) === 0) return false;
  if (!(await loc.isVisible().catch(() => false))) {
    if (label) console.log(`  · ${label}：当前窗宽下不可见——跳过`);
    return false;
  }
  const err = await loc.click({ timeout: 5000 }).then(() => null, (e) => String(e).split('\n')[0]);
  if (err !== null && label) console.log(`  · ${label} 点击失败: ${err}`);
  return true;
};
const shot = async (name, note = "") => {
  const file = join(OUT, `${name}.png`);
  await settle();
  await page.screenshot({ path: file });
  shots.push({ name, file: file.replace(`${DESKTOP}/`, ""), note });
  console.log(`  ✓ ${name}${note ? ` — ${note}` : ""}`);
};

const log = (msg) => console.log(`[snapshot] ${msg}`);

/** 强制一个确定的视口，避免上次会话的窗口状态（window-state.json）影响构图。 */
await page.setViewportSize({ width: 1440, height: 900 });
/* --seed：冻结渲染层时钟。相对时间标签（「4 小时前」「11 小时前」）按 Date.now() 算，
   不钉住就会随真实钟点漂移。setFixedTime 只固定 Date.now()/new Date()，
   定时器照常跑 —— settle() 的 rAF 与过渡动画不受影响。 */
if (SEED) {
  /* 必须在**应用渲染之前**冻结。原来用 page.clock.setFixedTime() 在加载后调用，
     实测 Date.now() 确实被钉住了，但侧栏「N 小时前」是加载那一刻算好的，
     冻结后 React 不会重渲染 ⇒ 标签仍是真实钟点的值，跨小时跑就漂。
     （2026-12-04 实测：mtime 距冻结 now 恰好 2h，标签却显示「4 小时前」。）
     改成 addInitScript + reload：每次导航都在页面脚本之前换掉 Date。 */
  await page.addInitScript((fixedMs) => {
    const RealDate = Date;
    class FrozenDate extends RealDate {
      constructor(...args) {
        if (args.length === 0) super(fixedMs);
        else super(...args);
      }
      static now() { return fixedMs; }
    }
    window.Date = FrozenDate;
  }, FIXED_NOW);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const root = document.getElementById("root");
    return root !== null && root.children.length > 0;
  }, null, { timeout: 60_000 });
  await page.waitForTimeout(1200);
  log(`渲染层时钟已在加载前冻结在 ${new Date(FIXED_NOW).toISOString()}`);
}
await page.waitForTimeout(300);
/* 视口要在 --seed 的 reload **之后**再施一次：reload 会把 Electron 的窗口尺寸重置回
   window-state 里的值。实测（2026-12-05）：只在 reload 前 setViewportSize(1280)，
   manifest 写着 1280 而截图仍是 1440×900 —— 取证会假。 */
await page.setViewportSize({ width: VIEW_W, height: VIEW_H });
await page.waitForTimeout(400);

/* ── 0. 权限取证（只在 --perm）─────────────────────────────────────
   放在**最前面**跑（2026-12-06）：取证段不该继承上一段的面板状态。

   **未解决（如实记，第二批第 8 项）**：375/560/720 下仍打不开会话行。
   已测实的事实：行在 DOM 里、getBoundingClientRect 宽度 11px、x=-12（被挤出视口），
   rowInert=false、无模态；Playwright click 超时（元素不在视口内）。
   已排除：上一段面板遗留（前移后仍失败）、seed 默认开面板（--perm 已全关，仍失败）、
   data-sidebar 标志（写着 expanded 但实际离屏）。侧栏开关兜底也未生效。
   下一步候选：--seed 的 reload 会重置 Electron 窗口尺寸（历史坑），
   而不 reload 的 probe-perm-popover-bounds.mjs 在 375 **能**打开会话——差异很可能在这里。
   会话级权限面目前只在 1280 有证据。 */

if (SEED && PERM) {
  log("权限取证面");
  // 先关设置页（ModalSurface 开着时侧栏 inert）。
  for (let i = 0; i < 4; i += 1) {
    if ((await page.locator(".sp-page").count()) === 0) break;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(400);
  }
  const backToChat = page.locator('.app-rail-item[data-row="new"]').first();
  if ((await backToChat.count()) > 0) { await backToChat.click().catch(() => {}); await page.waitForTimeout(600); }

  /** 按 id 打开会话并**自验证**（列表现渲染时序会让 click 落到别的行）。 */
  const openSession = async (id) => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      // 窄窗兜底（2026-12-06 · 第二批第 8 项）：375/560 下 `[data-row="new"]` 不可见，
      // 上一段停在哪里就还在哪里；侧栏若折叠，会话行根本点不到。
      // 走**真实用户路径**：先点侧栏开关展开，不伪造 DOM、不直调内部 API。
      // 判据取**包围盒**，不猜宽度也不信 data-sidebar 标志：窄窗下侧栏可能被挤成
      // 11px 宽、推到 x=-12，而标志仍写着 expanded（实测）。行不在视口内就点侧栏开关。
      const probe = page.locator(`.session[data-session-id="${id}"]`).first();
      const bb = (await probe.count()) > 0 ? await probe.boundingBox().catch(() => null) : null;
      if (bb === null || bb.x < 0 || bb.width < 40) {
        await clickIfVisible(page.locator('[data-sidebar-toggle="true"]').first(), "侧栏开关");
        await page.waitForTimeout(600);
      }
      const buckets = page.locator(".s-bucket");
      for (let i = 0; i < (await buckets.count()); i += 1) {
        const b = buckets.nth(i);
        if ((await b.getAttribute("aria-expanded")) === "false") { await clickIfVisible(b); await page.waitForTimeout(180); }
      }
      const row = page.locator(`.session[data-session-id="${id}"]`).first();
      if ((await row.count()) === 0) { await page.waitForTimeout(300); continue; }
      await clickIfVisible(row, `会话 ${id}`);
      await page.waitForTimeout(1400);
      if ((await page.locator(`.session[data-session-id="${id}"][data-active="true"]`).count()) > 0) return true;
    }
    // 失败当刻的真实状态（不猜）：侧栏形态 / 会话行 / 是否有模态挡着。
    const diag = await page.evaluate(() => {
      const vis = (el) => { const b = el.getBoundingClientRect(); const s = getComputedStyle(el); return b.width > 0 && b.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
      const rows = [...document.querySelectorAll('.session')];
      return {
        sidebar: document.querySelector('.app')?.getAttribute('data-sidebar'),
        rows: rows.length, visibleRows: rows.filter(vis).length,
        ids: rows.slice(0, 8).map((r) => r.getAttribute('data-session-id')),
        modal: document.querySelector('.sp-page') !== null,
        rowInert: (() => { const r = document.querySelector('.session'); return r === null ? null : r.closest('[inert]') !== null; })(),
        inertTags: [...document.querySelectorAll('[inert]')].map((e) => e.className?.toString().split(' ')[0] ?? e.tagName),
        hitTest: (() => {
          const row = [...document.querySelectorAll('.session')].find((e) => e.getAttribute('data-session-id') === 'fixture-perm-chat');
          if (row === undefined) return 'no-row';
          const b = row.getBoundingClientRect();
          const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return { rect: { x: +b.left.toFixed(0), y: +b.top.toFixed(0), w: +b.width.toFixed(0), h: +b.height.toFixed(0) },
                   topEl: top === null ? 'null' : (top.tagName + '.' + (top.className || '').toString().split(' ')[0]),
                   insideRow: top === null ? false : row.contains(top) };
        })(),
        railNew: (() => { const e = document.querySelector('[data-row="new"]'); return e === null ? 'absent' : (vis(e) ? 'visible' : 'hidden'); })(),
        toggle: (() => { const e = document.querySelector('[data-sidebar-toggle="true"]'); return e === null ? 'absent' : (vis(e) ? 'visible' : 'hidden'); })(),
      };
    });
    console.log('  · 诊断 ' + id + ': ' + JSON.stringify(diag));
    console.log(`  ! 会话 ${id} 没能打开`);
    return false;
  };

  if (await openSession("fixture-perm-chat")) {
    await shot("11-perm-chat", "对话模式：芯片读「只读 · 对话」带锁，不再消失");
    const chip = page.locator('[data-perm-chip="true"]').first();
    if ((await chip.count()) > 0) {
      await clickIfVisible(chip, "权限芯片");
      await page.waitForTimeout(450);
      await shot("11b-perm-chat-popover", "对话模式弹层：任务模式分段 + 四档全锁");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
  }

  if (await openSession("fixture-perm-auto")) {
    await shot("12-perm-auto", "自动模式覆盖：顶栏偏离标识 + 底栏芯片");
    const chip = page.locator('[data-perm-chip="true"]').first();
    if ((await chip.count()) > 0) {
      await clickIfVisible(chip, "权限芯片");
      await page.waitForTimeout(450);
      await shot("12b-perm-popover", "权限弹层：分段 + 四档 + 作用域说明 + 修改默认档");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
  }

  // 首页：芯片 = 默认档编辑器，完全允许行禁用；长模型 id 原样吐。
  const homeBtn = page.locator('.app-rail-item[data-row="new"]').first();
  if ((await homeBtn.count()) > 0) {
    await clickIfVisible(homeBtn, "新任务");
    await page.waitForTimeout(900);
    await shot("13-perm-home", "首页：默认档芯片 + 长模型 id");
    const chip = page.locator('[data-perm-chip="true"]').first();
    if ((await chip.count()) > 0) {
      await clickIfVisible(chip, "权限芯片");
      await page.waitForTimeout(450);
      await shot("13b-perm-home-popover", "首页弹层：完全允许行禁用「只能在任务里开启」");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(300);
    }
  }
}

/* ── 1. 首页 ──────────────────────────────────────────────────────────── */

if (want("home")) {
  log("首页");
  await settle();
  await page.screenshot({ path: join(OUT, "01-home.png") });
  // file 记录的是**本次输出目录**里的那张（旧写法写死 screenshots/01-home.png，
  // 换 --out 后 manifest 会指到别的目录去）。
  shots.push({ name: "01-home", file: `${OUT.replace(`${DESKTOP}/`, "")}/01-home.png`, note: "首页" });
  console.log("  ✓ 01-home");
}

/* ── 2. 「工具」下拉菜单 ─────────────────────────────────────────────── */

if (want("tools-menu")) {
  log("「工具」下拉菜单");
  // 工具按钮在会话头（tb-action）。首页没有会话时这个按钮可能不存在——先探测。
  const trigger = page.locator('[data-workbench-tools-trigger="true"]');
  if ((await trigger.count()) === 0) {
    console.log("  ! 找不到「工具」按钮（当前无会话）——跳过");
  } else {
    await clickIfVisible(trigger.first(), "工具按钮");
    await page.waitForTimeout(400);
    await shot("02-tools-menu", "工具下拉菜单展开");
    // 关掉菜单，别影响下一张。
    await page.keyboard.press("Escape");
    await page.waitForTimeout(250);
  }
}

/* ── 3. 插件面板（「工具」下拉 → 右栏「插件」页） ───────────────────── */

if (want("plugins")) {
  log("插件面板");
  // 2026-12-08（ADR 0021）：插件面板不再是独立第四列，而是**右栏的一条临时页**。
  // 入口仍是「工具」下拉里的那一项（⌘⌥B），落点是 #context-right-pane 的 plugins 页签。
  // 侧栏的「插件」目的地是**插件市场**，是另一页。
  const trigger = page.locator('[data-workbench-tools-trigger="true"]').first();
  if ((await trigger.count()) === 0) {
    console.log("  ! 找不到「工具」按钮——跳过");
  } else {
    await clickIfVisible(trigger, "工具按钮");
    await page.waitForTimeout(350);
    const item = page.locator('[data-workbench-menu] [aria-controls="context-right-pane"]').first();
    if ((await item.count()) === 0) {
      console.log("  ! 菜单里没有「已加载插件」——跳过");
      await page.keyboard.press("Escape");
    } else {
      await clickIfVisible(item, "已加载插件");
      await page.waitForTimeout(1200);
      await shot("03-plugins-panel", "插件面板（右栏插件页）");
      // 收起这一页，别影响下一张：关的是临时页签自己的关闭钮，不是整条右栏。
      const close = page.locator('[data-right-tab-close="plugins"]').first();
      if ((await close.count()) > 0) { await close.click().catch(() => {}); await page.waitForTimeout(300); }
    }
  }
  // 另拍一张侧栏「插件」目的地（插件市场），两个入口都留证据。
  const railGroup = page.locator('[data-rail-group="capabilities"] .rail-group-label').first();
  if ((await railGroup.count()) > 0 && (await railGroup.getAttribute("aria-expanded")) !== "true") {
    await clickIfVisible(railGroup, "能力组头");
    await page.waitForTimeout(350);
  }
  const market = page.locator('.app-rail-item[data-row="plugins"]').first();
  if ((await market.count()) > 0) {
    await clickIfVisible(market, "插件目的地");
    await page.waitForTimeout(1000);
    await shot("03b-plugins-market", "插件目的地（插件市场）");
  }
}

/* ── 4. 侧栏任务列表（含「更早」展开） ───────────────────────────────── */

if (want("sidebar")) {
  log("侧栏任务列表");
  // 回到 chat 目的地（点「新任务」按钮），侧栏才有任务列表。
  const back = page.locator('.app-rail-item[data-row="new"]').first();
  if ((await back.count()) > 0) { await back.click().catch(() => {}); await page.waitForTimeout(500); }
  // 展开所有时间桶（「更早」默认可能折叠）。
  const buckets = page.locator(".s-bucket");
  const bucketCount = await buckets.count();
  for (let i = 0; i < bucketCount; i += 1) {
    const bucket = buckets.nth(i);
    const expanded = await bucket.getAttribute("aria-expanded");
    if (expanded === "false") { await clickIfVisible(bucket); await page.waitForTimeout(200); }
  }
  // 组级/桶级「显示更多」也点开，任务列表才是完整的。
  const more = page.locator(".s-more-row");
  const moreCount = await more.count();
  for (let i = 0; i < moreCount; i += 1) {
    await more.nth(i).click().catch(() => {});
    await page.waitForTimeout(150);
  }
  await shot("04-sidebar-tasks", `侧栏任务列表（${bucketCount} 个时间桶，全部展开）`);
}

/* ── 5. 设置每一个分区（每区两态：顶部 + 向下滚动后） ─────────────────── */

// --only 里只要出现 settings-* 或 settings，就跑设置页。
const WANT_SETTINGS = ONLY_SET === null || ONLY_SET.has("settings") || [...ONLY_SET].some((k) => k.startsWith("settings-"));
if (WANT_SETTINGS) {
  log("设置各分区");
  // 打开设置：账户行右侧的设置图标（.account-settings），比 ⌘, 稳（无头下菜单加速键可能被系统吃掉）。
  const gear = page.locator(".account-settings").first();
  if ((await gear.count()) === 0) {
    console.log("  ! 找不到设置入口——跳过设置页");
  } else {
    await clickIfVisible(gear, "设置入口");
    await page.waitForTimeout(900);
    for (const section of SETTINGS_SECTIONS) {
      const key = `settings-${section.id}`;
      if (ONLY_SET !== null && !want(key) && !want("settings")) continue;
      const item = page.locator(`[data-settings-section="${section.id}"]`).first();
      // 导航项没有 data-settings-section 时（老版本）退到按文本找。
      const navItem = (await item.count()) > 0
        ? item
        : page.locator(".sp-nav-item", { hasText: section.label }).first();
      if ((await navItem.count()) === 0) {
        console.log(`  ! 分区「${section.label}」不在导航里——跳过`);
        continue;
      }
      await clickIfVisible(navItem, section.label);
      await page.waitForTimeout(700);
      const base = `05-settings-${section.id}`;
      await shot(`${base}-top`, `${section.label} · 顶部`);
      // 向下滚动：设置正文容器是 .sp-body。
      const scrolled = await page.evaluate(() => {
        const el = document.querySelector(".sp-body");
        if (el === null) return null;
        const before = el.scrollTop;
        el.scrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
        return { before, after: el.scrollTop, scrollable: el.scrollHeight - el.clientHeight };
      });
      if (scrolled === null) {
        console.log(`  ! ${section.label}：找不到 .sp-body——只截了顶部`);
      } else if (scrolled.after <= scrolled.before) {
        console.log(`  · ${section.label}：内容不足一屏，无滚动后状态`);
      } else {
        await page.waitForTimeout(500);
        await shot(`${base}-scrolled`, `${section.label} · 滚动到底`);
      }
      await page.evaluate(() => { const el = document.querySelector(".sp-body"); if (el) el.scrollTop = 0; });
    }
  }
}

/* ── 6. seed fixture 专属页面（只在 --seed 下跑） ───────────────────────── */

if (SEED) {
  log("seed 专属页面");

  /* 先关设置页：它是 ModalSurface，开着的时候侧栏是 inert，点不动。
     上一段（设置各分区）结束时不一定关干净，这里显式收到 .sp-page 消失为止。 */
  for (let i = 0; i < 4; i += 1) {
    if ((await page.locator(".sp-page").count()) === 0) break;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(450);
  }
  if ((await page.locator(".sp-page").count()) > 0) {
    console.log("  ! 设置页没关掉，侧栏仍是 inert —— seed 段可能拍不全");
  }

  // 回到 chat 目的地，侧栏才有任务列表
  const backToChat = page.locator('.app-rail-item[data-row="new"]').first();
  if ((await backToChat.count()) > 0) { await backToChat.click().catch(() => {}); await page.waitForTimeout(600); }

  // 展开时间桶，主会话行才可见
  const seedBuckets = page.locator(".s-bucket");
  for (let i = 0; i < (await seedBuckets.count()); i += 1) {
    const b = seedBuckets.nth(i);
    if ((await b.getAttribute("aria-expanded")) === "false") { await clickIfVisible(b); await page.waitForTimeout(180); }
  }

  /* 3C-1：把「能力」组收回默认折叠态再拍对话页。
     产品行为已验证正确（默认折叠 / 手动展开后持久记住 / 折叠时任务列表上移），
     但本脚本前面访问过能力页并点过组头，storedOpen 被置真 ⇒ 对话页拍成展开态，
     读者会误以为「默认展开」。这里显式收回，让基线反映用户首次看到的样子。 */
  const capToggle = page.locator('[data-rail-group="capabilities"] button').first();
  if ((await capToggle.count()) > 0 && (await capToggle.getAttribute("aria-expanded")) === "true") {
    await capToggle.click().catch(() => {});
    await page.waitForTimeout(400);
  }

  const mainRow = page.locator(".session", { hasText: "测试失败排查" }).first();
  if ((await mainRow.count()) === 0) {
    console.log("  ! 找不到 fixture 主会话行——跳过对话页");
  } else {
    /* 点击后**自验证**：实测两次跑里有一个打开了别的会话（列表重渲染时序），
       光 click 不够。按 data-active 确认活动会话确实是 fixture-main，不对就重试。 */
    let opened = false;
    for (let attempt = 0; attempt < 4 && !opened; attempt += 1) {
      await mainRow.click().catch(() => {});
      await page.waitForTimeout(1600);
      opened = (await page.locator('.session[data-session-id="fixture-main"][data-active="true"]').count()) > 0;
      if (!opened) {
        // 列表可能又折叠了，重新展开再试
        const bs = page.locator(".s-bucket");
        for (let i = 0; i < (await bs.count()); i += 1) {
          const b = bs.nth(i);
          if ((await b.getAttribute("aria-expanded")) === "false") { await b.click().catch(() => {}); await page.waitForTimeout(200); }
        }
      }
    }
    if (!opened) console.log("  ! 主会话没能打开（4 次重试后仍不是活动会话）");

    /* 展开「思考与工具」折叠组：默认折叠时只看到一行摘要
       （「4 次工具调用 · 1 次失败」），四种工具卡片本身拍不到。
       逐个点开 data-open="false" 的组，卡片才进画面。 */
    for (let pass = 0; pass < 5; pass += 1) {
      // 两层折叠：外层 .process-fold（「思考与工具」），内层 .toolcluster（「N 次工具失败」）。
      // 只展开外层的话卡片仍在内层里藏着。
      const folds = page.locator('.process-fold[data-open="false"] .process-fold-toggle, .toolcluster[data-open="false"] .tool-group-toggle');
      const n = await folds.count();
      if (n === 0) break;
      for (let i = 0; i < n; i += 1) {
        await folds.nth(i).click().catch(() => {});
        await page.waitForTimeout(220);
      }
    }
    const toolCards = await page.locator(".row.tool").count();
    log(`工具卡片展开后可见 ${toolCards} 张`);

    // 对话滚动容器是 .stream（实测 scrollHeight 877 / clientHeight 678）
    const scrollInfo = await page.evaluate(() => {
      const el = document.querySelector(".stream");
      return el === null ? null : { sh: el.scrollHeight, ch: el.clientHeight };
    });
    if (scrollInfo === null) {
      console.log("  ! 找不到 .stream 滚动容器");
    } else {
      const maxScroll = Math.max(0, scrollInfo.sh - scrollInfo.ch);
      const setScroll = async (top) => {
        await page.evaluate((t) => { const el = document.querySelector(".stream"); if (el) el.scrollTop = t; }, top);
        await page.waitForTimeout(450);
      };
      await setScroll(0);
      await shot("06-chat-top", "对话页 · 顶部");
      await setScroll(Math.round(maxScroll / 2));
      await shot("06-chat-mid", "对话页 · 中间");
      await setScroll(maxScroll);
      await shot("06-chat-bottom", "对话页 · 底部");
    }

    /* 审批卡片：**持久化事件重建不出来**。
       askBySid 只由实时 IPC `agent:ask` 填（session-subscription.ts:137），
       JSONL 里的 approval_requested 不进这张卡。所以走应用**自己的推送通道**注入 ——
       不改产品代码，payload 与真实 run 发的完全同型。
       不带 sessionId ⇒ 落 "" 键，run-readings.ts:47 的兜底分支照样显示。
       不带 sentAt ⇒ 不渲染等待秒表（否则每次截图数字不同）。 */
    await app.evaluate(({ BrowserWindow }, payload) => {
      const win = BrowserWindow.getAllWindows()[0];
      if (win) win.webContents.send("agent:ask", payload);
    }, {
      askId: "fixture-ask-1",
      tool: "run_shell",
      args: { command: "pnpm vitest run --update" },
      reason: "执行前需要你确认。",
      risk: "high",
      riskReasons: ["这条命令会覆盖已保存的测试快照", "会覆盖 tests/__snapshots__ 下的文件"],
    });
    await page.waitForTimeout(900);
    const gate = page.locator(".zone-gate").first();
    if ((await gate.count()) === 0 || (await gate.innerText().catch(() => "")) === "") {
      console.log("  ! 审批卡片未渲染（agent:ask 注入没生效）");
    } else {
      await shot("07-approval", "审批卡片 · 折叠");
      // 展开详情：卡里的「详情」按钮
      const detail = page.locator(".zone-gate [data-card-exp]").first();
      if ((await detail.count()) > 0) {
        await clickIfVisible(detail, "审批卡展开");
        await page.waitForTimeout(500);
        await shot("07-approval-expanded", "审批卡片 · 展开详情");
      } else {
        console.log("  · 找不到展开钮 [data-card-exp]，只截了折叠态");
      }
      // 撤掉这张卡，别影响后面的页面
      await app.evaluate(({ BrowserWindow }) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (win) win.webContents.send("agent:ask-done", { askId: "fixture-ask-1" });
      });
      await page.waitForTimeout(500);
    }

    /* 右侧面板：工具下拉里的「变更」（有会话才出现）。 */
    const toolsTrigger = page.locator('[data-workbench-tools-trigger="true"]').first();
    if ((await toolsTrigger.count()) > 0) {
      await clickIfVisible(toolsTrigger, "工具按钮");
      await page.waitForTimeout(400);
      const paneItem = page.locator('[data-workbench-menu="true"] [role="menuitem"]').first();
      if ((await paneItem.count()) > 0) {
        await clickIfVisible(paneItem, "面板项");
        await page.waitForTimeout(1200);
        await shot("09-right-panel", "右侧面板打开");
      } else {
        await page.keyboard.press("Escape");
        console.log("  · 工具菜单里没有面板项——跳过右侧面板");
      }
    }
  }

  // 记忆页（侧栏「能力 › 记忆」；能力组默认折叠，先展开）
  // 「能力」组可能**已经展开**——无条件点它会反而折叠掉，记忆项就消失了。
  // 只在记忆项当前不可见时才点组头。
  let memoryRow = page.locator('.app-rail-item[data-row="memory"]').first();
  if ((await memoryRow.count()) === 0) {
    const capGroup = page.locator(".app-rail-item, button", { hasText: "能力" }).first();
    if ((await capGroup.count()) > 0) { await capGroup.click().catch(() => {}); await page.waitForTimeout(600); }
    memoryRow = page.locator('.app-rail-item[data-row="memory"]').first();
  }
  if ((await memoryRow.count()) === 0) {
    console.log("  ! 找不到「记忆」导航项");
  } else {
    await clickIfVisible(memoryRow, "记忆导航");
    await page.waitForTimeout(1500);
    await shot("08-memory", "记忆页（项目层 3 张 + 用户层 2 张）");
  }

  /* ── 真实「进行中」：起一场剧本 run ──────────────────────────────────
     前面 fixture 会话里那条 unmatched tool_call 只会显示「未收到结果」——
     runningActive=false 时 interruptTools() 会把 pending 改成 interrupted。
     而 runningSet 只由真实 send / openSession 回包填，window.agent 被 contextBridge
     冻结（实测 frozen + non-configurable），harness 包装不了。
     所以这里真起一场 run：M3A_MAIN_SCRIPT 剧本通道零网络零模型调用，
     末尾 `sleep 300` 让工具真的在执行 ⇒ 卡片 pending ⇒「执行中」。
     渲染层时钟已冻结 ⇒ 秒表数字恒定。 */
  const newBtn = page.locator('.app-rail-item[data-row="new"]').first();
  if ((await newBtn.count()) > 0) {
    await clickIfVisible(newBtn, "新任务");
    await page.waitForTimeout(900);
    const composer = page.locator("[data-composer-input]").first();
    if ((await composer.count()) > 0) {
      await composer.fill("跑一下格式测试");
      await page.waitForTimeout(300);
      await composer.press("Enter");
      // 等工具卡片进入 pending（剧本第一步是 assistant_message，第二步才是 tool_call）
      let sawPending = false;
      for (let i = 0; i < 30; i += 1) {
        await page.waitForTimeout(400);
        if ((await page.locator('.row.tool[data-state="pending"]').count()) > 0) { sawPending = true; break; }
      }
      if (sawPending) {
        await shot("10-live-running", "真实进行中（剧本 run，工具执行中）");
        // 停掉这场 run，别让 sleep 挂着
        const stop = page.locator('button[aria-label*="停止"], button[title*="停止"]').first();
        if ((await stop.count()) > 0) await stop.click().catch(() => {});
      } else {
        console.log("  ! 剧本 run 没进入 pending 态——跳过 10-live-running");
      }
    }
  }
/* ── --stress：三种真实压力场景（2026-12-07 业主第 4 项）─────────────────
   ① 240 模型供应商 → 模型启用弹窗（搜索 + 滚动 + 行形态在真实规模下）
   ② 六段思考长对话 → 过程带折叠（摘要数 / 展开后每段都在 / 失败簇）
   ③ 隐藏目录多且深 → 文件面板（默认隐藏 . 开头 / 深层展开 / 开关） */
if (STRESS) {
  // 本段自带会话打开器（与 --perm 段同一自验证口径：列表现渲染时序会让 click 落到别的行）。
  const openStressSession = async (id) => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const buckets = page.locator(".s-bucket");
      for (let k = 0; k < (await buckets.count()); k += 1) {
        const b = buckets.nth(k);
        if ((await b.getAttribute("aria-expanded")) === "false") { await clickIfVisible(b); await page.waitForTimeout(180); }
      }
      const row = page.locator(`.session[data-session-id="${id}"]`).first();
      await clickIfVisible(row, `会话 ${id}`);
      await page.waitForTimeout(1200);
      if ((await page.locator(`.session[data-session-id="${id}"][data-active="true"]`).count()) > 0) return true;
    }
    return false;
  };
  // ② 长对话：折叠态 + 展开态
  if (await openStressSession("fixture-stress-long")) {
    await page.waitForTimeout(900);
    await shot("11-stress-long-folded", "压力·长对话：六段思考 + 五簇工具（折叠态）");
    const fold = page.locator(".process-fold-toggle").first();
    if ((await fold.count()) > 0) {
      await clickIfVisible(fold, "过程带展开");
      await page.waitForTimeout(700);
      await shot("12-stress-long-open", "压力·长对话：展开后每段思考与工具簇都在");
    }
  } else {
    console.log("  ! 打不开 fixture-stress-long —— 跳过 11/12");
  }

  // ③ 文件面板：默认隐藏 → 打开开关 → 深层展开
  // 先收掉上一段可能留着的弹层（实测：不收会盖住半个面板，取证失真）
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
  // 文件窗格默认不开：走它自己的快捷键 ⌘⇧F（pane-shortcuts.ts 登记的那条）
  await page.keyboard.press("Meta+Shift+KeyF");
  await page.waitForTimeout(1200);
  // 判据用面板本体：单窗格模式下导航条不渲染（inPopout/单 tab），
  // 拿 .pane-nav-item 当判据会误判成「没打开」。
  const filePane = page.locator(".file-pane").first();
  if ((await filePane.count()) > 0) {
    await page.waitForTimeout(600);
    await shot("13-stress-files-hidden", "压力·文件面板：隐藏目录默认不可见");
    const toggle = page.locator('.fp-hidden-toggle input').first();
    if ((await toggle.count()) > 0) {
      await toggle.check().catch(() => {});
      await page.waitForTimeout(600);
      await shot("14-stress-files-shown", "压力·文件面板：打开开关后 .git 等显形");
      await toggle.uncheck().catch(() => {});
      await page.waitForTimeout(400);
    }
  } else {
    console.log("  ! 找不到文件窗格入口 —— 跳过 13/14");
  }

  // ① 240 模型：设置 → 模型与 Provider → 添加供应商（弹窗需先探测，这里拍列表规模）
  await page.keyboard.press("Meta+,");
  await page.waitForTimeout(1200);
  const providerNav = page.locator('button:has-text("模型与 Provider")').first();
  if ((await providerNav.count()) > 0) {
    await clickIfVisible(providerNav, "模型与 Provider");
    await page.waitForTimeout(900);
    await shot("15-stress-provider-240", "压力·供应商：240 个模型的目录规模");
  } else {
    console.log("  ! 找不到供应商分区 —— 跳过 15");
  }
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
}
}



/* ── 收尾 ─────────────────────────────────────────────────────────────── */

writeFileSync(
  join(OUT, "manifest.json"),
  `${JSON.stringify({ generatedAt: new Date().toISOString(), viewport: { width: VIEW_W, height: VIEW_H }, shots }, null, 2)}\n`,
);
log(`共 ${shots.length} 张 → ${OUT}`);

await app.close();
if (profile !== null) {
  try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录，删不掉也不影响结论 */ }
}
if (seedWorkspace !== null) {
  try { rmSync(seedWorkspace, { recursive: true, force: true }); } catch { /* 同上 */ }
}
process.exit(0);
