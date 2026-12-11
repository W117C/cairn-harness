// 顶栏「工具」菜单与其它浮层的互斥（2026-12-07 业主抓到「点工具跳两个窗口」）。
// 用**真实点击序列**：点开 A，再点 B，A 必须收起。逐对验，不靠读代码。
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-tools-"));
const workspace = join(profile, "ws");
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });

const sp = join(profile, "settings.json");
writeFileSync(sp, JSON.stringify({ ...JSON.parse(readFileSync(sp, "utf8")), provider: {
  id: "custom", label: "fixture", protocol: "openai", baseURL: "http://127.0.0.1:9/v1",
  apiKeyEnv: "CAIRN_FIXTURE_KEY", model: "hy4-flash-free", allowLocalEndpoint: true } }));

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`], cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: "http://localhost:5173",
    ...Object.fromEntries(Object.entries(built.env).filter(([k]) => k !== "M3A_MAIN_SCRIPT")),
    CAIRN_FIXTURE_KEY: "fixture" },
  headless: true, timeout: 120000,
});
const page = await app.firstWindow({ timeout: 120000 });
await page.waitForTimeout(4000);

/** 当前同屏可见的浮层（按真实 DOM 判，不用 state）。 */
const open = () => page.evaluate(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0.05; };
  // 判据必须是**真实浮层容器**，不能用文本猜——放宽成文本匹配会把常驻 DOM
  // （底栏胶囊、项目标签）当成浮层，探针自己就假红了（2026-12-07 实测踩过）。
  //   工具 = Radix Content [data-workbench-menu]；模型 = .mp-pop（Popover）；
  //   附件 / 项目 = Popover role="menu"（ComposerAttachMenu / ProjectPicker 都是它）
  const menus = [...document.querySelectorAll('[role="menu"]')].filter(vis);
  const isProject = (el) => el.querySelector(".pp-row, .pp-caret") !== null
    || /工作树|最近项目/.test(el.textContent ?? "");
  const isAttach = (el) => /上传文件|添加文件夹|目录内文本/.test(el.textContent ?? "");
  return {
    tools: [...document.querySelectorAll('[data-workbench-menu="true"]')].filter(vis).length > 0,
    model: [...document.querySelectorAll(".mp-pop")].filter(vis).length > 0,
    project: menus.some(isProject),
    plus: menus.some(isAttach) && !menus.some(isProject),
  };
});
const names = (o) => Object.entries(o).filter(([, v]) => v).map(([k]) => k);
const click = async (sel, label) => {
  const loc = page.locator(sel).first();
  if ((await loc.count()) === 0) return false;
  await loc.click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(700);
  return true;
};

const R = { pairs: [] };
// 逐对：A 开 → B 开 → 断言只剩 B
const PAIRS = [
  ["tools", '[data-workbench-tools-trigger="true"]', "工具"],
  ["plus", ".attach-btn", "＋"],
  ["model", ".model-chip, .mp-trigger, [data-model-chip]", "模型"],
  ["project", '[data-project-picker="header"]', "项目"],
];
for (const [aKey, aSel, aName] of PAIRS) {
  for (const [bKey, bSel, bName] of PAIRS) {
    if (aKey === bKey) continue;
    await page.keyboard.press("Escape"); await page.waitForTimeout(400);
    const aOk = await click(aSel, aName);
    if (!aOk) { R.pairs.push({ a: aName, b: bName, skipped: "A 触发器找不到" }); continue; }
    const afterA = names(await open());
    const bOk = await click(bSel, bName);
    if (!bOk) { R.pairs.push({ a: aName, b: bName, skipped: "B 触发器找不到" }); continue; }
    const afterB = names(await open());
    const coOpen = afterB.length > 1;
    const swallowed = afterB.length === 1 && afterB[0] === aKey;  // A 还在、B 没开 = 点击被 modal 吞
    R.pairs.push({
      a: aName, b: bName, afterA, afterB,
      ok: afterB.length === 1 && afterB[0] === bKey,
      kind: coOpen ? "同屏两层" : swallowed ? "点击被吞（modal 拦截）" : afterB.length === 0 ? "全关" : "其它",
      bad: coOpen ? `同屏 ${afterB.length} 层：${afterB.join("+")}` : null,
    });
  }
}
R.allOk = R.pairs.every((p) => p.skipped !== undefined || p.ok === true);

// 关闭手势回归（modal={false} 的副作用面）：Esc 与外点都必须仍能关掉工具菜单。
// 这是我这次改动唯一动到的既有行为，不验就是拿「能开」换「能关」。
const dismiss = {};
const toolsTrig = page.locator('[data-workbench-tools-trigger="true"]').first();
await page.keyboard.press("Escape"); await page.waitForTimeout(300);
await toolsTrig.click().catch(() => {}); await page.waitForTimeout(700);
dismiss.opened = names(await open());
await page.keyboard.press("Escape"); await page.waitForTimeout(600);
dismiss.afterEsc = names(await open());
await toolsTrig.click().catch(() => {}); await page.waitForTimeout(700);
await page.mouse.click(40, 500); await page.waitForTimeout(600);
dismiss.afterOutside = names(await open());
R.dismiss = dismiss;
R.dismissOk = dismiss.opened.length === 1 && dismiss.afterEsc.length === 0 && dismiss.afterOutside.length === 0;
R.failures = R.pairs.filter((p) => p.ok === false);
console.log(JSON.stringify(R, null, 1));
await app.close();
