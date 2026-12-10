const { app, BrowserWindow, dialog, ipcMain, nativeImage, net, powerMonitor, protocol } = require("electron");
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { evidenceEnvelope } = require("./lib/renderer-evidence.cjs");
const { scheduleProfileCleanup } = require("./lib/profile-cleanup.cjs");

require("tsx/cjs");
const { handleWallpaperRequest, registerWallpaperScheme, validateWallpaperFile, WALLPAPER_SCHEME } = require("../src/main/wallpaper.ts");
const { watchWallpaperActivity } = require("../src/main/wallpaper-activity.ts");
const { browseDirectory } = require("../src/main/wallpaper-browse.ts");
const { pickWallpaper } = require("../src/main/wallpaper-pick.ts");
const { CSP_CONTENT } = require("../src/main/csp.ts");
const { INVOKE_CHANNELS, PUSH_CHANNELS } = require("../src/main/channels.ts");
const { IPC_PROTOCOL_VERSION } = require("../../../src/main/ipc-protocol.ts");

const profile = mkdtempSync(join(tmpdir(), "cairn-wallpaper-csp-"));
const output = resolve(process.argv[2] ?? profile + "-measurements");
const renderer = join(__dirname, "../src/renderer");
const dist = join(__dirname, "../dist");
const wallpaperPath = join(profile, "wallpaper.png");
const wallpaperUrl = `${WALLPAPER_SCHEME}://media/current`;
const bitmap = Buffer.alloc(12 * 8 * 4, 255);
const png = nativeImage.createFromBitmap(bitmap, { width: 12, height: 8 }).toPNG();
writeFileSync(wallpaperPath, png);
let currentPath = wallpaperPath;

app.setPath("userData", profile);
app.on("quit", () => scheduleProfileCleanup(profile));
app.on("window-all-closed", () => {});
registerWallpaperScheme((entry) => protocol.registerSchemesAsPrivileged([entry]));
ipcMain.handle(INVOKE_CHANNELS.wallpaperBrowse, (_event, dir) => browseDirectory(dir ?? profile));
ipcMain.handle(INVOKE_CHANNELS.wallpaperApplyPath, (_event, path) => validateWallpaperFile(path));
ipcMain.handle(INVOKE_CHANNELS.wallpaperDisplays, () => ({ ok: true, displays: [], orphans: [] }));

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok: ok === true, detail });
  console.log(`${ok === true ? "PASS" : "FAIL"} ${name}`, detail === undefined ? "" : JSON.stringify(detail));
}

async function netRead(url, range) {
  const response = await net.fetch(url, { headers: range === undefined ? {} : { range } });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    bytes: Buffer.from(await response.arrayBuffer()),
  };
}

async function checkProtocol() {
  const full = await netRead(wallpaperUrl);
  const partial = await netRead(wallpaperUrl, "bytes=0-31");
  const [wrongHost, wrongPath, badRange] = await Promise.all([
    netRead(`${WALLPAPER_SCHEME}://other/current`), netRead(`${WALLPAPER_SCHEME}://media/other`),
    netRead(wallpaperUrl, "bytes=99999999-"),
  ]);
  check("current media is served byte-for-byte", full.status === 200 && full.bytes.equals(png) &&
    full.headers["content-type"] === "image/png" && full.headers["accept-ranges"] === "bytes", full.headers);
  check("Range reads the exact requested bytes", partial.status === 206 && partial.bytes.equals(png.subarray(0, 32)) &&
    partial.headers["content-range"] === `bytes 0-31/${png.length}`, partial.headers);
  check("unknown media and invalid ranges are rejected", wrongHost.status === 404 && wrongPath.status === 404 && badRange.status === 416,
    [wrongHost.status, wrongPath.status, badRange.status]);
}

