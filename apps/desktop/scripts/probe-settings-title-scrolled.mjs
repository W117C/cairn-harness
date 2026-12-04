#!/usr/bin/env node
// 阶段 2 · bug 1 探针（滚动后）：读设置页标题吸顶后的实际位置，以及它上方露出来的是什么。
// 用法：node scripts/probe-settings-title-scrolled.mjs [about|permissions|advanced]
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const SECTION = process.argv[2] ?? "about";
const LABEL = { about: "关于与更新", permissions: "权限与安全", advanced: "高级" }[SECTION] ?? SECTION;

const profile = mkdtempSync(join(tmpdir(), "cairn-probe2-"));
const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  headless: true,
  timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => {
  const root = document.getElementById("root");
  return root !== null && root.children.length > 0;
}, null, { timeout: 60_000 });
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(800);
await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
await page.locator(".sp-nav-item", { hasText: LABEL }).first().click();
await page.waitForTimeout(700);

const report = await page.evaluate(() => {
  const body = document.querySelector(".sp-body");
  const head = document.querySelector(".ui-page-head");
  const uiPage = document.querySelector(".sp-body > .ui-page");
  if (body === null || head === null || uiPage === null) return { error: "缺少节点" };
  const r = (el) => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), height: Math.round(b.height) }; };
  const before = { scrollTop: body.scrollTop, head: r(head), uiPage: r(uiPage), body: r(body) };

  body.scrollTop = Math.max(0, body.scrollHeight - body.clientHeight);
  // 等一帧让 sticky 结算。
  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const headRect = head.getBoundingClientRect();
    const bodyRect = body.getBoundingClientRect();
    // 标题顶边之上的采样点（在滚动容器内、标题之上）：那里如果能点到正文元素，就是「上方露出内容」。
    const probeY = Math.round((bodyRect.top + headRect.top) / 2);
    const above = headRect.top - bodyRect.top > 4
      ? document.elementFromPoint(headRect.left + 60, probeY)
      : null;
    // 标题底边之下、但紧贴标题的那一条：被标题盖住的正文是否在标题下方露出半行。
    const justBelow = document.elementFromPoint(headRect.left + 60, Math.round(headRect.bottom + 6));
    const cs = getComputedStyle(head);
    const bodyCs = getComputedStyle(body);
    done({
      before,
      after: {
        scrollTop: body.scrollTop,
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        head: r(head),
        uiPage: r(uiPage),
        body: r(body),
        gapAboveHeadPx: Math.round(headRect.top - bodyRect.top),
        elementAboveHead: above === null ? null : { tag: above.tagName, className: String(above.className), text: (above.textContent ?? "").trim().slice(0, 50) },
        elementJustBelowHead: justBelow === null ? null : { tag: justBelow.tagName, className: String(justBelow.className), text: (justBelow.textContent ?? "").trim().slice(0, 50) },
      },
      headStyle: { position: cs.position, top: cs.top, zIndex: cs.zIndex, backgroundColor: cs.backgroundColor, opacity: cs.opacity },
      bodyStyle: { paddingTop: bodyCs.paddingTop, containerType: bodyCs.containerType, overflowY: bodyCs.overflowY },
      uiPageStyle: (() => { const s = getComputedStyle(uiPage); return { paddingTop: s.paddingTop, marginTop: s.marginTop, animation: s.animationName, transform: s.transform, contain: s.contain }; })(),
    });
  })));
});

console.log(JSON.stringify(report, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
