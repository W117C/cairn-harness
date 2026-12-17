// 「运行内核」设置页 + 检查器「内核」页的离屏真渲染冒烟（2026-12-17）。
//
// 判什么（渲染层真实行为，不是源码文本）：
//   1. 设置页「运行内核」四档都渲染，每档卡里带参数摘要（步数/压缩线），选中态来自设置；
//   2. 点「深度」⇒ 真的写 `{ kernelProfile: "deep" }`（单键直写，不裹进 panelPatch）；
//   3. 切到别的分区再回来，选中态仍是深度（夹具回读合并后的设置，证人不过期）；
//   4. 检查器：推一条带 runtimeFace 的会话事件 ⇒ 出现「这一轮的内核档位」Tab，
//      点开能读到档位/步数/工具面字符数/记录行号；窄宽 880 下无横向溢出；
//   5. 全程 0 渲染层控制台错误。
//
// 前置：`pnpm --filter cairn-desktop build`
// 运行：env -u ELECTRON_RUN_AS_NODE pnpm --filter cairn-desktop exec electron \
//        scripts/kernel-profile-smoke.cjs [输出目录]
const { app, BrowserWindow, nativeTheme } = require("electron");
const { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");

const profile = mkdtempSync(join(tmpdir(), "cairn-kernel-profile-profile-"));
app.setPath("userData", profile);
nativeTheme.themeSource = "light";
app.on("quit", () => { rmSync(profile, { recursive: true, force: true }); });
const out = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "cairn-kernel-profile-"));
mkdirSync(out, { recursive: true });

