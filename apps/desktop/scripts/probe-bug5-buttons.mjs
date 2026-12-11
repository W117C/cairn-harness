#!/usr/bin/env node
// 阶段 2 · bug 5 探针：审计设置页 14 个分区里所有按钮的 tone 档与禁用态。
// 目标：主要操作 = 实心（primary），次要操作 = 描边（default），弱操作 = 纯文字（ghost）。
// 输出每个分区里每个按钮的：类名、tone、disabled、尺寸、所在区块的语义线索。
// 用法：node scripts/probe-bug5-buttons.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug5-"));

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_DESKTOP_WORKSPACE: resolve(DESKTOP, "../.."), VITE_DEV_SERVER_URL: "http://localhost:5173" },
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

const SECTIONS = ["通用", "模型与 Provider", "个性化", "快捷键", "联网搜索", "MCP 服务器", "子 Agent",
  "团队", "渠道", "权限与安全", "Hooks", "高级", "迁移导入", "关于与更新"];

const all = [];
for (const name of SECTIONS) {
  const item = page.locator(".sp-nav-item", { hasText: name }).first();
  if ((await item.count()) === 0) { all.push({ section: name, error: "导航项不存在" }); continue; }
  await item.click();
  await page.waitForTimeout(700);

  const rows = await page.evaluate(() => {
    const scope = document.querySelector(".sp-body") ?? document.body;
    const out = [];
    for (const b of scope.querySelectorAll("button, [role=button], input[type=submit], input[type=button]")) {
      const cs = getComputedStyle(b);
      if (cs.display === "none" || cs.visibility === "hidden") continue;
      const r = b.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const cls = typeof b.className === "string" ? b.className : "";
      // 排除导航/关闭/图标类非「操作」按钮，只看有文字或明确 tone 的
      const text = (b.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 24);
      const aria = b.getAttribute("aria-label");
      out.push({
        cls,
        tone: b.getAttribute("data-tone"),
        size: b.getAttribute("data-size"),
        disabled: b.disabled === true || b.getAttribute("aria-disabled") === "true",
        text,
        aria,
        w: Math.round(r.width),
        h: Math.round(r.height),
        // 实测视觉：背景是否实心 / 是否有描边
        bg: cs.backgroundColor,
        borderW: cs.borderTopWidth,
        borderColor: cs.borderTopColor,
        color: cs.color,
        opacity: cs.opacity,
      });
    }
    return out;
  });
  all.push({ section: name, buttons: rows });
}

for (const s of all) {
  if (s.error) { console.log(`\n### ${s.section}：${s.error}`); continue; }
  console.log(`\n### ${s.section}（${s.buttons.length} 个按钮）`);
  for (const b of s.buttons) {
    // 判据按实测视觉，不看 data-tone 也不看 class 里有没有 primary ——
    // .mini-btn.primary 没有 data-tone 属性，按属性判会把实心主按钮误判成描边。
    const solid = b.bg !== "rgba(0, 0, 0, 0)" && b.bg !== "transparent";
    const bordered = b.borderW !== "0px" && b.borderColor !== "rgba(0, 0, 0, 0)";
    const kind = solid ? "实心" : bordered ? "描边" : "纯文字";
    console.log(`  ${kind.padEnd(4)} tone=${String(b.tone ?? "-").padEnd(8)} dis=${b.disabled ? "Y" : "n"} ${String(b.w).padStart(3)}×${String(b.h).padEnd(3)} "${b.text || b.aria || ""}"  .${b.cls.slice(0, 44)}`);
  }
}

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
