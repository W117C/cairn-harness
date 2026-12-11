// 底栏最坏用例探针（2026-12-06 · 第二批第 5 项验收）。
//
// 最坏 = 最小真实窗口 880 + 侧栏展开 + 右侧面板打开 ⇒ 主列最窄。
// 量：主列宽 / 底栏是否换行（行高 vs 单行高、各控件的 y 是否分层）/ 权限芯片是否可读。
// 判据取**几何**，不猜：换行 ⇒ 控件的 top 出现两个以上不同值。
//
// 用法：node scripts/probe-chin-worst-case.mjs [宽度...] [--shots <dir>]
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const argv = process.argv.slice(2);
const WIDTHS = argv.map(Number).filter((n) => n > 0);
const widths = WIDTHS.length > 0 ? WIDTHS : [880, 1280];
const shotsAt = argv.indexOf("--shots");
const SHOTS = shotsAt >= 0 ? argv[shotsAt + 1] : null;
/** --stress：把底栏撑到最坏内容（长项目名/长模型名/3 个附件/最宽权限档）。 */
const STRESS = argv.includes("--stress");

const profile = mkdtempSync(join(tmpdir(), "cairn-chin-"));
const workspace = join(profile, "ws");
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: process.env.DEV_URL ?? "http://localhost:5173", ...built.env },
  headless: true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForLoadState("domcontentloaded");
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.waitForTimeout(1200);

const clickIfVisible = async (loc) => {
  if ((await loc.count()) === 0) return false;
  if (!(await loc.isVisible().catch(() => false))) return false;
  await loc.click({ timeout: 5000 }).catch(() => {});
  return true;
};
const openSession = async (id) => {
  for (let i = 0; i < 4; i += 1) {
    const bs = page.locator(".s-bucket");
    for (let k = 0; k < (await bs.count()); k += 1) {
      const b = bs.nth(k);
      if ((await b.getAttribute("aria-expanded")) === "false") { await clickIfVisible(b); await page.waitForTimeout(180); }
    }
    const row = page.locator(`.session[data-session-id="${id}"]`).first();
    if (await clickIfVisible(row)) {
      await page.waitForTimeout(1300);
      if ((await page.locator(`.session[data-session-id="${id}"][data-active="true"]`).count()) > 0) return true;
    }
  }
  return false;
};

const measure = () => page.evaluate(() => {
  const r = (el) => { const b = el.getBoundingClientRect(); return { x: +b.left.toFixed(1), y: +b.top.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) }; };
  const main = document.querySelector(".main");
  const chin = document.querySelector(".composer-chin");
  if (chin === null) return { error: "没有底栏" };
  const items = [...chin.querySelectorAll("[data-composer-control]")].map((el) => ({
    name: el.getAttribute("data-composer-control"), ...r(el),
  }));
  const tops = [...new Set(items.map((i) => Math.round(i.y)))];
  const chip = chin.querySelector('[data-perm-chip="true"]');
  return {
    sidebar: document.querySelector(".app")?.getAttribute("data-sidebar"),
    // 真实判据（2026-12-06 业主指出）：折叠时 .inspector-col **仍在 DOM 且保留布局**
    // （chrome.ts 用 inert 而非 display:none，为了收起动画）。存在 ≠ 打开。
    panel: (() => {
      const el = document.querySelector('.inspector-col');
      if (el === null) return { present: false };
      const b = el.getBoundingClientRect();
      const composer = document.querySelector('.composer-card');
      const cb = composer?.getBoundingClientRect();
      return {
        present: true, inert: el.hasAttribute('inert'), open: !el.hasAttribute('inert') && b.width > 1,
        x: +b.left.toFixed(1), w: +b.width.toFixed(1),
        composerRight: cb === undefined ? null : +cb.right.toFixed(1),
        // 覆盖式判据：面板左沿 < 输入框右沿 ⇒ 横向重叠
        overlapsComposer: cb === undefined ? null : b.left < cb.right - 1 && b.width > 1,
        position: getComputedStyle(el).position,
      };
    })(),
    mainWidth: main === null ? null : +main.getBoundingClientRect().width.toFixed(1),
    chin: { ...r(chin), scrollW: chin.scrollWidth, clientW: chin.clientWidth, flexWrap: getComputedStyle(chin).flexWrap },
    rows: tops.length,
    rowTops: tops,
    items,
    permChip: chip === null ? null : { text: chip.textContent?.trim(), ...r(chip) },
    // 收起是否真触发：看计算样式，不看阈值猜。
    modelCollapsed: (() => { const n = document.querySelector('.mp-name'); return n === null ? null : getComputedStyle(n).display === 'none'; })(),
    modelIconShown: (() => { const n = document.querySelector('.mp-ico'); return n === null ? null : getComputedStyle(n).display !== 'none'; })(),
    // 窄窗气沟（第二批第 6 项）：≤920 应为 16px，否则 24px。
    readingPadX: main === null ? null : getComputedStyle(main).getPropertyValue('--reading-pad-x').trim(),
    overflowX: chin.scrollWidth > chin.clientWidth + 1,
  };
});