async function checkSettingsAndActivity() {
  const win = new BrowserWindow({
    width: 1240, height: 850, show: false,
    webPreferences: {
      backgroundThrottling: false, sandbox: true, contextIsolation: true,
      preload: join(__dirname, "ui-gallery-preload.cjs"),
      additionalArguments: [`--cairn-protocol-version=${IPC_PROTOCOL_VERSION}`, `--cairn-wallpaper-fixture=${wallpaperPath}`, "--cairn-theme=dark"],
    },
  });
  const messages = [];
  const js = (source) => win.webContents.executeJavaScript(source);
  const key = (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };
  const events = ["suspend", "resume", "lock-screen", "unlock-screen"];
  const powerListeners = () => events.map((event) => powerMonitor.listenerCount(event));
  const listenersBefore = powerListeners();
  watchWallpaperActivity(win, powerMonitor,
    (active) => win.webContents.send(PUSH_CHANNELS.onWallpaperActive, { active }),
    (paused) => win.webContents.send(PUSH_CHANNELS.onWallpaperSuspend, { paused }));
  win.webContents.on("console-message", ({ level, message }) => { if (level === "error") messages.push(message); });
  const waitFor = async (name, expression) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const value = await js(expression);
      if (value) return value;
      await new Promise((done) => setTimeout(done, 25));
    }
    throw new Error(`Timed out waiting for ${name}`);
  };
  try {
    await win.loadFile(join(dist, "index.html"));
    await waitFor("themed workbench", `document.querySelector('.main .composer-card')`);
    const shell = await js(`({
      layer: !!document.querySelector('.cw-layer'),
      wallAttr: document.body.hasAttribute('data-we-wallpaper') || document.documentElement.hasAttribute('data-cairn-wallpaper'),
      canvas: getComputedStyle(document.querySelector('.main')).backgroundColor,
      require: typeof window.require, process: typeof window.process, agent: typeof window.agent
    })`);
    check("main workbench retains its opaque theme surface", !shell.layer && !shell.wallAttr && shell.canvas === "rgb(13, 13, 15)", shell);
    check("renderer keeps the preload API and no Node globals", shell.require === "undefined" && shell.process === "undefined" && shell.agent === "object", shell);

    await js(`(() => {
      window.wallpaperActivity = [];
      window.agent.onWallpaperActive(({ active }) => window.wallpaperActivity.push(active ? 'active' : 'inactive'));
      window.agent.onWallpaperSuspend(({ paused }) => window.wallpaperActivity.push(paused ? 'paused' : 'resumed'));
    })()`);
    win.emit("blur");
    win.emit("focus");
    for (const event of events) powerMonitor.emit(event);
    await waitFor("real wallpaper IPC notifications", "window.wallpaperActivity.length >= 6");
    const activity = await js("window.wallpaperActivity");
    check("focus, sleep and lock events traverse Electron IPC", activity.join(",") === "inactive,active,paused,resumed,paused,resumed", activity);

    key(",", [process.platform === "darwin" ? "meta" : "control"]);
    const entry = `[...document.querySelectorAll('.sp-page button')].find((button) => button.textContent.trim() === '打开')`;
    await waitFor("wallpaper settings entry", `Boolean(${entry})`);
    await js(`(${entry}).click()`);
    await waitFor("decoded settings preview", `document.querySelector('.cw-preview img')?.naturalWidth === 12`);
    const settings = await js(`(() => {
      const image = document.querySelector('.cw-preview img');
      return { width: image.naturalWidth, height: image.naturalHeight, src: image.currentSrc,
        settingsBg: getComputedStyle(document.querySelector('.sp-page')).backgroundColor };
    })()`);
    check("settings preview decodes the actual wallpaper under the product CSP", settings.width === 12 && settings.height === 8 &&
      settings.src.startsWith(wallpaperUrl) && settings.settingsBg !== "rgba(0, 0, 0, 0)", settings);
    check("settings preview starts without renderer errors", messages.length === 0, [...messages]);
    await js(`document.querySelector('[data-wallpaper-browse-toggle]').click()`);
    await waitFor("real directory listing", `document.querySelector('.cw-browser-row.file')`);
    await js(`document.querySelector('.cw-browser-row.file').focus()`);
    key("Tab", ["shift"]);
    key("Tab");
    const fileFocused = await js(`document.activeElement.matches('.cw-browser-row.file')`);
    win.webContents.sendInputEvent({ type: "keyDown", keyCode: "Return" });
    win.webContents.sendInputEvent({ type: "char", keyCode: "\r" });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode: "Return" });
    await waitFor("validated wallpaper selection written to settings", `(async () => {
      const value = (await window.agent.getSettings()).wallpaper;
      return value.path === ${JSON.stringify(wallpaperPath)} && value.revision === 1;
    })()`);
    check("keyboard selection validates a real file and writes settings", fileFocused);

    currentPath = null;
    const absent = await netRead(wallpaperUrl);
    check("missing current media yields 404", absent.status === 404);
    await js(`document.querySelector('.cw-preview img').src = ${JSON.stringify(wallpaperUrl + "?unavailable=1")}`);
    const unavailable = await waitFor("wallpaper error feedback", `[...document.querySelectorAll('.cw-settings-actions .ss-static')].find((label) => label.textContent.includes('不可用'))?.textContent.trim()`);
    check("failed image preview is named in settings", unavailable === "文件不可用", unavailable);
    await js(`[...document.querySelectorAll('.cw-settings-actions button')].find((button) => button.textContent.trim() === '清除').click()`);
    await waitFor("clear wallpaper", `!document.querySelector('[data-wallpaper-preview]') &&
      [...document.querySelectorAll('.cw-settings-actions .ss-static')].some((label) => label.textContent.trim() === '未设置')`);
    const cleared = await js("window.agent.getSettings()");
    check("clear updates settings and removes the preview", cleared.wallpaper.kind === "none" && cleared.wallpaper.path === null);
  } catch (error) {
    const activeSettings = await js(`document.querySelector('.sp-page')?.innerText.slice(0, 500)`).catch(() => null);
    throw new Error(`${error.message} (${JSON.stringify({ activeSettings, messages })})`, { cause: error });
  } finally {
    win.destroy();
    const remaining = powerListeners();
    check("closing the window unregisters power listeners", remaining.every((count, index) => count === listenersBefore[index]), remaining);
  }
}

