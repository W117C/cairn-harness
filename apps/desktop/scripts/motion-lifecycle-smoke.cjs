// Synthetic AgentApi, isolated Electron profile; no provider, credentials or user sessions.
const { app, BrowserWindow, nativeTheme } = require('electron');
const { mkdtempSync, readFileSync, mkdirSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const profile = mkdtempSync(join(tmpdir(), 'cairn-motion-profile-'));
app.setPath('userData', profile);
nativeTheme.themeSource = 'light';
app.on('quit', () => rmSync(profile, { recursive: true, force: true }));
const out = resolve(process.argv[2] ?? mkdtempSync(join(tmpdir(), 'cairn-motion-')));
mkdirSync(out, { recursive: true });
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

async function main() {
  await app.whenReady();
  const protocol = readFileSync(join(__dirname, '../../../src/main/ipc-protocol.ts'), 'utf8');
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
  const start = protocol.indexOf('export interface AgentApi');
  const body = protocol.slice(start, protocol.indexOf('\n}', start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((s, i) => ({ name: s[1], isArray: /Promise<[^>]*\[\]/.test(body.slice(s.index, starts[i + 1]?.index ?? body.length)) }));
  const win = new BrowserWindow({ width: 1440, height: 900, show: false, webPreferences: {
    preload: join(__dirname, 'ui-gallery-preload.cjs'),
    additionalArguments: ['--cairn-api-members=' + JSON.stringify(members), '--cairn-protocol-version=' + version, '--cairn-steer-fixture', '--cairn-motion-fixture'],
  } });
  const errors = [];
  win.webContents.on('console-message', (d) => { if (d.level === 'error') errors.push(d.message); });
  const js = (source) => win.webContents.executeJavaScript(source);
  const waitFor = async (source) => {
    const until = Date.now() + 15000;
    while (Date.now() < until) { if (await js(source)) return; await pause(10); }
    throw new Error('Timed out: ' + source);
  };
  const checks = [];
  const check = async (name, source) => {
    const detail = await js(source);
    const ok = detail === true || detail.ok === true;
    checks.push({ name, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(detail)}`);
  };
  const send = async (text) => {
    await js(`(() => { const el = document.querySelector('.composer-card textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await pause(30);
    await js(`document.querySelector('.composer-card textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }))`);
  };
  const emit = async (event) => { await js(`window.__cairnPushEvent(${JSON.stringify({ ...event, session_id: 's2', workspace: '/tmp/demo-ws', ts: Date.now() })})`); await pause(40); };
  const waiting = `document.querySelectorAll('[aria-label="等待模型输出"] .cairn-loader').length`;
  const noMotion = `!document.querySelector('[aria-label="等待模型输出"]') && !document.querySelector('.send-btn.stop') && !document.querySelector('.reading .cairn-loader')`;
  await win.loadFile(join(__dirname, '../dist/index.html'));
  await waitFor(`!!document.querySelector('.composer-card textarea') && !!document.querySelector('.session')`);
  await send('检查发送与输出动效');
  await pause(40);
  await check('首页 createSession 尚未完成时立即有等待 Logo', `${waiting} === 1 && window.__cairnRuns().length === 0`);
  await js(`document.querySelector('.session[data-session-id="s1"]').click()`);
  await pause(40);
  await check('建会话期间切到已有空闲会话不会借用 pendingSend 动效', `${waiting} === 0 && !document.querySelector('.send-btn.stop') && window.__cairnRuns().length === 0`);
  await waitFor(`window.__cairnRuns().length === 1 && !!document.querySelector('.send-btn.stop')`);
  await check('user_message 与首个 delta 都未到达时等待 Logo 仍在', `${waiting} === 1`);
  await pause(1350);
  await check('运行时不再出现顶部流光（只留停止键与对话流标记）', `!document.querySelector('.gen-bar') && !!document.querySelector('.send-btn.stop')`);
  await js(`document.documentElement.setAttribute('data-reduce-motion', 'true')`);
  await pause(40);
  await check('应用内减弱动效停掉逐格加载标动效', `(() => { const css = getComputedStyle(document.querySelector('.cairn-loader path')); return { ok: css.animationName === 'none', animation: css.animationName }; })()`);
  await check('减弱动效覆盖按钮过渡和伪元素延迟', `(() => {
    const button = document.querySelector('.send-btn.stop');
    const style = getComputedStyle(button);
    const pseudo = getComputedStyle(button, '::after');
    return parseFloat(style.transitionDuration) <= 0.00001 && parseFloat(pseudo.animationDuration) <= 0.00001 && pseudo.animationDelay === '0s';
  })()`);
  await js(`document.documentElement.removeAttribute('data-reduce-motion')`);
  await pause(40);
  await check('恢复动效后逐格加载标继续动', `getComputedStyle(document.querySelector('.cairn-loader path')).animationName === 'cairn-cell'`);
  await emit({ type: 'user_message', content: '检查发送与输出动效' });
  await check('用户事件抵达时没有等待 Logo 闪退', `${waiting} === 1`);
  await emit({ type: 'todo_updated', callId: 'tasks', items: [
    { text: '确认项目目录', state: 'done' }, { text: '检查输入框布局', state: 'pending' }, { text: '运行桌面端测试', state: 'pending' },
  ] });
  await emit({ type: 'thinking_delta', callId: 'motion-1', text: '检查不同宽度下的输入框。' });
  await waitFor(`!!document.querySelector('.row.think[data-running=true] .think-toggle')`);
  await check('当前轮显示实际清单和进度', `document.querySelector('.turn-progress .ws-count')?.textContent === '1/3' && document.querySelectorAll('.turn-progress .ws-item.done').length === 1`);
  await check('思考中默认收起，不锁定开关', `document.querySelector('.row.think[data-running=true] .think-body').inert && document.querySelector('.row.think[data-running=true] .think-toggle').getAttribute('aria-expanded') === 'false' && !document.querySelector('.row.think[data-running=true] .think-toggle').hasAttribute('aria-disabled')`);
  await check('只收到思考时没有第二个光标或加载标', `document.querySelectorAll('.reading .cairn-loader').length === 1 && !document.querySelector('.reading .cursor')`);
  await pause(350);
  writeFileSync(join(out, 'progress.png'), (await win.webContents.capturePage()).toPNG());
  await js(`document.querySelector('.row.think[data-running=true] .think-toggle').click()`);
  await emit({ type: 'thinking_delta', callId: 'motion-1', text: '核对临界尺寸。' });
  await waitFor(`document.querySelector('.row.think[data-running=true] .think-body').textContent.includes('核对临界尺寸')`);
  await check('展开后持续接收思考内容', `!document.querySelector('.row.think[data-running=true] .think-body').inert && document.querySelector('.row.think[data-running=true] .think-body').textContent.includes('核对临界尺寸')`);
  await js(`document.querySelector('.row.think[data-running=true] .think-toggle').click()`);
  await waitFor(`document.querySelector('.row.think[data-running=true] .think-body').inert`);
  await emit({ type: 'assistant_delta', callId: 'motion-1', text: '先读取项目。' });
  await check('首个增量接替等待 Logo 并保留追字光标', `${waiting} === 0 && document.querySelectorAll('.row.assistant .spark .cairn-loader').length === 1 && !!document.querySelector('.row.assistant .cursor')`);
  await emit({ type: 'usage', inputTokens: 10, outputTokens: 5 });
  await check('模型输出已完成时不在收尾阶段补出等待 Logo', `${waiting} === 0 && !document.querySelector('.row.assistant .cursor')`);
  await emit({ type: 'tool_call', id: 'motion-tool', name: 'read_file', args: { path: 'README.md' } });
  await check('工具执行阶段不重复显示模型等待', `${waiting} === 0`);
  await emit({ type: 'tool_result', callId: 'motion-tool', ok: true, output: 'fixture' });
  await check('工具收口后立即等待下一段模型输出', `${waiting} === 1`);
  await emit({ type: 'agent_status', agent_id: 'worker', status: 'done' });
  await check('worker 终态不会结束主模型等待', `${waiting} === 1 && !!document.querySelector('.send-btn.stop')`);
  await emit({ type: 'assistant_delta', callId: 'motion-2', text: '项目检查完成。' });
  await check('下一段输出接替等待且 Logo 不重复', `${waiting} === 0 && document.querySelectorAll('.row.assistant .spark .cairn-loader').length === 1`);
  await emit({ type: 'usage', inputTokens: 10, outputTokens: 5 });
  await emit({ type: 'error', message: 'synthetic request failure' });
  await check('请求错误立即清掉模型等待', `${waiting} === 0`);
  await js(`window.__cairnReleaseRun({ ok: false, error: 'synthetic request failure' })`);
  await waitFor(`!document.querySelector('.send-btn.stop')`);
  await check('失败后撤下运行清单，保留错误消息', `!document.querySelector('.turn-progress') && !!document.querySelector('.error-row')`);
  await check('失败收束后无残留 Logo 或顶部运行态', noMotion);
  await send('切换会话边界');
  await waitFor(`window.__cairnRuns().length === 2`);
  await check('已有会话再次发送，首个 user 事件前也显示等待', `${waiting} === 1`);
  await js(`document.querySelector('.session[data-session-id="s1"]').click()`);
  await waitFor(`!document.querySelector('.send-btn.stop')`);
  await check('切到空闲会话不携带其他会话等待态', noMotion);
  await js(`document.querySelector('.session[data-session-id="s2"]').click()`);
  await waitFor(`!!document.querySelector('.send-btn.stop')`);
  await js(`document.querySelector('.send-btn.stop').click()`);
  await waitFor(`!document.querySelector('.send-btn.stop')`);
  await check('停止后清掉等待 Logo 与顶部运行态', noMotion);
  await send('正常完成边界');
  await waitFor(`window.__cairnRuns().length === 3`);
  await emit({ type: 'agent_status', status: 'done' });
  await check('主会话完成事件立即清掉运行态', noMotion);
  await js(`window.__cairnReleaseRun({ ok: true })`);
  await pause(30);
  writeFileSync(join(out, 'final.png'), (await win.webContents.capturePage()).toPNG());
  await check('侧栏只跟随起始指针，取消拖动或窗口失焦后立即松开', `(() => {
    const handle = document.querySelector('.side-handle');
    const point = (type, pointerId) => handle.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId }));
    const dragging = () => document.body.dataset.resizing === 'sidebar';
    point('pointerdown', 1);
    point('pointerup', 2);
    if (!dragging()) return false;
    point('pointercancel', 1);
    if (dragging()) return false;
    point('pointerdown', 3);
    if (!dragging()) return false;
    window.dispatchEvent(new Event('blur'));
    return !dragging();
  })()`);
  const report = { synthetic: true, checks, errors };
  writeFileSync(join(out, 'report.json'), JSON.stringify(report, null, 2));
  const failed = checks.some(c => !c.ok) || errors.length > 0;
  console.log('Report: ' + join(out, 'report.json'));
  win.destroy();
  rmSync(profile, { recursive: true, force: true });
  app.exit(failed ? 1 : 0);
}
main().catch((err) => { console.error(err); rmSync(profile, { recursive: true, force: true }); app.exit(1); });