const rows = [];
for (const w of widths) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(700);
  if (!(await openSession("fixture-perm-auto"))) { rows.push({ w, error: "打不开会话" }); continue; }
  // 开右面板走**应用自己的快捷键 ⌘⌥I**（比点菜单可靠），再自证真的开了。
  const isOpen = async () => page.evaluate(() => {
    const el = document.querySelector('.inspector-col');
    return el !== null && !el.hasAttribute('inert') && el.getBoundingClientRect().width > 1;
  });
  if (!(await isOpen())) {
    await page.keyboard.press('Meta+Alt+KeyI');
    await page.waitForTimeout(1200);
  }
  if (!(await isOpen())) { rows.push({ w, error: '右面板未能打开（⌘⌥I 后仍 inert 或宽 0）' }); continue; }
  // 最坏组合要求**侧栏也展开**：开面板会把侧栏挤成 collapsed，那不是业主要的用例。
  if (!argv.includes("--no-sidebar") && (await page.locator('.app[data-sidebar="collapsed"]').count()) > 0) {
    await clickIfVisible(page.locator('[data-sidebar-toggle="true"]').first());
    await page.waitForTimeout(700);
  }
  if (STRESS) {
    // 压力用例是**布局测试**：内容用 DOM 注入（真实 CSS/真实控件，合成文案），
    // 不是数据链路测试。注入后等一帧再量，确保容器查询已重算。
    await page.evaluate(() => {
      const long = "超长项目名称压力测试用例abcdefghijklmnopqrst";
      const env = document.querySelector('.row3 [data-composer-control="environment"] button.labeled');
      if (env !== null) { const s = env.querySelector('span'); if (s !== null) s.textContent = long; }
      const mn = document.querySelector('.mp-model-name');
      if (mn !== null) mn.textContent = long;
      const chip = document.querySelector('[data-perm-chip="true"]');
      if (chip !== null) { const t = [...chip.querySelectorAll('span')].pop(); if (t !== undefined) t.textContent = '完全允许'; }
      // 3 个附件 chip：克隆真实附件行的结构（若已有），否则造同构行。
      const card = document.querySelector('.composer-card');
      if (card !== null && document.querySelector('[data-stress-attachments]') === null) {
        const row = document.createElement('div');
        row.setAttribute('data-stress-attachments', 'true');
        row.className = 'attach-row';
        row.style.cssText = 'display:flex;gap:6px;padding:0 14px 6px;flex-wrap:nowrap;overflow:hidden';
        for (let i = 0; i < 3; i += 1) {
          const c = document.createElement('span');
          c.className = 'attach-chip';
          c.style.cssText = 'display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border:1px solid var(--hairline);border-radius:8px;font-size:11px;white-space:nowrap';
          c.textContent = '附件压力测试文件' + (i + 1) + '.png';
          row.appendChild(c);
        }
        // .row3 不一定是 .composer-card 的直接子节点，按它真实的父节点插。
        const chin = card.querySelector('.row3');
        if (chin !== null && chin.parentElement !== null) chin.parentElement.insertBefore(row, chin);
      }
    });
    await page.waitForTimeout(500);
  }
  const m = await measure();
  rows.push({ w, ...m });
  if (SHOTS !== null) {
    mkdirSync(SHOTS, { recursive: true });
    await page.mouse.move(-10, -10);
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(SHOTS, `chin-worst-${w}.png`) });
  }
}
console.log(JSON.stringify(rows, null, 1));
await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);