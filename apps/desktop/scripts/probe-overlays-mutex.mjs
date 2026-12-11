import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(DESKTOP, "screenshots/batch2-popovers");
mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "cairn-mutex-"));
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
await page.waitForTimeout(700);

const click = async (loc) => {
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
      if ((await b.getAttribute("aria-expanded")) === "false") { await click(b); await page.waitForTimeout(180); }
    }
    if (await click(page.locator(`.session[data-session-id="${id}"]`).first())) {
      await page.waitForTimeout(1300);
      if ((await page.locator(`.session[data-session-id="${id}"][data-active="true"]`).count()) > 0) return true;
    }
  }
  return false;
};
await openSession("fixture-perm-auto");
await page.evaluate(() => {
  const el = document.querySelector(".inspector-col");
  if (el !== null && el.hasAttribute("inert")) document.querySelector('[data-workbench-tools-trigger="true"]')?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}).catch(() => {});
await page.waitForTimeout(600);

const state = () => page.evaluate(() => {
  const vis = (el) => {
    if (el === null) return false;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && cs.display !== "none" && cs.visibility !== "hidden";
  };
  const pops = [...document.querySelectorAll(".pop.show")].map((el) => ({
    cls: el.className,
    role: el.getAttribute("role"),
    label: (el.getAttribute("aria-label") ?? "").slice(0, 40),
    text: (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 90),
  }));
  const radix = document.querySelector("[data-radix-popper-content-wrapper] [data-workbench-menu='true']");
  return {
    pops,
    toolsMenu: radix !== null && vis(radix) ? (radix.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 120) : null,
    permChipExpanded: document.querySelector('[data-perm-chip="true"]')?.getAttribute("aria-expanded") ?? "?",
    modelTriggerExpanded: document.querySelector(".mp-trigger")?.getAttribute("aria-expanded") ?? "?",
    projectExpanded: document.querySelector('[data-project-picker="header"] button')?.getAttribute("aria-expanded") ?? "?",
    attachExpanded: document.querySelector('[data-composer-control="add"] button, .attach-btn')?.getAttribute("aria-expanded") ?? "?",
  };
});
const out = [];
const step = async (name) => { await page.waitForTimeout(450); const s = await state(); out.push({ name, ...s }); console.log(name, JSON.stringify(s)); };

await step("基线");
await click(page.locator('[data-project-picker="header"] button').first());
await step("点项目下拉");
await screenshotSafe("mutex-1-project-open");
await click(page.locator(".mp-trigger").first());
await step("再点模型");
await screenshotSafe("mutex-2-model-after-project");
await click(page.locator("[data-workbench-tools-trigger='true']").first());
await step("再点工具");
await screenshotSafe("mutex-3-tools-after-model");
await page.keyboard.press("Escape"); await page.waitForTimeout(300);
await click(page.locator('[data-perm-chip="true"]').first());
await step("再点权限");
await screenshotSafe("mutex-4-perm-after-tools");
await page.keyboard.press("Escape"); await page.waitForTimeout(300);
await click(page.locator('[data-composer-control="add"] button, .attach-btn').first());
await step("再点+");
await screenshotSafe("mutex-5-attach-after-perm");
await page.keyboard.press("Escape"); await page.waitForTimeout(300);
await click(page.locator('[data-project-picker="header"] button').first());
await step("再点项目");
await screenshotSafe("mutex-6-project-after-attach");
async function screenshotSafe(name) {
  try { await page.mouse.move(-10, -10); await page.waitForTimeout(200); await page.screenshot({ path: join(OUT, `${name}.png`) }); } catch {}
}
console.log("RESULTS=" + JSON.stringify(out));
await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);
