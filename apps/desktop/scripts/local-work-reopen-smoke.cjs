// pnpm --filter cairn-desktop build && node apps/desktop/scripts/local-work-reopen-smoke.cjs
// Real Electron launches for creation, cold reopen and import. Script only the model,
// Finder handoff and native folder picker; all inputs and outputs live under one throwaway HOME.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { homedir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const desktop = resolve(__dirname, '..');
const scratch = resolve(desktop, '../../.tmp');
const prompts = ['做一页介绍自己的网页', '保留标题，把爱好改为绘画'];
const answers = { '页面上怎么称呼你？': '小舟', '这个页面主要给谁看？': '自己留着', '最想让别人记住你的哪一点？': '摄影' };
const first = '<!doctype html><meta charset="utf-8"><h1 id="title">小舟</h1><p>摄影</p>\n';
const picked = first.replace('小舟', '小舟的主页');
const finalPage = picked.replace('摄影', '绘画');
const pickPrompt = '把这个标题改成「小舟的主页」';
const imported = '<!doctype html><meta charset="utf-8"><h1>山谷</h1><p>清晨</p>\n';

function scriptFor(path, calls) {
  const events = [...calls, { type: 'assistant_message', content: calls.length ? '请查看页面。' : '未改动文件。' }];
  fs.writeFileSync(path, events.map(x => JSON.stringify(x)).join('\n') + '\n');
}

function editCalls(id, from, to) {
  return [
    { type: 'tool_call', id: `read-${id}`, name: 'read_file', args: { path: 'index.html' } },
    { type: 'tool_call', id, name: 'edit_file', args: { path: 'index.html', old_string: from, new_string: to } },
  ];
}

