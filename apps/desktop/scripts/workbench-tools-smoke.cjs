// 真实 Electron renderer + 合成 AgentApi；隔离 profile，不调用模型、不写产品用户数据。
// pnpm --filter cairn-desktop exec electron scripts/workbench-tools-smoke.cjs [输出目录]
const { app, BrowserWindow, nativeTheme } = require("electron");
const { scheduleProfileCleanup } = require("./lib/profile-cleanup.cjs");
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const profile = mkdtempSync(join(tmpdir(), "cairn-workbench-profile-"));
app.setPath("userData", profile);
app.on("quit", () => scheduleProfileCleanup(profile));
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "cairn-workbench-"));
mkdirSync(out, { recursive: true });
const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`);
}

async function main() {
  await app.whenReady();
  nativeTheme.themeSource = "light";
  const protocol = readFileSync(join(__dirname, "../../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((s, i) => ({ name: s[1], isArray: /Promise<[^>]*\[\]/.test(body.slice(s.index, starts[i + 1]?.index ?? body.length)) }));
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: {
    backgroundThrottling: false,
    preload: join(__dirname, "ui-gallery-preload.cjs"),
    additionalArguments: ["--cairn-api-members=" + JSON.stringify(members), "--cairn-protocol-version=" + version, "--cairn-workbench-fixture", "--cairn-work-status-fixture"],
  } });
  const errors = [];
  win.webContents.on("console-message", (d) => { if (d.level === "error") errors.push(d.message); });
  const js = (source) => win.webContents.executeJavaScript(source, true);
  const settle = () => new Promise((r) => setTimeout(r, 400));
  const shot = async (name) => writeFileSync(join(out, name + ".png"), (await win.webContents.capturePage()).toPNG());
  const click = async (selector) => {
    const point = await js(`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); if (!r || r.width <= 0 || r.height <= 0) throw new Error('不可见入口: ' + ${JSON.stringify(selector)}); return { x: Math.round(r.left+r.width/2), y: Math.round(r.top+r.height/2) }; })()`);
    win.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
    win.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
    await settle();
  };
  const key = async (key, modifiers = []) => {
    const keyCode = { ArrowDown: "Down", Enter: "Return" }[key] ?? key;
    win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await settle();
  };
  const openMenu = '[data-workbench-menu][data-state="open"]';
  const menuItemSelector = JSON.stringify(openMenu + ' [role^="menuitem"]');
  const menuItems = () => js(`[...document.querySelectorAll(${menuItemSelector})].map(e => e.textContent.trim())`);
  const menuItem = async (text) => {
    const found = await js(`(() => { const el = [...document.querySelectorAll(${menuItemSelector})].find(e => e.textContent.startsWith(${JSON.stringify(text)})); el?.click(); return !!el; })()`);
    if (!found) throw new Error(`工作台菜单项缺失: ${text}`);
  };
  const menu = async () => { await click('[data-workbench-tools-trigger]'); };
  const openFromMenu = async (text) => { await menu(); await menuItem(text); await settle(); };
  const active = (kind) => js(`document.querySelector('[data-pane="${kind}"]')?.dataset.active === 'true'`);
  const visible = () => js(`document.querySelector('.inspector-col')?.getBoundingClientRect().width > 0`);
  await win.loadFile(join(__dirname, "../dist/index.html"));
  await settle();
  const home = await js(`({ tools: !!document.querySelector('[data-workbench-tools-trigger]'), changes: !!document.querySelector('[data-workbench-changes]') })`);
  check("首页仅保留窗口级工具", home.tools && !home.changes, home);
  if (!home.tools) throw new Error("缺少工作台工具入口");
  await menu();
  const homeItems = await menuItems();
  check("首页工具不提供会话审查入口", homeItems.length === 2 &&
    ["已加载插件", "专注模式"].every(t => homeItems.some(item => item.includes(t)))
    && !homeItems.some(item => item.includes("文件窗格") || item.includes("终端窗格") || item.includes("浏览器窗格") || item.includes("改动")), homeItems);
  await key("Escape");
  await click(".session");
  const shell = await js(`({ labels: [...document.querySelectorAll('[data-header-tools="true"] button')].map(b => b.getAttribute('aria-label')), terminal: !!document.querySelector('[data-code-tool="terminal"]'), files: !!document.querySelector('[data-code-tool="file"]'), changesPrimary: !!document.querySelector('[data-workbench-changes]'), hidden: document.querySelector('.inspector-col')?.hasAttribute('inert') })`);
  check("Code 会话常驻终端/文件图标，Changes 与布局操作收进溢出", shell.labels.includes("打开终端") && shell.labels.includes("打开文件")
    && shell.terminal && shell.files && !shell.changesPrimary && shell.hidden, shell);
  await shot("01-session");
  await js(`window.__cairnPushEvent({ type: 'goal_set', session_id: 's1', objective: '核对真实子菜单 Escape', max_turns: 8, max_usd: 0, ts: Date.now() })`);
  await settle();
  await click('[data-session-header-details="true"] > button');
  const details = await js(`(() => {
    const root = document.querySelector('[data-session-header-details="true"]');
    const dialog = root?.querySelector('[role="dialog"]');
    const interactive = root ? [...root.querySelectorAll('button,input,[tabindex],[role="button"],a[href]')] : [];
    return {
      open: dialog?.classList.contains('show') === true,
      text: dialog?.textContent ?? '',
      expanded: root?.querySelector('button')?.getAttribute('aria-expanded'),
      dragChildren: interactive.filter((el) => getComputedStyle(el).webkitAppRegion !== 'no-drag').map((el) => ({ tag: el.tagName, className: el.className, tabIndex: el.getAttribute('tabindex') })),
    };
  })()`);
  check("会话详情弹层展示工作清单，Esc 前所有可聚焦交互子件均 no-drag", details.open
    && details.expanded === 'true' && details.text.includes('上一轮核对任务') && details.dragChildren.length === 0, details);
  await shot("01b-session-details");
  await js(`document.querySelector('.sh-details-pop [aria-label="任务清单"]')?.focus()`);
  await new Promise((r) => setTimeout(r, 1200));
  const retainedFocus = await js(`(() => ({ focused: document.activeElement?.getAttribute('aria-label'), open: document.querySelector('.sh-details-pop')?.classList.contains('show') === true }))()`);
  check("详情打开时父层持续重渲染不抢走任务清单焦点", retainedFocus.open && retainedFocus.focused === "任务清单", retainedFocus);
  await js(`document.querySelector('.sh-details-pop .goal-chip .gc-more')?.scrollIntoView({ block: 'nearest' })`);
  await settle();
  const goalHit = await js(`(() => { const el = document.querySelector('.sh-details-pop .goal-chip .gc-more'); const r = el?.getBoundingClientRect(); const hit = r ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null; return { exists: !!el, hit: hit?.outerHTML.slice(0, 240) ?? '', inside: !!hit && !!el?.contains(hit) }; })()`);
  check("GoalChip 菜单钮没有被其他层遮挡", goalHit.exists && goalHit.inside, goalHit);
  await click('.sh-details-pop .goal-chip .gc-more');
  const goalMenu = await js(`(() => ({ open: !!document.querySelector('.sh-details-pop [data-radix-menu-content]'), focused: !!document.activeElement?.closest('.sh-details-pop [data-radix-menu-content]'), details: document.querySelector('.sh-details-pop')?.classList.contains('show') === true }))()`);
  check("真实 GoalChip 子菜单可打开并获得焦点", goalMenu.open && goalMenu.focused && goalMenu.details, goalMenu);
  await key("Escape");
  const nestedEscape = await js(`(() => ({ childOpen: !!document.querySelector('.sh-details-pop [data-radix-menu-content]'), open: document.querySelector('.sh-details-pop')?.classList.contains('show') === true, focused: document.activeElement === document.querySelector('.sh-details-pop .goal-chip .gc-more') }))()`);
  check("真实子菜单首个 Esc 只关子菜单并归还其触发钮，不关闭会话详情", !nestedEscape.childOpen && nestedEscape.open && nestedEscape.focused, nestedEscape);
  await key("Escape");
  const detailsClosed = await js(`(() => {
    const root = document.querySelector('[data-session-header-details="true"]');
    return { open: root?.querySelector('[role="dialog"]')?.classList.contains('show') === true, focused: document.activeElement === root?.querySelector('button') };
  })()`);
  check("Esc 关闭会话详情并把焦点归还触发钮", !detailsClosed.open && detailsClosed.focused, detailsClosed);
  await menu();
  const sessionItems = await menuItems();
  check("Code 会话溢出只含 Changes、浏览器与三项布局操作", sessionItems.length === 5 &&
    ["查看本会话改动", "浏览器窗格", "已加载插件", "右侧面板", "专注模式"].every(t => sessionItems.some(item => item.includes(t)))
    && !sessionItems.some(item => item.includes("文件窗格") || item.includes("终端窗格")), sessionItems);
  await shot("02-tools-menu");
  await key("Escape");
  const escapeState = await js(`({ menu: !!document.querySelector(${JSON.stringify(openMenu)}), active: document.activeElement?.outerHTML.slice(0,600), focused: document.hasFocus() })`);
  check("Esc 关闭菜单并还焦点给工具入口", !escapeState.menu && escapeState.active?.includes('aria-label="工作台工具"'), escapeState);
  await openFromMenu("显示右侧面板");
  check("无窗格时也可直接打开 Context 右栏", await visible());
  await click('[data-context-tab="terminal"]');
  check("直接选择 Context Terminal 会激活共享终端", await active("terminal"));
  await click('[data-pane-active-actions="true"] [aria-label="关闭终端窗格"]');
  const directTerminalClose = await js(`({ tab: document.querySelector('[data-context-tab][aria-selected="true"]')?.dataset.contextTab, terminal: document.querySelector('[data-pane="terminal"]')?.dataset.active, dockHidden: document.querySelector('.context-embedded-dock')?.hidden, focus: document.activeElement?.dataset.contextTab ?? document.activeElement?.getAttribute('aria-label') })`);
  check("直接激活的终端可用紧凑关闭钮关闭并聚焦 Changes 页签", directTerminalClose.tab === 'changes' && directTerminalClose.terminal !== 'true' && directTerminalClose.dockHidden === true && directTerminalClose.focus === 'changes', directTerminalClose);
  await click('[data-context-tab="files"]');
  await js(`document.querySelector('[data-context-tab="files"]')?.focus()`);
  await key("f", ["meta", "shift"]);
  const directFileToggle = await js(`({ tab: document.querySelector('[data-context-tab][aria-selected="true"]')?.dataset.contextTab, dockHidden: document.querySelector('.context-embedded-dock')?.hidden, focus: document.activeElement?.dataset.contextTab ?? document.activeElement?.getAttribute('aria-label') })`);
  check("直接激活的文件可用快捷键关闭并聚焦 Changes 页签", directFileToggle.tab === 'changes' && directFileToggle.dockHidden === true && directFileToggle.focus === 'changes', directFileToggle);
  await click('[data-context-tab="browser"]');
  check("直接选择 Context Browser 会激活共享浏览器", await active("browser"));
  await click('[data-pane-active-actions="true"] [aria-label="关闭浏览器窗格"]');
  const directBrowserClose = await js(`({ tab: document.querySelector('[data-context-tab][aria-selected="true"]')?.dataset.contextTab, browser: document.querySelector('[data-pane="browser"]')?.dataset.active, dockHidden: document.querySelector('.context-embedded-dock')?.hidden, focus: document.activeElement?.dataset.contextTab ?? document.activeElement?.getAttribute('aria-label') })`);
  check("直接激活的浏览器可用紧凑关闭钮关闭并聚焦 Changes 页签", directBrowserClose.tab === 'changes' && directBrowserClose.browser !== 'true' && directBrowserClose.dockHidden === true && directBrowserClose.focus === 'changes', directBrowserClose);
  await click('[data-code-tool="file"]');
  check("Code 文件主图标一次打开文件窗格", await active("file"));
  await click('[data-code-tool="terminal"]');
  check("Code 终端主图标一次打开终端窗格", await active("terminal") && await js(`!!document.querySelector('[data-pane="file"]')`));
  await openFromMenu("查看本会话改动");
  check("Code 溢出 Changes 一次打开审查窗格", await active("changes") && await visible());
  await shot("06-context-changes");
  await openFromMenu("查看本会话改动");
  check("已挂载改动窗格可从溢出再次直达，不误关且切到前台", await active("changes") && await js(`!!document.querySelector('[data-pane="file"]')`));
  const contextShape = await js(`({ sections: [...document.querySelectorAll('[data-context-section]')].map(e => e.dataset.contextSection), tabs: [...document.querySelectorAll('[data-context-tab]')].map(e => e.dataset.contextTab), active: document.querySelector('[data-context-root]')?.dataset.contextSectionActive })`);
  check("Context 暴露三主区与七页签且当前停在 Context", contextShape.sections.join(',') === 'environment,context,connectors'
    && contextShape.tabs.join(',') === 'changes,files,timeline,plan,usage,terminal,browser' && contextShape.active === 'context', contextShape);
  await click('[data-context-section="environment"]');
  const environment = await js(`({ active: document.querySelector('[data-context-root]')?.dataset.contextSectionActive, text: document.querySelector('.context-environment')?.textContent ?? '' })`);
  check("Environment 主区显示真实电脑与项目信息", environment.active === 'environment' && environment.text.includes('此电脑') && environment.text.includes('项目目录'), environment);
  await shot("07-context-environment");
  await click('[data-context-section="connectors"]');
  const connectors = await js(`({ active: document.querySelector('[data-context-root]')?.dataset.contextSectionActive, text: document.querySelector('.context-connectors')?.textContent ?? '' })`);
  check("Connectors 主区显示真实连接态且不把插件冒充已连接", connectors.active === 'connectors'
    && connectors.text.includes('demo-mcp') && connectors.text.includes('MCP') && connectors.text.includes('已连接')
    && connectors.text.includes('demo-plugin') && connectors.text.includes('插件') && connectors.text.includes('未连接')
    && connectors.text.includes('渠道状态不可用') && !connectors.text.includes('channel-status-unavailable'), connectors);
  await shot("08-context-connectors");
  await click('[data-context-section="context"]');
  await click('[data-context-tab="files"]');
  check("Context Files 页签激活共享文件窗格", await active("file"));
  await shot("09-context-files");
  await click('[data-context-tab="terminal"]');
  check("Context Terminal 页签激活共享终端且文件窗格保持挂载", await active("terminal") && await js(`!!document.querySelector('[data-pane="file"]')`));
  await shot("10-context-terminal");
  await click('[data-context-tab="browser"]');
  check("Context Browser 页签激活共享浏览器且文件窗格保持挂载", await active("browser") && await js(`!!document.querySelector('[data-pane="file"]')`));
  await shot("11-context-browser");
  await click('[data-pane-active-actions="true"] [aria-label="关闭浏览器窗格"]');
  check("嵌入浏览器紧凑关闭后回落到仍打开的终端", await active("terminal") && !await active("browser"));
  win.show();
  win.focus();
  win.webContents.focus();
  await settle();
  await click('[data-context-tab="terminal"]');
  await js(`document.querySelector('[data-context-tab="terminal"]')?.focus()`);
  await key("`", ["ctrl"]);
  const closedEmbedded = await js(`({ tab: document.querySelector('[data-context-tab][aria-selected="true"]')?.dataset.contextTab, terminal: document.querySelector('[data-pane="terminal"]')?.dataset.active, file: document.querySelector('[data-pane="file"]')?.dataset.active })`);
  check("终端快捷键关闭当前嵌入窗格并回落到文件", closedEmbedded.tab === 'files' && closedEmbedded.terminal !== 'true' && closedEmbedded.file === 'true', closedEmbedded);
  await js(`document.querySelector('[data-context-tab="files"]')?.focus()`);
  await key("`", ["ctrl"]);
  const reopenedEmbedded = await js(`({ tab: document.querySelector('[data-context-tab][aria-selected="true"]')?.dataset.contextTab, terminal: document.querySelector('[data-pane="terminal"]')?.dataset.active })`);
  check("终端快捷键重新打开并激活嵌入窗格", reopenedEmbedded.tab === 'terminal' && reopenedEmbedded.terminal === 'true', reopenedEmbedded);
  await js(`document.querySelector('[data-context-tab="terminal"]')?.focus()`);
  await key("End");
  const browserTab = await js(`document.querySelector('[data-context-tab][aria-selected="true"]')?.dataset.contextTab`);
  check("Context 页签 End 键可切到浏览器", browserTab === 'browser', browserTab);
  const embeddedActions = await js(`(() => {
    const nav = document.querySelector('[data-pane-active-actions="true"]');
    const popout = nav?.querySelector('[aria-label="弹出浏览器窗格"]');
    const close = nav?.querySelector('[aria-label="关闭浏览器窗格"]');
    const rect = popout?.getBoundingClientRect();
    return { nav: !!nav, popout: !!popout, close: !!close, width: rect?.width ?? 0, height: rect?.height ?? 0, tab: document.querySelector('[data-context-tab][aria-selected="true"]')?.dataset.contextTab, labels: [...(nav?.querySelectorAll('button') ?? [])].map((button) => button.getAttribute('aria-label')) };
  })()`);
  check("嵌入浏览器窗格显示可用 Popout 与关闭入口", embeddedActions.nav && embeddedActions.popout && embeddedActions.close
    && embeddedActions.width > 0 && embeddedActions.height > 0, embeddedActions);
  await click('[data-pane-active-actions="true"] [aria-label="关闭浏览器窗格"]');
  check("键盘切到浏览器后仍可用紧凑关闭钮归还终端", await active("terminal") && !await active("browser"));
  await openFromMenu("收起右侧面板");
  check("菜单可收起右侧面板", !await visible());
  await openFromMenu("查看本会话改动");
  check("隐藏后从溢出打开改动恢复面板与原审查内容", await visible() && await active("changes"));
  await openFromMenu("进入专注模式");
  check("工具菜单进入专注模式", await js(`document.querySelector('.app')?.dataset.sidebar === 'collapsed' && !document.querySelector('.sidebar-rail')`) && !await visible());
  await openFromMenu("退出专注模式");
  check("工具菜单退出专注模式", await js(`document.querySelector('.app')?.dataset.sidebar === 'expanded'`));
  await openFromMenu("已加载插件");
  check("插件侧栏可从菜单打开", await js(`!!document.querySelector('#mod-sidebar')`));
  await openFromMenu("收起已加载插件");
  check("插件侧栏可从菜单关闭", await js(`!document.querySelector('#mod-sidebar')`));
  await openFromMenu("已加载插件");
  await click('#mod-sidebar .mod-sidebar-head button');
  check("侧栏内部关闭后焦点返回新的工具入口", await js(`!document.querySelector('#mod-sidebar') && document.activeElement?.getAttribute('aria-label') === '工作台工具'`));
  await key("b", ["meta", "shift"]);
  check("原浏览器快捷键仍可打开窗格", await active("browser"));
  await click('[aria-label="放大浏览器窗格"]');
  const maximizedTop = await js(`document.querySelector('.pane-workbench[data-maximized="true"]')?.getBoundingClientRect().top ?? -1`);
  check("最大化浏览器窗格从 52px 头下沿开始", maximizedTop === 52, maximizedTop);
  await click('[aria-label="还原浏览器窗格"]');
  await click('[data-code-tool="terminal"]');
  check("终端主图标可再次切到前台", await active("terminal"));
  await openFromMenu("收起右侧面板");
  await click('.tb-title');
  await js(`(() => { const el = document.querySelector('.tb-rename'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, '长任务标题用于验证窄窗工具入口不会被遮挡'.repeat(8)); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await key('Enter');
  await win.setContentSize(720, 700);
  await settle();
  const narrow = await js(`(() => { const file = document.querySelector('[data-code-tool="file"]').getBoundingClientRect(); const terminal = document.querySelector('[data-code-tool="terminal"]').getBoundingClientRect(); const t = document.querySelector('[data-workbench-tools-trigger]').getBoundingClientRect(); const title = document.querySelector('[data-header-title="true"]').getBoundingClientRect(); const header = document.querySelector('[data-session-header="true"]'); const hs = header ? getComputedStyle(header) : null; return { file: file.width, terminal: terminal.width, fileRight: file.right, terminalLeft: terminal.left, t: t.width, tLeft: t.left, end: t.right, viewport: innerWidth, titleRight: title.right, titleLeft: title.left, titleLength: document.querySelector('.tb-title')?.textContent.length ?? 0, height: header?.getBoundingClientRect().height ?? 0, blur: hs?.backdropFilter ?? '', overflow: document.documentElement.scrollWidth > innerWidth }; })()`);
  check("720 窄窗与长标题保持 52px 左标题、Code 图标和溢出不重叠", narrow.file >= 24 && narrow.terminal >= 24 && narrow.t > 24
    && narrow.end <= narrow.viewport && narrow.titleRight <= narrow.terminalLeft && narrow.fileRight <= narrow.tLeft
    && narrow.titleLength > 100 && narrow.height === 52 && narrow.blur === 'none' && !narrow.overflow, narrow);
  await shot("03-narrow");
  await menu();
  await key("ArrowDown");
  const keyState = await js(`({ active: document.activeElement?.outerHTML.slice(0,600), role: document.activeElement?.getAttribute('role'), inMenu: !!document.activeElement?.closest(${JSON.stringify(openMenu)}), focused: document.hasFocus() })`);
  check("菜单项可用方向键到达", keyState.inMenu && keyState.role?.startsWith('menuitem'), keyState);
  await key("Escape");
  // Code 模式五项，300 px 已经能放完；缩到 205 px 才会触发滚动。
  await win.setContentSize(880, 205);
  await settle();
  await menu();
  const shortMenu = await js(`(() => { const m = document.querySelector('[data-workbench-menu][data-state="open"]'); const r = m.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, viewport: innerHeight, client: m.clientHeight, scroll: m.scrollHeight }; })()`);
  check("低高度窗口的工具菜单限高且可滚动", shortMenu.top >= 0 && shortMenu.bottom <= shortMenu.viewport && shortMenu.client < shortMenu.scroll, shortMenu);
  await key("End");
  const lastMenuItem = await js(`(() => { const m = document.querySelector('[data-workbench-menu][data-state="open"]'); const last = [...m.querySelectorAll('[role^="menuitem"]')].at(-1); const r = last.getBoundingClientRect(); return { focused: last === document.activeElement, text: last.textContent, top: r.top, bottom: r.bottom, viewport: innerHeight, scrollTop: m.scrollTop }; })()`);
  check("低高度时 End 能滚动并聚焦菜单末项", lastMenuItem.focused && lastMenuItem.text.includes("专注模式") && lastMenuItem.top >= 0 && lastMenuItem.bottom <= lastMenuItem.viewport && lastMenuItem.scrollTop > 0, lastMenuItem);
  await shot("05-short-menu");
  await key("Escape");
  await win.setContentSize(720, 700);
  await settle();
  nativeTheme.themeSource = "dark";
  await settle();
  await shot("04-dark");
  await key(",", ["meta"]);
  check("设置页不展示工作台任务入口", await js(`!!document.querySelector('.sp-page') && document.querySelectorAll('[data-header-tools="true"] button').length === 0`));
  await js(`document.querySelector('[role="radio"][aria-label="English"]')?.click()`);
  await settle();
  const englishSettings = await js(`(() => ({
    title: document.querySelector('[data-header-title="true"]')?.textContent,
    lang: document.documentElement.lang,
    tools: document.querySelectorAll('[data-header-tools="true"] button').length,
  }))()`);
  check("英文设置页只保留本地化 chrome", englishSettings.title === 'Settings' && englishSettings.lang === 'en-US' && englishSettings.tools === 0, englishSettings);
  await key("F2");
  await click('.sp-back');
  const settingsF2 = await js(`(() => ({ rename: !!document.querySelector('.tb-rename'), title: !!document.querySelector('.tb-title') }))()`);
  check("设置页 F2 不建立隐藏改名态，返回聊天也不弹出改名框", !settingsF2.rename && settingsF2.title, settingsF2);
  const englishShell = await js(`(() => ({
    labels: [...document.querySelectorAll('[data-session-header="true"] button')].map((el) => el.getAttribute('aria-label')),
    details: document.querySelector('[data-session-header-details="true"] button')?.getAttribute('aria-label'),
  }))()`);
  check("英文会话头本地化侧栏、详情与 Code 工具", englishShell.labels.includes('Collapse sidebar')
    && englishShell.labels.includes('Open terminal') && englishShell.labels.includes('Open files')
    && englishShell.labels.includes('Workbench tools') && englishShell.details === 'Session details', englishShell);
  await click('[aria-label="Workbench tools"]');
  const englishMenu = await menuItems();
  check("英文溢出菜单本地化 Changes、浏览器与三项布局操作", englishMenu.length === 5
    && ['View session changes (file count: 1)', 'View Browser pane', 'Show right panel', 'Loaded plugins', 'Enter focus mode'].every((text) => englishMenu.some((item) => item.includes(text)))
    && !englishMenu.some((item) => item.includes('View Files pane') || item.includes('View Terminal pane')), englishMenu);
  await key("Escape");
  await key("F2");
  const englishRename = await js(`document.querySelector('.tb-rename')?.getAttribute('aria-label') ?? ''`);
  check("英文 F2 重命名输入使用活动目录", englishRename === 'Rename session', englishRename);
  await key("Escape");
  await click('[data-session-header-details="true"] > button');
  const englishDetails = await js(`(() => {
    const dialog = document.querySelector('[data-session-header-details="true"] [role="dialog"]');
    return { text: dialog?.textContent ?? '', taskListAria: dialog?.querySelector('.ws-items')?.getAttribute('aria-label') ?? '' };
  })()`);
  check("英文详情弹层本地化工作进程与任务清单", englishDetails.text.includes('Process') && englishDetails.taskListAria === 'Task list', englishDetails);
  await key("Escape");
  check("renderer 无控制台错误", errors.length === 0, errors);
  writeFileSync(join(out, "checks.json"), JSON.stringify(checks, null, 2));
  app.exit(checks.length > 0 && checks.every(c => c.ok) ? 0 : 1);
}
const watchdog = setTimeout(() => { console.error("workbench-tools-smoke 超时"); app.exit(1); }, 45000);
watchdog.unref();
main().catch((e) => { writeFileSync(join(out, "checks.json"), JSON.stringify(checks, null, 2)); console.error(e); app.exit(1); });
