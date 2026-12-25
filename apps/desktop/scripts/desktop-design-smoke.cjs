// Real Electron renderer, synthetic AgentApi, isolated profile. No provider calls.
// ELECTRON_RUN_AS_NODE= pnpm --filter cairn-desktop exec electron scripts/desktop-design-smoke.cjs [output]
const { app, BrowserWindow, nativeTheme } = require('electron');
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const profile = mkdtempSync(join(tmpdir(), 'cairn-design-profile-'));
const out = resolve(process.argv[2] || mkdtempSync(join(tmpdir(), 'cairn-design-check-')));
mkdirSync(out, { recursive: true });
app.setPath('userData', profile);
app.on('quit', () => rmSync(profile, { recursive: true, force: true }));
const checks = [], errors = [];
const check = (name, ok, detail) => { checks.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + JSON.stringify(detail)}`); };
const pause = (ms = 220) => new Promise(r => setTimeout(r, ms));
async function main() {
  await app.whenReady();
  nativeTheme.themeSource = 'light';
  const source = readFileSync(join(__dirname, '../../../src/main/ipc-protocol.ts'), 'utf8');
  const version = Number(source.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
  const at = source.indexOf('export interface AgentApi');
  const body = source.slice(at, source.indexOf('\n}', at));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((s, i) => ({ name: s[1], isArray: /Promise<[^>]*\[\]/.test(body.slice(s.index, starts[i+1]?.index ?? body.length)) }));
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: {
    backgroundThrottling: false, preload: join(__dirname, 'ui-gallery-preload.cjs'),
    additionalArguments: ['--cairn-api-members=' + JSON.stringify(members), '--cairn-protocol-version=' + version, '--cairn-many-models-fixture'],
  }});
  win.webContents.on('console-message', d => { if (d.level === 'error') errors.push(d.message); });
  const js = text => win.webContents.executeJavaScript(text, true);
  const click = async selector => {
    const p = await js(`(() => { const el=document.querySelector(${JSON.stringify(selector)}); if(!el) throw new Error('Missing '+${JSON.stringify(selector)}); el.scrollIntoView({block:'nearest'}); const r=el.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()`);
    win.webContents.sendInputEvent({type:'mouseMove',...p});
    win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...p});
    win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...p});
    await pause();
  };
  const key = async keyCode => {
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode });
    await pause();
  };
  const fill = async value => {
    await js(`(() => { const el = document.querySelector('.mp-search input'); el.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await pause();
  };
  // 会话流是 lazy() 分包：点会话后 220ms 里只画得出骨架，思考/工具行还没挂上。
  const waitFor = async (predicate, label, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await predicate()) return; await pause(60); }
    throw new Error('Timeout: ' + label);
  };
  const shot = async name => writeFileSync(join(out, name + '.png'), (await win.webContents.capturePage()).toPNG());
  // 模型菜单是两级面板（root → 模型 / 思考强度）：面板内没有「当前面板」这个选择器，
  // 由调用方指明要量的那一块（`.mp-models` / `.mp-effort`）。
  const bounds = (panel) => js(`(() => {
    const menu = document.querySelector('.mp-pop');
    if (menu === null) return { missing: true };
    const r = menu.getBoundingClientRect();
    const panelEl = menu.querySelector(${JSON.stringify(panel)});
    const foot = menu.querySelector('.mp-foot');
    const list = menu.querySelector('.mp-models');
    return { top:r.top, bottom:r.bottom, left:r.left, right:r.right, width:innerWidth, height:innerHeight,
      panelBottom: panelEl === null ? null : panelEl.getBoundingClientRect().bottom,
      manageBottom: foot === null ? null : foot.getBoundingClientRect().bottom,
      display:getComputedStyle(menu).display,
      listOverflow: list === null ? null : getComputedStyle(list).overflowY };
  })()`);
  const insideWindow = d => d.missing !== true && d.top >= 38 && d.bottom <= d.height && d.left >= 0 && d.right <= d.width
    && (d.manageBottom === null || d.manageBottom <= d.bottom);
  await win.loadFile(join(__dirname, '../dist/index.html'));
  for (let i=0;i<100;i++) { if (await js(`!!document.querySelector('.mp-trigger')`)) break; await pause(); }
  await click('.mp-trigger');
  const root = await js(`({ cells: document.querySelectorAll('.mp-cell').length, labels: [...document.querySelectorAll('.mp-cell-label')].map(e => e.textContent), expanded: document.querySelector('.mp-trigger').getAttribute('aria-expanded') })`);
  check('模型菜单根面只有模型与思考强度两格', root.cells === 2 && root.labels[0] === '模型' && root.labels[1] === '思考强度' && root.expanded === 'true', root);
  await click('.mp-cell');
  const modelFace = await js(`({ search: !!document.querySelector('.mp-search input'), focused: document.activeElement === document.querySelector('.mp-search input'), options: document.querySelectorAll('.mp-models [role="option"]').length, groups: [...document.querySelectorAll('.mp-group-label')].map(e => e.textContent) })`);
  check('进入模型面即聚焦搜索并列出全部模型', modelFace.search && modelFace.focused && modelFace.options === 8 && modelFace.groups.length === 2, modelFace);
  await key('Down');
  check('方向键移动高亮并同步读屏引用', await js(`(() => { const input = document.querySelector('.mp-search input'); const row = document.getElementById(input.getAttribute('aria-activedescendant')); return row?.dataset.highlighted === 'true' && row.textContent.includes('deepseek-reasoner') && document.activeElement === input; })()`));
  await fill('glm');
  check('搜索只留下命中模型并重置高亮', await js(`document.querySelectorAll('.mp-models [role="option"]').length === 1 && document.querySelector('[data-highlighted="true"]').textContent.includes('glm')`));
  await shot('01-model-light');
  // IME Enter confirms composition, never a model.
  await js(`document.querySelector('.mp-search input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}))`);
  check('中文输入法确认不误选模型', await js(`!!document.querySelector('.mp-pop') && document.querySelector('.mp-trigger').textContent.includes('deepseek-chat')`));
  await fill('');
  await key('Escape');
  check('Esc先从模型面退回根面并聚焦模型格', await js(`!!document.querySelector('.mp-cells') && document.activeElement?.classList.contains('mp-cell') && !!document.querySelector('.mp-pop')`));
  await key('Escape');
  check('再按Esc关闭并归还模型入口焦点', await js(`!document.querySelector('.mp-pop') && document.activeElement?.classList.contains('mp-trigger')`));
  // 思考档：进档位面、Enter 只改档不选模型。
  await click('.mp-trigger');
  await click('.mp-cell:nth-child(2)');
  const effortFace = await js(`({ rows: [...document.querySelectorAll('.mp-effort button[data-e]')].map(b => b.dataset.e), selected: document.querySelector('.mp-effort button[aria-selected="true"]')?.dataset.e, focused: document.activeElement?.dataset?.e })`);
  check('思考面只列当前模型声明的档位并聚焦当前档', effortFace.rows.join(',') === 'off,low,medium,high' && effortFace.selected === 'off' && effortFace.focused === 'off', effortFace);
  await js(`document.querySelector('.mp-effort button[data-e="medium"]').focus()`);
  // 离屏窗口没有系统焦点：Enter 的原生按钮激活不触发（真机有）。这里只验「Enter 不会误选模型」，
  // 换档本身走真实鼠标路径。
  await key('Enter');
  check('在思考档位按Enter不会误选模型', await js(`document.querySelector('.mp-trigger').textContent.includes('deepseek-chat')`));
  await click('.mp-effort button[data-e="medium"]');
  const afterEffort = await js(`({ pop: !!document.querySelector('.mp-pop'), trigger: document.querySelector('.mp-trigger').textContent, prefs: window.__cairnSessionPrefs() })`);
  check('点思考档位即生效并关闭菜单', afterEffort.pop === false && afterEffort.trigger.includes('deepseek-chat') && afterEffort.trigger.includes('中') && await js(`document.querySelector('.mp-level').title === '思考 medium'`), afterEffort);
  for (const [width, height] of [[1440,900],[880,640],[880,420]]) {
    win.setContentSize(width,height);
    // 窗口改尺寸后菜单要等一帧 resize 回调重算 max-height/落点：等它真正收进窗口再量。
    await waitFor(() => js(`(() => { const m = document.querySelector('.mp-pop'); if (m === null) return false; const r = m.getBoundingClientRect(); return r.top >= 38 && r.bottom <= innerHeight; })()`), `${width}x${height} menu fit`).catch(() => {});
    if (!await js(`!!document.querySelector('.mp-pop')`)) { await click('.mp-trigger'); await click('.mp-cell'); }
    const d = await bounds('.mp-models');
    check(`${width}×${height}模型列表与底部操作不越界`, insideWindow(d) && d.listOverflow === 'auto', d);
    if (width === 880 && height === 420) await shot('02-model-short');
  }
  win.setContentSize(1440,900); await pause();
  await key('Escape'); await key('Escape');
  // The gallery keeps getProviderInfo fixed. Use a session override to exercise a
  // capability change without pretending the fake setSettings persists anything.
  await click('.session'); await click('.mp-trigger'); await click('.mp-cell');
  await fill('glm');
  const beforePick = await js(`({active:document.activeElement?.tagName,highlight:document.querySelector('[data-highlighted="true"]')?.textContent,trigger:document.querySelector('.mp-trigger').textContent})`);
  await key('Return');
  check('搜索后Enter选择GLM并关闭菜单', await js(`!document.querySelector('.mp-pop') && document.querySelector('.mp-trigger').textContent.includes('glm-5.3-flash')`), beforePick);
  check('会话内换模型只写本会话偏好', await js(`(() => { const calls = window.__cairnSessionPrefs(); return calls.length === 1 && calls[0].sessionId === 's1' && calls[0].prefs.model === 'glm-5.3-flash'; })()`));
  await click('.mp-trigger');
  await click('.mp-cell:nth-child(2)');
  const unsupported = await bounds('.mp-effort');
  check('不支持思考的模型保留原因且说明可见', await js(`document.querySelector('.mp-effort .mp-empty')?.textContent.includes('不支持') && !!document.querySelector('.th-why')`) && insideWindow(unsupported), unsupported);
  await click('.th-why summary');
  const explained = await bounds('.mp-effort');
  check('展开能力说明后思考面仍在菜单内', insideWindow(explained), explained);
  await key('Escape'); await key('Escape');
  check('Esc关闭并归还模型入口焦点', await js(`!document.querySelector('.mp-pop') && document.activeElement?.classList.contains('mp-trigger')`));
  await click('.side-filter-btn');
  const rootText = await js(`document.querySelector('.side-filter-menu').innerText`);
  await js(`document.querySelector('.side-filter-row[title="排序"]').click()`);
  await waitFor(() => js(`document.querySelectorAll('.side-filter-sub [role="menuitemradio"][data-sort-choice]').length > 0`), 'sort submenu');
  const sortCount = await js(`document.querySelectorAll('.side-filter-sub [role="menuitemradio"][data-sort-choice]').length`);
  await js(`document.querySelector('.side-filter-row[title="筛选会话"]').click()`);
  await waitFor(() => js(`document.querySelectorAll('.side-filter-sub [role="menuitemradio"][data-filter]').length > 0`), 'filter submenu');
  const filter = await js(`(() => { const el=document.querySelector('.side-filter-menu');return {text:${JSON.stringify(rootText)},top:el.getBoundingClientRect().top,bottom:el.getBoundingClientRect().bottom,items:document.querySelectorAll('.side-filter-sub [role="menuitemradio"][data-filter]').length,sorts:${JSON.stringify(sortCount)}}; })()`);
  check('排序三项与筛选五项，无重复标题和脚注', filter.items === 5 && filter.sorts === 3 && !filter.text.includes('筛选对话') && !filter.text.includes('本进程'), filter);
  await shot('03-filter-light');
  await click('[data-filter="pinned"]');
  check('筛选生效后入口明确标记，列表有恢复入口', await js(`document.querySelector('.side-filter-btn').dataset.active === 'true' && !!document.querySelector('.side-filter-empty button')`));
  await click('.side-filter-empty button');
  check('清除筛选恢复对话', await js(`document.querySelector('.side-filter-btn').dataset.active === 'false' && !!document.querySelector('.session')`));
  await click('.session');
  await waitFor(() => js(`!!document.querySelector('.process-fold-toggle')`), 'session stream rows');
  await js(`document.querySelector('.stream').scrollTop=0`); await pause();
  // 一轮结束后，答复之前的过程整体收成一行「思考与工具」；展开它才见思考行与工具簇。
  await click('.process-fold-toggle');
  await waitFor(() => js(`document.querySelector('.process-fold-toggle')?.getAttribute('aria-expanded') === 'true' && !!document.querySelector('.think-toggle') && !!document.querySelector('.tool-group-toggle')`), 'process fold body');
  const collapsed = await js(`(() => {
    const think = document.querySelector('.think-toggle'), body = document.querySelector('.think-body');
    return { think: think.getAttribute('aria-expanded'), tool: document.querySelector('.tool-group-toggle').getAttribute('aria-expanded'),
      toolsHidden: document.querySelector('.tool-group-body').hidden, inert: body.inert, hidden: body.getAttribute('aria-hidden'),
      leaked: think.innerText.includes('RunOverrides'), height: body.getBoundingClientRect().height };
  })()`);
  check('思考与工具默认收起，正文不泄露到按钮也不可聚焦', collapsed.think === 'false' && collapsed.tool === 'false' && collapsed.toolsHidden && collapsed.inert && collapsed.hidden === 'true' && !collapsed.leaked && collapsed.height === 0, collapsed);
  await shot('04-process-light');
  await click('.think-toggle');
  const expandedThink = await js(`(() => {
    const body = document.querySelector('.think-body');
    return { open: document.querySelector('.think-toggle').getAttribute('aria-expanded'), inert: body.inert,
      hidden: body.getAttribute('aria-hidden'), text: body.innerText.includes('RunOverrides'), height: body.getBoundingClientRect().height };
  })()`);
  check('展开思考后正文可读', expandedThink.open === 'true' && !expandedThink.inert && expandedThink.hidden === 'false' && expandedThink.text && expandedThink.height > 0, expandedThink);
  await click('.tool-group-toggle');
  const expandedTools = await js(`({ open: document.querySelector('.tool-group-toggle')?.getAttribute('aria-expanded'), bodies: [...document.querySelectorAll('.tool-group-body')].map(b => b.hidden), rows: document.querySelectorAll('.tool-group-body .tool-row').length })`);
  check('工具组支持展开明细', expandedTools.open === 'true' && expandedTools.bodies[0] === false, expandedTools);
  await shot('05-process-expanded');
  // Theme changes apply only to this disposable renderer profile.
  await js(`document.documentElement.dataset.theme='dark'; document.documentElement.dataset.mode='dark';document.body.dataset.dsDarkTheme='';document.body.dataset.dswDarkTheme=''`);
  await click('.mp-trigger'); await shot('06-model-dark');
  check('深色模型菜单使用深色面', await js(`getComputedStyle(document.querySelector('.mp-pop')).backgroundColor !== 'rgb(255, 255, 255)'`));
  check('renderer无控制台错误', errors.length === 0, errors);
  writeFileSync(join(out, 'checks.json'), JSON.stringify({fixtureData:true,checks,errors},null,2));
  console.log('Evidence: '+out);
  win.destroy(); app.exit(checks.every(c=>c.ok)?0:1);
}
main().catch(err=>{console.error(err);writeFileSync(join(out,'failure.txt'),String(err.stack||err));writeFileSync(join(out,'checks.json'),JSON.stringify({fixtureData:true,checks,errors},null,2));app.exit(1);});