async function checkNativePicker() {
  const win = new BrowserWindow({ width: 520, height: 340 });
  await win.loadURL("about:blank");
  try {
    const start = Date.now();
    const pending = pickWallpaper({
      openDialog: (options) => dialog.showOpenDialog(win, options),
      validate: validateWallpaperFile,
    });
    const close = setTimeout(() => win.close(), 1200);
    let timeout;
    try {
      const result = await Promise.race([
        pending,
        new Promise((done) => { timeout = setTimeout(() => done({ timeout: true }), 8000); }),
      ]);
      check("real native picker remains open and closing its window cancels", result.ok === false && result.canceled === true &&
        Date.now() - start >= 1000, result);
    } finally {
      clearTimeout(close);
      clearTimeout(timeout);
    }
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

async function checkNegativeCsp(builtCsp) {
  currentPath = wallpaperPath;
  const altered = builtCsp.replace(/img-src [^;]+/, (directive) => directive.replace(` ${WALLPAPER_SCHEME}:`, ""));
  const page = join(profile, "blocked.html");
  writeFileSync(page, `<!doctype html><meta http-equiv="Content-Security-Policy" content="${altered}">`);
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  try {
    await win.loadFile(page);
    const result = await win.webContents.executeJavaScript(`new Promise((done) => {
      const image = new Image();
      document.addEventListener('securitypolicyviolation', (event) => done(event.effectiveDirective), { once: true });
      image.onload = () => done('loaded');
      setTimeout(() => done('timeout'), 3000);
      image.src = ${JSON.stringify(wallpaperUrl)};
    })`);
    check("removing the image scheme produces a real CSP violation", result === "img-src", result);
  } finally {
    win.destroy();
  }
}

async function main() {
  await app.whenReady();
  protocol.handle(WALLPAPER_SCHEME, (request) => handleWallpaperRequest(request, async () => currentPath));
  const built = readFileSync(join(dist, "index.html"), "utf8").match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/)?.[1] ?? "";
  check("packaged CSP agrees with the production source", built === CSP_CONTENT);
  const directive = (name) => built.split("; ").find((part) => part.startsWith(name + " "))?.split(" ").slice(1) ?? [];
  const origin = `${WALLPAPER_SCHEME}:`;
  check("wallpaper scheme is allowed only on the intended resource paths",
    directive("img-src").includes(origin) && directive("media-src").includes(origin) && !directive("connect-src").includes(origin));
  check("frame CSP allows only secure website wallpaper", directive("frame-src").join(" ") === "https:", directive("frame-src"));
  const initial = evidenceEnvelope([], renderer, dist);
  try {
    await checkProtocol();
    await checkSettingsAndActivity();
    await checkNegativeCsp(built);
    await checkNativePicker();
  } catch (error) {
    check("wallpaper scenarios complete", false, String(error.stack ?? error));
  }
  const final = evidenceEnvelope(checks, renderer, dist);
  check("current source matches the built renderer throughout capture", initial.buildFresh && final.buildFresh &&
    initial.rendererDigest === final.rendererDigest, final.rendererDigest);
  const file = join(output, "checks.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...final, checks }, null, 2) + "\n");
  const passed = checks.filter(({ ok }) => ok).length;
  console.log(`Electron wallpaper: ${passed}/${checks.length} checks passed`);
  app.exit(passed === checks.length ? 0 : 1);
}

setTimeout(() => { console.error("Wallpaper probe timed out"); app.exit(1); }, 60_000).unref();
main().catch((error) => { console.error(error); app.exit(1); });
