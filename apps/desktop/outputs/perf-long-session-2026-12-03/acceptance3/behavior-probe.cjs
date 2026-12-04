// 第二轮/第三轮验收的真实 Electron 行为探针。
// 用法（在 apps/desktop 下）：
//   ./node_modules/.bin/electron outputs/perf-long-session-2026-12-03/acceptance3/behavior-probe.cjs perf
//   ./node_modules/.bin/electron outputs/perf-long-session-2026-12-03/acceptance3/behavior-probe.cjs fold
// perf = 800 轮合成夹具的 content-visibility / aria-hidden / 焦点例外 / DOM 不减少；
// fold = 自造一轮夹具（中间 assistant 正文在收起 process-fold 内）的 FindBar 命中/展开/可见性。
const { app, BrowserWindow, nativeTheme } = require("electron");
const { mkdtempSync, readFileSync, writeFileSync, mkdirSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const mode = process.argv[2] === "fold" ? "fold" : "perf";
const here = __dirname;
const outDir = here;
const profile = mkdtempSync(join(tmpdir(), `cairn-${mode}-probe-`));
app.setPath("userData", profile);
nativeTheme.themeSource = "light";
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const result = { mode, startedAt: new Date().toISOString(), checks: [], errors: [] };

function protocolArgs() {
  const protocol = readFileSync(resolve(here, "../../../../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((s, i) => ({ name: s[1], isArray: /Promise<[^>]*\[\]/.test(body.slice(s.index, starts[i + 1]?.index ?? body.length)) }));
  return ["--cairn-api-members=" + JSON.stringify(members), "--cairn-protocol-version=" + version];
}

async function main() {
  await app.whenReady();
  const preload = mode === "fold"
    ? join(here, "fold-fixture-preload.cjs")
    : resolve(here, "../../../scripts/ui-gallery-preload.cjs");
  const extra = mode === "fold" ? ["--cairn-acceptance3-fold-fixture"] : ["--cairn-performance-fixture", "--cairn-performance-turns=800"];
  const win = new BrowserWindow({
    width: 1440, height: 900, show: true,
    webPreferences: { preload, additionalArguments: [...protocolArgs(), ...extra] },
  });
  try { win.focus(); } catch { /* headless 兜底 */ }
  const errors = [];
  win.webContents.on("console-message", (d) => { if (d.level === "error") errors.push(d.message); });
  const js = (source) => win.webContents.executeJavaScript(source);
  const waitFor = async (expression, timeout = 30000) => {
    const started = performance.now();
    while (performance.now() - started < timeout) {
      if (await js(expression)) return true;
      await pause(10);
    }
    throw new Error("等待超时: " + expression);
  };
  const shot = async (name) => {
    const image = await win.webContents.capturePage();
    const path = join(outDir, name);
    writeFileSync(path, image.toPNG());
    return path;
  };
  const check = (name, ok, reading) => {
    result.checks.push({ name, ok: Boolean(ok), reading });
    console.log(`${ok ? "PASS" : "FAIL"} ${name}: ${JSON.stringify(reading)}`);
  };

  await win.loadFile(resolve(here, "../../../dist/index.html"));
  await waitFor(`!!document.querySelector('.session') && !!document.querySelector('.composer-card textarea')`);
  await js(`document.querySelector('.session').click()`);
  // 避免鼠标停在折叠体上触发 :hover 例外；焦点从 body 清掉。
  try { win.webContents.sendInputEvent({ type: "mouseMove", x: 2, y: 2 }); } catch { /* 忽略 */ }
  await js(`document.activeElement?.blur?.()`);

  if (mode === "perf") {
    await waitFor(`document.querySelectorAll('.row.assistant').length === 800`);
    await js(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    // 与 performance-smoke 的 800 轮状态对齐：发一轮并跑 40 个流式增量后再量 DOM。
    // 性能 smoke 的 DOM 94,299 是**含 live 行**的读数；只开历史时是 94,200。
    await js(`(()=>{
      const el=document.querySelector('.composer-card textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(el,'逐帧流式性能检查');
      el.dispatchEvent(new Event('input',{bubbles:true}));
    })()`);
    await pause(50);
    await js(`document.querySelector('.composer-card textarea').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true}))`);
    await waitFor(`[...document.querySelectorAll('.row.assistant')].at(-1)?.textContent.includes('PERF-LIVE-0')`);
    for (let i = 1; i <= 40; i++) {
      await js(`window.__cairnPerf.step(${i})`);
      await waitFor(`[...document.querySelectorAll('.row.assistant')].at(-1)?.textContent.includes('PERF-LIVE-${i}')`);
      await js(`new Promise(r=>requestAnimationFrame(r))`);
    }
    const before = await js(`({
      nodes: document.querySelectorAll('*').length,
      toolHeads: document.querySelectorAll('.tool-head').length,
      folds: document.querySelectorAll('.process-fold').length,
      collapsedFolds: document.querySelectorAll('.process-fold[data-open="false"]').length
    })`);
    const collapsed = await js(`(()=>{
      const fold = document.querySelector('.process-fold[data-open="false"]');
      if (!fold) return { missing: true };
      const body = fold.querySelector('.process-fold-body');
      const cs = getComputedStyle(body);
      return { contentVisibility: cs.contentVisibility, visibility: cs.visibility, ariaHidden: body.getAttribute('aria-hidden'), clientHeight: body.clientHeight };
    })()`);
    check("折叠态 content-visibility=hidden", collapsed.contentVisibility === "hidden", collapsed);
    check("折叠态 aria-hidden=true", collapsed.ariaHidden === "true", collapsed.ariaHidden);
    check(".tool-head=800", before.toolHeads === 800, before.toolHeads);
    check("DOM=94299", before.nodes === 94299, before.nodes);
    const shotCollapsed = await shot("behavior-800-collapsed.png");

    const focusedCollapsed = await js(`(()=>{
      const fold = document.querySelector('.process-fold[data-open="false"]');
      const toggle = fold?.querySelector('.process-fold-toggle');
      toggle?.focus();
      return fold?.querySelector('.process-fold-body') ? getComputedStyle(fold.querySelector('.process-fold-body')).contentVisibility : null;
    })()`);
    check("收起中 toggle 聚焦 content-visibility=visible", focusedCollapsed === "visible", focusedCollapsed);
    const blurredCollapsed = await js(`(()=>{
      const fold = document.querySelector('.process-fold[data-open="false"]');
      document.activeElement?.blur?.();
      return fold?.querySelector('.process-fold-body') ? getComputedStyle(fold.querySelector('.process-fold-body')).contentVisibility : null;
    })()`);
    check("失焦后 content-visibility=hidden", blurredCollapsed === "hidden", blurredCollapsed);

    await js(`document.querySelector('.process-fold[data-open="false"] .process-fold-toggle').click()`);
    await waitFor(`document.querySelector('.process-fold[data-open="true"]') !== null`);
    await pause(120);
    const expanded = await js(`(()=>{
      const fold = document.querySelector('.process-fold[data-open="true"]');
      const body = fold?.querySelector('.process-fold-body');
      const cs = body ? getComputedStyle(body) : null;
      return { contentVisibility: cs?.contentVisibility, visibility: cs?.visibility, clientHeight: body?.clientHeight ?? -1, toolHeads: document.querySelectorAll('.tool-head').length, nodes: document.querySelectorAll('*').length };
    })()`);
    check("展开 content-visibility=visible", expanded.contentVisibility === "visible", expanded);
    check("展开 clientHeight>0", expanded.clientHeight > 0, expanded.clientHeight);
    check("展开后 .tool-head=800", expanded.toolHeads === 800, expanded.toolHeads);
    check("展开后 DOM 不减少", expanded.nodes >= before.nodes, { before: before.nodes, after: expanded.nodes });
    const shotExpanded = await shot("behavior-800-expanded.png");

    // 收起中聚焦：toggle 先聚焦再点收起；React 提交后折叠体仍可见。
    await js(`(()=>{ const t=document.querySelector('.process-fold[data-open="true"] .process-fold-toggle'); t.focus(); t.click(); })()`);
    await waitFor(`document.querySelector('.process-fold[data-open="false"]') !== null`);
    await pause(120);
    const focusWhileCollapsed = await js(`(()=>{
      const fold = document.querySelector('.process-fold[data-open="false"]');
      const body = fold?.querySelector('.process-fold-body');
      return body ? getComputedStyle(body).contentVisibility : null;
    })()`);
    check("收起完成后 toggle 仍聚焦 content-visibility=visible", focusWhileCollapsed === "visible", focusWhileCollapsed);
    const blurAfterCollapse = await js(`(()=>{
      const fold = document.querySelector('.process-fold[data-open="false"]');
      document.activeElement?.blur?.();
      return fold?.querySelector('.process-fold-body') ? getComputedStyle(fold.querySelector('.process-fold-body')).contentVisibility : null;
    })()`);
    check("收起后失焦 content-visibility=hidden", blurAfterCollapse === "hidden", blurAfterCollapse);
    result.shots = { collapsed: shotCollapsed, expanded: shotExpanded };
  } else {
    await waitFor(`document.querySelectorAll('.row.assistant').length === 2 && !!document.querySelector('.process-fold')`);
    await js(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
    const before = await js(`(()=>{
      const fold = document.querySelector('.process-fold');
      const body = fold?.querySelector('.process-fold-body');
      const mid = [...document.querySelectorAll('.process-fold .row.assistant .t')].find(el => el.textContent.includes('FOLD-HIT-2026'));
      return { foldOpen: fold?.getAttribute('data-open'), contentVisibility: body ? getComputedStyle(body).contentVisibility : null, ariaHidden: body?.getAttribute('aria-hidden'), midInDom: !!mid, midText: mid?.textContent ?? null };
    })()`);
    check("夹具构造：折叠存在且收起", before.foldOpen === "false" && before.contentVisibility === "hidden", before);
    check("夹具构造：中间 assistant 正文在收起折叠内", before.midInDom, before.midText);
    const shotBefore = await shot("findbar-fold-before.png");

    const opened = await js(`(()=>{
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', code: 'KeyF', metaKey: true, bubbles: true, cancelable: true }));
      return true;
    })()`);
    await waitFor(`!!document.querySelector('.find-input')`);
    await js(`(()=>{
      const input = document.querySelector('.find-input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'FOLD-HIT-2026');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await waitFor(`document.querySelector('.process-fold')?.getAttribute('data-open') === 'true'`);
    await waitFor(`!!document.querySelector('.row.find-hit')`);
    await pause(700); // 等 smooth scroll 落定
    const after = await js(`(()=>{
      const fold = document.querySelector('.process-fold');
      const body = fold?.querySelector('.process-fold-body');
      const hit = document.querySelector('.row.find-hit');
      const hitText = hit?.querySelector('.t')?.textContent ?? null;
      const rect = hit ? (()=>{ const r=hit.getBoundingClientRect(); return { top:r.top, bottom:r.bottom, left:r.left, right:r.right, height:r.height, width:r.width }; })() : null;
      const viewport = { w: innerWidth, h: innerHeight };
      const visible = rect !== null && rect.height > 0 && rect.bottom > 0 && rect.top < viewport.h && rect.right > 0 && rect.left < viewport.w;
      const foldRect = fold ? (()=>{ const r=fold.getBoundingClientRect(); return { top:r.top, bottom:r.bottom }; })() : null;
      return { foldOpen: fold?.getAttribute('data-open'), contentVisibility: body ? getComputedStyle(body).contentVisibility : null, hitText, rect, viewport, visible, foldRect, findCount: document.querySelector('.find-count')?.textContent ?? null };
    })()`);
    check("查找后 process-fold data-open=true", after.foldOpen === "true", after.foldOpen);
    check("查找后折叠体 content-visibility=visible", after.contentVisibility === "visible", after.contentVisibility);
    check("命中行带 find-hit 且文本唯一", after.hitText?.includes("FOLD-HIT-2026") === true, after.hitText);
    check("命中行 getBoundingClientRect 在视口且非零", after.visible, { rect: after.rect, viewport: after.viewport });
    check("命中行不是只滚折叠行（命中 rect 与 fold rect 同时记录）", after.rect !== null && after.foldRect !== null, { hit: after.rect, fold: after.foldRect });
    check("FindBar 计数为 1/1", after.findCount === "1/1", after.findCount);
    const shotAfter = await shot("findbar-fold-hit.png");
    result.shots = { before: shotBefore, after: shotAfter };
  }

  result.consoleErrors = errors;
  check("控制台错误 0", errors.length === 0, errors);
  result.finishedAt = new Date().toISOString();
  result.ok = result.checks.every((c) => c.ok);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, `behavior-${mode}.json`), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ ok: result.ok, checks: result.checks.length, failed: result.checks.filter((c) => !c.ok).map((c) => c.name), shots: result.shots }));
  app.exit(result.ok ? 0 : 1);
}

setTimeout(() => { console.error("behavior-probe 超时"); app.exit(1); }, 90000).unref();
main().catch((e) => { console.error(e); app.exit(1); }).finally(() => { try { rmSync(profile, { recursive: true, force: true }); } catch { /* 忽略 */ } });
