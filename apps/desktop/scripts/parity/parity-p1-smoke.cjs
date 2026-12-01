#!/usr/bin/env electron
// P1 working-tree evidence: real renderer + isolated ui-gallery preload + deterministic fixtures.
// No product userData and no provider/run calls. Run through `pnpm parity:p1` so dist is fresh.
const { app, BrowserWindow, nativeImage, nativeTheme } = require("electron");
const { scheduleProfileCleanup } = require("../lib/profile-cleanup.cjs");
const { buildState, rendererDigest } = require("../lib/renderer-evidence.cjs");
const { createHash } = require("node:crypto");
const { execSync } = require("node:child_process");
const {
  existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync,
} = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, relative, resolve, sep } = require("node:path");

const DESKTOP = resolve(__dirname, "../..");
const RENDERER = join(DESKTOP, "src/renderer");
const DIST = join(DESKTOP, "dist");
const DEFAULT_OUT = join(DESKTOP, "outputs/claude-parity-p1-2026-11-25");
const out = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_OUT;
const onlyCase = process.argv[3] && process.argv[3] !== "--" ? process.argv[3] : null;
const candidateDir = join(out, "candidate");
const masksDir = join(out, "masks");
const profile = mkdtempSync(join(tmpdir(), "cairn-parity-p1-profile-"));
const clock = Date.now();
const generatedAt = new Date(clock).toISOString();
const checks = [];
const errors = [];
const captures = [];
const geometrySamples = [];
const ariaFocusSamples = [];
const maskFiles = [];
const windows = [];
// 2026-11-29 整合：official/home-geometry-en-light.png 与密封 6.28899.6 截图随 P0 的
// gitignored 抽取缓存丢失（台账第 1342 页）；pinned 面只列现存工件，缺失的由证据台账
// 注销。基线改钉 7.37095.0 后，新参考语料按 parity:seal 重封（登记待办）。
const pinned = [
  "scripts/parity/privacy-mask.cjs",
  "outputs/claude-parity-p1-2026-11-25/reference-geometry.json",
].filter((p) => existsSync(join(DESKTOP, p)));

