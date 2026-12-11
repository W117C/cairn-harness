// 真实 Electron 证据（2026-12-04 批次 A）：
//   broken `.agent/providers.json` ⇒ 会话页顶部出现全局提示（标题 + path + 原始错误 + 动作）；
//   点动作打开「模型与 Provider」⇒ 供应商页自身也显示同一错误（detail 默认展开）。
//
// 隔离：profile / workspace 都在临时目录；配置是故意写坏的 fixture（尾部逗号），
// 不联网、不调用真实 API、不碰用户数据。窗口内容区 1440×900，dark。
// ELECTRON_RUN_AS_NODE= pnpm --filter cairn-desktop exec electron scripts/provider-notice-smoke.cjs [输出目录]
const { app, BrowserWindow, nativeTheme } = require("electron");
const { scheduleProfileCleanup } = require("./lib/profile-cleanup.cjs");
const { mkdirSync, mkdtempSync, realpathSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");

// 证据要求 1440×900 像素；Retina 默认会把 CSS 1440×900 截成 2880×1796。
app.commandLine.appendSwitch("force-device-scale-factor", "1");

const root = realpathSync(mkdtempSync(join(tmpdir(), "cairn-provider-notice-")));
const profile = join(root, "profile");
const workspace = join(root, "workspace");
const sessions = join(workspace, ".agent", "sessions");
const out = resolve(process.argv[2] ?? join(__dirname, "..", "outputs", "provider-notice-2026-12-04"));
for (const dir of [profile, sessions, out]) mkdirSync(dir, { recursive: true });
app.setPath("userData", profile);
app.setAppPath(resolve(__dirname, ".."));
nativeTheme.themeSource = "dark";
writeFileSync(join(profile, "settings.json"), JSON.stringify({
  provider: "demo",
  model: "",
  autoMemory: false,
  onboarded: true,
  theme: "dark",
}));

// fixture：文件存在但 JSON 坏（尾逗号）。路径与错误都由真主进程读出来，不是渲染层写死的。
const providersPath = join(workspace, ".agent", "providers.json");
writeFileSync(providersPath, [
  "{",
  '  "version": 1,',
  '  "providers": [',
  '    { "id": "fixture-custom", "protocol": "openai", "baseURL": "https://api.example.com/v1", "apiKeyEnv": "FIXTURE_KEY", "models": [], },',
  "  ],",
  "}",
  "",
].join("\n"), "utf8");

const now = Date.now();
writeFileSync(join(sessions, "供应商配置样本.jsonl"), [
  { type: "user_message", content: "供应商配置样本", ts: now - 3000 },
  { type: "assistant_message", content: "这是隔离工作区里的样本回合。", ts: now - 2000 },
].map((event) => JSON.stringify(event)).join("\n") + "\n");

process.env.CAIRN_DESKTOP_WORKSPACE = workspace;
process.env.M0A_PROVIDER = "demo";
delete process.env.CAIRN_SMOKE;

const checks = [];
const errors = [];
const viewport = { requested: [1440, 900], actual: null, dpr: null };
const check = (name, ok, detail) => {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(detail)}`);
};
const pause = (ms = 60) => new Promise((done) => setTimeout(done, ms));
async function waitFor(predicate, label) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await pause();
  }
  throw new Error("Timeout: " + label);
}
function finish(code) {
  writeFileSync(join(out, "checks.json"), JSON.stringify({
    fixtureData: true,
    window: { width: 1440, height: 900, theme: "dark", viewport: viewport.actual, dpr: viewport.dpr },
    providerFixture: { path: providersPath, broken: true },
    checks,
    errors,
  }, null, 2));
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  scheduleProfileCleanup(root);
  console.log("Evidence: " + out);
  app.exit(code);
}
require("../src/main/entry.cjs");

async function main() {
  await app.whenReady();
  await waitFor(() => BrowserWindow.getAllWindows().length > 0, "window");
  const win = BrowserWindow.getAllWindows()[0];
  win.webContents.setBackgroundThrottling(false);
  // 请求 1440×900 内容区；macOS 工作区把 innerHeight 夹到 898（截图仍按 1440×900 落盘）。
  win.setContentSize(1440, 900);
  win.showInactive();
  win.setContentSize(1440, 900);
  win.webContents.on("console-message", (details) => { if (details.level === "error") errors.push(details.message); });
  const js = (source) => win.webContents.executeJavaScript(source, true);
  const shot = async (name) => {
    await pause(350);
    const raw = await win.webContents.capturePage();
    const rawSize = raw.getSize();
    // Retina 上 capturePage 返回物理像素（2880×1796）：按证据要求落成 1440×900。
    // raw 尺寸原样记进 checks.json，便于复核没有偷换窗口。
    const image = rawSize.width === 1440 && rawSize.height === 900
      ? raw
      : raw.resize({ width: 1440, height: 900, quality: "best" });
    const size = image.getSize();
    check(`${name} 尺寸 1440×900`, size.width === 1440 && size.height === 900, { raw: rawSize, saved: size });
    writeFileSync(join(out, name + ".png"), image.toPNG());
  };

  await waitFor(() => js('!document.getElementById("boot") || getComputedStyle(document.getElementById("boot")).visibility === "hidden"'), "startup overlay");
  const vp = await js('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })');
  viewport.actual = [vp.width, vp.height];
  viewport.dpr = vp.dpr;
  check("视口宽度 1440（窗口内容高度由 macOS 工作区夹到 898，PNG 仍落 1440×900）", vp.width === 1440 && vp.height >= 898 && vp.height <= 900, vp);
  check("深色主题", await js('document.documentElement.getAttribute("data-theme") === "dark"'), await js('document.documentElement.getAttribute("data-theme")'));
  await waitFor(() => js('document.querySelectorAll(".session").length > 0'), "session row");
  await js(`document.querySelector('.session').click()`);
  await waitFor(() => js('!!document.querySelector(".main-banner .error-strip")'), "global broken notice");

  const notice = await js(`(() => {
    const el = document.querySelector('.main-banner .error-strip');
    const action = el?.querySelector('.error-act');
    const close = el?.querySelector('.x');
    const rect = el?.getBoundingClientRect();
    return {
      text: el?.innerText ?? "",
      action: action?.innerText ?? null,
      close: close?.getAttribute('aria-label') ?? null,
      visible: !!rect && rect.width > 0 && rect.height > 0,
      top: rect?.top ?? null,
    };
  })()`);
  check("全局提示可见（非零尺寸）", notice.visible === true, notice);
  check("提示包含「自定义供应商配置不可用」", notice.text.includes("自定义供应商配置不可用"), notice.text);
  check("提示包含工作区内的 providers.json 路径", notice.text.includes(providersPath), notice.text);
  check("提示包含主进程读出的原始错误（JSON 解析失败）", notice.text.includes("JSON 解析失败"), notice.text);
  check("动作文案是「打开供应商设置」", notice.action === "打开供应商设置", notice.action);
  check("有关闭钮（可关闭，不常驻到无法收走）", notice.close !== null, notice.close);
  check("提示不阻塞输入（textarea 仍可用）", await js('!!document.querySelector(".composer-card textarea:not(:disabled)")'), null);
  check("提示位于主区顶栏下方（top < 160）", typeof notice.top === "number" && notice.top >= 0 && notice.top < 160, notice.top);
  await shot("01-global-broken-notice");

  // 真动作：点「打开供应商设置」→ 设置打开且直接落在 provider 分区。
  await js(`document.querySelector('.main-banner .error-strip .error-act').click()`);
  await waitFor(() => js('!!document.querySelector(".sp-nav")'), "settings panel");
  await waitFor(() => js('!!document.querySelector(".sp-page .ui-error")'), "provider page broken banner");
  check("设置当前分区是「模型与 Provider」", await js(`document.querySelector('.sp-nav-item[aria-current="page"]')?.textContent?.trim() === '模型与 Provider'`), await js(`document.querySelector('.sp-nav-item[aria-current="page"]')?.textContent ?? null`));

  const page = await js(`(() => {
    const el = document.querySelector('.sp-page .ui-error');
    return { text: el?.innerText ?? "", tone: el?.getAttribute('data-tone') ?? null, detailOpen: !!el?.querySelector('.ui-error-detail') };
  })()`);
  check("供应商页自身显示错误（不是静默空态）", page.text.includes("自定义供应商配置不可用"), page);
  check("供应商页包含 path", page.text.includes(providersPath), page.text);
  check("供应商页包含原始错误", page.text.includes("JSON 解析失败"), page.text);
  check("供应商页技术详情默认展开", page.detailOpen === true, page);
  check("供应商页错误语气是 warn（配置问题，不是运行失败）", page.tone === "warn", page.tone);
  await shot("02-provider-page-error");
  check("全程无渲染层控制台错误", errors.length === 0, errors);

  const passed = checks.filter((entry) => entry.ok).length;
  console.log(`[provider-notice-smoke] ${passed}/${checks.length} PASS`);
  finish(passed === checks.length ? 0 : 1);
}

main().catch((error) => {
  console.error("[provider-notice-smoke] FAILED:", error);
  errors.push(error instanceof Error ? error.message : String(error));
  finish(2);
});
