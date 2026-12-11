// 阶段 4 第 2 项取证：设置 › 模型与 Provider 的自定义供应商表单。
//
// 用法：node apps/desktop/scripts/probe-provider-form.mjs [--dev] [--shots <目录>]
//
// 量四件事（业主 2026-12-05 第 2 条）：
//   ① 标签是否被控件盖住（标签右缘 > 控件左缘 = 重叠）
//   ② 「获取模型」按钮是否折行（scrollHeight / 单行高 > 1.5）
//   ③ 三个控件宽度是否一致
//   ④ 接口地址输入框是否被截断（scrollWidth > clientWidth）
// 另量左侧列表竖分割线是否到卡片底。
// 参照面：MCP 添加页的纵向表单（标签在上、控件占满宽度）。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const argv = process.argv.slice(2);
const argOf = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const DEV = argv.includes("--dev") ? "http://localhost:5173" : null;
const SHOTS = argOf("--shots", null);
const WIDTH = Number(argOf("--width", "1280"));

const profile = mkdtempSync(join(tmpdir(), "cairn-prov-profile-"));
const workspace = join(tmpdir(), "cairn-prov-workspace");
rmSync(workspace, { recursive: true, force: true });
mkdirSync(workspace, { recursive: true });
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true });

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", CAIRN_DESKTOP_WORKSPACE: workspace, ...(DEV ? { VITE_DEV_SERVER_URL: DEV } : {}), ...built.env },
  headless: true, timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.setViewportSize({ width: WIDTH, height: 900 });
await page.waitForTimeout(1200);

const settle = async () => {
  await page.mouse.move(-10, -10);
  await page.evaluate(() => new Promise((d) => requestAnimationFrame(() => requestAnimationFrame(() => d(undefined)))));
  await page.waitForTimeout(400);
};
const shot = async (name) => {
  if (SHOTS === null) return;
  const dir = resolve(DESKTOP, SHOTS);
  mkdirSync(dir, { recursive: true });
  await settle();
  await page.screenshot({ path: join(dir, `${name}.png`) });
  console.log(`  ✓ ${name}.png`);
};

await page.locator(".account-settings").first().click();
await page.waitForTimeout(900);
const navTo = async (id, label) => {
  const byId = page.locator(`[data-settings-section="${id}"]`).first();
  const item = (await byId.count()) > 0 ? byId : page.locator(".sp-nav-item", { hasText: label }).first();
  await item.click();
};
await navTo("provider", "模型与 Provider");
await page.waitForTimeout(800);
await shot("05-settings-provider-top");

/* ── 左侧列表竖分割线 ─────────────────────────────────────────────── */
const divider = await page.evaluate(() => {
  const list = document.querySelector(".pv-list");
  const split = document.querySelector(".pv-split");
  const detail = document.querySelector(".pv-detail");
  const card = list?.closest(".ui-card") ?? list?.parentElement;
  if (!list || !split) return null;
  const l = list.getBoundingClientRect();
  const s = split.getBoundingClientRect();
  const c = card?.getBoundingClientRect();
  const cs = detail ? getComputedStyle(detail) : getComputedStyle(list);
  const d = detail?.getBoundingClientRect();
  return {
    detailHeight: d ? +d.height.toFixed(1) : null,
    detailBottom: d ? +d.bottom.toFixed(1) : null,
    alignItems: getComputedStyle(split).alignItems,
    listBottom: +l.bottom.toFixed(1), splitBottom: +s.bottom.toFixed(1),
    cardBottom: c ? +c.bottom.toFixed(1) : null,
    shortBy: +(s.bottom - l.bottom).toFixed(1),
    borderRight: cs.borderLeftWidth + " " + cs.borderLeftStyle,
    listHeight: +l.height.toFixed(1), splitHeight: +s.height.toFixed(1),
  };
});
console.log("\n### 左侧列表竖分割线");
console.log(`  .pv-list 高 ${divider?.listHeight} 底 ${divider?.listBottom}｜.pv-split 高 ${divider?.splitHeight} 底 ${divider?.splitBottom}`);
console.log(`  .pv-detail 高 ${divider?.detailHeight} 底 ${divider?.detailBottom}｜align-items=${divider?.alignItems}`);
console.log(`  分割线比列表底短 ${divider ? (divider.listBottom - divider.detailBottom).toFixed(1) : "?"}px｜border-left=${divider?.borderRight}`);

/* ── 打开自定义供应商表单 ─────────────────────────────────────────── */
await page.locator(".pv-add").first().click();
await page.waitForTimeout(900);
// 填一个长接口地址，验「被截断」
const urlInput = page.locator('input[aria-label="自定义接口地址"]').first();
if ((await urlInput.count()) === 0) { console.log("! 找不到接口地址输入框——表单没打开"); }
else { await urlInput.fill("https://api.example-long-hostname.com/v1/chat/completions"); }
await page.waitForTimeout(300);
await shot("05b-provider-custom-form");

