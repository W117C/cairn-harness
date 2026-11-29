// Deterministic hidden Electron smoke for the P1 locale runtime.
// Real renderer + existing synthetic preload + isolated profile; no product data or provider calls.
// Build first: pnpm --filter cairn-desktop exec vite build
// Run: env -u ELECTRON_RUN_AS_NODE pnpm --filter cairn-desktop exec electron scripts/locale-runtime-smoke.cjs [output-directory]
const { app, BrowserWindow } = require("electron");
const { scheduleProfileCleanup } = require("./lib/profile-cleanup.cjs");
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");

const profile = mkdtempSync(join(tmpdir(), "cairn-locale-runtime-profile-"));
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "cairn-locale-runtime-"));
mkdirSync(out, { recursive: true });
app.setPath("userData", profile);
app.on("quit", () => scheduleProfileCleanup(profile));

const protocol = readFileSync(join(__dirname, "../../../src/main/ipc-protocol.ts"), "utf8");
const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
const start = protocol.indexOf("export interface AgentApi");
const body = protocol.slice(start, protocol.indexOf("\n}", start));
const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
const members = starts.map((match, index) => ({
  name: match[1],
  isArray: /Promise<[^>]*\[\]/.test(body.slice(match.index, starts[index + 1]?.index ?? body.length)),
}));
const additionalArguments = [
  "--cairn-api-members=" + JSON.stringify(members),
  "--cairn-protocol-version=" + String(version),
];

const checks = [];
const errors = [];
const windows = [];
const pause = (ms = 100) => new Promise((resolvePause) => setTimeout(resolvePause, ms));
const check = (name, ok, detail) => {
  checks.push({ name, ok: ok === true, detail });
  console.log(`${ok === true ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
};

async function waitFor(read, label, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await read()) return;
    await pause(80);
  }
  throw new Error("Timeout: " + label);
}

async function pointerClick(win, selector) {
  const point = await win.webContents.executeJavaScript(`(() => {
    const rect = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) };
  })()`);
  if (point === null) throw new Error("No visible pointer target: " + selector);
  win.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
  win.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
  await pause(150);
}

async function makeWindow(hash) {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      preload: join(__dirname, "ui-gallery-preload.cjs"),
      additionalArguments,
    },
  });
  windows.push(win);
  win.webContents.on("console-message", (message) => {
    if (message.level === "error") {
      errors.push(message.message);
      console.error("renderer:", message.message);
    }
  });
  await win.loadFile(join(__dirname, "../dist/index.html"), hash === undefined ? undefined : { hash });
  return win;
}

async function main() {
  await app.whenReady();
  const mainWin = await makeWindow();
  const mainJs = (source) => mainWin.webContents.executeJavaScript(source);
  await waitFor(() => mainJs(`!!document.querySelector('[data-workbench-tools-trigger]')`), "main shell");

  // Open a real PaneDock in the main window before changing locale.
  await mainJs(`window.dispatchEvent(new KeyboardEvent("keydown", { code: "Backquote", key: String.fromCharCode(96), bubbles: true, ctrlKey: true }))`);
  await waitFor(() => mainJs(`!!document.querySelector('[data-pane="terminal"]')`), "terminal pane");
  const chinesePane = await mainJs(`(() => ({
    tab: document.querySelector('.pane-nav-item')?.textContent,
    section: document.querySelector('[data-pane="terminal"]')?.getAttribute('aria-label'),
    lang: document.documentElement.lang,
  }))()`);
  check("main PaneDock starts with Chinese visible and ARIA labels", chinesePane.tab === "终端" && chinesePane.section === "终端窗格" && chinesePane.lang === "zh-CN", chinesePane);

  const popout = await makeWindow("pane=terminal");
  const popoutJs = (source) => popout.webContents.executeJavaScript(source);
  await waitFor(() => popoutJs(`!!document.querySelector('[data-pane="terminal"]')`), "popout pane");
  const chineseTitle = await popoutJs(`document.title`);
  check("PopoutApp assigns the Chinese document title", chineseTitle === "Cairn · 终端", chineseTitle);

  await mainJs(`window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: true, bubbles: true }))`);
  await waitFor(() => mainJs(`!!document.querySelector('[role="radio"][aria-label="English"]')`), "language selector");
  await mainJs(`document.querySelector('[role="radio"][aria-label="English"]').click()`);
  await waitFor(() => popoutJs(`document.title === 'Cairn · Terminal'`), "localized popout title");

  const englishTitle = await popoutJs(`document.title`);
  check("PopoutApp reruns its title effect after cross-window locale change", englishTitle === "Cairn · Terminal", englishTitle);
  const englishPane = await mainJs(`(() => ({
    tab: document.querySelector('.pane-nav-item')?.textContent,
    section: document.querySelector('[data-pane="terminal"]')?.getAttribute('aria-label'),
    lang: document.documentElement.lang,
  }))()`);
  check("main PaneDock visible and section ARIA labels follow English", englishPane.tab === "Terminal" && englishPane.section === "Terminal pane" && englishPane.lang === "en-US", englishPane);
  const popoutSection = await popoutJs(`document.querySelector('[data-pane="terminal"]')?.getAttribute('aria-label')`);
  check("popout section ARIA label follows English", popoutSection === "Terminal pane", popoutSection);

  const localeWrites = await mainJs(`window.__cairnSettingsCalls().filter((patch) => Object.hasOwn(patch, 'locale'))`);
  check("selector persists the exact locale-only payload", localeWrites.length === 1 && JSON.stringify(localeWrites[0]) === JSON.stringify({ locale: "en-US" }), localeWrites);
  const feedback = await mainJs(`document.querySelector('.sp-save-flash')?.textContent ?? ''`);
  check("successful locale save shows existing save feedback", feedback === "已保存 ✓", feedback);

  await mainJs(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  await waitFor(() => mainJs(`!document.querySelector('.sp-page')`), "settings close");
  await mainJs(`document.querySelector('.session')?.click()`);
  await waitFor(() => mainJs(`!!document.querySelector('.stream')`), "session for workbench tools");
  await pointerClick(mainWin, '[data-workbench-tools-trigger="true"]');
  await waitFor(() => mainJs(`!!document.querySelector('[data-workbench-menu]')`), "workbench tools menu");
  const terminalLabel = await mainJs(`document.querySelector('[data-code-tool="terminal"]')?.getAttribute('aria-label') ?? ''`);
  const browserTool = await mainJs(`[...document.querySelectorAll('[data-workbench-menu] [role="menuitem"]')].find((item) => item.textContent.includes('Browser'))?.textContent ?? ''`);
  check("workbench tools primary Terminal and Browser menu labels follow English", terminalLabel === "Open terminal" && browserTool.includes("Open Browser pane") && !browserTool.includes("浏览器"), { terminalLabel, browserTool });
  await mainJs(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
  check("synthetic renderer produced no console errors", errors.length === 0, errors);

  writeFileSync(join(out, "checks.json"), JSON.stringify({ fixtureData: true, checks, errors, localeWrites }, null, 2));
  const passed = checks.filter((entry) => entry.ok).length;
  console.log(`[locale-runtime-smoke] ${passed}/${checks.length} PASS\nEvidence: ${out}`);
  app.exit(passed === checks.length ? 0 : 1);
}

const watchdog = setTimeout(() => {
  console.error("locale-runtime-smoke: timeout");
  app.exit(2);
}, 60000);
watchdog.unref();
main().catch((error) => {
  console.error(error);
  app.exit(2);
});
