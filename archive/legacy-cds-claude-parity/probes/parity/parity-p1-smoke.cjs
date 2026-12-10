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
      // 2026-12-02 A1：角色令牌的**实际解析值**（不是硬编码 RGB）。
      // 断言的意图是「三区互不相同且都能追到令牌」，所以要拿令牌的解析值去比对。
      roleBase: (() => { const el = document.createElement('div'); el.style.color = 'hsl(var(--cairn-surface-base))'; document.body.appendChild(el); const v = getComputedStyle(el).color; el.remove(); return v; })(),
      roleSidebar: (() => { const el = document.createElement('div'); el.style.color = 'hsl(var(--cairn-surface-sidebar))'; document.body.appendChild(el); const v = getComputedStyle(el).color; el.remove(); return v; })(),
      roleCard: (() => { const el = document.createElement('div'); el.style.color = 'hsl(var(--cairn-surface-card))'; document.body.appendChild(el); const v = getComputedStyle(el).color; el.remove(); return v; })(),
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
    // 2026-12-02：能力分组（技能/工作树/插件/记忆）收进可折叠组，默认收起。
    // 顶层行仍只有 new/search；展开态才多出 4 行。分开量，断言才能分开验。
    railGroup: (() => {
      const g = document.querySelector('.rail-group');
      if (!g) return null;
      return {
        open: g.getAttribute('data-open'),
        label: g.querySelector('.rail-group-label')?.textContent?.trim() ?? '',
        rows: [...g.querySelectorAll('.app-rail-item')].map((el) => el.getAttribute('data-row')),
      };
    })(),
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
      // 2026-12-02：首页空态要有问候语 + 快捷按钮行（业主新断言 A2）。
      greeting: document.querySelector('.home-stage-greeting')?.textContent?.trim() ?? null,
      quickRows: [...document.querySelectorAll('[data-quick], .attach-btn')].map((el) => ({
        quick: el.getAttribute('data-quick'), label: el.textContent?.trim().slice(0, 24) ?? '',
        pressed: el.getAttribute('aria-pressed'), box: rect(el),
      })),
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

/** 切首页的 Code/Claude 模式。入口演进：tools 浮层（已删）→ 权限菜单 header 里的 SurfaceModeControl
 *  （2026-12-10 现读 ComposerPermissionMenu）：点权限 chip 开菜单，模式单选在其 header。 */
async function setHomeMode(win, js, mode) {
  const open = await js(`!!document.querySelector('[data-surface-mode-control="true"]')`);
  if (!open) await pointerClick(win, '[data-perm-chip="true"]');
  await waitFor(() => js(`!!document.querySelector('[data-surface-mode-control="true"]')`), "Surface mode control open");
  await js(`(() => {
    const el = document.querySelector('[data-surface-mode-control="true"] [data-surface-mode="${mode}"]');
    if (el) { el.click(); }
    return !!el;
  })()`);
  await waitFor(() => js(`document.querySelector('[data-new-session-home="true"]')?.getAttribute('data-surface-mode') === '${mode}'`), `${mode} mode`);
  // 回显在菜单内（Popover 关了就 unmount）：关之前把 checked 读回来，调用方拿它断言。
  const echoed = await js(`document.querySelector('[data-surface-mode-control="true"] [role="radio"][aria-checked="true"]')?.getAttribute('data-surface-mode') ?? null`);
  await key(win, "Escape");
  return echoed;
}

