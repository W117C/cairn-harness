// 桌面端设计量化探针（2026-11-17）：真 Electron + 画廊桩，逐面读 computed style 与几何。
// 不是截图证据的替代——它回答「有多少种字号/圆角/底色、哪些文字对比度不够、哪些靶面过小、
// 哪里溢出或裁切」。产物：outputs/design-probe-<date>/probe.json + 每面 PNG。
const { app, BrowserWindow, nativeTheme } = require("electron");
const { scheduleProfileCleanup } = require("./lib/profile-cleanup.cjs");
if (!app || typeof app.whenReady !== "function") {
  console.error("[design-probe] 需要真 Electron");
  process.exit(2);
}
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const SCRIPTS = __dirname;
const ROOT = resolve(SCRIPTS, "..");
const OUT = process.env.CAIRN_DESIGN_PROBE_OUT ?? resolve(ROOT, "outputs", "design-probe-2026-11-17");
const RENDERER_ENTRY = resolve(ROOT, "dist", "index.html");
mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "cairn-design-probe-"));
app.setPath("userData", profile);
nativeTheme.themeSource = "light";
app.on("quit", () => scheduleProfileCleanup(profile));

const MEASURE = String.raw`(() => {
  const vw = innerWidth, vh = innerHeight;
  const vis = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 1 && r.height >= 1 && r.bottom > -2000 && r.top < vh + 4000;
  };
  const canvas = document.createElement("canvas");
  canvas.width = 1; canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const colorCache = new Map();
  const rgb = (s) => {
    const key = String(s);
    if (colorCache.has(key)) return colorCache.get(key);
    let out = null;
    const m = key.match(/rgba?\(([^)]+)\)/);
    if (m) {
      const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number);
      out = { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] };
    } else if (ctx) {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "#000";
      ctx.fillStyle = key;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      out = { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
    }
    colorCache.set(key, out);
    return out;
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
  const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const bgOf = (el) => {
    let p = el, acc = null;
    while (p) {
      const c = rgb(getComputedStyle(p).backgroundColor);
      if (c && c.a > 0) { acc = acc === null ? c : blend(acc, c); if (acc.a >= 0.999) return acc; }
      p = p.parentElement;
    }
    return acc ?? { r: 255, g: 255, b: 255, a: 1 };
  };
  const hueOf = (c) => {
    const r = c.r / 255, g = c.g / 255, b = c.b / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return { h: 0, s: 0 };
    let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = Math.round(h * 60); if (h < 0) h += 360;
    return { h, s: d / max };
  };
  const path = (el) => {
    const bits = [];
    let p = el;
    for (let i = 0; i < 4 && p && p !== document.body; i++) {
      let s = p.tagName.toLowerCase();
      if (p.id) s += "#" + p.id;
      const cls = (p.className && typeof p.className === "string" ? p.className : "").trim().split(/\s+/).filter(Boolean).slice(0, 3).join(".");
      if (cls) s += "." + cls;
      bits.unshift(s);
      p = p.parentElement;
    }
    return bits.join(">");
  };

  const text = [], fonts = {}, weights = {}, colors = {}, bgs = {}, radii = {}, shadows = {}, borders = {};
  const rej = { none: 0, hidden: 0, rect: 0, aria: 0, svg: 0, nocolor: 0, samples: [] };
  const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const repeats = {};
  let node;
  while ((node = tw.nextNode())) {
    const s = (node.nodeValue || "").replace(/\s+/g, " ").trim();
    if (!s) continue;
    const el = node.parentElement;
    if (!el) { rej.none++; continue; }
    if (!vis(el)) { rej.hidden++; if (rej.samples.length < 8) rej.samples.push({ why: "vis", s: s.slice(0, 16), cls: String(el.className).slice(0, 40), w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, op: getComputedStyle(el).opacity, v: getComputedStyle(el).visibility }); continue; }
    if (el.closest("svg")) { rej.svg++; continue; }
    if (el.closest("[aria-hidden='true']")) { rej.aria++; continue; }
    const cs = getComputedStyle(el);
    const size = Math.round(parseFloat(cs.fontSize) * 10) / 10;
    const weight = Number(cs.fontWeight);
    const fg = rgb(cs.color);
    if (!fg) { rej.nocolor++; continue; }
    const bg = bgOf(el);
    const fgc = fg.a < 1 ? blend(fg, bg) : fg;
    const cr = Math.round(ratio(fgc, bg) * 100) / 100;
    const large = size >= 24 || (size >= 18.66 && weight >= 600);
    const lineH = cs.lineHeight === "normal" ? null : Math.round((parseFloat(cs.lineHeight) / parseFloat(cs.fontSize)) * 100) / 100;
    const rec = { s: s.slice(0, 48), size, weight, cr, large, tag: el.tagName.toLowerCase(), cls: path(el), lineH, len: s.length };
    text.push(rec);
    fonts[size] = (fonts[size] || 0) + 1;
    weights[weight] = (weights[weight] || 0) + 1;
    colors[cs.color] = (colors[cs.color] || 0) + 1;
    if (s.length <= 12) repeats[s] = (repeats[s] || 0) + 1;
  }

  const controls = [];
  const ctlSel = "button, a[href], input, select, textarea, summary, [role='button'], [role='switch'], [role='tab'], [role='checkbox'], [role='radio'], [contenteditable='true']";
  for (const el of document.querySelectorAll(ctlSel)) {
    if (!vis(el)) continue;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (el.tagName === "INPUT" && el.type === "hidden") continue;
    controls.push({ tag: el.tagName.toLowerCase(), cls: path(el), w: Math.round(r.width), h: Math.round(r.height), label: (el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 32) });
  }

  const overflow = [], clipped = [], cards = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    if (el.scrollWidth > el.clientWidth + 1 && /hidden|clip/.test(cs.overflowX)) {
      overflow.push({ cls: path(el), sw: el.scrollWidth, cw: el.clientWidth, text: (el.textContent || "").trim().slice(0, 40) });
    }
    if (el.scrollHeight > el.clientHeight + 1 && /hidden|clip/.test(cs.overflowY) && (el.textContent || "").trim().length > 0) {
      clipped.push({ cls: path(el), sh: el.scrollHeight, ch: el.clientHeight, text: (el.textContent || "").trim().slice(0, 40) });
    }
    const hasBorder = parseFloat(cs.borderTopWidth) > 0 && cs.borderTopStyle !== "none";
    const hasBg = (() => { const c = rgb(cs.backgroundColor); return c && c.a > 0.01; })();
    if (hasBg) bgs[cs.backgroundColor] = (bgs[cs.backgroundColor] || 0) + Math.round(r.width * r.height / 1000);
    if (hasBorder) {
      const key = cs.borderTopWidth + " " + cs.borderTopColor;
      borders[key] = (borders[key] || 0) + 1;
      radii[cs.borderTopLeftRadius] = (radii[cs.borderTopLeftRadius] || 0) + 1;
    }
    if (cs.boxShadow && cs.boxShadow !== "none") shadows[cs.boxShadow] = (shadows[cs.boxShadow] || 0) + 1;
    if (hasBorder && hasBg && parseFloat(cs.borderTopLeftRadius) >= 4 && r.width > 80 && r.height > 30) {
      cards.push({ cls: path(el), w: Math.round(r.width), h: Math.round(r.height), text: (el.textContent || "").trim().slice(0, 30) });
    }
  }
  const docOverflow = document.documentElement.scrollWidth > vw + 1;

  const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; };
  const layout = {};
  for (const sel of [".titlebar", ".side", ".stream", ".composer-card", ".reading", ".ss-page", ".ss-content", ".ss-head", ".ss-title", ".sp-body", ".sp-shell", ".sp-nav", ".ap-body", ".page-frame", ".plugin-store", ".memory-list", ".ap-drawer", ".plugin-sheet", ".automation-page", ".inspector"]) {
    const v = rect(sel); if (v) layout[sel] = v;
  }

  const accents = [];
  for (const el of document.querySelectorAll("body *")) {
    if (!vis(el)) continue;
    const cs = getComputedStyle(el);
    for (const prop of ["color", "backgroundColor", "borderTopColor"]) {
      const c = rgb(cs[prop]); if (!c || c.a < 0.2) continue;
      const { h, s } = hueOf(c);
      if (h >= 5 && h <= 30 && s > 0.25) { accents.push({ cls: path(el), prop, val: cs[prop] }); break; }
    }
  }

  return {
    vw, vh, docOverflow, rej,
    fonts, weights, colors: Object.entries(colors).sort((a, b) => b[1] - a[1]).slice(0, 24),
    bgs: Object.entries(bgs).sort((a, b) => b[1] - a[1]).slice(0, 16),
    radii, shadows, borders: Object.entries(borders).sort((a, b) => b[1] - a[1]).slice(0, 12),
    contrast: text.filter((t) => t.cr < (t.large ? 3 : 4.5)).map((t) => ({ s: t.s, size: t.size, weight: t.weight, cr: t.cr, cls: t.cls })).slice(0, 60),
    contrastCount: text.filter((t) => t.cr < (t.large ? 3 : 4.5)).length,
    textCount: text.length,
    lineHeights: text.filter((t) => t.len >= 20 && t.lineH !== null).map((t) => t.lineH),
    controls, smallTargets: controls.filter((c) => c.h < 24 || c.w < 24),
    overflow, clipped, cards, cardsCount: cards.length,
    textRepeats: Object.entries(repeats).filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]).slice(0, 20),
    uniqueTexts: Object.keys(repeats).length,
    layout, accents: accents.slice(0, 40), accentsCount: accents.length,
  };
})()`;

