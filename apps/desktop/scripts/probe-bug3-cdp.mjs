#!/usr/bin/env node
// 阶段 2 · bug 3 探针（CDP）：用 CSS.getMatchedStylesForNode 读真正生效的规则链，
// 找出 `.sw.on` 的橙色被谁压掉。CSSOM 遍历会漏掉 @import / 跨源规则，CDP 不会。
// 用法：node scripts/probe-bug3-cdp.mjs [--dist]
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const USE_DIST = process.argv.includes("--dist");
const TARGET = process.argv.find((a) => a.startsWith("--label="))?.slice(8) ?? "任务结束自动沉淀记忆";

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug3cdp-"));
const env = { ...process.env, CAIRN_DESKTOP_WORKSPACE: resolve(DESKTOP, "../..") };
if (!USE_DIST) env.VITE_DEV_SERVER_URL = "http://localhost:5173";

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env,
  headless: true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => {
  const root = document.getElementById("root");
  return root !== null && root.children.length > 0;
}, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(900);
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
await page.locator(".sp-nav-item", { hasText: "高级" }).first().click();
await page.waitForTimeout(900);

const cdp = await page.context().newCDPSession(page);
await cdp.send("DOM.enable");
await cdp.send("CSS.enable");
const { root } = await cdp.send("DOM.getDocument", { depth: 0 });

// 找到目标开关的 nodeId
const { nodeIds } = await cdp.send("DOM.querySelectorAll", {
  nodeId: root.nodeId,
  selector: '.sw[role="switch"]',
});
let targetNodeId = null;
let targetLabel = null;
for (const nodeId of nodeIds) {
  const { attributes } = await cdp.send("DOM.getAttributes", { nodeId });
  const aria = attributes[attributes.indexOf("aria-label") + 1];
  if (aria === TARGET) { targetNodeId = nodeId; targetLabel = aria; break; }
}
if (targetNodeId === null) {
  console.error(`找不到开关「${TARGET}」，共 ${nodeIds.length} 个 .sw`);
  await app.close();
  process.exit(1);
}

const matched = await cdp.send("CSS.getMatchedStylesForNode", { nodeId: targetNodeId });
const out = {
  source: USE_DIST ? "dist" : "dev",
  label: targetLabel,
  inlineStyle: matched.inlineStyle?.cssText ?? null,
  // 规则链：从低优先级到高优先级，只留设置 background 的
  backgroundRules: [],
};

for (const entry of matched.matchedCSSRules ?? []) {
  const rule = entry.rule;
  const text = rule.selectorList?.text ?? "";
  const bg = (rule.style?.cssProperties ?? []).filter((p) => p.name === "background" || p.name === "background-color");
  if (bg.length === 0) continue;
  out.backgroundRules.push({
    selector: text,
    origin: rule.origin,
    media: (rule.media ?? []).map((m) => m.text).join(" && "),
    properties: bg.map((p) => `${p.name}: ${p.value}${p.important ? " !important" : ""}`),
    sourceURL: rule.styleSheetId !== undefined ? rule.sourceURL ?? null : null,
    line: rule.style?.range?.startLine ?? null,
  });
}
out.backgroundRules.reverse(); // 高优先级在上

// 计算值
const { computedStyle } = await cdp.send("CSS.getComputedStyleForNode", { nodeId: targetNodeId });
out.computedBackground = computedStyle.find((p) => p.name === "background-color")?.value ?? null;

console.log(JSON.stringify(out, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