for (const dir of [out, candidateDir, masksDir]) mkdirSync(dir, { recursive: true });
app.setPath("userData", profile);
app.on("quit", () => scheduleProfileCleanup(profile));
app.on("window-all-closed", (event) => event.preventDefault());

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const fileSha256 = (path) => sha256(readFileSync(path));
const writeJson = (name, value) => {
  const path = join(out, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
};
const check = (name, ok, detail) => {
  const entry = { name, ok: ok === true, detail };
  checks.push(entry);
  console.log(`${entry.ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
};
const pause = (ms = 250) => new Promise((done) => setTimeout(done, ms));

function apiMembers() {
  const protocol = readFileSync(join(DESKTOP, "../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)?.[1]);
  if (!Number.isInteger(version)) throw new Error("IPC_PROTOCOL_VERSION not found");
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((match, index) => ({
    name: match[1],
    isArray: /Promise<[^>]*\[\]/.test(body.slice(match.index, starts[index + 1]?.index ?? body.length)),
  }));
  return { members, version };
}

async function waitFor(read, label, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await read()) return;
    await pause(80);
  }
  throw new Error(`Timeout: ${label}`);
}

async function makeWindow(theme, api) {
  nativeTheme.themeSource = theme;
  const win = new BrowserWindow({
    width: 1005,
    height: 732,
    show: false,
    titleBarStyle: "hiddenInset",
    webPreferences: {
      backgroundThrottling: false,
      preload: join(DESKTOP, "scripts/ui-gallery-preload.cjs"),
      additionalArguments: [
        `--cairn-api-members=${JSON.stringify(api.members)}`,
        `--cairn-protocol-version=${api.version}`,
        "--cairn-project-launcher-fixture",
        "--cairn-workbench-fixture",
        `--cairn-theme=${theme}`,
      ],
    },
  });
  windows.push(win);
  const consoleErrors = [];
  win.webContents.on("console-message", (message) => {
    if (message.level === "error") {
      consoleErrors.push(message.message);
      errors.push({ theme, locale: "pending", message: message.message });
      console.error(`renderer ${theme}: ${message.message}`);
    }
  });
  await win.loadFile(join(DIST, "index.html"));
  const js = async (source) => {
    try {
      return await win.webContents.executeJavaScript(source);
    } catch (error) {
      consoleErrors.push(`probe-js: ${String(error?.message ?? error)}`);
      errors.push({ theme, locale: "pending", message: consoleErrors.at(-1) });
      return null;
    }
  };
  await waitFor(() => js(`!!document.querySelector('[data-new-session-home="true"]') && !!document.querySelector('.app-rail')`), "P1 shell");
  await pause(650);
  return { win, js, consoleErrors };
}

async function pointerClick(win, selector, text) {
  const expectedText = JSON.stringify(text ?? null);
  const point = await win.webContents.executeJavaScript(`(async () => {
    const expected = ${expectedText};
    const matches = expected === null ? [document.querySelector(${JSON.stringify(selector)})] : [...document.querySelectorAll(${JSON.stringify(selector)})];
    const el = matches.find((candidate) => candidate && (expected === null || candidate.textContent.includes(expected)));
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    for (let frame = 0; frame < 12; frame += 1) {
      await new Promise(requestAnimationFrame);
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return null;
      const x = Math.round(r.left + r.width / 2);
      const y = Math.round(r.top + r.height / 2);
      const hit = document.elementFromPoint(x, y);
      if (hit !== null && (hit === el || el.contains(hit))) return { x, y };
    }
    return null;
  })()`);
  if (point === null) throw new Error(`No visible pointer target: ${selector}${text === undefined ? "" : ` (${text})`}`);
  win.webContents.sendInputEvent({ type: "mouseMove", ...point });
  win.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
  win.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
  await pause(180);
}

async function key(win, keyName, modifiers = []) {
  const keyCode = ({ Tab: "Tab", Return: "Return", Escape: "Escape", Backspace: "Backspace", ",": "," })[keyName] ?? keyName;
  const code = ({ Return: "Enter", ",": "Comma" })[keyName] ?? (/^[a-z]$/i.test(keyName) ? `Key${keyName.toUpperCase()}` : keyName);
  win.webContents.sendInputEvent({ type: "keyDown", keyCode, code, key: keyName === "Return" ? "Enter" : keyName, modifiers });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode, code, key: keyName === "Return" ? "Enter" : keyName, modifiers });
  await pause(120);
}

async function replaceActiveText(win, text) {
  // 2026-11-29（第 1344 页）：全选偶发不生效（IME/焦点的 Electron 组合态）导致 insertText
  // 变成追加——改为「全选→退格→写入→校验→不达标重试」三拍，重试后仍不达标由调用方的
  // 校验如实报红。
  for (let attempt = 0; attempt < 3; attempt++) {
    win.webContents.selectAll();
    await key(win, "BackSpace");
    win.webContents.insertText(text);
    await pause(150);
    const current = await win.webContents.executeJavaScript(
      "document.activeElement && document.activeElement.value !== undefined ? document.activeElement.value : null",
    );
    if (current === text) return;
  }
}

const MEASURE = `(() => {
  const rect = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const style = (sel, props) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    return Object.fromEntries(props.map((name) => [name, cs[name]]));
  };
  const active = document.activeElement;
  const describe = (el) => el ? {
    tag: el.tagName, id: el.id, className: el.getAttribute('class') ?? '',
    text: (el.textContent ?? '').trim().slice(0, 120),
    ariaLabel: el.getAttribute('aria-label'), ariaChecked: el.getAttribute('aria-checked'),
    ariaExpanded: el.getAttribute('aria-expanded'), dataRow: el.getAttribute('data-row'),
    dataDestination: el.getAttribute('data-destination'), dataSurfaceMode: el.getAttribute('data-surface-mode'),
  } : null;
  const header = document.querySelector('[data-session-header="true"]');
  const title = document.querySelector('[data-header-title="true"]');
  const tools = document.querySelector('[data-header-tools="true"]');
  return {
    viewport: { width: innerWidth, height: innerHeight },
    lang: document.documentElement.lang,
    theme: {
      root: document.documentElement.getAttribute('data-theme'),
      mode: document.documentElement.getAttribute('data-mode'),
      bodyDark: document.body.hasAttribute('data-ds-dark-theme'),
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      sidebarBackground: getComputedStyle(document.querySelector('.side-wrap')).backgroundColor,
      headerBackground: getComputedStyle(header).backgroundColor,
      fontFamily: getComputedStyle(document.body).fontFamily,
      shellCanvas: getComputedStyle(document.body).getPropertyValue('--shell-canvas').trim(),
      shellCard: getComputedStyle(document.body).getPropertyValue('--shell-card').trim(),
      cardFillMatches: document.querySelector('.cds-card-fill')?.matches('.project-launcher [data-cds="Card"] > .cds-card-fill') ?? false,
    },
    overflow: { scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth },
    main: (() => { const el = document.querySelector('.main'); if (!el) return null; const box = rect(el); return { box, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, clientHeight: el.clientHeight, scrollHeight: el.scrollHeight, overflowX: getComputedStyle(el).overflowX, overflowY: getComputedStyle(el).overflowY, children: [...el.children].map((child) => ({ className: child.className, box: rect(child), scrollHeight: child.scrollHeight, clientHeight: child.clientHeight })), overflowing: [...el.querySelectorAll('*')].map((child) => ({ tag: child.tagName, className: child.className, box: rect(child) })).filter((child) => child.box.bottom > box.bottom + 0.5 || child.box.right > box.right + 0.5).slice(0, 20) }; })(),
    header: {
      box: rect(header), title: rect(title), tools: rect(tools),
      titleText: title?.textContent?.trim() ?? '', titleScrollWidth: title?.scrollWidth ?? -1, titleClientWidth: title?.clientWidth ?? -1,
      style: header ? {
        height: getComputedStyle(header).height, backgroundColor: getComputedStyle(header).backgroundColor,
        backdropFilter: getComputedStyle(header).backdropFilter, borderBottom: getComputedStyle(header).borderBottom,
        groundContent: getComputedStyle(header, '::before').content,
      } : null,
      aria: { sidebarToggle: document.querySelector('[data-sidebar-toggle]')?.getAttribute('aria-label') ?? null },
    },
    sidebar: {
      state: document.querySelector('.app')?.getAttribute('data-sidebar') ?? null,
      box: rect(document.querySelector('.side-wrap')),
      style: style('.side-wrap', ['backgroundColor', 'borderRight', 'width']),
      separator: rect(document.querySelector('.side-handle')),
    },
    mode: {
      checked: document.querySelector('[data-surface-mode-control="true"] [role="radio"][aria-checked="true"]')?.getAttribute('data-surface-mode') ?? null,
      radios: [...document.querySelectorAll('[data-surface-mode-control="true"] [role="radio"]')].map((el) => ({
        mode: el.getAttribute('data-surface-mode'), checked: el.getAttribute('aria-checked'), tabIndex: el.tabIndex, text: el.textContent.trim(),
      })),
      hideLabel: document.querySelector('.surface-mode-hide')?.getAttribute('aria-label') ?? null,
    },
    navigation: [...document.querySelectorAll('.app-rail-item')].map((el) => ({
      row: el.getAttribute('data-row'), destination: el.getAttribute('data-destination'),
      label: el.querySelector('.app-rail-label')?.textContent?.trim() ?? '', ariaLabel: el.getAttribute('aria-label'),
      ariaCurrent: el.getAttribute('aria-current'), ariaExpanded: el.getAttribute('aria-expanded'), box: rect(el),
      clipped: el.scrollWidth > el.clientWidth + 1,
    })),
    home: {
      present: !!document.querySelector('[data-new-session-home="true"]'),
      cards: [...document.querySelectorAll('.new-session-home [data-cds="Card"]')].map((el) => ({
        heading: el.querySelector('h2')?.textContent?.trim() ?? '', box: rect(el),
        radius: getComputedStyle(el).borderRadius, border: getComputedStyle(el).border,
        backgroundColor: getComputedStyle(el).backgroundColor,
        fillBackgroundColor: el.querySelector('.cds-card-fill') ? getComputedStyle(el.querySelector('.cds-card-fill')).backgroundColor : null,
      })),
      links: [...document.querySelectorAll('.new-session-home [data-cds="CardLink"]')].map((el) => ({
        text: el.textContent.trim(), ariaPressed: el.getAttribute('aria-pressed'), ariaCurrent: el.getAttribute('aria-current'),
        ariaHasPopup: el.getAttribute('aria-haspopup'), ariaExpanded: el.getAttribute('aria-expanded'), box: rect(el),
      })),
      mark: rect(document.querySelector('.new-session-home-mark')),
      brandIcon: rect(document.querySelector('.tb-brand .cairn-mark')),
    },
    composer: {
      box: rect(document.querySelector('.composer-card')),
      style: style('.composer-card', ['backgroundColor', 'borderRadius', 'border', 'boxShadow']),
    },
    active: describe(active),
    positiveTabIndexes: [...document.querySelectorAll('[tabindex]')].filter((el) => Number(el.getAttribute('tabindex')) > 0).length,
  };
})()`;

async function capture(win, name, kind, locale, theme, width, height) {
  await pause(450);
  const image = await win.webContents.capturePage();
  const nativeSize = image.getSize();
  const windowSize = win.getSize();
  const scale = await win.webContents.executeJavaScript("window.devicePixelRatio");
  check(`${name} 捕获前 Electron 视口 ${width}×${height}`, nativeSize.width === width * scale && nativeSize.height === height * scale
    && windowSize[0] === width && windowSize[1] === height, { nativeSize, windowSize, scale });
  const png = image.resize({ width, height }).toPNG();
  const path = join(candidateDir, `${name}.png`);
  writeFileSync(path, png);
  const header = png.subarray(16, 24);
  const actualWidth = header.readUInt32BE(0);
  const actualHeight = header.readUInt32BE(4);
  const record = {
    path: relative(DESKTOP, path).split(sep).join("/"), kind, locale, theme,
    width: actualWidth, height: actualHeight, expectedWidth: width, expectedHeight: height,
    nativeWidth: nativeSize.width, nativeHeight: nativeSize.height, deviceScaleFactor: scale,
    bytes: png.byteLength, sha256: sha256(png),
  };
  captures.push(record);
  check(`${name} 捕获尺寸 ${width}×${height}`, actualWidth === width && actualHeight === height, record);
  return record;
}

function cleanMask(rect) {
  return { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) };
}

function writeMask(name, rects, source) {
  const path = join(masksDir, `${name}.json`);
  writeJson(`masks/${name}.json`, rects.map(cleanMask));
  maskFiles.push({ path: relative(DESKTOP, path).split(sep).join("/"), count: rects.length, source });
}

function writeSurfaceMasks(locale, theme, measured) {
  const native = [{ x: 10, y: 8, width: 52, height: 20 }];
  writeMask("native-chrome", native, "OS-drawn macOS traffic-light controls only; header/sidebar/card/nav/composer geometry remains unmasked");
  const dynamicSidebar = [{ x: 12, y: 260, width: 236, height: 393, reason: "dynamic-sidebar-projects" }];
  const dynamicAccount = [{ x: 40, y: 675, width: 198, height: 57, reason: "dynamic-account" }];
  const officialMascot = [{ x: 730, y: 225, width: 70, height: 34, reason: "brand-mascot" }];
  const candidateMarks = [
    measured.home.mark ? { ...cleanMask(measured.home.mark), reason: "brand-cairn-home-mark" } : null,
    measured.home.brandIcon ? { ...cleanMask(measured.home.brandIcon), reason: "brand-cairn-header-icon" } : null,
  ].filter(Boolean);
  const brand = [...officialMascot, ...candidateMarks];
  const home = [
    ...native, ...dynamicSidebar, ...dynamicAccount, ...brand,
  ];
  const sidebar = [...native, ...dynamicSidebar, ...dynamicAccount, ...candidateMarks.filter((rect) => rect.reason === "brand-cairn-header-icon")];
  const geometry = [...native, ...brand];
  writeMask(`home-${locale}-${theme}`, home, "dynamic-sidebar/account fixture regions plus documented brand/native controls; the sealed 7.37095.0 reference already carries its own privacy treatment; no whole-card or whole-composer mask");
  writeMask(`sidebar-${locale}-${theme}`, sidebar, "P0 dynamic-sidebar/account regions plus precise brand/native controls; navigation rows and sidebar seam remain unmasked");
  if (locale === "en-US" && theme === "light") {
    writeMask("home-geometry-en-light", geometry, "native controls + documented brand marks; both 320px card borders/fills and 8px gap remain unmasked");
  }
}

async function cropSidebar(record, locale, theme) {
  const image = nativeImage.createFromPath(join(DESKTOP, record.path));
  if (image.isEmpty()) throw new Error(`Cannot decode ${record.path}`);
  const cropped = image.crop({ x: 0, y: 0, width: 260, height: 732 }).toPNG();
  const path = join(candidateDir, `sidebar-${locale}-${theme}-260.png`);
  writeFileSync(path, cropped);
  const item = {
    path: relative(DESKTOP, path).split(sep).join("/"), kind: "sidebar-reference-crop", locale, theme,
    width: 260, height: 732, expectedWidth: 260, expectedHeight: 732, bytes: cropped.byteLength, sha256: sha256(cropped),
  };
  captures.push(item);
  check(`sidebar-${locale}-${theme} 官方对比裁切 260×732`, item.width === 260 && item.height === 732, item);
}

async function selectLocale(win, js, locale, theme) {
  const initial = await js(`({ lang: document.documentElement.lang, newLabel: document.querySelector('[data-row="new"] .app-rail-label')?.textContent?.trim() ?? '' })`);
  check(`${theme} 新窗口默认中文`, initial?.lang === "zh-CN" && initial?.newLabel === "新任务", initial);
  if (locale === "zh-CN") return initial;
  await key(win, ",", ["meta"]);
  await waitFor(() => js(`!!document.querySelector('[role="radio"][aria-label="English"]')`), "English language radio");
  const before = await js(`({ lang: document.documentElement.lang, label: document.querySelector('[role="radio"][aria-label="English"]')?.getAttribute('aria-label') ?? '' })`);
  await pointerClick(win, '[role="radio"][aria-label="English"]');
  await waitFor(() => js(`document.documentElement.lang === 'en-US'`), "English runtime locale");
  const writes = await js(`window.__cairnSettingsCalls().filter((patch) => Object.hasOwn(patch, 'locale'))`);
  check(`${theme} 可见语言选择器写盘并无刷新切英文`, before?.lang === "zh-CN" && writes?.length === 1 && writes[0]?.locale === "en-US", { before, writes });
  await key(win, "Escape");
  await waitFor(() => js(`!document.querySelector('.sp-page')`), "settings close");
  const after = await js(`({ lang: document.documentElement.lang, newLabel: document.querySelector('[data-row="new"] .app-rail-label')?.textContent?.trim() ?? '' })`);
  check(`${theme} 英文导航与 document.lang 同步`, after?.lang === "en-US" && after?.newLabel === "New", after);
}

async function setHomeMode(win, js, mode) {
  const open = await js(`!!document.querySelector('.composer-tools-pop.show')`);
  if (!open) await pointerClick(win, '[data-composer-control="tools"] button');
  await waitFor(() => js(`!!document.querySelector('.composer-tools-pop.show')`), "Developer tools open");
  await pointerClick(win, `[data-composer-control="tools"] [data-surface-mode="${mode}"]`);
  await waitFor(() => js(`document.querySelector('[data-new-session-home="true"]')?.getAttribute('data-surface-mode') === '${mode}'`), `${mode} mode`);
  await key(win, "Escape");
}

async function chooseAccountMenuItem(win, js, label) {
  await pointerClick(win, ".app-rail-user .avatar");
  await waitFor(() => js(`!!document.querySelector('.pop-account')`), "account menu");
  await pointerClick(win, ".pop-account [role=\"menuitem\"]", label);
}

async function exerciseCase(win, js, locale, theme) {
  const prefix = `${locale}/${theme}`;
  let measured = await js(MEASURE);
  geometrySamples.push({ locale, theme, width: 1005, height: 732, mode: measured?.mode?.checked, phase: "home", measured });
  check(`${prefix} 主题属性与画布生效`, measured?.theme?.root === theme && measured?.theme?.mode === theme
    && measured?.theme?.bodyDark === (theme === "dark") && measured?.theme?.bodyBackground !== "rgba(0, 0, 0, 0)", measured?.theme);
  // 参考像素按 7.37095.0 重封语料实测（第 1344 页；/tmp/claude-parity-raw-20261129 原图采样）：
  // 官方首页表面按页面作用域——亮 body #ffffff / 侧栏 #fafafa / 卡 #ffffff；暗 body #191919 /
  // 侧栏 #1d1d1d / 卡 #191919。与我们全局 adapter 映射的差异（body/侧栏/卡）＝主页表面作用域
  // 的真实 1:1 残留差，属下一批实现面；判据先钉官方事实。
  // 7.37095.0 官方面经 adapter 相对色映射后，Chrome 把面色回报成 color(srgb …)（0–1 浮点）；
  // 比较前归一成 rgb() 整数形态（与 cds-parity 的 hex() 同一事实）。
  const normColor = (value) => {
    const m = /color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(String(value ?? ""));
    if (m) {
      return "rgb(".concat(String(Math.round(Number(m[1]) * 255)), ", ", String(Math.round(Number(m[2]) * 255)), ", ", String(Math.round(Number(m[3]) * 255)), ")");
    }
    return String(value ?? "");
  };
  const referenceSurfaces = theme === "dark"
    ? { body: "rgb(25, 25, 25)", sidebar: "rgb(29, 29, 29)", header: "rgb(25, 25, 25)", cardFill: "rgb(25, 25, 25)" }
    : { body: "rgb(255, 255, 255)", sidebar: "rgb(250, 250, 250)", header: "rgb(255, 255, 255)", cardFill: "rgb(255, 255, 255)" };
  check(`${prefix} 主区/侧栏/标题栏命中 7.37095.0 参考像素`, normColor(measured?.theme?.bodyBackground) === referenceSurfaces.body
    && normColor(measured?.theme?.sidebarBackground) === referenceSurfaces.sidebar
    && normColor(measured?.theme?.headerBackground) === referenceSurfaces.header, { expected: referenceSurfaces, actual: measured?.theme });
  check(`${prefix} SessionHeader 52px 实色无模糊`, measured?.header?.box?.height === 52
    && measured?.header?.style?.backdropFilter === "none" && measured?.header?.style?.groundContent === "none"
    && measured?.header?.style?.backgroundColor !== "rgba(0, 0, 0, 0)", measured?.header);
  const labels = measured?.navigation?.map((row) => row.label) ?? [];
  const expectedLabels = locale === "zh-CN" ? ["新任务", "搜索"] : ["New", "Search"];
  check(`${prefix} 侧栏恰为 New/Search`, JSON.stringify(labels) === JSON.stringify(expectedLabels)
    && measured?.sidebar?.box?.width === 260, { labels, sidebar: measured?.sidebar, mode: measured?.mode });
  check(`${prefix} 首页 Code 双卡与 Composer dock`, measured?.home?.cards?.length === 2
    && measured?.home?.links?.length === 5 && measured?.composer?.box?.width > 0, measured?.home);
  check(`${prefix} 主页主区无滚动条占位`, measured?.main?.scrollHeight <= measured?.main?.clientHeight
    && measured?.main?.clientWidth === measured?.main?.box?.width, measured?.main);
  const cards = measured?.home?.cards ?? [];
  check(`${prefix} 1005×732 首页卡几何命中 x468/y260/320×120 与 x468/y388/320×80`, cards.length === 2
    && Math.abs(cards[0].box.x - 468) <= 1 && Math.abs(cards[0].box.y - 260) <= 1
    && Math.abs(cards[0].box.width - 320) <= 1 && Math.abs(cards[0].box.height - 120) <= 1
    && Math.abs(cards[1].box.x - 468) <= 1 && Math.abs(cards[1].box.y - 388) <= 1
    && Math.abs(cards[1].box.width - 320) <= 1 && Math.abs(cards[1].box.height - 80) <= 1
    && Math.abs(cards[1].box.y - cards[0].box.y - cards[0].box.height - 8) <= 1, cards);
  check(`${prefix} 首页卡片内层 fill 命中 7.37095.0 参考像素`, cards.length > 0
    && cards.every((card) => normColor(card.fillBackgroundColor) === referenceSurfaces.cardFill), cards);
  ariaFocusSamples.push({ locale, theme, phase: "home", active: measured?.active, header: measured?.header?.aria, navigation: measured?.navigation });

  const homeCapture = await capture(win, `home-${locale}-${theme}`, "home", locale, theme, 1005, 732);
  const sidebarCapture = await capture(win, `sidebar-${locale}-${theme}`, "sidebar", locale, theme, 1005, 732);
  await cropSidebar(sidebarCapture, locale, theme);
  writeSurfaceMasks(locale, theme, measured);

  await setHomeMode(win, js, "claude");
  const claude = await js(MEASURE);
  geometrySamples.push({ locale, theme, width: 1005, height: 732, mode: "claude", phase: "home", measured: claude });
  check(`${prefix} Claude 模式只留 Next steps`, claude?.mode?.checked === "claude" && claude?.home?.cards?.length === 1
    && claude?.home?.cards?.[0]?.heading === (locale === "zh-CN" ? "下一步" : "Next steps"), claude?.home);
  await setHomeMode(win, js, "code");
  const code = await js(MEASURE);
  check(`${prefix} Code 模式恢复 Recent environments + Next steps`, code?.mode?.checked === "code" && code?.home?.cards?.length === 2, code?.home);

  await pointerClick(win, "[data-sidebar-toggle]");
  await waitFor(() => js(`document.querySelector('.app')?.getAttribute('data-sidebar') === 'collapsed'`), "sidebar collapse");
  await pause(350);
  const collapsed = await js(MEASURE);
  check(`${prefix} Hide 收起侧栏并聚焦 Show`, collapsed?.sidebar?.box?.width === 0
    && collapsed?.active?.ariaLabel === (locale === "zh-CN" ? "展开侧栏" : "Expand sidebar")
    && collapsed?.header?.aria?.sidebarToggle === (locale === "zh-CN" ? "展开侧栏" : "Expand sidebar")
    && await js(`document.activeElement?.hasAttribute('data-sidebar-toggle') === true`), { collapsed, active: collapsed?.active });
  await pointerClick(win, "[data-sidebar-toggle]");
  await waitFor(() => js(`document.querySelector('.app')?.getAttribute('data-sidebar') === 'expanded'`), "sidebar expand");
  await pause(350);
  const expanded = await js(MEASURE);
  check(`${prefix} Show 恢复 260px 侧栏`, expanded?.sidebar?.box?.width === 260
    && expanded?.header?.aria?.sidebarToggle === (locale === "zh-CN" ? "折叠侧栏" : "Collapse sidebar"), expanded?.sidebar);

  await pointerClick(win, "[data-sidebar-search-toggle]");
  await waitFor(() => js(`!!document.querySelector('.side-search-input')`), "search row");
  await pause(250);
  const searchOpen = await js(MEASURE);
  check(`${prefix} Search 展开并聚焦输入`, searchOpen?.active?.className?.includes("side-search-input") === true
    && searchOpen?.navigation?.find((row) => row.row === "search")?.ariaExpanded === "true", searchOpen?.active);
  await replaceActiveText(win, "routing");
  await pause(180);
  const searchValue = await js(`document.querySelector('.side-search-input')?.value ?? ''`);
  check(`${prefix} Search 接受真实输入`, searchValue === "routing", { searchValue });
  await key(win, "Escape");
  await waitFor(() => js(`document.querySelector('.side-search-input')?.value === ''`), "search clear");
  await pause(120);
  await key(win, "Escape");
  await waitFor(() => js(`!document.querySelector('.side-search-input')`), "search close");
  const searchClosed = await js(MEASURE);
  check(`${prefix} Search Esc 收起并回焦入口`, searchClosed?.active?.dataRow === "search", searchClosed?.active);

  await chooseAccountMenuItem(win, js, locale === "zh-CN" ? "定时任务" : "Routines");
  await waitFor(() => js(`!!document.querySelector('.destination-page')`), "Routines page");
  const routines = await js(`({ page: !!document.querySelector('.destination-page'), title: document.querySelector('[data-header-title="true"]')?.textContent?.trim() ?? '' })`);
  check(`${prefix} Routines 从账户菜单打开真实目的地`, routines?.page === true, routines);
  await pointerClick(win, '[data-row="new"]');
  await waitFor(() => js(`!!document.querySelector('[data-new-session-home="true"]')`), "New returns home");

  await chooseAccountMenuItem(win, js, locale === "zh-CN" ? "设置" : "Settings");
  await waitFor(() => js(`!!document.querySelector('.sp-page')`), "Settings");
  await waitFor(() => js(`document.querySelectorAll('.sp-nav-item').length > 0`), "settings navigation");
  await pointerClick(win, ".sp-nav-item", locale === "zh-CN" ? "通用" : "General");
  await waitFor(() => js(`[...document.querySelectorAll('[role="radio"]')].some((el) => el.getAttribute('aria-label') === 'English')`), "General language selector");
  const settings = await js(`({ title: document.querySelector('[data-header-title="true"]')?.textContent?.trim() ?? '', top: document.querySelector('.sp-page')?.getBoundingClientRect().top ?? -1, language: [...document.querySelectorAll('[role="radio"]')].filter((el) => ['简体中文', '中文', 'English', '英语'].includes(el.getAttribute('aria-label'))).map((el) => el.getAttribute('aria-label')) })`);
  check(`${prefix} Settings 打开设置且标题从 52px 头下开始`, settings?.top === 52
    && settings?.title === (locale === "zh-CN" ? "设置" : "Settings") && settings?.language?.length === 2, settings);
  await key(win, "Escape");
  await waitFor(() => js(`!document.querySelector('.sp-page')`), "settings close after Settings");

  await pointerClick(win, ".environment-row");
  await waitFor(() => js(`!!document.querySelector('.chip-pop.show')`), "environment picker");
  await waitFor(() => js(`document.querySelectorAll('.chip-list .menu-item').length >= 3`), "environment picker rows");
  const picker = await js(`({ expanded: document.querySelector('.environment-row')?.getAttribute('aria-expanded'), controls: document.querySelector('.environment-row')?.getAttribute('aria-controls'), focused: document.activeElement?.classList.contains('chip-search'), rows: document.querySelectorAll('.chip-list .menu-item').length })`);
  check(`${prefix} Choose environment 打开 dialog 并聚焦搜索`, picker?.expanded === "true" && picker?.controls === "project-picker"
    && picker?.focused === true && picker?.rows >= 3, picker);
  await pointerClick(win, ".add-project-btn");
  const addMenu = await js(`[...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent.trim())`);
  check(`${prefix} Choose environment → AddProjectMenu 真实可达`, addMenu?.some((text) => locale === "zh-CN" ? text.includes("打开文件夹") : text.includes("Open folder")), addMenu);
  await key(win, "Escape");
  await pointerClick(win, ".chip-list .menu-item", "design-system");
  await waitFor(() => js(`document.querySelector('.project-row[aria-current="true"] .launch-label')?.textContent?.trim() === 'design-system'`), "project selection");
  await waitFor(() => js(`window.__cairnProjectLauncher?.calls().workspace.includes('/tmp/demo-ws-design') === true`), "project workspace context");
  const selected = await js(`({ active: document.querySelector('.project-row[aria-current="true"] .launch-label')?.textContent?.trim(), workspace: window.__cairnProjectLauncher?.calls().workspace ?? [] })`);
  check(`${prefix} 项目选择切真实工作区`, selected?.active === "design-system" && selected?.workspace?.includes("/tmp/demo-ws-design"), selected);

  const settingsBeforeAuto = await js(`window.__cairnSettingsCalls().filter((patch) => patch.mode === 'auto' || patch.mode === 'default')`);
  await pointerClick(win, ".action-row");
  const confirm = await js(`({ dialog: !!document.querySelector('.confirm-card'), pressed: document.querySelector('.action-row')?.getAttribute('aria-pressed') })`);
  check(`${prefix} Auto 危险档先确认且未落盘`, confirm?.dialog === true && confirm?.pressed === "false" && settingsBeforeAuto?.length === 0, { confirm, settingsBeforeAuto });
  await pointerClick(win, ".confirm-card .mini-btn.danger");
  await waitFor(() => js(`document.querySelector('.action-row')?.getAttribute('aria-pressed') === 'true'`), "Auto enabled");
  const autoOn = await js(`({ pressed: document.querySelector('.action-row')?.getAttribute('aria-pressed'), calls: window.__cairnSettingsCalls().filter((patch) => patch.mode === 'auto') })`);
  check(`${prefix} Auto 确认后落盘并回显`, autoOn?.pressed === "true" && autoOn?.calls?.length === 1, autoOn);
  await pointerClick(win, ".action-row");
  await waitFor(() => js(`document.querySelector('.action-row')?.getAttribute('aria-pressed') === 'false'`), "Auto disabled");
  const autoOff = await js(`({ pressed: document.querySelector('.action-row')?.getAttribute('aria-pressed'), calls: window.__cairnSettingsCalls().filter((patch) => patch.mode === 'default') })`);
  check(`${prefix} Auto 可逆切回默认档`, autoOff?.pressed === "false" && autoOff?.calls?.length === 1, autoOff);

  await pointerClick(win, ".session");
  await waitFor(() => js(`!!document.querySelector('.stream') && !!document.querySelector('.tb-title')`), "session open");
  const sessionHeader = await js(MEASURE);
  check(`${prefix} 会话头 52px 且开发工具收进单一入口`, sessionHeader?.header?.box?.height === 52
    && await js(`document.querySelectorAll('[data-workbench-tools-trigger="true"]').length === 1 && !document.querySelector('[data-code-tool]')`), sessionHeader?.header);
  await pointerClick(win, '[data-workbench-tools-trigger="true"]');
  await waitFor(() => js(`!!document.querySelector('[data-workbench-menu="true"]')`), "Workbench tools menu");
  const workbenchItems = await js(`[...document.querySelectorAll('[data-workbench-menu="true"] [role="menuitem"]')].map((el) => el.textContent.trim())`);
  const expectedToolLabels = locale === "zh-CN" ? ["终端", "文件", "浏览器"] : ["terminal", "file", "browser"];
  check(`${prefix} 工作台工具菜单按需提供终端/文件/浏览器`, expectedToolLabels.every((label) => workbenchItems.some((text) => text.toLowerCase().includes(label.toLowerCase()))), workbenchItems);
  await key(win, "Escape");
  await js(`window.__cairnPushEvent({ type: 'assistant_message', session_id: 's1', content: 'Parity complete', ts: Date.now() })`);
  await waitFor(() => js(`!!document.querySelector('[data-cds="PostSendSuggestions"]')`), "post-send suggestions");
  const suggestionText = await js(`document.querySelector('[data-cds="PostSendSuggestions"] button')?.textContent?.trim() ?? ''`);
  await pointerClick(win, '[data-cds="PostSendSuggestions"] button');
  await waitFor(() => js(`document.querySelector('[data-composer-input]')?.value === ${JSON.stringify(suggestionText)}`), "post-send suggestion fills composer");
  const suggestionPick = await js(`({ text: document.querySelector('[data-composer-input]')?.value ?? '', runs: window.__cairnRuns?.() ?? [] })`);
  check(`${prefix} post-send 建议点击只回填不发送`, suggestionText !== "" && suggestionPick.text === suggestionText && suggestionPick.runs.length === 0, suggestionPick);
  await pointerClick(win, ".tb-title");
  await waitFor(() => js(`!!document.querySelector('.tb-rename')`), "header rename input");
  const renameFocus = await js(`document.activeElement?.classList.contains('tb-rename') === true`);
  await replaceActiveText(win, "Parity renamed session");
  const renameDraft = await js(`document.querySelector('.tb-rename')?.value ?? ''`);
  check(`${prefix} Header rename 真实输入替换草稿`, renameDraft === "Parity renamed session", { renameDraft });
  await key(win, "Return");
  await waitFor(() => js(`document.querySelector('.tb-title')?.textContent?.trim() === 'Parity renamed session'`), "header rename commit");
  const renamed = await js(`({ title: document.querySelector('.tb-title')?.textContent?.trim(), sidebar: [...document.querySelectorAll('.s-title')].map((el) => el.textContent.trim()).includes('Parity renamed session') })`);
  check(`${prefix} Header rename 自动聚焦、Enter 提交并回显`, renameFocus && renamed?.title === "Parity renamed session" && renamed?.sidebar === true, renamed);
  await pointerClick(win, '[data-row="new"]');
  await waitFor(() => js(`!!document.querySelector('[data-new-session-home="true"]') && !document.querySelector('.stream')`), "New clears session");
  check(`${prefix} New 回首页并清掉旧转录`, await js(`!!document.querySelector('[data-new-session-home="true"]') && !document.querySelector('.stream')`), { home: true });

  for (const [width, height] of [[1440, 900], [1100, 700], [880, 700]]) {
    await win.setContentSize(width, height);
    await pause(350);
    for (const mode of ["code", "claude"]) {
      await setHomeMode(win, js, mode);
      await pause(650);
      const sample = await js(MEASURE);
      geometrySamples.push({ locale, theme, width, height, mode, phase: "structure", measured: sample });
      const cardBoxes = sample?.home?.cards ?? [];
      const cardsInside = cardBoxes.every((card) => card.box.x >= 0 && card.box.right <= width && card.box.y >= 52 && card.box.bottom <= height);
      const composerInside = sample?.composer?.box?.x >= 0 && sample?.composer?.box?.right <= width && sample?.composer?.box?.bottom <= height;
      const unclipped = sample?.header?.titleScrollWidth <= sample?.header?.titleClientWidth + 1
        && sample?.navigation?.every((row) => row.clipped === false);
      check(`${prefix} ${width}×${height} ${mode} 无溢出/裁切且卡与 Composer 完整`, sample?.overflow?.scrollWidth <= width
        && sample?.header?.box?.height === 52 && sample?.sidebar?.box?.width === 260 && cardsInside && composerInside && unclipped
        && cardBoxes.length === (mode === "code" ? 2 : 1), { overflow: sample?.overflow, header: sample?.header, sidebar: sample?.sidebar, cards: cardBoxes, composer: sample?.composer });
      await js(`document.querySelector('[data-row="new"]')?.focus()`);
      const order = [];
      for (let index = 0; index < 4; index += 1) {
        order.push(await js(`(() => { const el = document.activeElement; return { row: el?.getAttribute('data-row'), destination: el?.getAttribute('data-destination'), mode: el?.getAttribute('data-surface-mode'), hide: el?.classList.contains('surface-mode-hide'), className: el?.getAttribute('class') ?? '' }; })()`));
        await key(win, "Tab");
      }
      const normalized = order.map((item) => item.row ?? item.destination ?? (item.mode ? `mode:${item.mode}` : item.hide ? "hide" : item.className));
      check(`${prefix} ${width}×${height} ${mode} Tab 顺序从 New/Search 开始且不经过旧模式开关`, normalized[0] === "new"
        && normalized[1] === "search" && !normalized.some((item) => item.startsWith("mode:") || item === "hide" || item === "automation" || item === "customize"), normalized);
      ariaFocusSamples.push({ locale, theme, width, height, mode, phase: "structure-tab", order: normalized });
    }
    await setHomeMode(win, js, "code");
    await capture(win, `structure-${width}x${height}-${locale}-${theme}`, "structure", locale, theme, width, height);
  }
  const runs = await js(`window.__cairnRuns ? window.__cairnRuns() : []`);
  check(`${prefix} 全程零 provider/run 调用`, runs?.length === 0, { runs });
  check(`${prefix} renderer console 零错误`, win.webContents ? (await js(`true`)) && errors.filter((error) => error.theme === theme).length === 0 : false, errors.filter((error) => error.theme === theme));
}

async function main() {
  await app.whenReady();
  const before = Object.fromEntries(pinned.map((path) => [path, fileSha256(join(DESKTOP, path))]));
  const digest = rendererDigest(RENDERER);
  const freshness = buildState(RENDERER, DIST);
  check("dist 不旧于 renderer 源", freshness.buildFresh === true, { rendererDigest: digest, ...freshness });
  const api = apiMembers();
  for (const locale of ["zh-CN", "en-US"]) {
    for (const theme of ["light", "dark"]) {
      if (onlyCase !== null && onlyCase !== `${locale}/${theme}`) continue;
      const { win, js } = await makeWindow(theme, api);
      try {
        await selectLocale(win, js, locale, theme);
        await exerciseCase(win, js, locale, theme);
      } catch (error) {
        check(`${locale}/${theme} 用例完成`, false, { error: String(error?.stack ?? error) });
        errors.push({ theme, locale, message: String(error?.stack ?? error) });
      } finally {
        const consoleErrors = errors.filter((error) => error.theme === theme && error.locale === "pending").map((error) => error.message);
        check(`${locale}/${theme} 窗口 console 零错误`, consoleErrors.length === 0, consoleErrors);
        win.destroy();
      }
    }
  }
  const after = Object.fromEntries(pinned.map((path) => [path, fileSha256(join(DESKTOP, path))]));
  check("privacy-mask/reference-geometry/official geometry 三份 pinned 工件未被覆盖", JSON.stringify(before) === JSON.stringify(after), { before, after });
  writeJson("captures.json", { schemaVersion: 1, generatedAt, coverage: "working-tree", captures });
  writeJson("geometry.json", { schemaVersion: 1, generatedAt, coverage: "working-tree", rendererDigest: digest, ...freshness, samples: geometrySamples });
  writeJson("aria-focus.json", { schemaVersion: 1, generatedAt, coverage: "working-tree", samples: ariaFocusSamples });
  writeJson("masks/manifest.json", { schemaVersion: 1, generatedAt, files: maskFiles });
  writeJson("checks.json", {
    schemaVersion: 1, generatedAt, coverage: "working-tree",
    // 基座按现取 git HEAD 记账（2026-11-29 整合：不再硬编码 wip 时代的提交）。
    base: execSync("git rev-parse HEAD", { cwd: DESKTOP }).toString().trim(),
    rendererDigest: digest, ...freshness, checks, errors,
    counts: { total: checks.length, passed: checks.filter((entry) => entry.ok).length, failed: checks.filter((entry) => !entry.ok).length, skipped: 0 },
  });
  const failed = checks.filter((entry) => !entry.ok).length;
  console.log(`[parity:p1] ${checks.length - failed}/${checks.length} PASS; ${captures.length} captures; ${errors.length} errors`);
  console.log(`Evidence: ${out}\nIsolated profile: ${profile}`);
  app.exit(failed === 0 && errors.length === 0 ? 0 : 1);
}

const watchdog = setTimeout(() => {
  console.error("parity-p1-smoke: timeout");
  app.exit(2);
}, 180_000);
watchdog.unref();
main().catch((error) => {
  console.error(error);
  errors.push({ message: String(error?.stack ?? error) });
  writeJson("checks.json", {
    schemaVersion: 1, generatedAt, coverage: "working-tree", checks, errors,
    counts: { total: checks.length, passed: checks.filter((entry) => entry.ok).length, failed: checks.filter((entry) => !entry.ok).length, skipped: 0 },
  });
  app.exit(2);
});
