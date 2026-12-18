// 方案模式「agent 自判」契约的真实 renderer 冒烟（2026-11-03 业主撤掉用户武装面后改写）：
//   ① 输入区没有任何「方案」开关（.plan-ctl 与其 aria 标签都不存在）；
//   ② 首页发送的 RunRequest 不带 planRequired（是否先出方案由 agent 自判，不由 UI 武装）。
// 核心方案门语义（propose_plan → 写禁 → 批准）由 tests/plan-required.test.ts 与
// apps/desktop/tests/plan-mode-wiring.test.ts 覆盖；这里只验 UI 这一跳没有回来。
const { app, BrowserWindow, nativeTheme } = require("electron");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");

const profile = mkdtempSync(join(tmpdir(), "cairn-plan-profile-"));
app.setPath("userData", profile);
nativeTheme.themeSource = "light";
app.on("quit", () => { rmSync(profile, { recursive: true, force: true }); });
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "cairn-plan-"));
mkdirSync(out, { recursive: true });

async function main() {
  await app.whenReady();
  const protocol = readFileSync(join(__dirname, "../../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((s, i) => ({
    name: s[1],
    isArray: /Promise<[^>]*\[\]/.test(body.slice(s.index, starts[i + 1]?.index ?? body.length)),
  }));
  const win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: {
      preload: join(__dirname, "ui-gallery-preload.cjs"),
      additionalArguments: ["--cairn-api-members=" + JSON.stringify(members), "--cairn-protocol-version=" + version],
    },
  });
  const errors = [];
  win.webContents.on("console-message", (_e, level, message) => { if (level >= 2) errors.push(message); });
  await win.loadFile(join(__dirname, "../dist/index.html"));
  const js = (source) => win.webContents.executeJavaScript(source);
  const read = (source) => js(`(() => { ${source} })()`);
  const wait = (ms = 400) => new Promise((r) => setTimeout(r, ms));
  const waitFor = async (source, label, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await js(source)) return; await wait(80); }
    throw new Error("等待超时：" + label);
  };
  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`); };
  const setText = (value) => js(`(() => {
    const el = document.querySelector(".row2 textarea") ?? document.querySelector(".composer-card textarea");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);

  await waitFor(`!!document.querySelector('.composer-card textarea')`, "composer");
  const arming = await read(`return {
    ctl: document.querySelectorAll('.plan-ctl').length,
    labeled: [...document.querySelectorAll('button')].filter((b) => (b.getAttribute('aria-label') ?? '').includes('方案') || b.textContent?.trim() === '方案').length,
  };`);
  check("输入区没有用户「方案」开关（agent 自判，UI 不再武装）", arming.ctl === 0 && arming.labeled === 0, arming);

  await setText("plan probe one");
  await wait(120);
  await js(`(document.querySelector('.composer-card textarea') ?? document.querySelector('.row2 textarea')).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))`);
  await waitFor(`window.__cairnRuns().length >= 1`, "first run request");
  const runs = await read(`return window.__cairnRuns();`);
  check("首页发送的 RunRequest 不带 planRequired（未由 UI 武装）", runs.length >= 1 && runs[0].planRequired === undefined, runs.slice(0, 2));
  const img = await win.webContents.capturePage();
  writeFileSync(join(out, "01-composer-no-plan-toggle.png"), img.toPNG());
  check("渲染过程无控制台错误", errors.length === 0, errors);

  writeFileSync(join(out, "checks.json"), JSON.stringify(checks, null, 2));
  console.log(`截图与读数：${out}\n隔离测试配置：${profile}`);
  app.exit(checks.every((c) => c.ok) ? 0 : 1);
}

const watchdog = setTimeout(() => { console.error("plan-mode-smoke: 超时"); app.exit(1); }, 45_000);
watchdog.unref();
main().catch((err) => { console.error(err); app.exit(1); });