function run() {
  const electron = require('electron');
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.realpathSync(fs.mkdtempSync(join(scratch, 'local-work-')));
  try {
    const profile = join(root, 'profile');
    const startup = join(root, 'startup');
    for (const dir of [profile, startup]) fs.mkdirSync(dir);
    fs.writeFileSync(join(profile, 'settings.json'), JSON.stringify({ provider: 'demo', autoMemory: false, onboarded: true }));
    const scripts = {
      create: [{ type: 'tool_call', id: 'create-page', name: 'write_file', args: { path: 'index.html', content: first } }],
      reopen: editCalls('edit-page', '摄影', '绘画'),
      slowStart: [],
      import: editCalls('edit-existing', '清晨', '日落'),
    };
    for (const [phase, calls] of Object.entries(scripts)) {
      const script = join(root, `${phase}.jsonl`);
      scriptFor(script, calls);
      const child = spawnSync(electron, [__filename, phase, root, process.argv.includes('--shots') ? 'capture' : 'verify'], {
        cwd: desktop, stdio: 'inherit', timeout: 60000, killSignal: 'SIGKILL',
        // The startup directory is a decoy. Never set the window's active workspace.
        env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, CAIRN_DESKTOP_WORKSPACE: startup,
          M0B_WORKSPACE: startup, M0A_PROVIDER: 'demo', M3A_MAIN_SCRIPT: script },
      });
      if (child.error) throw child.error;
      assert.equal(child.status, 0, `${phase} failed (${child.signal ?? child.status})`);
      assert.ok(fs.existsSync(join(root, phase + '.passed')), phase + ' exited before all checks ran');
    }
    console.log('PASS 四次独立启动：本机创作、冷启动续改、项目导入、启动中切换目录');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function probe() {
  const { app, BrowserWindow, shell, dialog } = require('electron');
  const [phase, root, mode] = process.argv.slice(-3);
  assert.ok(['create', 'reopen', 'import', 'slowStart'].includes(phase));
  assert.ok(root.startsWith(join(fs.realpathSync(scratch), 'local-work-')) && homedir() === root);
  app.setPath('userData', join(root, 'profile'));
  app.setAppPath(desktop);
  function finish() {
    fs.writeFileSync(join(root, phase + '.passed'), 'ok');
    app.exit(0);
  }
  let revealed;
  shell.showItemInFolder = path => { revealed = path; };
  let nextFolder;
  dialog.showOpenDialog = async (...args) => {
    assert.deepEqual(args.at(-1).properties, ['openDirectory']);
    assert.ok(nextFolder, 'unexpected picker');
    const path = nextFolder;
    nextFolder = undefined;
    return { canceled: false, filePaths: [path] };
  };
  // Delay only the real session list reply, so opening a folder can win the startup race.
  let releaseList, waiting = false;
  if (phase === 'slowStart') {
    const { ipcMain } = require('electron');
    const handle = ipcMain.handle.bind(ipcMain);
    const barrier = new Promise(resolve => { releaseList = resolve; });
    ipcMain.handle = (channel, handler) => handle(channel, channel !== 'agent:sessions-list' ? handler : async (...args) => {
      const result = await handler(...args);
      waiting = true;
      await barrier;
      return result;
    });
  }
  require('../src/main/entry.cjs');
  await app.whenReady();
  async function until(label, predicate) {
    const end = Date.now() + 15000;
    do {
      if (await predicate()) return;
      await delay(50);
    } while (Date.now() < end);
    const view = BrowserWindow.getAllWindows()[0]?.webContents;
    const screen = await view?.executeJavaScript(`document.body?.innerText.slice(-650)`).catch(() => null);
    const paths = fs.readdirSync(root, { recursive: true }).filter(p => /(?:index\.html|sessions\/[^/]+\.jsonl)$/.test(p));
    const views = BrowserWindow.getAllWindows()[0]?.contentView.children ?? [];
    const panes = await Promise.all(views.map(async child => {
      const wc = child.webContents;
      if (!wc || wc.isDestroyed()) return null;
      const loading = wc.isLoading();
      const shown = !loading && /^http:\/\/(127\.0\.0\.1|localhost):/.test(wc.getURL())
        ? await wc.executeJavaScript(`document.body.innerText.slice(0, 80)`).catch(() => null) : null;
      return { bounds: child.getBounds(), loading, shown };
    }));
    throw new Error(`Timed out: ${label}; views: ${JSON.stringify(panes)}; isolated files: ${JSON.stringify(paths)}; screen: ${screen}`);
  }
  await until('main window', () => BrowserWindow.getAllWindows().length > 0);
  const win = BrowserWindow.getAllWindows()[0];
  win.webContents.setBackgroundThrottling(false);
  const js = code => win.webContents.executeJavaScript(code);
  const works = join(root, 'CairnWorks', 'temp-workspaces');
  const identity = join(root, 'identity.json');
  const reopen = phase === 'reopen';
  await until('composer', () => js(`!!document.querySelector('.composer-card textarea')`));
  if (reopen) {
    const { id, workspace } = JSON.parse(fs.readFileSync(identity, 'utf8'));
    assert.equal(fs.readFileSync(join(workspace, 'index.html'), 'utf8'), picked);
    await until('previous session in sidebar', () => js(`(() => {
      const row = [...document.querySelectorAll('.session[data-session-id]')].find(el => el.dataset.sessionId === ${JSON.stringify(id)});
      if (!row) return false;
      row.click(); return true;
    })()`));
    await until('restored transcript', () => js(`document.querySelector('.stream')?.innerText.includes(${JSON.stringify(prompts[0])})`));
    console.log('PASS 冷启动后从侧栏打开原会话，原页面与首条需求仍在');
  }
  const message = prompts[Number(reopen)];
  const fill = (selector, value) => js(`(() => {
    const ta = document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(ta, ${JSON.stringify(value)});
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  const click = selector => until(selector, () => js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el?.getClientRects().length || el.disabled) return false;
    el.click(); return true;
  })()`));
  const action = text => until(text, () => js(`(() => {
    if (document.querySelector('.send-btn.stop')) return false;
    const btn = [...document.querySelectorAll('.work-product-bar button')].find(el => el.innerText.trim() === ${JSON.stringify(text)});
    if (!btn?.getClientRects().length || btn.disabled) return false;
    btn.click(); return true;
  })()`));
  // Inspect the actual visible WebContentsView, not a separate fetch of index.html.
  async function preview(title, hobby) {
    let content;
    await until(`preview: ${title}, ${hobby}`, async () => {
      for (const view of win.contentView.children) {
        const wc = view.webContents;
        if (!wc || wc.isDestroyed() || wc.isLoading() || !view.getBounds().width || !view.getBounds().height) continue;
        if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(wc.getURL())) continue;
        const shown = await wc.executeJavaScript(`[document.querySelector('h1')?.innerText, document.querySelector('p')?.innerText]`);
        if (shown[0] === title && shown[1] === hobby) { content = wc; return true; }
      }
      return false;
    });
    return content;
  }
  async function send(text) {
    await fill('.composer-card textarea', text);
    await click('.send-btn:not(.stop)');
  }
  if (phase === 'import' || phase === 'slowStart') {
    async function shot(name, wc = win.webContents) {
      if (mode !== 'capture') return;
      const shots = join(scratch, 'p1-local-work');
      fs.mkdirSync(shots, { recursive: true });
      await wc.executeJavaScript('document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))');
      const image = await wc.capturePage();
      assert.ok(!image.isEmpty());
      fs.writeFileSync(join(shots, `${name}.png`), image.toPNG());
    }
    const key = (keyCode, modifiers = []) => {
      win.webContents.focus();
      for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode, modifiers });
    };
    async function openFolder(path, verdict) {
      nextFolder = path;
      key('O', ['meta']);
      await until(`⌘O: ${verdict}`, () => !nextFolder && js(`!!document.querySelector('.diagnosis-card[data-verdict="${verdict}"]')?.getClientRects().length`));
    }
    function userMessages(folder) {
      const dir = join(folder, '.agent', 'sessions');
      const files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'));
      assert.equal(files.length, 1, `expected one conversation in ${folder}`);
      return fs.readFileSync(join(dir, files[0]), 'utf8').trim().split('\n').map(line => JSON.parse(line))
        .filter(e => e.type === 'user_message').map(e => e.content);
    }
    if (phase === 'slowStart') {
      await until('startup list held', () => waiting);
      const target = join(root, 'early-choice');
      fs.mkdirSync(target);
      assert.ok(await js(`localStorage.getItem('cairn.lastSession.v1')`), 'no restore target to challenge');
      await openFolder(target, 'unsupported');
      releaseList();
      await until('real sidebar list arrived', () => js(`!!document.querySelector('.session[data-session-id]')`));
      await js(`new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`);
      const restored = await js(`!!document.querySelector('.session.active')`);
      console.log('启动恢复覆盖主动选择:', restored);
      assert.equal(restored, false, 'startup restored a different project');
      await send('只记下这次选择，不修改文件');
      await until('message in explicitly selected folder', () => js(`document.querySelector('.stream')?.innerText.includes('只记下这次选择') && !document.querySelector('.send-btn.stop')`));
      assert.deepEqual(userMessages(target), ['只记下这次选择，不修改文件']);
      await js(`[...document.querySelectorAll('.session[data-session-id]')].find(el => el.innerText.includes('做一页介绍自己的网页')).click()`);
      await preview('小舟的主页', '绘画');
      finish();
      return;
    }
    // Start from a fully restored chat: a folder switch must not reuse its session ID.
    const previous = JSON.parse(fs.readFileSync(identity, 'utf8'));
    await until('previous conversation loaded before import', () => js(`document.querySelector('.session.active')?.dataset.sessionId === ${JSON.stringify(previous.id)} && document.querySelector('.stream')?.innerText.includes(${JSON.stringify(prompts[1])})`));
    await preview('小舟的主页', '绘画');
    const previousLog = join(previous.workspace, '.agent', 'sessions', previous.log);
    const originalLog = fs.readFileSync(previousLog, 'utf8');
    const existing = join(root, 'existing');
    const empty = join(root, 'no-entry');
    for (const dir of [existing, empty]) fs.mkdirSync(dir);
    const page = join(existing, 'index.html');
    fs.writeFileSync(page, imported);
    await openFolder(existing, 'supported');
    assert.match(await js(`document.querySelector('.diagnosis-card').innerText`), /index\.html/);
    const stale = await js(`document.querySelector('.stream')?.innerText.includes(${JSON.stringify(prompts[0])}) ?? false`);
    await shot(stale ? '01-before' : '02-after');
    assert.equal(stale, false, 'old transcript attached to imported folder');
    await js(`new MutationObserver((_, observer) => {
      const progress = document.querySelector('.work-progress-strip');
      if (progress?.getClientRects().length && progress.innerText) { window.progressSeen = true; observer.disconnect(); }
    }).observe(document.body, { childList: true, subtree: true })`);
    await send('保留原有标题，把清晨改为日落');
    await until('edit existing file', () => fs.readFileSync(page, 'utf8') === imported.replace('清晨', '日落'));
    const importedPreview = await preview('山谷', '日落');
    await shot('03-edited');
    await shot('04-preview', importedPreview);
    await action('在 Finder 中显示');
    await until('imported folder in Finder', () => revealed === existing);
    assert.equal(await js('window.progressSeen'), true, 'no visible import progress');
    const active = await js(`document.querySelector('.session.active')?.dataset.sessionId`);
    assert.ok(active);
    assert.ok(fs.existsSync(join(existing, '.agent', 'sessions', `${active}.jsonl`)), 'missing session in existing project');
    assert.ok(await js(`!!document.querySelector('.zone-stream .diagnosis-card[data-verdict="supported"]')?.getClientRects().length`));
    await click('.diagnosis-card .x');
    await until('supported diagnosis dismissed', () => js(`!document.querySelector('.diagnosis-card')`));
    await openFolder(existing, 'supported');
    assert.equal(await js(`document.querySelector('.session.active')?.dataset.sessionId`), active, 'same folder lost its chat');
    assert.ok(await js(`document.querySelector('.stream')?.innerText.includes('保留原有标题，把清晨改为日落')`));
    scriptFor(process.env.M3A_MAIN_SCRIPT, []);
    await send('仅核对标题，不改动内容');
    await until('same folder follow-up', () => js(`document.querySelector('.stream')?.innerText.includes('仅核对标题') && !document.querySelector('.send-btn.stop')`));
    assert.deepEqual(userMessages(existing), ['保留原有标题，把清晨改为日落', '仅核对标题，不改动内容']);
    console.log('PASS 已有网页：导入、进度、原文件修改、预览及 Finder 目标');
    await openFolder(empty, 'unsupported');
    const mostRecent = await js(`window.agent.listProjects({ recentFirst: true }).then(records => records[0]?.path)`);
    console.log('最近打开首项:', mostRecent?.split('/').at(-1));
    // The diagnosis must remain visible after the first message in the new folder.
    assert.equal(await js(`!!document.querySelector('.work-product-bar')`), false, 'stale product bar from previous project');
    scriptFor(process.env.M3A_MAIN_SCRIPT, []);
    await send('只说明这个目录能否预览，不修改文件');
    await until('session in unsupported folder', () => js(`!!document.querySelector('.session.active') && document.querySelector('.stream')?.innerText.includes('只说明这个目录能否预览') && !document.querySelector('.send-btn.stop')`));
    const detail = await js(`document.querySelector('.zone-stream .diagnosis-card').innerText`);
    for (const part of ['no-entry', '当前不支持', '没有可预览的网页入口', '下一步', 'index.html']) assert.ok(detail.includes(part), part);
    assert.ok(await js(`document.querySelector('.session.active')?.dataset.sessionId`), 'expected active session');
    await shot('05-unsupported');
    assert.deepEqual(userMessages(empty), ['只说明这个目录能否预览，不修改文件']);
    await click('.diagnosis-card .x');
    await until('diagnosis dismissed', () => js(`!document.querySelector('.diagnosis-card')`));
    assert.equal(fs.readFileSync(previousLog, 'utf8'), originalLog, 'import changed original session');
    assert.equal(fs.readFileSync(join(previous.workspace, 'index.html'), 'utf8'), finalPage);
    assert.equal(fs.readdirSync(works).length, 1);
    assert.ok(!fs.existsSync(join(empty, 'index.html')));
    console.log('PASS 活动会话中导入空目录：说明原因、下一步，可关闭；没有改动默认作品');
    const rail = '.app-rail-main';
    assert.equal(await js(`document.querySelector('${rail} [data-destination="bots"]')?.innerText.trim()`), '智能体');
    assert.equal(await js(`!!document.querySelector('${rail} [data-destination="plugins"]')`), false);
    await js(`document.querySelector('${rail} [data-more]').focus()`);
    key('Enter');
    await until('more menu', () => js(`!!document.querySelector('.desktop-more [data-destination="plugins"]')?.getClientRects().length`));
    assert.deepEqual(await js(`[...document.querySelectorAll('.desktop-more [data-destination]')].map(el => el.dataset.destination)`), ['plugins', 'memory', 'automation']);
    key('Escape');
    console.log('PASS 智能体一级入口，更多菜单含插件、记忆、自动化');
    for (const [name, marker, data, reason] of [
      ['backend', 'Dockerfile', '# marker', 'Dockerfile'],
      ['php', 'index.php', '', 'index.php'],
      ['bundler', 'package.json', '{"dependencies":{"webpack":"*"}}', 'webpack'],
    ]) {
      const folder = join(root, name);
      fs.mkdirSync(folder);
      fs.writeFileSync(join(folder, 'index.html'), imported);
      fs.writeFileSync(join(folder, marker), data);
      await openFolder(folder, 'unsupported');
      const text = await js(`document.querySelector('.diagnosis-card').innerText`);
      for (const part of [name, reason, '当前不支持', '下一步']) assert.ok(text.includes(part), part);
      if (name !== 'bundler') await click('.diagnosis-card .x');
    }
    await js(`[...document.querySelectorAll('.session[data-session-id]')].find(el => el.innerText.includes('做一页介绍自己的网页')).click()`);
    await preview('小舟的主页', '绘画');
    const wrongDiagnosis = await js(`document.querySelector('.diagnosis-card')?.innerText.includes('bundler') ?? false`);
    console.log('原会话残留其他目录诊断:', wrongDiagnosis);
    assert.equal(mostRecent, empty, 'recent menu ranks previous project first');
    assert.equal(wrongDiagnosis, false, 'other project diagnosis in original chat');
    // An explicitly chosen folder can also have the same parent name as an automatic workspace.
    const named = join(root, 'other', 'temp-workspaces', 'chosen');
    fs.mkdirSync(named, { recursive: true });
    await openFolder(named, 'unsupported');
    await send('只检查我刚刚打开的目录');
    await until('message in chosen folder', () => js(`document.querySelector('.stream')?.innerText.includes('只检查我刚刚打开的目录') && !document.querySelector('.send-btn.stop')`));
    assert.deepEqual(userMessages(named), ['只检查我刚刚打开的目录']);
    assert.equal(fs.readdirSync(works).length, 1);
    finish();
    return;
  }
  if (reopen) await preview('小舟的主页', '摄影');
  await send(message);
  if (!reopen) {
    const card = '[data-gate="clarify"]';
    await until('clarification and progress', () => js(`!!document.querySelector('${card}') && !!document.querySelector('.work-progress-strip')?.innerText`));
    for (const [question, answer] of Object.entries(answers)) {
      await until(question, () => js(`document.querySelector('${card} .q-text')?.innerText === ${JSON.stringify(question)}`));
      if (await js(`!!document.querySelector('${card} textarea')`)) {
        await fill(`${card} textarea`, answer);
        if (await js(`!!document.querySelector('${card} .card-actions .secondary')`)) await click(`${card} .card-actions .secondary`);
      } else {
        await js(`[...document.querySelectorAll('${card} .o-label')].find(el => el.innerText === ${JSON.stringify(answer)}).click()`);
      }
    }
    await click(`${card} [data-gate-accept]`);
  }
  await until(`${phase}: page written`, async () => {
    if (!fs.existsSync(works)) return false;
    const names = fs.readdirSync(works);
    if (!names.length) return false;
    assert.equal(names.length, 1, 'unexpected second workspace');
    const page = join(works, names[0], 'index.html');
    return fs.existsSync(page) && fs.readFileSync(page, 'utf8').includes(reopen ? '绘画' : '摄影');
  });
  const workspace = join(works, fs.readdirSync(works)[0]);
  const page = join(workspace, 'index.html');
  const expected = [prompts[0]];
  const original = reopen ? JSON.parse(fs.readFileSync(identity, 'utf8')) : null;
  if (!reopen) {
    assert.equal(fs.readFileSync(page, 'utf8'), first);
    await action('查看作品');
    const wc = await preview('小舟', '摄影');
    await action('点选修改');
    await until('picker ready', () => wc.executeJavaScript('window.__cairnPickActive === true'));
    const point = await wc.executeJavaScript(`(() => {
      const r = document.getElementById('title').getBoundingClientRect();
      const x = Math.round(r.left + 10), y = Math.round(r.top + r.height / 2);
      return { x, y, hit: document.elementFromPoint(x, y)?.id };
    })()`);
    assert.equal(point.hit, 'title');
    win.focus();
    wc.focus();
    wc.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y });
    await until('picker highlights #title', () => wc.executeJavaScript(`
      [...document.querySelectorAll('div')].some(el => el.innerText === '#title' && el.getClientRects().length)
    `));
    for (const type of ['mouseDown', 'mouseUp']) {
      wc.sendInputEvent({ type, x: point.x, y: point.y, button: 'left', clickCount: 1 });
    }
    await until('selected element chip', () => js(`document.querySelector('.attach-strip')?.innerText.includes('<h1#title>')`));
    expected.push(`浏览器中选中的页面元素（${wc.getURL()}）：\n选择器：#title\nHTML 片段：<h1 id="title">小舟</h1>\n\n${pickPrompt}`);
    scriptFor(process.env.M3A_MAIN_SCRIPT, editCalls('edit-title', '小舟', '小舟的主页'));
    await send(pickPrompt);
    await until('picked edit written', () => fs.readFileSync(page, 'utf8') === picked);
  } else {
    expected.push(original.pickMessage, prompts[1]);
  }
  await preview('小舟的主页', reopen ? '绘画' : '摄影');
  await action('在 Finder 中显示');
  await until('Finder target', () => revealed !== undefined);
  assert.equal(fs.readdirSync(works).length, 1, 'unexpected duplicate after edit');
  assert.ok(!fs.existsSync(join(root, 'startup', 'index.html')), 'wrote to startup directory');
  assert.equal(revealed, workspace);
  assert.equal(fs.readFileSync(page, 'utf8'), reopen ? finalPage : picked);
  const id = await js(`document.querySelector('.session.active')?.dataset.sessionId`);
  assert.ok(id, 'active session missing');
  const sessions = join(workspace, '.agent', 'sessions');
  const logs = fs.readdirSync(sessions).filter(x => x.endsWith('.jsonl'));
  assert.equal(logs.length, 1, 'messages split across multiple logs');
  const events = fs.readFileSync(join(sessions, logs[0]), 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(events.filter(e => e.type === 'user_message').map(e => e.content), expected);
  for (const [callId, before] of [['edit-title', first], ...(reopen ? [['edit-page', picked]] : [])]) {
    const result = events.find(e => e.type === 'tool_result' && e.callId === callId && e.ok);
    assert.ok(result?.snapshotId, `missing original before ${callId}`);
    assert.equal(fs.readFileSync(join(workspace, result.snapshotId), 'utf8'), before);
  }
  const clarification = events.find(e => e.type === 'tool_result' && e.callId === 'product-clarify' && e.ok);
  assert.deepEqual(JSON.parse(clarification.output), answers);
  const current = { workspace, id, log: logs[0], pickMessage: expected[1] };
  if (reopen) assert.deepEqual(current, original);
  else fs.writeFileSync(identity, JSON.stringify(current));
  console.log(`PASS ${phase}: 预览、原件快照、Finder 目标、会话和 ${expected.length} 条用户消息`);
  finish();
}

if (!process.versions.electron) run();
else probe().catch(error => { console.error(error); require('electron').app.exit(1); });