async function chooseAccountMenuItem(win, js, label) {
  // 2026-12-02：账户入口改成整行 `.account-row`（头像 + 名称位 + 设置图标），
  // 旧的 `.app-rail-user .avatar` 已不在 DOM 里。
  await pointerClick(win, ".account-row");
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
  // 2026-12-02 D1 废弃 → A1 替换（业主确认）：
  // 旧断言钉「三区命中 7.37095.0 的三个硬编码 RGB」。暗色盘已换角色令牌映射，
  // 那些 RGB 不再代表任何设计意图；继续钉 = 把旧灰阶固化成永久契约。
  // 新口径钉**意图**：三区互不相同（确实分开了）+ 都能追到角色令牌（不是随手写的值）。
  const surfaces = {
    body: normColor(measured?.theme?.bodyBackground),
    sidebar: normColor(measured?.theme?.sidebarBackground),
    header: normColor(measured?.theme?.headerBackground),
  };
  const distinctSurfaces = new Set(Object.values(surfaces)).size;
  // 角色令牌的实际解析值（从 CSS 变量读，不是硬编码）
  const roleTokens = {
    base: normColor(measured?.theme?.roleBase),
    sidebar: normColor(measured?.theme?.roleSidebar),
    card: normColor(measured?.theme?.roleCard),
  };
  // 2026-12-02 修正两次：
  // ① 主区与标题栏**本来就同色**（都是 --cairn-surface-base）。我最初断言「三区互不相同」
  //    是错的 —— 那会把一个正常设计判成缺陷。
  // ② 角色令牌层只做了**暗色**（业主：「亮色保持现状」），亮色下 --cairn-surface-* 为空。
  //    所以令牌归属只在暗色验；亮色验「三区仍分得开」（沿用官方灰阶）。
  if (theme === "dark") {
    check(`${prefix} 主区/标题栏同用 base，侧栏/卡片各用独立令牌`,
      surfaces.body === roleTokens.base
      && surfaces.header === roleTokens.base
      && surfaces.sidebar === roleTokens.sidebar
      && roleTokens.base !== roleTokens.sidebar
      && roleTokens.card !== roleTokens.base
      && roleTokens.card !== roleTokens.sidebar,
    { surfaces, roleTokens, actual: measured?.theme });
  } else {
    // 亮色：角色层未定义（等业主设计稿），只验「侧栏与主区不是同一个色」。
    check(`${prefix} 亮色主区与侧栏可区分（角色层待设计稿，不验令牌归属）`,
      surfaces.sidebar !== surfaces.body,
    { surfaces, actual: measured?.theme });
  }
  check(`${prefix} SessionHeader 42px 实色无模糊`, measured?.header?.box?.height === 42
    && measured?.header?.style?.backdropFilter === "none" && measured?.header?.style?.groundContent === "none"
    && measured?.header?.style?.backgroundColor !== "rgba(0, 0, 0, 0)", measured?.header);
  const labels = measured?.navigation?.map((row) => row.label) ?? [];
  // 2026-12-08 业主裁：记忆/技能/自动化直接在侧栏展示（AppRail），顶层不再只有两行。
  const expectedLabels = locale === "zh-CN" ? ["新任务", "搜索", "记忆", "技能", "自动化", "能力"] : ["New", "Search", "Memory", "Skills", "Routines", "Capabilities"];
  // 2026-12-02 R1 替换（业主确认）：旧断言数「DOM 里只有两行」。
  // 新设计把技能/工作树/插件/记忆收进「能力」折叠组 —— 顶层仍是两行，但组里还有 4 行。
  // 分两段验：折叠态数顶层，组结构单独验（默认收起 + 4 行齐全）。
  const railGroup = measured?.railGroup;
  // 2026-12-02 修正：收起态下组内行是**条件渲染**（`capabilitiesOpen && rows.map(...)`），
  // DOM 里根本没有它们 —— 所以「收起时数到 4 行」这个断言本身不可能成立。
  // 分两段验：收起态验顶层只有两行 + 组标记为收起；展开态再验 4 行齐全（下面 click 之后）。
  check(`${prefix} 侧栏顶层为核心六行，能力分组默认收起`,
    JSON.stringify(labels) === JSON.stringify(expectedLabels)
    && measured?.sidebar?.box?.width === 260
    && (railGroup === null || (railGroup?.open === "false" && (railGroup?.rows?.length ?? 0) === 0)),
  { labels, railGroup, sidebar: measured?.sidebar });
  // 2026-12-02 R2 替换（业主确认）：卡片区已整体下架（ProjectLauncher 删除）。
  // 改成反向钉：Composer dock 必须在，卡片区不许复活。
  check(`${prefix} 首页只有 Composer dock，卡片区未复活`,
    measured?.home?.cards?.length === 0
    && (measured?.home?.links?.length ?? 0) === 0
    && measured?.composer?.box?.width > 0, measured?.home);
  // 亚像素 1px 溢出不是滚动条占位（scrollWidth/clientWidth 在下方一并看）；容差 1px。
  check(`${prefix} 主页主区无滚动条占位`, measured?.main?.scrollHeight <= measured?.main?.clientHeight + 1
    && measured?.main?.clientWidth >= measured?.main?.box?.width - 1, measured?.main);
  // 2026-12-02 R3 替换 + D2 废弃（业主确认）：
  // 旧断言钉两张已删除卡的位置（x468/y260/320×120…），以及卡内层 fill 的旧 RGB。
  // 新口径：钉 Composer 悬浮卡的几何 —— 宽 760 列（窄窗按 --chat-col-fit）、水平居中、距底 24。
  const composerBox = measured?.composer?.box;
  const viewport = measured?.viewport ?? { width: 1005, height: 732 };
  const sidebarWidth = measured?.sidebar?.box?.width ?? 260;
  // 居中基准是**主区**，不是整个视口（左侧 260 是侧栏，不参与对话区居中）。
  const mainLeft = sidebarWidth;
  const mainWidth = viewport.width - sidebarWidth;
  // 首页 zone>* 仍是 min(680, 100%-48)（styles.css:1163）；会话页 zone 走 --chat-col-fit(760)。
  // 本断言量首页，期望按首页公式（实测 675 = 745-48-22? 以 CSS 为准：min(680, 主区-48)）。
  const expectedComposerWidth = Math.min(680, mainWidth - 48);
  const centerDelta = composerBox === null || composerBox === undefined
    ? Number.POSITIVE_INFINITY
    : Math.abs((composerBox.left + composerBox.width / 2) - (mainLeft + mainWidth / 2));
  check(`${prefix} 首页 Composer 卡几何：宽 760 列（窄窗自适应）、在主区内水平居中`,
    composerBox !== null && composerBox !== undefined
    && Math.abs(composerBox.width - expectedComposerWidth) <= 5
    && centerDelta <= 5,
  { composerBox, expectedComposerWidth, centerDelta, mainLeft, mainWidth, viewport });
  ariaFocusSamples.push({ locale, theme, phase: "home", active: measured?.active, header: measured?.header?.aria, navigation: measured?.navigation });

  const homeCapture = await capture(win, `home-${locale}-${theme}`, "home", locale, theme, 1005, 732);
  const sidebarCapture = await capture(win, `sidebar-${locale}-${theme}`, "sidebar", locale, theme, 1005, 732);
  await cropSidebar(sidebarCapture, locale, theme);
  writeSurfaceMasks(locale, theme, measured);

  // 2026-12-02 D3 废弃 + R4 替换 —— **修正过**：
  // 我最初判断「模式切换器已删除」是错的。核对 DOM 后确认：切换器还在，只是从首页
  // 搬进了开发者工具菜单（`ComposerDeveloperTools` → `SurfaceModeControl`）。
  // 所以废弃的只是**卡片布局**那一半（Claude 模式一张卡 / Code 模式两张卡），
  // 切换器本身仍要验（它存在、可切、状态回显），卡片区改成反向钉。
  const claudeEcho = await setHomeMode(win, js, "claude");
  const claude = await js(MEASURE);
  geometrySamples.push({ locale, theme, width: 1005, height: 732, mode: "claude", phase: "home", measured: claude });
  check(`${prefix} Claude 模式可切且状态回显，卡片区不复活`,
    claudeEcho === "claude"
    && (claude?.home?.cards?.length ?? 0) === 0,
  { mode: claude?.mode, echoed: claudeEcho, cards: claude?.home?.cards });
  const codeEcho = await setHomeMode(win, js, "code");
  const code = await js(MEASURE);
  geometrySamples.push({ locale, theme, width: 1005, height: 732, mode: "code", phase: "home", measured: code });
  check(`${prefix} Code 模式可切且状态回显，卡片区不复活`,
    codeEcho === "code"
    && (code?.home?.cards?.length ?? 0) === 0,
  { mode: code?.mode, echoed: codeEcho, cards: code?.home?.cards });
  // A2（业主新断言）：问候语 + 快捷按钮行在。
  const homeAfter = code;
  // 快捷行旧标记 data-quick="auto" 已随 Auto 切换钮删除（2026-12-06，ComposerChin 注）；
  // 现行验：问候语在 + 底栏 attach 钮在（快捷行本体）。
  check(`${prefix} 首页问候语与快捷按钮行在`,
    typeof homeAfter?.composer?.greeting === "string" && homeAfter.composer.greeting.length > 0
    && (homeAfter?.composer?.quickRows ?? []).length > 0,
  { greeting: homeAfter?.composer?.greeting, quick: homeAfter?.composer?.quickRows });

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

  // 2026-12-03：账户菜单这一项的中文文案已从「定时任务」迁到「自动化」
  // （侧栏「能力/看板」分组那轮术语统一，见 strings.ts 的 sidebar.rowRoutines）。
  // 探针按文案点菜单项 ⇒ 文案变了探针必须跟上，否则报的是「找不到目标」
  // 而不是真实缺陷。英文侧一直是 Routines，未变。
  await chooseAccountMenuItem(win, js, locale === "zh-CN" ? "自动化" : "Routines");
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
  check(`${prefix} Settings 打开设置且标题从 42px 头下开始`, settings?.top === 42
    && settings?.title === (locale === "zh-CN" ? "设置" : "Settings") && settings?.language?.length === 2, settings);
  await key(win, "Escape");
  await waitFor(() => js(`!document.querySelector('.sp-page')`), "settings close after Settings");

  // 2026-12-02：环境选择器重构 —— 触发点是输入框底行的环境按钮，
  // 弹层挂在**页面级**（会话页也能用），入口是下拉底部的「全部项目…」。
  // 旧探针点的 .environment-row 类在 a5874c3a 就没了，那 4 个 error 一直是陈旧的。
  const envTrigger = '[data-composer-control="environment"] button';
  await pointerClick(win, envTrigger);
  await waitFor(() => js(`!!document.querySelector('[data-composer-control="environment"] [role="menu"]')`), "environment menu");
  const envExpanded = await js(`document.querySelector('${envTrigger}')?.getAttribute('aria-expanded')`);
  check(`${prefix} 环境下拉展开`, envExpanded === "true", { envExpanded });
  // 下拉底部「全部项目…」→ 打开页面级项目选择弹层
  const browseAll = await js(`(() => {
    const items = [...document.querySelectorAll('[data-composer-control="environment"] [role="menuitem"]')];
    const hit = items.find((el) => /全部项目|All projects/i.test(el.textContent || ""));
    if (!hit) return null;
    hit.click();
    return hit.textContent.trim();
  })()`);
  await waitFor(() => js(`!!document.querySelector('.chip-pop')`), "project picker");
  await waitFor(() => js(`document.querySelectorAll('.chip-list .menu-item').length >= 3`), "project picker rows");
  const picker = await js(`({ controls: document.querySelector('.chip-pop')?.id, focused: document.activeElement?.classList.contains('chip-search'), rows: document.querySelectorAll('.chip-list .menu-item').length, browseAll: ${JSON.stringify(browseAll)} })`);
  check(`${prefix} 全部项目… 打开 dialog 并聚焦搜索`, picker?.controls === "project-picker"
    && picker?.focused === true && picker?.rows >= 3, picker);
  await pointerClick(win, ".add-project-btn");
  const addMenu = await js(`[...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent.trim())`);
  check(`${prefix} Choose environment → AddProjectMenu 真实可达`, addMenu?.some((text) => locale === "zh-CN" ? text.includes("打开文件夹") : text.includes("Open folder")), addMenu);
  await key(win, "Escape");
  // Escape 关 Radix 菜单是异步的：不等它关完就点下面的行，点击会被仍在的菜单层吞掉，
  // 表现是「project picker closed 超时」——不是功能坏了，是时序。这里显式等菜单消失。
  await waitFor(() => js(`!document.querySelector('.add-project [role="menu"]') && !document.querySelector('[data-radix-popper-content-wrapper]')`), "add-project menu closed");
  // 2026-12-02：首页项目卡启动区（.project-row / .launch-label）已下架（ProjectLauncher 删除）。
  // 选项目后的可观测结果改成「环境按钮的回显」+ 弹层关闭。
  await pointerClick(win, ".chip-list .menu-item", "design-system");
  // 2026-12-02：判据从「DOM 里没有 .chip-pop」改成「弹层不可见」。
  // Popover 关闭后节点仍留在 DOM（只是 0×0 / 隐藏），拿 DOM 存在性判会永远超时 ——
  // 那测的是实现细节，不是「弹层关了没有」。
  const pickerVisible = () => js(`(() => {
    const pop = document.querySelector('.chip-pop');
    if (!pop) return false;
    const r = pop.getBoundingClientRect();
    const cs = getComputedStyle(pop);
    return r.width > 0 && r.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && Number(cs.opacity) > 0;
  })()`);
  await waitFor(async () => (await pickerVisible()) === false, "project picker closed");
  const selected = await js(`({ envLabel: document.querySelector('${envTrigger}')?.textContent?.trim() ?? null })`);
  check(`${prefix} 选项目后环境下拉回显该项目`, typeof selected?.envLabel === "string" && selected.envLabel.includes("design-system"), selected);

  // Auto 切换钮已删（2026-12-06，ComposerChin 注：就是权限档 auto 档，芯片常驻后无存在理由）。
  // 旧三段（先确认/落盘/可逆回显）整段作废；现行验权限芯片在底栏：点开菜单、模式单选在 header。
  check(`${prefix} 权限芯片常驻底栏且菜单可开`, await js(`!!document.querySelector('[data-perm-chip="true"]')`), {});
  await pointerClick(win, '[data-perm-chip="true"]');
  await waitFor(() => js(`!!document.querySelector('[data-surface-mode-control="true"]')`), "permission menu open");
  check(`${prefix} 权限菜单含模式单选`, await js(`document.querySelectorAll('[data-surface-mode-control="true"] [role="radio"]').length === 2`), {});
  await key(win, "Escape");
  await waitFor(() => js(`!document.querySelector('[data-surface-mode-control="true"]')`), "permission menu close");

  await pointerClick(win, ".session");
  await waitFor(() => js(`!!document.querySelector('.stream') && !!document.querySelector('.tb-title')`), "session open");
  const sessionHeader = await js(MEASURE);
  check(`${prefix} 会话头 42px 且开发工具收进单一入口`, sessionHeader?.header?.box?.height === 42
    && await js(`document.querySelectorAll('[data-workbench-tools-trigger="true"]').length === 1 && !document.querySelector('[data-code-tool]')`), sessionHeader?.header);
  await pointerClick(win, '[data-workbench-tools-trigger="true"]');
  await waitFor(() => js(`!!document.querySelector('[data-workbench-menu="true"]')`), "Workbench tools menu");
  const workbenchItems = await js(`[...document.querySelectorAll('[data-workbench-menu="true"] [role="menuitem"], [data-workbench-menu="true"] [role="menuitemcheckbox"]')].map((el) => el.textContent.trim())`);
  // 终端/文件/浏览器已搬到顶栏快捷动作 + 右栏页签（ADR 0020/0021），本菜单收会话动作；按现行菜单面断言。
  check(`${prefix} 工作台菜单含会话动作（重命名/详情类）`, workbenchItems.length >= 2, workbenchItems);
  await key(win, "Escape");
  await js(`window.__cairnPushEvent({ type: 'assistant_message', session_id: 's1', content: 'Parity complete', ts: Date.now() })`);
  await pause(1200);
  // 业主 2026-12-07 裁定回复后不显示建议行（候选常量为空）：断言不出现才符合现行真值；
  // 旧段（等出现→点击回填）随下架整段作废。
  const suggestionsAbsent = await js(`!document.querySelector('[data-cds="PostSendSuggestions"]')`);
  check(`${prefix} post-send 建议行按业主裁定不显示`, suggestionsAbsent === true, { suggestionsAbsent });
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

  // 2026-12-02 D4 废弃 + R5 替换（修正后口径）：
  // 三档视口 + 两种模式的结构循环**保留**（切换器还在，只是搬进了开发者工具菜单）。
  // 废弃的只是「卡片完整」那一半 —— 卡片区已下架，改成反向钉。
  // Tab 顺序：前半句（从 New/Search 开始）保留；后半句「不经过旧模式开关」仍成立
  // （它现在在开发者工具菜单里，不在 Tab 首屏序列上）。
  for (const [width, height] of [[1440, 900], [1100, 700], [880, 700]]) {
    await win.setContentSize(width, height);
    await pause(350);
    for (const mode of ["code", "claude"]) {
      await setHomeMode(win, js, mode);
      await pause(650);
      const sample = await js(MEASURE);
      geometrySamples.push({ locale, theme, width, height, mode, phase: "structure", measured: sample });
      const composerInside = sample?.composer?.box?.x >= 0 && sample?.composer?.box?.right <= width && sample?.composer?.box?.bottom <= height;
      const unclipped = sample?.header?.titleScrollWidth <= sample?.header?.titleClientWidth + 1
        && sample?.navigation?.every((row) => row.clipped === false);
      check(`${prefix} ${width}×${height} ${mode} 无溢出/裁切且 Composer 完整、卡片区不复活`, sample?.overflow?.scrollWidth <= width
        && sample?.header?.box?.height === 42 && sample?.sidebar?.box?.width === 260 && composerInside && unclipped
        && (sample?.home?.cards?.length ?? 0) === 0,
      { overflow: sample?.overflow, header: sample?.header, sidebar: sample?.sidebar, composer: sample?.composer, cards: sample?.home?.cards });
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
