#!/usr/bin/env node
// 阶段 2 · bug 1 验收探针：设置页标题吸顶位置 + 上方是否露出内容。
// 检查全部 14 个设置分区，每个分区滚到中间位置。
// 用法：node scripts/probe-bug1-verify.mjs [--shots]
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const OUT = join(DESKTOP, "screenshots");
const SHOTS = process.argv.includes("--shots");
mkdirSync(OUT, { recursive: true });

const SECTIONS = ["通用", "个性化", "快捷键", "模型与 Provider", "联网搜索", "MCP 服务器", "子 Agent", "团队", "渠道", "权限与安全", "Hooks", "高级", "迁移导入", "关于与更新"];

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-bug1-"));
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

// 找滚动容器与标题
const structure = await page.evaluate(() => {
  const body = document.querySelector(".sp-body");
  const head = document.querySelector(".ui-page-head") ?? document.querySelector(".ss-head");
  return {
    bodyClass: body?.className ?? null,
    headClass: head?.className ?? null,
    bodyPaddingTop: body ? getComputedStyle(body).paddingTop : null,
  };
});
console.log("结构:", JSON.stringify(structure));

const results = [];
for (const section of SECTIONS) {
  const nav = page.locator(".sp-nav-item", { hasText: section }).first();
  if ((await nav.count()) === 0) { results.push({ section, skipped: "导航项不存在" }); continue; }
  await nav.click().catch(() => {});
  await page.waitForTimeout(700);

  const r = await page.evaluate(async () => {
    const body = document.querySelector(".sp-body");
    const head = document.querySelector(".ui-page-head") ?? document.querySelector(".ss-head");
    if (!body || !head) return { error: "找不到 .sp-body 或标题" };
    const maxScroll = body.scrollHeight - body.clientHeight;
    if (maxScroll <= 0) return { scrollable: false, bodyTop: Math.round(body.getBoundingClientRect().top) };
    // 滚到中间，然后等两帧让 sticky 位置落定
    body.scrollTop = Math.round(maxScroll / 2);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const bRect = body.getBoundingClientRect();
    const hRect = head.getBoundingClientRect();
    const cs = getComputedStyle(head);
    // 标题上方是否露出内容：在标题顶边与容器顶边之间取一条像素带，
    // 看那里有没有非背景色（文字/卡片）的元素
    const gapPx = Math.round(hRect.top - bRect.top);
    let leaked = null;
    if (gapPx > 0) {
      const midY = Math.round(bRect.top + gapPx / 2);
      const els = document.elementsFromPoint(Math.round(bRect.left + bRect.width / 2), midY);
      leaked = els.slice(0, 3).map((e) => `${e.tagName.toLowerCase()}.${e.className}`.slice(0, 60));
    }
    return {
      scrollable: true,
      scrollTop: body.scrollTop,
      maxScroll,
      bodyTop: Math.round(bRect.top),
      headTop: Math.round(hRect.top),
      gapAboveHeadPx: gapPx,
      position: cs.position,
      top: cs.top,
      zIndex: cs.zIndex,
      background: cs.backgroundColor,
      backgroundOpaque: cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent",
      leakedElements: leaked,
    };
  });
  results.push({ section, ...r });

  if (SHOTS && r.scrollable) {
    await page.screenshot({ path: join(OUT, `bug1-${section.replace(/\s+/g, "-")}.png`) });
  }
}

console.log(JSON.stringify({ structure, results }, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
