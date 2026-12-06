// 权限弹层横向裁切探针（2026-12-06 · 1.5-1）。
//
// 量什么：芯片 rect / 弹层 rect / 最近横向裁剪祖先（.main）rect，算出被裁掉多少 px。
// 为什么不能只看窗口宽：右面板打开时 .main 变窄且 overflow-x: clip，
// 按 100vw 算会得出「没被裁」的假结论。
//
// 用法：node scripts/probe-perm-popover-bounds.mjs [宽度...]（缺省 1280 720 560 375）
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
/** --shots <dir>：量数的同时留图（面板开 + 弹层开），补 1.5-1 的 after 视觉证据。 */
const shotsAt = argv.indexOf("--shots");
const SHOTS = shotsAt >= 0 ? argv[shotsAt + 1] : null;
const widths = WIDTHS.length > 0 ? WIDTHS : [1280, 720, 560, 375];
const DEV = process.env.DEV_URL ?? "http://localhost:5173";

const profile = mkdtempSync(join(tmpdir(), "cairn-popbounds-"));
const workspace = join(profile, "ws");
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: DEV, ...built.env },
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

/** 在页面里量：芯片 / 弹层 / 最近横向裁剪祖先。 */
const measure = () => page.evaluate(() => {
  const chip = document.querySelector('[data-perm-chip="true"]');
  if (chip === null) return { error: "没有权限芯片" };
  const wrap = chip.closest('[data-composer-control="permissions"]') ?? chip.parentElement;
  const pop = wrap?.querySelector(".pop");
  if (pop === null || pop === undefined) return { error: "没有弹层节点" };
  // 最近横向裁剪祖先（与 ModelPicker.menuBounds 同一判据）
  let clip = null;
  let el = wrap?.parentElement ?? null;
  while (el !== null && el !== document.body) {
    if (getComputedStyle(el).overflowX !== "visible") { clip = el; break; }
    el = el.parentElement;
  }
  const r = (n) => { const b = n.getBoundingClientRect(); return { left: +b.left.toFixed(1), right: +b.right.toFixed(1), width: +b.width.toFixed(1) }; };
  const chipR = r(chip); const popR = r(pop);
  const clipR = clip === null ? { left: 0, right: window.innerWidth, width: window.innerWidth } : r(clip);
  return {
    chip: chipR, pop: popR, clip: clipR,
    clipSelector: clip === null ? "(window)" : `${clip.tagName.toLowerCase()}.${(clip.className || "").toString().split(" ")[0]}`,
    overflowRight: +(popR.right - clipR.right).toFixed(1),
    overflowLeft: +(clipR.left - popR.left).toFixed(1),
    popComputedLeft: getComputedStyle(pop).left,
    panelOpen: document.querySelector(".inspector-col") !== null,
    // 底部说明排版（1.5-2）：与同层 .perm-desc 比字号，链接是否独立成行。
    footer: (() => {
      const sc = pop.querySelector('[data-perm-scope="true"]');
      const desc = pop.querySelector('.perm-desc');
      const link = pop.querySelector('.perm-scope-link');
      if (sc === null) return null;
      const fs = (n) => n === null ? null : getComputedStyle(n).fontSize;
      const scR = sc.getBoundingClientRect();
      const lkR = link === null ? null : link.getBoundingClientRect();
      return {
        scopeFont: fs(sc), descFont: fs(desc), linkFont: fs(link),
        sameFontAsDesc: fs(sc) === fs(desc),
        linkOnOwnRow: lkR === null ? null : lkR.top >= scR.top + 8,
        linkDecoration: link === null ? null : getComputedStyle(link).textDecorationLine,
      };
    })(),
  };
});

const rows = [];
for (const w of widths) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(700);
  for (const panel of [false, true]) {
    // 回到对话页
    const ok = await openSession("fixture-perm-plain");
    if (!ok) { rows.push({ w, panel, error: "打不开会话" }); continue; }
    // 右面板：工具菜单第一项
    const hasPanel = await page.evaluate(() => document.querySelector(".inspector-col") !== null);
    if (panel !== hasPanel) {
      const trig = page.locator('[data-workbench-tools-trigger="true"]').first();
      if (await clickIfVisible(trig)) {
        await page.waitForTimeout(350);
        const item = page.locator('[data-workbench-menu="true"] [role="menuitem"]').first();
        if (!(await clickIfVisible(item))) await page.keyboard.press("Escape");
        await page.waitForTimeout(1000);
      }
    }
    const chip = page.locator('[data-perm-chip="true"]').first();
    if (!(await clickIfVisible(chip))) { rows.push({ w, panel, error: "芯片不可点" }); continue; }
    await page.waitForTimeout(500);
    rows.push({ w, panel, ...(await measure()) });
    if (SHOTS !== null && panel) {
      mkdirSync(SHOTS, { recursive: true });
      await page.mouse.move(-10, -10);
      await page.waitForTimeout(350);
      await page.screenshot({ path: join(SHOTS, `perm-popover-panel-${w}.png`) });
    }
    await page.keyboard.press("Escape");
    await page.waitForTimeout(300);
  }
}
console.log(JSON.stringify(rows, null, 1));
await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);