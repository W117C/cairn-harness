// 批次 B 控件收敛视觉证据（2026-12-04）：真实 Electron + 假 AgentApi，深色 1440×900。
// 覆盖 plugins / skills / worktrees / hooks / mcp 五页的有内容态与空态；
// 断言只判本批改动的结构（公共控件出现、旧行壳消失、空态高度帽、无控制台错误）。
// 用法：ELECTRON_RUN_AS_NODE= pnpm --filter cairn-desktop exec electron scripts/controls-unify-smoke.cjs
const { app, BrowserWindow, nativeTheme } = require("electron");
const { scheduleProfileCleanup } = require("./lib/profile-cleanup.cjs");
const { mkdirSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");

const profile = mkdtempSync(join(tmpdir(), "cairn-controls-unify-"));
app.setPath("userData", profile);
nativeTheme.themeSource = "dark";
app.on("quit", () => scheduleProfileCleanup(profile));

const out = process.argv[2]
  ? resolve(process.argv[2])
  : join(__dirname, "..", "outputs", "controls-unify-2026-12-04");
mkdirSync(out, { recursive: true });

const checks = [];
const consoleErrors = [];
function check(page, name, ok, detail) {
  const entry = { page, name, ok: ok === true, detail: detail === undefined ? null : detail };
  checks.push(entry);
  console.log(`${ok === true ? "PASS" : "FAIL"} [${page}] ${name} ${detail === undefined ? "" : JSON.stringify(detail)}`);
}

async function main() {
  await app.whenReady();
  const protocol = readFileSync(join(__dirname, "../../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)[1]);
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((member, index) => ({
    name: member[1],
    isArray: /Promise<[^>]*\[\]/.test(body.slice(member.index, starts[index + 1]?.index ?? body.length)),
  }));

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      preload: join(__dirname, "ui-gallery-preload.cjs"),
      additionalArguments: [
        "--cairn-api-members=" + JSON.stringify(members),
        "--cairn-protocol-version=" + version,
        "--cairn-plugin-marketplace-fixture",
        "--cairn-controls-unify-fixture",
        "--cairn-theme=dark",
      ],
    },
  });
  win.setContentSize(1440, 900);
  win.webContents.on("console-message", (details) => {
    if (details.level === "error") {
      consoleErrors.push(details.message);
      console.error("renderer:", details.message);
    }
  });
  win.webContents.on("render-process-gone", (_event, details) => {
    consoleErrors.push("render-process-gone:" + JSON.stringify(details));
  });

  const js = (source) => win.webContents.executeJavaScript(source, true);
  const pause = (ms = 250) => new Promise((resolvePause) => setTimeout(resolvePause, ms));
  const waitFor = async (source, label, timeout = 8000) => {
    const from = Date.now();
    while (Date.now() - from < timeout) {
      if (await js(source).catch(() => false)) return true;
      await pause(80);
    }
    throw new Error(`等待超时：${label}`);
  };
  const key = async (keyCode, modifiers = []) => {
    win.webContents.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    win.webContents.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await pause(180);
  };
  const click = async (selector, label = selector) => {
    const clicked = await js(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.scrollIntoView({ block: "nearest" });
      el.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`找不到可点击元素：${label}`);
    await pause(180);
  };
  const clickByText = async (selector, text) => {
    const clicked = await js(`(() => {
      const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
        .find((candidate) => (candidate.textContent || "").trim().includes(${JSON.stringify(text)}));
      if (!el) return false;
      el.scrollIntoView({ block: "nearest" });
      el.click();
      return true;
    })()`);
    if (!clicked) throw new Error(`找不到文本「${text}」：${selector}`);
    await pause(180);
  };
  const shot = async (name) => {
    await pause(350);
    const captured = await win.webContents.capturePage();
    // Retina 离屏捕获返回 2× 位图；证据要 1440×900 CSS 像素 ⇒ 统一缩到目标尺寸。
    const image = captured.getSize().width === 1440 && captured.getSize().height === 900
      ? captured
      : captured.resize({ width: 1440, height: 900, quality: "best" });
    const png = image.toPNG();
    writeFileSync(join(out, name), png);
    const size = image.getSize();
    return { name, width: size.width, height: size.height };
  };
  const openDestination = async (id) => {
    const visible = await js(`!!document.querySelector('[data-row="${id}"]')`);
    if (!visible) {
      await click(".rail-group-label", "能力分组");
      await waitFor(`!!document.querySelector('[data-row="${id}"]')`, `${id} 入口`);
    }
    await click(`[data-row="${id}"]`);
    await waitFor(`!!document.querySelector('.destination-page[data-destination-page="${id}"]')`, `${id} 页`);
  };
  const openSettingsSection = async (label) => {
    if (!await js(`!!document.querySelector('.sp-page')`)) {
      await key(",", ["meta"]);
      await waitFor(`!!document.querySelector('.sp-page')`, "设置页");
    }
    await clickByText(".sp-nav-item", label);
    await pause(300);
  };
  const emptyMetrics = (page, selector) => js(`(() => {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    return {
      height: Math.round(rect.height * 100) / 100,
      text: (el.textContent || "").trim().replace(/\\s+/g, " "),
      maxHeight: getComputedStyle(el).maxHeight,
    };
  })()`);
  const assertEmpty = async (page, selector) => {
    const metrics = await emptyMetrics(page, selector);
    check(page, "空态可见且高度 ≤160", metrics !== null && metrics.height <= 160.01, metrics);
    return metrics;
  };

  await win.loadFile(process.env.CAIRN_RENDERER_ENTRY ?? join(__dirname, "../dist/index.html"));
  await waitFor(`(document.getElementById("root")?.innerHTML.length ?? 0) > 200`, "渲染根");
  await waitFor(`document.documentElement.dataset.theme === "dark"`, "深色主题");
  check("shell", "深色主题落位", await js(`document.documentElement.dataset.theme === "dark" && document.documentElement.dataset.mode === "dark"`));

  const images = [];

  // ── 插件：有内容（已安装卡）＋ 空态（目录为空）────────────────────────
  await openDestination("plugins");
  await waitFor(`!!document.querySelector('[data-destination-page="plugins"] .plugin-store-card')`, "插件卡片");
  const pluginTabs = await js(`[...document.querySelectorAll('[data-destination-page="plugins"] .plugin-tabs button')].map((el) => el.textContent.trim())`);
  check("plugins", "页内视图标签存在", pluginTabs.some((label) => label.includes("已安装")), pluginTabs);
  await clickByText('[data-destination-page="plugins"] .plugin-tabs button', "已安装");
  await waitFor(`!!document.querySelector('[data-destination-page="plugins"] [data-plugin-row="installed"]')`, "已安装行");
  const pluginState = await js(`(() => {
    const page = document.querySelector('[data-destination-page="plugins"]');
    const cards = [...page.querySelectorAll(".ui-card")];
    return {
      pageShell: !!page.querySelector(".ui-page"),
      cards: cards.length,
      cardRows: page.querySelectorAll('[data-plugin-row="installed"]').length,
      buttons: page.querySelectorAll(".ui-btn").length,
      legacyRows: page.querySelectorAll(".ap-li, .ap-empty, .mini-btn, .plugin-icon-btn, .plugin-operational-row").length,
      oldRowShell: page.querySelectorAll(".ap-li, .mini-btn, .plugin-operational-row").length,
    };
  })()`);
  check("plugins", "PageShell/Card/Button 公共控件出现", pluginState.pageShell && pluginState.cards > 0 && pluginState.buttons > 0, pluginState);
  check("plugins", "无旧行壳（ap-li / mini-btn / plugin-operational-row）", pluginState.oldRowShell === 0, pluginState.oldRowShell);
  images.push(await shot("01-plugins-dark.png"));
  await clickByText('[data-destination-page="plugins"] .plugin-tabs button', "发现");
  await js(`window.__cairnPluginMarketplaceFixture?.setCatalogMode("empty")`);
  await click('[data-destination-page="plugins"] .ui-page-actions button', "插件刷新");
  await waitFor(`!!document.querySelector('[data-destination-page="plugins"] .ui-empty')`, "插件空态");
  await assertEmpty("plugins", '[data-destination-page="plugins"] .ui-empty');
  images.push(await shot("01b-plugins-empty-dark.png"));
  await js(`window.__cairnPluginMarketplaceFixture?.setCatalogMode("live")`);

  // ── 技能中心：有内容卡 ＋ 空态 ────────────────────────────────────────
  await openDestination("skills");
  await waitFor(`!!document.querySelector('[data-destination-page="skills"] .ap-card')`, "技能卡");
  const skillsState = await js(`(() => {
    const page = document.querySelector('[data-destination-page="skills"]');
    return {
      pageShell: !!page.querySelector(".ui-page"),
      cards: page.querySelectorAll(".ui-card .ap-card").length,
      buttons: page.querySelectorAll(".ui-btn").length,
      oldRowShell: page.querySelectorAll(".ap-li, .mini-btn, .plugin-operational-row").length,
    };
  })()`);
  check("skills", "PageShell/Card/Button 公共控件出现", skillsState.pageShell && skillsState.cards > 0 && skillsState.buttons > 0, skillsState);
  check("skills", "无旧行壳（ap-li / mini-btn）", skillsState.oldRowShell === 0, skillsState.oldRowShell);
  images.push(await shot("02-skills-dark.png"));
  await js(`window.__cairnControlsUnify?.setEmpty("skills", true)`);
  await click('[data-destination-page="skills"] .ui-page-actions button', "技能刷新");
  await waitFor(`!!document.querySelector('[data-destination-page="skills"] .ui-empty')`, "技能空态");
  const skillsEmpty = await assertEmpty("skills", '[data-destination-page="skills"] .ui-empty');
  check("skills", "空态文案保留", (skillsEmpty?.text ?? "").includes("还没有技能"), skillsEmpty?.text);
  images.push(await shot("02b-skills-empty-dark.png"));

  // ── 工作树：ListRow 行 ＋ 空态 ────────────────────────────────────────
  await openDestination("worktrees");
  await waitFor(`!!document.querySelector('[data-destination-page="worktrees"] .ui-list-row')`, "工作树行");
  const worktreeState = await js(`(() => {
    const page = document.querySelector('[data-destination-page="worktrees"]');
    return {
      pageShell: !!page.querySelector(".ui-page"),
      card: !!page.querySelector(".ui-card"),
      rows: page.querySelectorAll(".ui-list-row").length,
      buttons: page.querySelectorAll(".ui-btn").length,
      rowButtons: page.querySelectorAll(".ui-list-row-actions .ui-btn").length,
      dirty: page.querySelectorAll('[data-dirty="true"]').length,
      oldRowShell: page.querySelectorAll(".ap-li, .mini-btn, .ap-empty").length,
      subtitle: page.querySelector(".page-frame-subtitle")?.textContent ?? "",
    };
  })()`);
  check("worktrees", "PageShell/Card/ListRow/Button 出现", worktreeState.pageShell && worktreeState.card && worktreeState.rows === 3 && worktreeState.rowButtons === 3 && worktreeState.buttons >= 3, worktreeState);
  check("worktrees", "dirty 行保留警示且无旧行壳", worktreeState.dirty === 1 && worktreeState.oldRowShell === 0, worktreeState);
  images.push(await shot("03-worktrees-dark.png"));
  await js(`window.__cairnControlsUnify?.setEmpty("worktrees", true)`);
  await click('[data-destination-page="worktrees"] .ui-page-actions button', "工作树刷新");
  await waitFor(`!!document.querySelector('[data-destination-page="worktrees"] .ui-empty')`, "工作树空态");
  const worktreeEmpty = await assertEmpty("worktrees", '[data-destination-page="worktrees"] .ui-empty');
  check("worktrees", "空态文案保留", (worktreeEmpty?.text ?? "").includes("没有遗留的工作树"), worktreeEmpty?.text);
  images.push(await shot("03b-worktrees-empty-dark.png"));

  // ── Hooks：列表卡 + ListRow + 空态 ───────────────────────────────────
  await openSettingsSection("Hooks");
  await waitFor(`!!document.querySelector('.integrations .ui-list-row')`, "Hooks 行");
  const hooksState = await js(`(() => {
    const root = document.querySelector(".integrations");
    return {
      card: !!root?.querySelector(".ui-card"),
      rows: root?.querySelectorAll(".ui-list-row").length ?? 0,
      buttons: root?.querySelectorAll(".ui-btn").length ?? 0,
      legacy: root?.querySelectorAll(".integrations-item, .mini-btn, .ap-li").length ?? 0,
    };
  })()`);
  check("hooks", "Card/ListRow/Button 公共控件出现", hooksState.card && hooksState.rows === 2 && hooksState.buttons > 0, hooksState);
  check("hooks", "无旧列表项/按钮类", hooksState.legacy === 0, hooksState.legacy);
  images.push(await shot("04-hooks-dark.png"));
  await js(`window.__cairnControlsUnify?.setEmpty("hooks", true)`);
  await click('.integrations .integrations-path button', "Hooks 重新加载");
  await waitFor(`!!document.querySelector('.integrations .ui-empty')`, "Hooks 空态");
  const hooksEmpty = await assertEmpty("hooks", ".integrations .ui-empty");
  check("hooks", "空态标题与说明保留", (hooksEmpty?.text ?? "").includes("还没有 Hooks") && (hooksEmpty?.text ?? "").includes("生命周期事件"), hooksEmpty?.text);
  images.push(await shot("04b-hooks-empty-dark.png"));

  // ── MCP：列表卡 + ListRow + 空态 ─────────────────────────────────────
  await openSettingsSection("MCP 服务器");
  await waitFor(`!!document.querySelector('.integrations .ui-list-row')`, "MCP 行");
  const mcpState = await js(`(() => {
    const root = document.querySelector(".integrations");
    return {
      card: !!root?.querySelector(".ui-card"),
      rows: root?.querySelectorAll(".ui-list-row").length ?? 0,
      buttons: root?.querySelectorAll(".ui-btn").length ?? 0,
      status: root?.querySelectorAll(".integrations-status").length ?? 0,
      legacy: root?.querySelectorAll(".integrations-item, .mini-btn, .ap-li").length ?? 0,
    };
  })()`);
  check("mcp", "Card/ListRow/Button 公共控件出现", mcpState.card && mcpState.rows === 2 && mcpState.buttons > 0, mcpState);
  check("mcp", "状态文字与无旧列表项", mcpState.status === 2 && mcpState.legacy === 0, mcpState);
  images.push(await shot("05-mcp-dark.png"));
  await js(`window.__cairnControlsUnify?.setEmpty("mcp", true)`);
  await click('.integrations .integrations-path button', "MCP 重新加载");
  await waitFor(`!!document.querySelector('.integrations .ui-empty')`, "MCP 空态");
  const mcpEmpty = await assertEmpty("mcp", ".integrations .ui-empty");
  check("mcp", "空态标题与说明保留", (mcpEmpty?.text ?? "").includes("还没有 MCP") && (mcpEmpty?.text ?? "").includes("服务器"), mcpEmpty?.text);
  images.push(await shot("05b-mcp-empty-dark.png"));

  check("evidence", "五页内容态截图 1440×900", images.filter((item) => !item.name.includes("empty")).length === 5
    && images.filter((item) => !item.name.includes("empty")).every((item) => item.width === 1440 && item.height === 900), images);
  check("evidence", "无渲染层控制台错误", consoleErrors.length === 0, consoleErrors);

  writeFileSync(join(out, "checks.json"), JSON.stringify({
    generatedAt: new Date().toISOString(),
    fixture: "ui-gallery-preload.cjs: --cairn-plugin-marketplace-fixture --cairn-controls-unify-fixture --cairn-theme=dark",
    viewport: { width: 1440, height: 900, theme: "dark" },
    screenshots: images,
    checks,
    consoleErrors,
  }, null, 2) + "\n");

  const failed = checks.filter((entry) => !entry.ok);
  if (failed.length > 0) {
    console.error(`[controls-unify] ${String(failed.length)} 项断言失败`);
    app.exit(1);
    return;
  }
  console.log(`[controls-unify] done: ${String(checks.length)} checks, ${String(images.length)} screenshots → ${out}`);
  app.exit(0);
}

main().catch((error) => {
  console.error("[controls-unify] fatal:", error && error.stack ? error.stack : error);
  app.exit(1);
});