async function main() {
  await app.whenReady();
  const protocol = readFileSync(resolve(ROOT, "../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)?.[1]);
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((m, i) => ({ name: m[1], isArray: /Promise<[^>]*\[\]>/.test(body.slice(m.index, starts[i + 1]?.index ?? body.length)) }));
  const onboarding = readFileSync(resolve(ROOT, "../../src/main/onboarding-groups.ts"), "utf8");
  const from = onboarding.indexOf("[");
  const to = onboarding.indexOf("] as const;", from);
  const groups = new Function("return " + onboarding.slice(from, to + 1) + ";")();

  const win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: {
      backgroundThrottling: false, offscreen: true,
      preload: join(SCRIPTS, "ui-gallery-preload.cjs"),
      additionalArguments: [
        "--cairn-api-members=" + JSON.stringify(members),
        "--cairn-protocol-version=" + String(version),
        "--cairn-onboarding-groups=" + JSON.stringify(groups),
        "--cairn-agent-os-fixture",
        "--cairn-plugin-marketplace-fixture",
      ],
    },
  });
  const js = (src) => win.webContents.executeJavaScript(src);
  const pause = (ms = 420) => new Promise((r) => setTimeout(r, ms));
  const results = [];
  const shot = async (name) => { await pause(300); writeFileSync(join(OUT, name + ".png"), (await win.webContents.capturePage()).toPNG()); };
  const probe = async (name) => {
    await pause(260);
    const data = await js(MEASURE);
    results.push({ name, ...data });
    await shot(name);
    console.log("[probe]", name, "texts", data.textCount, "small", data.smallTargets.length, "contrast", data.contrastCount, "overflow", data.overflow.length, "cards", data.cardsCount, "accents", data.accentsCount);
  };
  const pointer = (expr) => `(() => { const el = ${expr}; if (!el) return false; const o = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true }; el.dispatchEvent(new PointerEvent("pointerdown", o)); el.dispatchEvent(new PointerEvent("pointerup", o)); el.dispatchEvent(new MouseEvent("click", o)); return true; })()`;
  const clickSel = async (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => (b.textContent || "").includes(${JSON.stringify(text)}) && !b.disabled)`;
  const clickText = async (sel, text) => js(`(() => { const el = ${byText(sel, text)}; if (!el) return false; el.click(); return true; })()`);
  const goto = async (dest) => { await clickSel(`[data-destination="${dest}"]`); await pause(400); };
  const setTheme = async (want) => {
    nativeTheme.themeSource = want;
    await js(`(() => { const el = document.documentElement; el.dataset.theme = ${JSON.stringify(want)}; el.dataset.mode = ${JSON.stringify(want)}; document.body.toggleAttribute("data-ds-dark-theme", ${JSON.stringify(want)} === "dark"); return true; })()`);
    await pause(450);
  };
  const openSettings = async () => {
    const before = await js("Boolean(document.querySelector('.sp-shell'))");
    if (before) return true;
    await js(pointer("document.querySelector('.avatar') || document.querySelector('.side-foot button')"));
    await pause(300);
    const clicked = await js(pointer(byText(".pop-rd .menu-item", "设置") + " || " + byText(".menu-item", "设置")));
    await pause(600);
    const open = await js("Boolean(document.querySelector('.sp-shell'))");
    if (!open) console.log("[probe] MISS openSettings", { clicked });
    return open;
  };

  await win.loadFile(RENDERER_ENTRY);
  await pause(1400);
  await setTheme("light");

  await probe("01-home");
  await clickSel(".session"); await pause(700);
  await probe("02-session");

  // 造一段多行对话，量正文排版（工具行 / 思考 / 代码块）
  await js(`window.__cairnPushEvent({ type: "user_message", session_id: "s1", content: "把设置页的分区层级重排一遍，并跑全量验证。", ts: Date.now() })`);
  const reply = { type: "assistant_delta", session_id: "s1", text: "我先看现有的分区结构，再决定每一档的密度。\n\n## 当前结构\n\n设置页有 19 个分区，导航与内容两栏。下面是我量到的几个问题：\n\n- 标题的层级比内容弱\n- 行高与间距不成网格\n- 强调色被用在了非状态信息上\n\n```ts\nconst sections = 19;\nconst rows = 84;\n```\n\n接下来按三档模板收敛：单组设置、表格设置、空态设置。", ts: Date.now() };
  await js("window.__cairnPushEvent(" + JSON.stringify(reply) + ")");
  await js(`window.__cairnPushEvent({ type: "tool_call", session_id: "s1", callId: "t1", name: "run_shell", args: { command: "pnpm test" } })`);
  await js(`window.__cairnPushEvent({ type: "tool_result", session_id: "s1", callId: "t1", ok: true, output: "708 files / 8359 tests passed" })`);
  await pause(700);
  await probe("03-session-transcript");

  await js(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", code: "KeyI", metaKey: true, altKey: true, bubbles: true }))`);
  await pause(400);
  await probe("04-inspector");

  await openSettings();
  const sections = [
    ["05-settings-general", "通用"], ["06-settings-provider", "模型与 Provider"], ["07-settings-personalization", "个性化"],
    ["08-settings-subagents", "子 Agent"], ["09-settings-team", "团队"], ["10-settings-mcp", "MCP 服务器"],
    ["11-settings-hooks", "Hooks"], ["12-settings-network", "联网搜索"], ["13-settings-usage", "用量统计"],
    ["14-settings-evolve", "进化"], ["15-settings-permissions", "权限与安全"], ["16-settings-advanced", "高级"],
    ["17-settings-shortcuts", "快捷键"], ["18-settings-migration", "迁移导入"], ["19-settings-about", "关于与更新"],
    ["20-settings-skills", "技能中心"], ["21-settings-worktrees", "工作树"],
  ];
  for (const [name, label] of sections) {
    const ok = await clickText(".sp-nav-item", label);
    if (!ok) console.log("[probe] MISS", label);
    await probe(name);
  }
  await js(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }))`);
  await pause(400);

  await goto("plugins"); await pause(500); await probe("22-plugins");
  await clickSel(".plugin-store-main, .plugin-card"); await pause(500); await probe("22b-plugins-detail");
  await js(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }))`); await pause(300);
  await clickText(".plugin-tabs button", "已安装"); await probe("23-plugins-installed");
  await clickText(".plugin-tabs button", "可更新"); await probe("24-plugins-updates");
  await clickText(".plugin-tabs button", "发现");
  await goto("memory"); await probe("25-memory");
  await clickSel(".memory-row"); await pause(500); await probe("25b-memory-detail");
  await js(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }))`); await pause(300);
  await goto("automation"); await probe("26-automation");
  await goto("skills"); await probe("27-skills");
  await goto("worktrees"); await probe("28-worktrees");

  await goto("chat");
  await clickSel(".session"); await pause(600);
  await setTheme("dark"); await probe("29-dark-session");
  await goto("plugins"); await probe("30-dark-plugins");
  await openSettings(); await probe("31-dark-settings");
  await js(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }))`);

  await setTheme("light");
  win.setContentSize(880, 900); await pause(600);
  await goto("chat"); await clickSel(".session"); await pause(600);
  await probe("32-narrow-880-session");
  win.setContentSize(1120, 900); await pause(600);
  await probe("33-narrow-1120-session");
  win.setContentSize(1440, 900); await pause(600);

  writeFileSync(join(OUT, "probe.json"), JSON.stringify({ version, surfaces: results }, null, 2) + "\n");
  // 紧凑摘要（入库面）：每面计数/字号/布局；原始 probe.json 只作本机取证，不入库。
  const summary = { version, surfaces: results.map((s) => ({ name: s.name, viewport: [s.vw, s.vh], texts: s.textCount, fonts: s.fonts, contrastFailures: s.contrastCount, smallTargets: s.smallTargets.length, overflow: s.overflow.length, cards: s.cardsCount, accents: s.accentsCount, layout: s.layout })) };
  writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log("[probe] done", results.length, "surfaces ->", OUT);
  app.exit(0);
}
main().catch((err) => { console.error("[probe] FAILED", err); app.exit(1); });
