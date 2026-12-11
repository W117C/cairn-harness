// Live ADR 0020/0021 checks against the built renderer and an isolated AgentApi fixture.
const { app, BrowserWindow, nativeTheme } = require("electron");
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { evidenceEnvelope } = require("./lib/renderer-evidence.cjs");
const { scheduleProfileCleanup } = require("./lib/profile-cleanup.cjs");

const profile = mkdtempSync(join(tmpdir(), "cairn-workbench-contract-"));
app.setPath("userData", profile);
app.on("quit", () => scheduleProfileCleanup(profile));
app.on("window-all-closed", () => {});

const renderer = join(__dirname, "../src/renderer");
const dist = resolve(process.env.CAIRN_CONTRACT_DIST ?? join(__dirname, "../dist"));
const output = resolve(process.argv[2] ?? join(profile + "-measurements", "checks.json"));
const viewports = [[1440, 900], [1100, 700], [880, 700]];
const locales = ["zh-CN", "en-US"];
const themes = ["light", "dark"];
const checks = [];
const samples = [];

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

function check(caseId, name, ok, detail) {
  checks.push({ caseId, name, ok: ok === true, detail });
  if (!ok) console.error("FAIL", caseId, name, JSON.stringify(detail));
}

function apiArguments() {
  const src = readFileSync(join(__dirname, "../../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(src.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)?.[1]);
  const start = src.indexOf("export interface AgentApi");
  const api = src.slice(start, src.indexOf("\n}", start));
  const signatures = [...api.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = signatures.map((signature, i) => ({
    name: signature[1],
    isArray: /Promise<[^>]*\[\]/.test(api.slice(signature.index, signatures[i + 1]?.index ?? api.length)),
  }));
  if (!Number.isInteger(version) || !members.length) throw new Error("Cannot load AgentApi fixture");
  return ["--cairn-api-members=" + JSON.stringify(members), "--cairn-protocol-version=" + version, "--cairn-work-status-fixture"];
}

async function runCase(width, height, locale, theme, additionalArguments) {
  const caseId = `${locale}/${theme}/${width}x${height}`;
  nativeTheme.themeSource = theme;
  const win = new BrowserWindow({
    width, height, useContentSize: true, show: false,
    webPreferences: {
      backgroundThrottling: false,
      partition: "workbench-contract-" + caseId,
      preload: join(__dirname, "ui-gallery-preload.cjs"),
      additionalArguments: [...additionalArguments, "--cairn-theme=" + theme],
    },
  });
  const errors = [];
  win.webContents.on("console-message", (d) => { if (d.level === "error") errors.push(d.message); });
  const js = (source) => win.webContents.executeJavaScript(source);
  const waitFor = async (source, description) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (await js(source)) return;
      await pause(25);
    }
    throw new Error("Timed out waiting for " + description);
  };
  const click = async (selector) => {
    const target = JSON.stringify(selector);
    const point = await js(`(() => {
      const element = document.querySelector(${target});
      const rect = element?.getBoundingClientRect();
      if (!rect?.width || !rect.height) return null;
      return { x: Math.round(rect.x + rect.width/2), y: Math.round(rect.y + rect.height/2) };
    })()`);
    if (point === null) throw new Error("Missing visible control " + selector);
    win.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
    win.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
  };
  const key = (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
  };

  try {
    await win.loadFile(join(dist, "index.html"));
    await waitFor(`document.querySelector('.session') && document.querySelector('.composer-card') &&
      document.documentElement.dataset.theme === ${JSON.stringify(theme)}`, "workbench and theme");
    if (locale === "en-US") {
      key(",", [process.platform === "darwin" ? "meta" : "control"]);
      await waitFor(`document.querySelector('[role="radio"][aria-label="English"]')`, "English setting");
      await click('[role="radio"][aria-label="English"]');
      await waitFor(`document.documentElement.lang === 'en-US'`, "English locale");
      key("Escape");
      await waitFor(`!document.querySelector('.sp-page')`, "settings dismissal");
    }
    const home = await js(`(() => {
      const root = document.documentElement;
      const paint = (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor;
      const token = (name) => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'hsl(var(' + name + '))';
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      };
      return {
        locale: root.lang, theme: root.dataset.theme, colorScheme: getComputedStyle(root).colorScheme,
        newLabel: document.querySelector('[data-row="new"] .app-rail-label')?.textContent.trim(),
        viewport: [innerWidth, innerHeight], scrollWidth: root.scrollWidth,
        canvas: paint('.main'), canvasToken: token('--shell-canvas'),
        sidebar: paint('.side-wrap'), sidebarToken: token('--shell-sidebar'),
        composer: paint('.composer-card'), composerToken: token('--bg-000'),
        composerRadius: getComputedStyle(document.querySelector('.composer-card')).borderRadius,
        archivedStylesActive: document.body.hasAttribute('data-dsh-claude-style') ||
          getComputedStyle(root).getPropertyValue('--cairn-cds-scope').trim() !== '',
      };
    })()`);
    check(caseId, "viewport", home.viewport[0] === width && home.viewport[1] === height && home.scrollWidth <= width, home.viewport);
    check(caseId, "locale and color scheme", home.locale === locale && home.theme === theme && home.colorScheme === theme &&
      home.newLabel === (locale === "en-US" ? "New" : "新任务"), { locale: home.locale, label: home.newLabel, theme: home.theme, colorScheme: home.colorScheme });
    check(caseId, "painted surfaces", home.canvas === home.canvasToken && home.sidebar === home.sidebarToken &&
      home.composer === home.composerToken && home.canvas !== home.sidebar && home.composerRadius === "14px", home);
    check(caseId, "archived styles are absent from the live build", home.archivedStylesActive === false, home.archivedStylesActive);

    await click(".session");
    await waitFor(`document.querySelector('[data-workbench-changes]') && document.querySelector('.row.assistant')`, "session transcript");
    const header = await js(`({
      buttons: [...document.querySelectorAll('.sh-quick-group > button')].map(
        el => el.dataset.headerQuick || (el.dataset.workbenchToolsTrigger === 'true' ? 'more' : null)),
      open: document.querySelector('[data-header-quick="inspector"]').getAttribute('aria-pressed')
    })`);
    check(caseId, "desktop header", header.buttons.join(",") === "changes,terminal,inspector,more" && header.open === "false", header);

    await click('[data-workbench-changes]');
    await waitFor(`document.querySelector('[data-header-quick="inspector"]')?.getAttribute('aria-pressed') === 'true' &&
      document.querySelector('[data-right-tab-active="changes"]')`, "changes inspector");
    await pause(420);
    const inspector = await js(`({
      mainWidth: document.querySelector('.main').getBoundingClientRect().width,
      tabs: [...document.querySelectorAll('[data-right-tab]')].map(el => el.dataset.rightTab),
      tablists: [...document.querySelectorAll('[role="tablist"]')].filter(el => el.querySelector('[data-right-tab]')).length,
      inspectorCount: document.querySelectorAll('[data-right-tab-active]').length,
      active: document.querySelector('[data-right-tab-active]').dataset.rightTabActive,
      overlay: !!document.querySelector('[data-inspector-overlay]'),
      scrollWidth: document.documentElement.scrollWidth,
    })`);
    check(caseId, "single inspector and fixed tabs", inspector.tabs.join(",") === "changes,files,browser" &&
      inspector.tablists === 1 && inspector.inspectorCount === 1 && inspector.active === "changes", inspector);
    check(caseId, "center width and no horizontal overflow", inspector.mainWidth >= 519.5 && inspector.scrollWidth <= width, inspector);

    await js(`window.__cairnPushAsk({ askId: 'workbench-contract', sessionId: 's1', tool: 'run_shell',
      args: { command: 'pnpm test' }, reason: 'Isolated renderer fixture', risk: 'high' })`);
    await waitFor(`document.querySelector('[data-gate="approval"]')`, "approval card");
    const gate = await js(`({
      gates: document.querySelectorAll('.zone-gate [data-gate]').length,
      progress: document.querySelectorAll('[data-work-progress-strip]').length,
      choices: document.querySelectorAll('[data-gate="approval"] [role="radio"]').length,
      title: document.querySelector('[data-gate="approval"] h3')?.textContent.trim(),
    })`);
    check(caseId, "command deck while awaiting approval", gate.gates === 1 && gate.progress <= 1 &&
      gate.choices === 3 && gate.title === (locale === "en-US" ? "Run command" : "运行命令"), gate);
    samples.push({ caseId, home, header, inspector, gate });
  } catch (error) {
    check(caseId, "scenario completes", false, String(error.stack ?? error));
  } finally {
    check(caseId, "no renderer errors", errors.length === 0, errors);
      if (!win.isDestroyed()) win.destroy();
  }
}

async function main() {
  await app.whenReady();
  const initial = evidenceEnvelope([], renderer, dist);
  const additions = apiArguments();
  for (const [width, height] of viewports) {
    for (const locale of locales) {
      for (const theme of themes) await runCase(width, height, locale, theme, additions);
    }
  }
  check("build", "source matches build generation", initial.buildFresh, initial.rendererDigest);
  const final = evidenceEnvelope(checks, renderer, dist);
  check("build", "source unchanged during capture", final.rendererDigest === initial.rendererDigest, final.rendererDigest);
  check("matrix", "all viewport, locale and theme combinations completed", samples.length === viewports.length * locales.length * themes.length, samples.map(({ caseId }) => caseId));
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, JSON.stringify({ ...final, checks, samples }, null, 2) + "\n");
  const passed = checks.filter(({ ok }) => ok).length;
  console.log(`Electron: ${samples.length}/12 cases, ${passed}/${checks.length} checks passed`);
  app.exit(passed === checks.length ? 0 : 1);
}

setTimeout(() => { console.error("Workbench contract timed out"); app.exit(1); }, 120_000).unref();
main().catch((error) => { console.error(error); app.exit(1); });
