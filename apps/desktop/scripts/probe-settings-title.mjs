#!/usr/bin/env node
// 阶段 2 · bug 1 探针：在**运行中的应用**里读设置页标题的 computed style 与父级滚动容器。
// 用法：node scripts/probe-settings-title.mjs [sectionId]
import { _electron as electron } from "playwright";
import { mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const SECTION = process.argv[2] ?? "about";

const profile = mkdtempSync(join(tmpdir(), "cairn-probe-"));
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
await page.locator(".sp-nav-item", { hasText: SECTION === "about" ? "关于与更新" : SECTION }).first().click();
await page.waitForTimeout(700);

const report = await page.evaluate(() => {
  const head = document.querySelector(".ui-page-head");
  const body = document.querySelector(".sp-body");
  const page_ = document.querySelector(".sp-body > .ui-page");
  if (head === null || body === null) return { error: "找不到 .ui-page-head 或 .sp-body" };
  const cs = (el) => {
    const s = getComputedStyle(el);
    return {
      position: s.position,
      top: s.top,
      bottom: s.bottom,
      zIndex: s.zIndex,
      backgroundColor: s.backgroundColor,
      backgroundImage: s.backgroundImage,
      backdropFilter: s.backdropFilter,
      paddingTop: s.paddingTop,
      marginTop: s.marginTop,
      borderBottom: s.borderBottomWidth + " " + s.borderBottomColor,
      overflow: s.overflow,
      transform: s.transform,
      contain: s.contain,
    };
  };
  const rect = (el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), height: Math.round(r.height) };
  };
  // 标题上方是否真的露出内容：取 head 顶边之上的一个采样点，看那里的元素是谁。
  const headRect = head.getBoundingClientRect();
  const above = document.elementFromPoint(headRect.left + 40, Math.max(1, headRect.top - 8));
  return {
    head: { ...cs(head), rect: rect(head), className: head.className },
    scrollContainer: { ...cs(body), rect: rect(body), scrollTop: body.scrollTop, scrollHeight: body.scrollHeight, clientHeight: body.clientHeight },
    page: page_ === null ? null : { ...cs(page_), rect: rect(page_) },
    elementAboveHead: above === null ? null : {
      tag: above.tagName,
      className: typeof above.className === "string" ? above.className : "",
      text: (above.textContent ?? "").slice(0, 40),
    },
    ancestors: (() => {
      const out = [];
      let el = head.parentElement;
      while (el !== null && out.length < 8) {
        const s = getComputedStyle(el);
        out.push({
          tag: el.tagName,
          className: typeof el.className === "string" ? el.className : "",
          position: s.position,
          overflow: s.overflow,
          overflowY: s.overflowY,
          transform: s.transform,
          contain: s.contain,
          filter: s.filter,
          backdropFilter: s.backdropFilter,
          willChange: s.willChange,
        });
        el = el.parentElement;
      }
      return out;
    })(),
  };
});

console.log(JSON.stringify(report, null, 2));
await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ }
process.exit(0);
