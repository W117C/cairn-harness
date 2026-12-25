// 用真实 renderer + 合成 AgentApi 验证布局；不运行模型，不使用或清空产品用户数据。
// 先 pnpm --filter cairn-desktop build，再 pnpm --filter cairn-desktop exec electron scripts/layout-smoke.cjs [输出目录]
const { app, BrowserWindow, nativeTheme } = require("electron");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");

const profile = mkdtempSync(join(tmpdir(), "cairn-layout-profile-"));
app.setPath("userData", profile);
nativeTheme.themeSource = "light";
app.on("quit", () => { rmSync(profile, { recursive: true, force: true }); });
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "cairn-layout-"));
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
      additionalArguments: ["--cairn-api-members=" + JSON.stringify(members), "--cairn-protocol-version=" + version, "--cairn-steer-fixture"],
    },
  });
  const errors = [];
  win.webContents.on("console-message", (details) => { if (details.level === "error") errors.push(details.message); });
  const js = (source) => win.webContents.executeJavaScript(source);
  const pause = () => new Promise((r) => setTimeout(r, 350));
  const shot = async (name) => { await pause(); writeFileSync(join(out, name + ".png"), (await win.webContents.capturePage()).toPNG()); };
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });
  await win.loadFile(join(__dirname, "../dist/index.html"));
  await pause();
  const searchClosed = await js(`(() => ({
    row: document.querySelectorAll('.side-search').length,
    toggle: !!document.querySelector('[data-sidebar-search-toggle]'),
    title: document.querySelector('[data-sidebar-search-toggle]')?.getAttribute('title') ?? '',
    ariaLabel: document.querySelector('[data-sidebar-search-toggle]')?.getAttribute('aria-label') ?? '',
  }))()`);
  check(
    "侧栏默认只保留会话搜索入口，不常驻搜索框",
    searchClosed.row === 0 && searchClosed.toggle && searchClosed.title === "搜索会话" && searchClosed.ariaLabel === "搜索会话",
    searchClosed,
  );
  await js(`document.querySelector('[data-sidebar-search-toggle]')?.click()`);
  await pause();
  const searchExpanded = await js(`(() => ({
    row: document.querySelectorAll('.side-search').length,
    focused: document.activeElement?.classList.contains('side-search-input') ?? false,
  }))()`);
  check("点击搜索入口后展开并自动聚焦输入框", searchExpanded.row === 1 && searchExpanded.focused, searchExpanded);
  await shot("01b-search-open");
  await js(`document.querySelector('.side-search-input')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await pause();
  const searchDismissed = await js(`(() => ({
    row: document.querySelectorAll('.side-search').length,
    focused: document.activeElement?.hasAttribute('data-sidebar-search-toggle') ?? false,
  }))()`);
  check("空搜索再按 Esc 收起，并把焦点还给搜索入口", searchDismissed.row === 0 && searchDismissed.focused, searchDismissed);
  const quickStarts = await js(`(() => ({
    rows: document.querySelectorAll('.start').length,
    numbers: document.querySelectorAll('.start-n').length,
  }))()`);
  check("空态建议保持无编号行", quickStarts.rows > 0 && quickStarts.numbers === 0, quickStarts);
  await shot("01-home");
  const home = await js(`(() => {
    const h = document.querySelector('.empty-greet').getBoundingClientRect();
    const c = document.querySelector('.composer-card').getBoundingClientRect();
    const fs = (el) => (el ? parseFloat(getComputedStyle(el).fontSize) : 0);
    const greet = document.querySelector('.empty-greet');
    const ta = document.querySelector('.composer-card textarea');
    // 首页可见文字里字号最大的一档归谁（装饰性问候 vs 可操作的输入区）
    let loudest = { t: null, px: 0 };
    let loudestEl = null;
    for (const el of document.querySelectorAll('.main *, .main')) {
      const r = el.getBoundingClientRect();
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0);
      if (!own || r.width < 2 || r.height < 2) continue;
      const px = fs(el);
      if (px > loudest.px) { loudest = { t: (el.className || el.tagName).toString().slice(0, 24), px }; loudestEl = el; }
    }
    const icon = getComputedStyle(document.querySelector('.app-rail-item .lucide'));
    return { iconSize: icon.width, iconStroke: icon.strokeWidth, greetPx: fs(greet), taPx: fs(ta), loudest,
      loudestInGreet: !!(loudestEl && greet.contains(loudestEl)),
      headingCenter: h.left + h.width / 2, composerCenter: c.left + c.width / 2,
      cardHeight: Math.round(c.height), cardWidth: Math.round(c.width), headingLeft: h.left, composerLeft: c.left,
      // 2026-12-18：设置入口早已从侧栏页脚搬到全局左轨底部（AccountMenu 头像）。旧断言找
      // .app-rail-settings（源码里不存在）⇒ 恒红。现在钉的是「唯一入口 + 不复制」。
      railAvatars: document.querySelectorAll('.app-rail .avatar').length,
      railSettings: document.querySelector('.app-rail .avatar')?.getAttribute('aria-label') ?? null,
      sideAvatars: document.querySelectorAll('.side .avatar').length,
      canvas: getComputedStyle(document.body).backgroundColor,
      radius: getComputedStyle(document.querySelector('.composer-card')).borderRadius,
      upstream: document.body.hasAttribute('data-dsh-claude-style') };
  })()`);
  // 2026-12-18（业主「首页也要优化」，对照 Claude 桌面端）：首页回摆成居中的衬线 hero 大字。
  // 上一版「标题与输入卡左缘对齐」属于左对齐旧版式，已随设计改版作废。新契约：
  // hero 与输入卡同轴居中。
  check("首页 hero 与输入卡同轴居中（中心差 ≤ 24px）", Math.abs(home.headingCenter - home.composerCenter) <= 24, home);
  check(
    "设置入口只在能力轨（头像），侧栏页脚不再复制一枚",
    home.railAvatars === 1 && home.railSettings === "设置、外观与用量" && home.sideAvatars === 0,
    home,
  );
  check(
    "首页 36px 大字只归 hero（≤ 输入正文 2.4 倍），输入正文 16px",
    home.greetPx === 36 && home.loudestInGreet && home.taPx === 16 && home.greetPx / home.taPx <= 2.4,
    home,
  );
  check("导航图标使用 18px 与 1.75px 描边", home.iconSize === "18px" && home.iconStroke === "1.75px", home);
  check("已加载上游 Claude 主题与输入卡样式", home.upstream && home.canvas === "rgb(255, 255, 255)" && home.radius === "18px" && home.cardHeight === 144 && home.cardWidth === 672, home);
  win.setContentSize(880, 700);
  await shot("01c-narrow-home");
  const narrowHero = await js(`(() => {
    const el = document.querySelector(".empty-greet");
    const style = getComputedStyle(el);
    return { width: innerWidth, font: style.fontSize, height: el.offsetHeight, line: parseFloat(style.lineHeight) };
  })()`);
  check("880px 默认首页问候使用紧凑档且没有孤行", narrowHero.width === 880 &&
    narrowHero.font === "32px" && narrowHero.height <= Math.ceil(narrowHero.line), narrowHero);
  const narrowHome = await js(`(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const label = document.querySelector('.empty-chip span');
    const card = rect('.composer-card');
    return {
      sidebar: rect('.side-wrap').right, toolbar: rect('.tb-left').right,
      labelWidth: label.clientWidth, textWidth: label.scrollWidth,
      starts: [...document.querySelectorAll('.start')].map(el => {
        const r = el.getBoundingClientRect();
        return { offset: (r.left + r.right - card.left - card.right) / 2, height: r.height };
      }),
    };
  })()`);
  check("窄窗标题栏与展开的侧栏对齐", narrowHome.sidebar > 0 && Math.abs(narrowHome.sidebar - narrowHome.toolbar) <= 1, narrowHome);
  check("窄窗默认保存位置完整可读", narrowHome.textWidth > 0 && narrowHome.labelWidth >= narrowHome.textWidth, narrowHome);
  check("三条建议与输入框同轴，点击高度至少 40px", narrowHome.starts.length === 3 &&
    narrowHome.starts.every(r => Math.abs(r.offset) <= 1 && r.height >= 40), narrowHome.starts);
  win.setContentSize(1440, 900);
  await pause();
  await js("document.querySelector('.session').click()");
  for (let i = 0; i < 30 && !await js("!!document.querySelector('.row.assistant .md-body')"); i++) await pause();
  check("会话正文完成挂载", await js("!!document.querySelector('.row.assistant .md-body')"));
  await shot("02-session");
  check("已完成的改动只显示一张可操作的交付卡", await js(`document.querySelectorAll('.changes-card .changes-head').length === 1 &&
    !document.querySelector('.turn-diff-chips')`));
  const defaultShell = await js(`(() => {
    const inspector = document.querySelector('.inspector-col');
    const composer = document.querySelector('.composer-card').getBoundingClientRect();
    return {
      inspectorWidth: inspector?.getBoundingClientRect().width ?? -1,
      inspectorInert: inspector?.hasAttribute('inert') ?? false,
      pluginStrip: document.querySelectorAll('.plugin-strip').length,
      composerWidth: Math.round(composer.width), composerHeight: Math.round(composer.height),
    };
  })()`);
  check(
    "1440 首次进会话保持专注两栏，插件命令不常驻",
    defaultShell.inspectorWidth < 1 && defaultShell.inspectorInert && defaultShell.pluginStrip === 0 && defaultShell.composerWidth === 768 && defaultShell.composerHeight === 44,
    defaultShell,
  );
  await js(`window.dispatchEvent(new KeyboardEvent("keydown", { key: "i", code: "KeyI", metaKey: true, altKey: true, bubbles: true }))`);
  await pause();
  const inspectorOverview = await js(`(() => ({
    open: !document.querySelector('.inspector-col')?.hasAttribute('inert'),
    toolbarTitles: document.querySelectorAll('.tb-title').length,
    toolbarTitle: document.querySelector('.tb-title')?.textContent?.trim() ?? '',
    // 2026-12-18：检查器已没有「概览」面板（旧断言找 .isp-ov-* 永远为空，红的是尺子不是产品）。
    // 现在钉的是同一件事的两半：顶栏只留一个会话名，且检查器**没有**重复一份会话名。
    sessionNames: document.querySelectorAll('.tb-title').length,
    inspectorNames: document.querySelectorAll('.inspector-col .s-title, .inspector-col .tb-title').length,
  }))()`);
  check(
    "顶栏只有一个会话名，检查器不重复一份",
    inspectorOverview.open && inspectorOverview.toolbarTitles === 1 && inspectorOverview.toolbarTitle !== "" && inspectorOverview.inspectorNames === 0,
    inspectorOverview,
  );
  await shot("02b-inspector-overview");
  // 任务窗格要有真实在跑的 worker，运行色才有真消费者可量（fixture 里 worker-demo 已收尾，
  // 另有一条 worker-live 停在 running）。先开窗格再量，避免量到不存在的元素。
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", code: "KeyT", metaKey: true, shiftKey: true, bubbles: true }))');
  await pause();
  // 运行黄的可读性（第 903 页）：旧断言量的是概览 chip（.isp-ov-status），那个面板已撤，
  // 同一档色现在落在任务窗格的运行圆点（.wk-dot.running）上——它是一枚 aria-hidden 的图标
  // （状态词「运行中」另有文字 chip 承担），所以按 WCAG 1.4.11 非文本对比 3:1 判，不套 4.5:1 文本档。
  // 量不到元素就算未证（present:false ⇒ 红）。
  const runChip = await js(`(() => {
    const el = document.querySelector('.wk-dot.running');
    if (!el) return { present: false };
    const cs = getComputedStyle(el);
    // 现代 Chromium 对 CDS token 返回 \`color(srgb 1 1 1)\`（0..1 浮点），旧正则会把三个 1
    // 当成 1/255 的近黑色 ⇒ 底色算错、比值虚高/虚低。两种语法都要认。
    const rgba = (s) => {
      const cs = s.match(/^color\\(srgb ([\\d.]+) ([\\d.]+) ([\\d.]+)(?: \\/ ([\\d.]+))?\\)$/);
      if (cs) return { c: [+cs[1] * 255, +cs[2] * 255, +cs[3] * 255], a: cs[4] === undefined ? 1 : +cs[4] };
      const m = s.match(/[\\d.]+/g);
      if (!m) return null;
      return { c: m.slice(0, 3).map(Number), a: m.length > 3 ? Number(m[3]) : 1 };
    };
    const lum = (rgb) => { const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const fgStr = cs.color;
    const size = cs.fontSize;
    const fg = rgba(fgStr);
    const chip = rgba(cs.backgroundColor) || { c: [255, 255, 255], a: 0 };
    let host = { c: [255, 255, 255], a: 1 };
    for (let n = el.parentElement; n; n = n.parentElement) {
      const h = rgba(getComputedStyle(n).backgroundColor);
      if (h && h.a > 0.99) { host = h; break; }
    }
    const bg = chip.c.map((v, i) => v * chip.a + host.c[i] * (1 - chip.a));
    const lf = lum(fg.c), lb = lum(bg);
    const ratio = +(((Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05))).toFixed(2);
    return { present: true, ratio, fg: fgStr, bg: bg.map((v) => Math.round(v)).join(','), size, host: host.c.join(',') };
  })()`);
  check(
    "运行黄图标在它的真实底色上过 AA 非文本 3:1",
    runChip.present === true && runChip.ratio >= 3 && runChip.fg === "rgb(162, 89, 5)",
    runChip,
  );
  // 收起任务窗格再量检查器：窗格打开时检查器内容让位（data-panes-open），Tab 不在场。
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: "t", code: "KeyT", metaKey: true, shiftKey: true, bubbles: true }))');
  await pause();
  await js(`(() => {
    const current = document.querySelector('.isp-tab[aria-selected="true"]');
    current?.focus();
    current?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', code: 'ArrowRight', bubbles: true, cancelable: true }));
  })()`);
  await pause();
  const inspectorTabState = await js(`(() => ({
    selected: document.querySelector('.isp-tab[aria-selected="true"]')?.textContent?.trim() ?? '',
    focused: document.activeElement?.classList.contains('isp-tab') ? document.activeElement.textContent?.trim() ?? '' : '',
    panel: document.querySelector('[role="tabpanel"]')?.getAttribute('aria-labelledby') ?? '',
    rovingStops: document.querySelectorAll('.isp-tab[tabindex="0"]').length,
  }))()`);
  check(
    "检查器方向键切 Tab，焦点与面板语义同步，只保留一个 Tab 停点",
    // 不钉具体 Tab 名：可用 Tab 随事件流变化，钉死名字等于把夹具当契约。
    inspectorTabState.selected !== "" && inspectorTabState.selected === inspectorTabState.focused
      && inspectorTabState.panel !== "" && inspectorTabState.rovingStops === 1,
    inspectorTabState,
  );
  await shot("02c-inspector-changes");
  const row = await js(`(() => {
    const r = document.querySelector('.session').getBoundingClientRect();
    const t = document.querySelector('.s-title').getBoundingClientRect();
    return { rowWidth: r.width, titleWidth: t.width };
  })()`);
  check("侧栏任务名获得至少六成行宽", row.titleWidth >= row.rowWidth * .6, row);

  // 用户气泡、工具组、正文和交付卡共享阅读列右缘。
  const turnEdges = await js(`(() => {
    const right = (sel) => { const el = document.querySelector(sel); return el ? Math.round(el.getBoundingClientRect().right) : -1; };
    return {
      assistant: right('.row.assistant'), prose: right('.row.assistant .md-body'),
      think: right('.row.think'), tools: right('.toolcluster'),
      card: right('.changes-card'), footer: right('.assistant-footer'),
      user: right('.row.user .t'), reading: right('.reading'), composer: right('.composer-card'),
    };
  })()`);
  const bandRights = [turnEdges.assistant, turnEdges.prose, turnEdges.think, turnEdges.tools, turnEdges.card, turnEdges.footer].filter((v) => v > 0);
  check(
    "一轮 = 一条列：助手行/正文/过程带/交付卡/署名条共用同一右缘，用户行仍贴列右",
    bandRights.length >= 4 && bandRights.every((v) => Math.abs(v - bandRights[0]) <= 1) && Math.abs(turnEdges.user - bandRights[0]) <= 1 && turnEdges.reading - turnEdges.user === 16 && Math.abs(turnEdges.composer - turnEdges.reading) <= 1,
    { ...turnEdges, bands: bandRights },
  );
  await win.setContentSize(880, 700);
  await shot("03-narrow");
  const narrow = await js(`(() => {
    const c = document.querySelector('.composer-card').getBoundingClientRect();
    return { left: c.left, right: c.right, viewport: innerWidth, overflow: document.documentElement.scrollWidth > innerWidth };
  })()`);
  check("窄窗输入框完整可见，页面无横向溢出", !narrow.overflow && narrow.left >= 0 && narrow.right <= narrow.viewport, narrow);
  nativeTheme.themeSource = "dark";
  await shot("04-dark");
  const dark = await js(`({ canvas: getComputedStyle(document.body).backgroundColor, link: getComputedStyle(document.querySelector('.md-body a')).color })`);
  check("暗色桌面画布与 Markdown 链接配色", dark.canvas === "rgb(25, 25, 25)" && dark.link === "rgb(138, 180, 248)", dark);
  await win.setContentSize(1440, 900);
  nativeTheme.themeSource = "light";
  // 挂住模拟请求，分开核对发出、首条事件到达、写文件和结束四个时刻。
  await js(`(() => {
    const input = document.querySelector("textarea[data-composer-input]");
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, "修改第二个文件");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
  await pause();
  await js('document.querySelector(".send-btn").click()');
  await pause();
  check("新一轮首条事件到达前仍保留上一轮交付卡", await js(`!!document.querySelector('.send-btn.stop') &&
    !!document.querySelector('.changes-card') && !document.querySelector('.turn-diff-chips')`));
  await js(`(() => {
    const push = event => window.__cairnPushEvent({ ...event, session_id: 's1', ts: Date.now() });
    push({ type: "user_message", content: "修改第二个文件" });
    push({ type: "tool_call", id: "second", name: "edit_file", args: { path: "src/second.ts" } });
    push({ type: "tool_result", callId: "second", ok: true, change: "modified", snapshotId: "snap-second" });
  })()`);
  await pause();
  check("运行中只显示本轮文件入口", await js(`document.querySelector('.turn-diff-chips')?.textContent.includes('second.ts') &&
    !document.querySelector('.changes-card') && !!document.querySelector('.delivery-earlier')`));
  await js('window.__cairnReleaseRun({ ok: true })');
  await pause();
  check("结束后文件入口转换为一张交付卡", await js(`document.querySelector('.changes-head')?.textContent.includes('second.ts') &&
    !document.querySelector('.turn-diff-chips')`));
  await js('window.dispatchEvent(new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: true, bubbles: true }))');
  await pause();
  await js(`[...document.querySelectorAll('.sp-nav-item')].find(b => b.textContent.includes('模型与服务商'))?.click()`);
  await shot("05-settings");
  const settings = await js(`({ open: !!document.querySelector('.sp-page'), title: document.querySelector('.tb-title-slot').textContent, tools: document.querySelector('.tb-right').textContent, taskButton: !!document.querySelector('.tb-right button') })`);
  check("设置页顶栏显示当前页面并收起任务操作", settings.open && settings.title === "设置" && !settings.taskButton, settings);
  check("渲染过程无控制台错误", errors.length === 0, errors);
  writeFileSync(join(out, "checks.json"), JSON.stringify(checks, null, 2));
  checks.forEach((c) => console.log(`${c.ok ? "PASS" : "FAIL"} ${c.name} ${JSON.stringify(c.detail)}`));
  console.log(`截图与读数：${out}\n隔离测试配置：${profile}`);
  app.exit(checks.every((c) => c.ok) ? 0 : 1);
}
const watchdog = setTimeout(() => { console.error("layout-smoke: 超时"); app.exit(1); }, 30_000);
watchdog.unref();
main().catch((err) => { console.error(err); app.exit(1); });