const form = await page.evaluate(() => {
  const rows = [...document.querySelectorAll(".pv-detail .ui-row")];
  const out = rows.map((row) => {
    const label = row.querySelector(".ui-row-label");
    const ctl = row.querySelector(".ui-row-ctl");
    const field = row.querySelector(".ss-field");
    const input = row.querySelector("input, select");
    const btn = row.querySelector("button.mini-btn");
    const r = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: +b.left.toFixed(1), r: +b.right.toFixed(1), t: +b.top.toFixed(1), b: +b.bottom.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) }; };
    const lb = r(label), cb = r(ctl), fb = r(field), bb = r(btn);
    const btnCs = btn ? getComputedStyle(btn) : null;
    return {
      label: label?.textContent ?? "",
      stacked: row.getAttribute("data-stacked"),
      labelBox: lb, ctlBox: cb, fieldBox: fb, btnBox: bb,
      // 标签与控件在同一水平带上且标签右缘越过控件左缘 ⇒ 被盖住
      overlap: lb && cb && lb.b > cb.t && lb.t < cb.b ? +(lb.r - cb.l).toFixed(1) : 0,
      inputW: input ? +input.getBoundingClientRect().width.toFixed(1) : null,
      inputScrollW: input ? input.scrollWidth : null,
      inputClientW: input ? input.clientWidth : null,
      btnLines: btn && btnCs ? +(btn.getBoundingClientRect().height / parseFloat(btnCs.lineHeight || "16")).toFixed(2) : null,
      btnScrollH: btn ? btn.scrollHeight : null,
      btnClientH: btn ? btn.clientHeight : null,
      btnWhiteSpace: btnCs ? btnCs.whiteSpace : null,
    };
  });
  return out;
});
console.log("\n### 自定义供应商表单逐行");
for (const r of form) {
  console.log(`  「${r.label}」 stacked=${r.stacked}`);
  console.log(`     标签 x=${r.labelBox?.l}..${r.labelBox?.r} y=${r.labelBox?.t}..${r.labelBox?.b}｜控件 x=${r.ctlBox?.l}..${r.ctlBox?.r} y=${r.ctlBox?.t}..${r.ctlBox?.b}`);
  console.log(`     水平重叠 ${r.overlap}px（>0 = 标签被控件盖住）｜field 宽 ${r.fieldBox?.w}｜input 宽 ${r.inputW} scrollW=${r.inputScrollW} clientW=${r.inputClientW}`);
  if (r.btnBox) console.log(`     按钮 ${r.btnBox.w}×${r.btnBox.h} 行数≈${r.btnLines} scrollH=${r.btnScrollH} clientH=${r.btnClientH} white-space=${r.btnWhiteSpace}`);
}

/* ── 参照面：MCP 添加页 ───────────────────────────────────────────── */
await navTo("mcp", "MCP 服务器");
await page.waitForTimeout(800);
const addBtn = page.locator("button", { hasText: "添加服务器" }).first();
if ((await addBtn.count()) === 0) console.log("\n! 找不到 MCP 添加按钮");
else {
  await addBtn.click();
  await page.waitForTimeout(800);
  await shot("05c-mcp-add-reference");
  const ref = await page.evaluate(() => {
    const fields = [...document.querySelectorAll(".integrations-field")].slice(0, 4);
    return fields.map((f) => {
      const label = f.querySelector("label");
      const input = f.querySelector("input, select, textarea");
      const lb = label?.getBoundingClientRect();
      const ib = input?.getBoundingClientRect();
      return { label: label?.textContent ?? "", labelBottom: lb ? +lb.bottom.toFixed(1) : null, inputTop: ib ? +ib.top.toFixed(1) : null, inputW: ib ? +ib.width.toFixed(1) : null, fieldW: +f.getBoundingClientRect().width.toFixed(1) };
    });
  });
  console.log("\n### 参照：MCP 添加页纵向表单");
  for (const f of ref) console.log(`  「${f.label}」 标签底 ${f.labelBottom} < 控件顶 ${f.inputTop}｜控件宽 ${f.inputW} / 字段宽 ${f.fieldW}`);
  const back = await page.evaluate(() => {
    const b = document.querySelector(".integrations-back");
    if (!b) return null;
    const r = b.getBoundingClientRect();
    const p = b.parentElement.getBoundingClientRect();
    const cs = getComputedStyle(b);
    return { text: b.textContent, left: +r.left.toFixed(1), parentLeft: +p.left.toFixed(1), width: +r.width.toFixed(1), parentWidth: +p.width.toFixed(1), alignSelf: cs.alignSelf, justifySelf: cs.justifySelf, marginInline: cs.marginLeft + "/" + cs.marginRight, parentDisplay: getComputedStyle(b.parentElement).display, parentJustifyItems: getComputedStyle(b.parentElement).justifyItems };
  });
  console.log("\n### 第 7 项：MCP 返回链接对齐");
  console.log(`  ${JSON.stringify(back)}`);
}

await app.close();
try { rmSync(profile, { recursive: true, force: true }); } catch { /* 临时目录 */ }
try { rmSync(workspace, { recursive: true, force: true }); } catch { /* 临时目录 */ }
process.exit(0);