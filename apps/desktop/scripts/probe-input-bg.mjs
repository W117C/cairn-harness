import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
const DESKTOP = "/Users/ze/Downloads/Cairn/cairn/apps/desktop";
const profile = mkdtempSync(join(tmpdir(), "cairn-inp-"));
const app = await electron.launch({ args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`], cwd: DESKTOP,
  env: { ...process.env, CAIRN_DESKTOP_WORKSPACE: DESKTOP + "/../..", VITE_DEV_SERVER_URL: "http://localhost:5173" }, headless: true, timeout: 120000 });
const page = await app.firstWindow({ timeout: 120000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(900);

const cdp = await page.context().newCDPSession(page);
await cdp.send("DOM.enable"); await cdp.send("CSS.enable");

const probe = async (label, selector) => {
  const info = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const chain = [];
    let p = el;
    for (let i = 0; i < 5 && p; i++) {
      const pc = getComputedStyle(p);
      chain.push({ tag: p.tagName.toLowerCase(), cls: typeof p.className === "string" ? p.className : "", bg: pc.backgroundColor, border: pc.borderTopColor + " " + pc.borderTopWidth, radius: pc.borderTopLeftRadius, padding: pc.padding });
      p = p.parentElement;
    }
    return { tag: el.tagName.toLowerCase(), cls: typeof el.className === "string" ? el.className : "", bg: cs.backgroundColor, border: cs.borderTopColor, borderW: cs.borderTopWidth, radius: cs.borderTopLeftRadius, chain };
  }, selector);
  if (!info) { console.log(`\n### ${label}：找不到 ${selector}`); return; }
  console.log(`\n### ${label}  (${selector})`);
  console.log(`  input 自身: bg=${info.bg} border=${info.border} ${info.borderW} radius=${info.radius}`);
  console.log(`  祖先链:`);
  for (const c of info.chain) console.log(`    ${c.tag}.${c.cls}  bg=${c.bg}  border=${c.border}  radius=${c.radius}`);
  // CDP 拿生效规则
  const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector });
  if (nodeIds.length > 0) {
    const m = await cdp.send("CSS.getMatchedStylesForNode", { nodeId: nodeIds[0] });
    const rules = [];
    for (const e of m.matchedCSSRules ?? []) {
      const props = (e.rule.style?.cssProperties ?? []).filter((p) => /^(background|background-color|border|border-color|border-width|border-radius)$/.test(p.name) && p.value !== "");
      if (props.length) rules.push({ sel: e.rule.selectorList?.text ?? "", origin: e.rule.origin, props: props.map((p) => `${p.name}:${p.value}${p.important ? "!" : ""}`) });
    }
    rules.reverse();
    console.log(`  生效规则（高优先级在上）:`);
    for (const r of rules.slice(0, 8)) console.log(`    ${r.origin}  ${r.sel}  →  ${r.props.join("; ")}`);
  }
};

await probe("首页任务输入框", "textarea");
await probe("首页输入框（data-composer-input）", "[data-composer-input]");

// 设置搜索
await page.locator(".account-settings").first().click(); await page.waitForTimeout(900);
await probe("设置搜索", ".sp-nav-search-input");
await probe("设置搜索外层", ".sp-nav-search");

// 插件搜索
// 退出设置页（点「返回」），再开插件侧栏
await page.locator(".sp-nav .sp-back, button[aria-label*='返回']").first().click().catch(() => {});
await page.waitForTimeout(700);
await page.locator('[data-workbench-tools-trigger="true"]').click(); await page.waitForTimeout(600);
await page.locator('[data-workbench-menu="true"] [role="menuitemcheckbox"]', { hasText: "已加载插件" }).first().click();
await page.waitForTimeout(1500);
await probe("插件搜索", '.mod-plugin-surface input');
await probe("插件搜索外层", ".mod-plugin-surface .ui-search");

await app.close(); try { rmSync(profile, { recursive: true, force: true }); } catch {}
process.exit(0);
