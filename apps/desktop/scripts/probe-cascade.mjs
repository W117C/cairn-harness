// 阶段 3.5-6：排查 composer 边框「改不动」与 .ui-search 的 !important。
// 结论（2026-12-05 订正）：**两处都不是层叠异常**。
//   composer：transition: border-color .12s，focus() 后立刻读 computed 拿到的是过渡起始值。
//   .ui-search：:not() 的参数计入特异性，全局 (0,4,2) > 本条 (0,2,2)，正常层叠。
// 两个猜测：(a) vendor @layer + !important 导致优先级反转；(b) transition 停在起始值。
// 只读，不改任何产品代码。
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";
const D = "/Users/ze/Downloads/Cairn/cairn/apps/desktop";
const p = mkdtempSync(join(tmpdir(), "cas-p-")), w = mkdtempSync(join(tmpdir(), "cas-w-"));
const b = buildSeedFixture({ profileDir: p, workspaceDir: w, clean: true });
const app = await electron.launch({ args: [D, "--no-sandbox", `--user-data-dir=${p}`], cwd: D,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: "http://localhost:5173", ...b.env }, headless: true, timeout: 120000 });
const page = await app.firstWindow({ timeout: 120000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(1500);

const read = () => page.evaluate(() => {
  const el = document.querySelector(".composer-card");
  const cs = getComputedStyle(el);
  return { border: cs.borderTopColor, transition: cs.transitionProperty + " " + cs.transitionDuration, focused: el.matches(":focus-within") };
});

console.log("=== 猜测 b：transition 是否停在起始值 ===");
console.log("聚焦前:", JSON.stringify(await read()));
await page.evaluate(() => document.querySelector("[data-composer-input]")?.focus());
console.log("focus 后立刻:", JSON.stringify(await read()));
await page.waitForTimeout(60);
console.log("+60ms:", JSON.stringify(await read()));
await page.waitForTimeout(300);
console.log("+360ms:", JSON.stringify(await read()));
await page.waitForTimeout(1000);
console.log("+1360ms:", JSON.stringify(await read()));
console.log("期望 55% = rgba(20,20,19,0.55)");

// .ui-search 在插件页，先导航过去
await page.locator('[data-rail-group="capabilities"] button').first().click().catch(()=>{});
await page.waitForTimeout(400);
await page.locator('.app-rail-item[data-row="plugins"]').first().click();
await page.waitForTimeout(1500);
console.log("\n=== .ui-search > input（阶段 2 的 !important）===");
const rd2 = () => page.evaluate(() => {
  const i = document.querySelector(".ui-search > input");
  if (!i) return null;
  const cs = getComputedStyle(i);
  return { bg: cs.backgroundColor, transition: cs.transitionProperty + " " + cs.transitionDuration };
});
console.log("聚焦前:", JSON.stringify(await rd2()));
await page.evaluate(() => document.querySelector(".ui-search > input")?.focus());
console.log("立刻:", JSON.stringify(await rd2()));
await page.waitForTimeout(400);
console.log("+400ms:", JSON.stringify(await rd2()));

console.log("\n=== 猜测 a：cascade 来源（layer / !important）===");
const cdp = await page.context().newCDPSession(page);
await cdp.send("DOM.enable"); await cdp.send("CSS.enable");
const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
for (const sel of [".ui-search > input", ".ui-search"]) {
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: sel });
  if (!nodeIds.length) { console.log(`${sel}: 未找到`); continue; }
  const m = await cdp.send("CSS.getMatchedStylesForNode", { nodeId: nodeIds[0] });
  console.log(`\n--- ${sel} ---`);
  // CDP 的 rule 里有 layer 信息吗
  const layers = [];
  for (const e of m.matchedCSSRules ?? []) {
    const props = (e.rule.style?.cssProperties ?? []).filter(x => /^(border(-top)?-color|background(-color)?)$/.test(x.name) && x.value !== "");
    if (!props.length) continue;
    const layerNames = (e.rule.layers ?? []).map(l => l.text).join(".");
    layers.push({
      sel: (e.rule.selectorList?.text ?? "").slice(0, 60),
      origin: e.rule.origin,
      layer: layerNames || "(unlayered)",
      props: props.map(x => `${x.name}:${x.value.slice(0,40)}${x.important ? " !important" : ""}`),
    });
  }
  for (const l of layers.reverse()) console.log(`  [${l.layer}] ${l.origin} ${l.sel}\n      ${l.props.join("; ")}`);
}
await app.close(); rmSync(p, { recursive: true, force: true }); rmSync(w, { recursive: true, force: true });
process.exit(0);