async function main() {
  await app.whenReady();
  const protocol = readFileSync(join(__dirname, "../../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((m, i) => ({ name: m[1], isArray: /Promise<[^>]*\[\]/.test(body.slice(m.index, starts[i + 1]?.index ?? body.length)) }));
  const win = new BrowserWindow({
    width: 1440, height: 900, show: false,
    webPreferences: {
      backgroundThrottling: false,
      offscreen: true,
      preload: join(__dirname, "ui-gallery-preload.cjs"),
      additionalArguments: ["--cairn-api-members=" + JSON.stringify(members), "--cairn-protocol-version=" + String(version)],
    },
  });
  const errors = [];
  win.webContents.on("console-message", (d) => { if (d.level === "error") { errors.push(d.message); console.error("renderer:", d.message); } });
  const js = (s) => win.webContents.executeJavaScript(s);
  const pause = (ms = 250) => new Promise((r) => setTimeout(r, ms));
  const checks = [];
  const check = (name, ok, detail) => { checks.push({ name, ok: ok === true, detail }); console.log(`${ok === true ? "PASS" : "FAIL"} ${name} ${JSON.stringify(detail)}`); };
  async function waitFor(predicate, label, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) { if (await predicate()) return true; await pause(80); }
    throw new Error("Timeout: " + label);
  }
  const pointerOn = async (findExpr) => {
    const point = await js(`(() => { const el = ${findExpr}; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`);
    if (point === null) return false;
    win.webContents.sendInputEvent({ type: "mouseDown", ...point, button: "left", clickCount: 1 });
    win.webContents.sendInputEvent({ type: "mouseUp", ...point, button: "left", clickCount: 1 });
    await pause(300);
    return true;
  };
  const shot = async (name) => writeFileSync(join(out, name + ".png"), (await win.webContents.capturePage()).toPNG());
  const nav = (label) => `[...document.querySelectorAll('.sp-nav-item')].find((el) => el.textContent.trim() === ${JSON.stringify(label)})`;

  await win.loadFile(process.env.CAIRN_RENDERER_ENTRY ?? join(__dirname, "../dist/index.html"));
  await pause(1400);
  await win.webContents.focus();
  win.webContents.sendInputEvent({ type: "keyDown", keyCode: ",", modifiers: ["meta"] });
  win.webContents.sendInputEvent({ type: "keyUp", keyCode: ",", modifiers: ["meta"] });
  await waitFor(() => js(`!!document.querySelector('.sp-nav')`), "settings panel");

  const opened = await pointerOn(nav("运行内核"));
  await waitFor(() => js(`document.querySelector('.sp-body')?.innerText.includes('按任务自动选')`), "kernel section");
  const initial = await js(`(() => {
    const cards = [...document.querySelectorAll('.sp-body [role="radio"]')];
    return {
      count: cards.length,
      titles: cards.map((c) => c.querySelector('.ss-opt-title')?.textContent ?? ''),
      metas: cards.map((c) => c.dataset.meta ?? ''),
      checked: cards.filter((c) => c.getAttribute('aria-checked') === 'true').map((c) => c.querySelector('.ss-opt-title')?.textContent),
      overflow: (() => { const b = document.querySelector('.sp-body'); return b !== null && b.scrollWidth > b.clientWidth + 1; })(),
    };
  })()`);
  check("「运行内核」点得开，四档齐全", opened === true && initial.count === 4, initial);
  check("四档标题 = 自动/精简/标准/深度", JSON.stringify(initial.titles) === JSON.stringify(["自动", "精简", "标准", "深度"]), initial.titles);
  // 自动档没有固定参数（它按任务形状选），但必须说清「不减少可用工具」；三个实档各带完整参数。
  check("每档卡内带参数摘要（实档步数+压缩时机；自动档说明选档与工具面）",
    initial.metas[0].includes("不减少可用工具") &&
      initial.metas.slice(1).every((m) => m.includes("步上限") && m.includes("压缩时机")),
    initial.metas);
  check("缺省选中「自动」", JSON.stringify(initial.checked) === JSON.stringify(["自动"]), initial.checked);
  check("设置页无横向溢出", initial.overflow === false, initial.overflow);
  await shot("01-kernel-auto");

  const clicked = await pointerOn(`[...document.querySelectorAll('.sp-body [role="radio"]')].find((c) => c.querySelector('.ss-opt-title')?.textContent === '深度')`);
  await waitFor(() => js(`window.__cairnSettingsCalls().some((p) => p.kernelProfile === 'deep')`), "kernelProfile=deep write");
  const write = await js(`window.__cairnSettingsCalls().filter((p) => p.kernelProfile !== undefined)`);
  check("点「深度」只写单键 kernelProfile（不夹带别的键）",
    clicked === true && write.length > 0 && write.every((p) => Object.keys(p).length === 1 && p.kernelProfile === "deep"), write);
  const afterClick = await js(`(() => [...document.querySelectorAll('.sp-body [role="radio"]')].filter((c) => c.getAttribute('aria-checked') === 'true').map((c) => c.querySelector('.ss-opt-title')?.textContent))()`);
  check("选中态立即跟随（深度）", JSON.stringify(afterClick) === JSON.stringify(["深度"]), afterClick);
  await shot("02-kernel-deep");

  await pointerOn(nav("通用"));
  await pause(300);
  await pointerOn(nav("运行内核"));
  await waitFor(() => js(`document.querySelector('.sp-body')?.innerText.includes('按任务自动选')`), "kernel section again");
  const persisted = await js(`(() => [...document.querySelectorAll('.sp-body [role="radio"]')].filter((c) => c.getAttribute('aria-checked') === 'true').map((c) => c.querySelector('.ss-opt-title')?.textContent))()`);
  check("切走再回来仍选中深度（回读的是保存后的设置，不是旧快照）", JSON.stringify(persisted) === JSON.stringify(["深度"]), persisted);

  // 检查器：回到主界面，推一条带 runtimeFace 的会话事件。
  await pointerOn(`document.querySelector('.sp-back')`);
  await pause(500);
  await pointerOn(`document.querySelector('.session')`);
  await pause(600);
  await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', metaKey: true, altKey: true, bubbles: true }))`);
  await pause(400);
  const sessionId = await js(`document.querySelector('.session[aria-current="true"], .session.on, .session')?.dataset.sessionId ?? null`);
  const faceEvent = {
    type: "session_meta_update",
    patch: {},
    session_id: "s1",
    runtimeFace: {
      toolFace: "aaaaaaaaaaaaaaaa",
      toolNames: ["grep", "read_file", "write_file"],
      pluginFace: "bbbbbbbbbbbbbbbb",
      plugins: ["office@cccccccccccccccc"],
      pluginState: "ok",
      mcpFailed: [],
      contentPackState: "ok",
      contentPacks: [],
      bundleFace: "eeeeeeeeeeeeeeee",
      bundles: ["bundle.tool.probe@ffffffffffffffff"],
      bundleState: "ok",
      settingsFace: "dddddddddddddddd",
      settings: {
        provider: "deepseek", model: "deepseek-chat",
        kernelProfile: "deep", kernelMaxSteps: "120", kernelThinking: "high",
        thinkingExplicit: "off",
        kernelAutoVerifyRepair: "true", kernelDeliveryRepair: "true", kernelCompactionRatio: "0.7",
        quality: "true",
      },
      appVersion: "0.2.0",
      protocolVersion: version,
      toolSpecChars: 4321,
      skillsFace: { chars: 900, dropped: 0, nameOnly: 0 },
      promptExtras: { sha256: "ffffffffffffffff", chars: 480 },
      kernelReason: "auto:deep-hint",
    },
  };
  await js(`window.__cairnPushEvent(${JSON.stringify(faceEvent)})`);
  await pause(500);
  const tab = await pointerOn(`[...document.querySelectorAll('.isp-tab')].find((el) => el.textContent.trim() === '内核')`);
  await pause(350);
  const kernel = await js(`(() => {
    const body = document.querySelector('.isp-body');
    return {
      text: body?.innerText ?? '',
      overflowX: body !== null && body.scrollWidth > body.clientWidth + 1,
      rows: [...document.querySelectorAll('.isp-kv')].map((r) => r.innerText.replace(/\\n/g, ':')),
    };
  })()`);
  check("检查器出现内核 Tab 且点得开", tab === true && kernel.text.includes("这一轮的内核档位"), { tab, head: kernel.text.slice(0, 80) });
  // 思考档显示人读文案（「高」），不是内部 id `high`——与设置页同一张表。
  check("读数逐项在场：deep / 120 / 高 / 工具 3 把 / 4321 / deepseek-chat / 行号",
    ["deep", "120", "高", "3 把", "4321", "deepseek-chat"].every((t) => kernel.text.includes(t)) && /#\d+/.test(kernel.text),
    kernel.rows);
  check("质量模式有读数（换工具面/强制绿验是一级开关，检查器要看得见）",
    kernel.rows.some((r) => r.includes("质量模式") && r.includes("开")),
    kernel.rows.filter((r) => r.includes("质量模式")));
  check("模块包面有读数（1 个）",
    kernel.rows.some((r) => r.includes("模块包") && r.includes("1 个")),
    kernel.rows.filter((r) => r.includes("模块包")));
  check("插件装载状态有读数（正常）",
    kernel.rows.some((r) => r.includes("插件装载") && r.includes("正常")),
    kernel.rows.filter((r) => r.includes("插件装载")));
  check("连不上的 MCP 有读数（0 台）",
    kernel.rows.some((r) => r.includes("连不上的 MCP") && /(^|:)0$/.test(r)),
    kernel.rows.filter((r) => r.includes("连不上的 MCP")));
  check("内容包注入有读数（正常）",
    kernel.rows.some((r) => r.includes("内容包注入") && r.includes("正常")),
    kernel.rows.filter((r) => r.includes("内容包注入")));
  check("技能路由面有读数（字符数 + 截断）",
    kernel.rows.some((r) => r.includes("技能路由") && r.includes("900 字符")),
    kernel.rows.filter((r) => r.includes("技能路由")));
  check("系统附加提示有读数（只记字数）",
    kernel.rows.some((r) => r.includes("系统附加提示") && r.endsWith("480 字")),
    kernel.rows.filter((r) => r.includes("系统附加提示")));
  check("模块包账本状态有读数（正常）",
    kernel.rows.some((r) => r.includes("模块包账本") && r.includes("正常")),
    kernel.rows.filter((r) => r.includes("模块包账本")));
  // 选档依据翻成人话，不把 auto:deep-hint 这种内部 id 直接甩给用户。
  check("选档依据翻成人话（不显示内部 id）",
    kernel.text.includes("选档依据") && kernel.text.includes("出现多阶段/重构类动词，自动选深度档") && !kernel.text.includes("auto:deep-hint"),
    kernel.rows.filter((r) => r.includes("选档依据")));
  // 用户显式思考档压过档位表：两格同时在场，且都翻成人话（「高」是档位表，「关闭」是用户指定）。
  check("用户显式思考档单独一行（关闭），档位表那格仍是高",
    kernel.rows.some((r) => r.includes("你指定的思考档") && r.endsWith("关闭")) &&
    kernel.rows.some((r) => /(^|:)思考档:高$/.test(r)),
    kernel.rows.filter((r) => r.includes("思考档")));
  check("检查器无横向溢出", kernel.overflowX === false, kernel.overflowX);
  await shot("03-inspector-kernel");

  win.setContentSize(880, 640);
  await pause(600);
  // 窄窗下检查器可能已被自动收起（主区让位）：先按 ⌘⌥I 重新展开，再量溢出。
  await js(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', code: 'KeyI', metaKey: true, altKey: true, bubbles: true }))`);
  await pause(700);
  await pointerOn(`[...document.querySelectorAll('.isp-tab')].find((el) => el.textContent.trim() === '内核')`);
  await pause(350);
  const narrow = await js(`(() => {
    const col = document.querySelector('.inspector-col');
    const visible = col !== null && col.getBoundingClientRect().width > 0 && !col.hasAttribute('inert');
    const body = document.querySelector('.isp-body');
    const page = document.querySelector('.sp-body');
    return {
      visible,
      // 收起的检查器宽 0：隐藏元素的 scrollWidth 不是布局事实，不算溢出。
      inspector: visible && body !== null && body.scrollWidth > body.clientWidth + 1,
      settings: page !== null && page.scrollWidth > page.clientWidth + 1,
    };
  })()`);
  check("窄宽 880：检查器与设置页都不横向溢出", narrow.inspector === false && narrow.settings === false, narrow);
  await shot("04-narrow-inspector");

  check("全程无渲染层控制台错误", errors.length === 0, errors);
  writeFileSync(join(out, "checks.json"), JSON.stringify({ fixtureData: true, sessionId, checks, errors }, null, 2));
  const passed = checks.filter((c) => c.ok).length;
  console.log(`[kernel-profile-smoke] ${passed}/${checks.length} PASS\nEvidence: ${out}`);
  app.exit(passed === checks.length ? 0 : 1);
}
const watchdog = setTimeout(() => { console.error("kernel-profile-smoke: 超时"); app.exit(1); }, 90_000);
watchdog.unref();
main().catch((err) => { console.error(err); app.exit(2); });
