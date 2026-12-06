// 一次性诊断：模型弹层为何仍是胶囊（验收小修 1 的先查）。
// 读运行中应用的 computed style + 命中规则来源，不猜。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(DESKTOP, "screenshots/batch2-popovers");
mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "cairn-css-"));
const workspace = join(profile, "ws");
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });
writeFileSync(join(workspace, ".agent", "providers.json"), JSON.stringify({
  version: 1,
  providers: [{
    id: "cn", label: "本地测试供应商", protocol: "openai",
    baseURL: "http://127.0.0.1:9/v1", apiKeyEnv: "CAIRN_FIXTURE_KEY", allowLocalEndpoint: true,
    models: [
      { id: "hy4-flash-free", model: "hy4-flash-free", tier: "standard", contextWindow: 128_000,
        reasoningEfforts: ["off", "low", "medium", "high", "xhigh", "max"], reasoningDefault: "off" },
      { id: "long40", model: "超长模型名称压力测试用例abcdefghijklmnopqrst", tier: "strong", contextWindow: 200_000 },
    ],
  }],
}, null, 2) + "\n");
const sp = join(profile, "settings.json");
writeFileSync(sp, JSON.stringify({ ...JSON.parse(readFileSync(sp, "utf8")), provider: "cn", model: "ghost-unregistered-model" }, null, 2) + "\n");

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`], cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: process.env.DEV_URL ?? "http://localhost:5173",
    ...Object.fromEntries(Object.entries(built.env).filter(([k]) => k !== "M3A_MAIN_SCRIPT")), CAIRN_FIXTURE_KEY: "fixture" },
  headless: true, timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForLoadState("domcontentloaded");
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.waitForTimeout(1500);
await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(600);
const shotShot = async (name) => { await page.mouse.move(-10, -10); await page.waitForTimeout(300); await page.screenshot({ path: join(OUT, name + ".png") }); return name; };
const click = async (loc) => {
  if ((await loc.count()) === 0) return false;
  if (!(await loc.isVisible().catch(() => false))) return false;
  await loc.click({ timeout: 5000 }).catch(() => {});
  return true;
};
for (let i = 0; i < 3; i += 1) {
  const bs = page.locator(".s-bucket");
  for (let k = 0; k < (await bs.count()); k += 1) {
    const b = bs.nth(k);
    if ((await b.getAttribute("aria-expanded")) === "false") { await click(b); await page.waitForTimeout(150); }
  }
  await click(page.locator('.session[data-session-id="fixture-perm-auto"]').first());
  await page.waitForTimeout(1200);
  if ((await page.locator('.session[data-session-id="fixture-perm-auto"][data-active="true"]').count()) > 0) break;
}
await click(page.locator('.app-rail-item[data-row="new"]').first());
await page.waitForTimeout(900);
await click(page.locator('[data-composer-control="environment"] button').first());
await page.waitForTimeout(500);
const _projShot = await shotShot("diag-project-chin");
const _projRows = await page.evaluate(() => {
  const cs = (el, props) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return { cls: el.className.slice(0, 60), w: Math.round(r.width), border: s.borderTopWidth + " " + s.borderTopStyle, radius: s.borderRadius, bg: s.backgroundColor }; };
  return [...document.querySelectorAll(".slash-menu .menu-item")].map((el) => cs(el, []));
});
console.log("PROJROWS=" + JSON.stringify(_projRows));
await click(page.locator(".mp-trigger").first());
await page.waitForTimeout(600);
// 回任务态再量 flag（首页没有偏离徽标：effectiveMode 只在会话里有偏离时出现）
await click(page.locator('.session[data-session-id="fixture-perm-auto"]').first());
await page.waitForTimeout(1200);
const _flag = await page.evaluate(() => {
  const el = document.querySelector('[data-perm-flag="true"] .mode-dot');
  const flag = document.querySelector('[data-perm-flag="true"]');
  if (el === null) return { present: false };
  const s = getComputedStyle(el); const r = el.getBoundingClientRect();
  const chip = document.querySelector('[data-perm-chip="true"] .mode-dot');
  const cs = chip === null ? null : getComputedStyle(chip).backgroundColor;
  return { present: true, w: Math.round(r.width), h: Math.round(r.height), bg: s.backgroundColor, chipBg: cs, same: cs === s.backgroundColor };
});
console.log("FLAGDOT=" + JSON.stringify(_flag));
const out = await page.evaluate(() => {
  const cs = (el, props) => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), ...Object.fromEntries(props.map((p) => [p, s.getPropertyValue(p)])) }; };
  const which = (el) => {
    const hits = [];
    for (const sh of document.styleSheets) {
      let rules; try { rules = sh.cssRules; } catch { continue; }
      if (!rules) continue;
      for (const r of rules) {
        if (r.selectorText && el.matches(r.selectorText) && /border|radius/.test(r.style.cssText)) {
          hits.push(r.selectorText + " => " + r.style.cssText.slice(0, 120));
        }
      }
    }
    return hits;
  };
  const _allRows = [...document.querySelectorAll('.slash-menu .menu-item')].map((el) => cs(el, ["border-top-width","border-radius","background-color","width"]));
  const _pp = document.querySelector('.slash-menu .menu-item.pp-row');
  const projHits = _pp ? which(_pp) : [];
  const items = [...document.querySelectorAll(".mp-models .menu-item")].map((el) => cs(el, ["border-top-width", "border-top-style", "border-radius", "background-color"]));
  const segs = [...document.querySelectorAll(".mp-seg-btn")].map((el) => cs(el, ["border-top-width", "border-radius", "overflow"]));
  const manage = document.querySelector(".mp-manage-foot .menu-item");
  const check = document.querySelector(".mp-models .check");
  return {
    hrefs: [...document.querySelectorAll('link[rel="stylesheet"]')].map((l) => l.getAttribute("href")).filter(Boolean),
    styleSheets: [...document.styleSheets].map((s) => s.href),
    allRows: _allRows,
    projHits,
    projItem: _pp ? cs(_pp, ["border-top-width", "border-radius", "background-color"]) : null,
    items: items.slice(0, 3),
    segs: segs.slice(0, 3),
    manage: manage ? cs(manage, ["border-top-width", "border-radius", "background-color"]) : null,
    checkParent: check ? { parentW: Math.round(check.parentElement.getBoundingClientRect().width), checkX: Math.round(check.getBoundingClientRect().x), parentX: Math.round(check.parentElement.getBoundingClientRect().x) } : null,
    // 命中规则来源：遍历 stylesheets 找 .mp-models .menu-item 的 border-radius 声明
    rules: (() => {
      const hits = [];
      for (const sh of document.styleSheets) {
        let rules; try { rules = sh.cssRules; } catch { continue; }
        if (!rules) continue;
        for (const r of rules) {
          if (r.selectorText && /mp-models|mp-seg-btn|menu-item/.test(r.selectorText) && /border|radius/.test(r.style.cssText)) {
            hits.push({ href: sh.href, sel: r.selectorText.slice(0, 80), css: r.style.cssText.slice(0, 160) });
          }
        }
      }
      return hits.slice(0, 12);
    })(),
  };
});
console.log(JSON.stringify(out, null, 1));
await page.screenshot({ path: join(OUT, "diag-model-popover.png") });
await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);
