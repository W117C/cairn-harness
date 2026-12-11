// 侧栏三态截图（2026-12-02 业主）：折叠态 / 展开「能力」/ 两个工作区。
// 独立脚本，不进 design-audit 主流程（那套的快照序列被 35x/38 判卷钉死）。
//
// 用法：env -u ELECTRON_RUN_AS_NODE npx electron scripts/sidebar-shot.cjs outputs/<dir>
const { app, BrowserWindow, nativeTheme } = require("electron");
const { mkdirSync, writeFileSync, readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const OUT = process.argv[2] ?? "outputs/sidebar";
const SCRIPTS = __dirname;

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  mkdirSync(join(SCRIPTS, "..", OUT), { recursive: true });
  const abs = join(SCRIPTS, "..", OUT);

  const protocol = readFileSync(resolve(SCRIPTS, "../../../src/main/ipc-protocol.ts"), "utf8");
  const version = Number(protocol.match(/IPC_PROTOCOL_VERSION\s*=\s*(\d+)/)?.[1]);
  const start = protocol.indexOf("export interface AgentApi");
  const body = protocol.slice(start, protocol.indexOf("\n}", start));
  const starts = [...body.matchAll(/^\s{2}(\w+)\??\s*[(<]/gm)];
  const members = starts.map((m, i) => ({
    name: m[1],
    isArray: /Promise<[^>]*\[\]/.test(body.slice(m.index, starts[i + 1]?.index ?? body.length)),
  }));
  const onboarding = readFileSync(resolve(SCRIPTS, "../../../src/main/onboarding-groups.ts"), "utf8");
  const from = onboarding.indexOf("[");
  const to = onboarding.indexOf("] as const;", from);
  const groups = new Function("return " + onboarding.slice(from, to + 1) + ";")();

  const win = new BrowserWindow({
    width: Number(process.env.CAIRN_SHOT_W ?? 1440),
    height: 900,
    show: false,
    webPreferences: {
      backgroundThrottling: false,
      offscreen: true,
      preload: join(SCRIPTS, "ui-gallery-preload.cjs"),
      additionalArguments: [
        "--cairn-api-members=" + JSON.stringify(members),
        "--cairn-protocol-version=" + String(version),
        "--cairn-onboarding-groups=" + JSON.stringify(groups),
        "--cairn-agent-os-fixture",
        "--cairn-plugin-marketplace-fixture",
        ...(process.argv.includes("--two") ? ["--cairn-two-workspaces-fixture"] : []),
      ],
    },
  });

  const js = (src) => win.webContents.executeJavaScript(src);
  const pause = (ms = 500) => new Promise((r) => setTimeout(r, ms));
  win.webContents.on("console-message", (_e, level, msg) => {
    if (level >= 2) console.log("[page]", msg);
  });

  await win.loadFile(join(SCRIPTS, "../dist/index.html"));
  await pause(900);
  // 清掉上一轮留下的折叠状态（时间桶 / 能力分组），让截图反映默认态
  await js(`(() => { try { window.localStorage.removeItem("cairn.sidebar.groups.v1"); } catch {} return true; })()`);
  await win.webContents.reload();
  await pause(1400);
  nativeTheme.themeSource = "dark";
  await pause(700);

  // 不要点 .s-bucket —— 那会**收起**时间桶（它是折叠开关）。列表默认就是展开的。

  const probe = await js(`(() => {
    const box = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { l: Math.round(r.left), t: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height),
               fs: cs.fontSize, fw: cs.fontWeight, color: cs.color, bg: cs.backgroundColor, border: cs.borderTopWidth + " " + cs.borderTopColor };
    };
    const rail = document.querySelector(".app-rail");
    const nav = document.querySelector(".sidenav");
    return {
      rail: box(".app-rail"),
      railRows: [...document.querySelectorAll(".app-rail-item")].map((el) => el.getAttribute("data-row")),
      newBtn: box('.app-rail-item[data-row="new"]'),
      capLabel: box(".rail-group-label"),
      capOpen: document.querySelector('.rail-group[data-rail-group="capabilities"]')?.getAttribute("data-open"),
      tasksHead: box(".sidenav-head"),
      tasksTitle: box(".sidenav-title"),
      filterSlot: box(".side-filter-slot"),
      groupHead: box(".group-head"),
      gName: box(".g-name"),
      bucket: box(".s-bucket"),
      accountRow: box(".account-row"),
      accountSettings: box(".account-settings"),
      navPaddingTop: nav ? getComputedStyle(nav).paddingTop : null,
      railBottom: rail ? Math.round(rail.getBoundingClientRect().bottom) : null,
      navTop: nav ? Math.round(nav.getBoundingClientRect().top) : null,
      workspaceHeadings: document.querySelectorAll(".group-head").length,
      groups: document.querySelectorAll(".group").length,
      // 文字实际 x（盒子左缘 + padding-left）：判断「日期缩进一级」是否真的生效
      gNameText: (() => { const el = document.querySelector(".g-name"); if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), txt: el.textContent.trim() }; })(),
      bucketText: (() => { const el = document.querySelector(".s-bucket > span"); if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), txt: el.textContent.trim() }; })(),
      // 上下文面板：卡片几何 + 标签是否溢出
      // 上下文面板里所有卡（跨容器）—— 业主说「第 1 轮」要和上面的「已编辑」同宽对齐
      ctxCards: [...document.querySelectorAll(".context-pane .changes-card, .context-pane [data-changes-card]")].map((el) => {
        const r = el.getBoundingClientRect();
        return { cls: el.className.slice(0, 40), l: Math.round(r.left), w: Math.round(r.width), single: el.getAttribute("data-single") };
      }),
      // 两张卡的父级链（找宽度差的根因）
      // 面板里所有卡的左右缘（按 top 排序，对位截图里的上下两张）
      allCards: [...document.querySelectorAll(".context-pane *")].filter((el) => {
        const c = el.getAttribute("class") ?? "";
        return c.includes("changes-card") || c.includes("changes-head");
      }).map((el) => {
        const r = el.getBoundingClientRect();
        return { cls: (el.getAttribute("class") ?? "").slice(0, 22), top: Math.round(r.top), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) };
      }),
      // 找「第 1 轮」那张卡的宿主（它不是 .changes-card）
      roundCard: (() => {
        const all = [...document.querySelectorAll(".context-pane *")];
        const hit = all.find((el) => el.children.length > 0 && /第 \d+ 轮/.test(el.textContent ?? "") && el.querySelector(".changes-head, [class*=deliv]") !== null);
        if (!hit) return null;
        const r = hit.getBoundingClientRect();
        const cs = getComputedStyle(hit);
        const pr = hit.parentElement?.getBoundingClientRect();
        return { cls: hit.getAttribute("class"), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width), margin: cs.margin, parentCls: hit.parentElement?.getAttribute("class"), parentPad: hit.parentElement === null ? null : getComputedStyle(hit.parentElement).padding, parentW: pr === undefined ? null : Math.round(pr.width) };
      })(),
      // 面板内每个直接子块的几何（按 top 排序）—— 看那两块到底是谁
      paneBlocks: (() => {
        const host = document.querySelector(".context-details-content") ?? document.querySelector(".context-pane");
        if (!host) return null;
        const out = [];
        const walk = (n, depth) => {
          if (depth > 3) return;
          for (const c of [...n.children]) {
            const r = c.getBoundingClientRect();
            if (r.height < 20) continue;
            out.push({ d: depth, cls: (c.getAttribute("class") ?? "").slice(0, 26), top: Math.round(r.top), l: Math.round(r.left), r: Math.round(r.right), w: Math.round(r.width) });
            walk(c, depth + 1);
          }
        };
        walk(host, 0);
        return out.slice(0, 14);
      })(),
      // context-changes 的完整 HTML 骨架（看「第 1 轮」是谁）
      changesHtml: (() => {
        const el = document.querySelector(".context-changes");
        if (!el) return null;
        return el.innerHTML.slice(0, 1400);
      })(),
      cardParents: [...document.querySelectorAll(".context-pane .changes-card")].map((el) => {
        const chain = [];
        let n = el;
        for (let i = 0; i < 4 && n !== null; i++) {
          const r = n.getBoundingClientRect();
          const cs = getComputedStyle(n);
          chain.push({ cls: (n.getAttribute("class") ?? "").slice(0, 28), l: Math.round(r.left), w: Math.round(r.width), pad: cs.padding });
          n = n.parentElement;
        }
        return chain;
      }),
      ctxDeliv: (() => { const el = document.querySelector(".context-deliveries"); if (!el) return null; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return { l: Math.round(r.left), w: Math.round(r.width), pad: cs.padding }; })(),
      ctxTabs: (() => {
        const box = document.querySelector(".context-tabs");
        if (!box) return null;
        const br = box.getBoundingClientRect();
        return {
          w: Math.round(br.width),
          scrollW: box.scrollWidth, clientW: box.clientWidth,
          overflowX: getComputedStyle(box).overflowX,
          rows: new Set([...box.querySelectorAll('[role="tab"]')].map((t) => Math.round(t.getBoundingClientRect().top))).size,
          sum: Math.round([...box.querySelectorAll('[role="tab"]')].reduce((a, t) => a + t.getBoundingClientRect().width, 0)),
          tabs: [...box.querySelectorAll('[role="tab"]')].map((t) => ({ txt: t.textContent.trim(), w: Math.round(t.getBoundingClientRect().width) })),
        };
      })(),
      composerGeom: (() => {
        const c = document.querySelector('.composer-card');
        if (!c) return null;
        const r = c.getBoundingClientRect();
        const row3 = document.querySelector('.row3');
        const rr = row3?.getBoundingClientRect();
        const kids = row3 ? [...row3.children].map((el) => { const b = el.getBoundingClientRect(); return { cls: (el.getAttribute("class") ?? "").slice(0, 24), l: Math.round(b.left), w: Math.round(b.width) }; }) : [];
        return { card: { l: Math.round(r.left), w: Math.round(r.width) }, row3: rr ? { l: Math.round(rr.left), w: Math.round(rr.width), scrollW: row3.scrollWidth } : null, kids, vw: innerWidth };
      })(),
      chinControls: [...document.querySelectorAll('[data-composer-control]')].map((el) => {
        const r = el.getBoundingClientRect();
        const btn = el.querySelector('button');
        return { name: el.getAttribute('data-composer-control'), w: Math.round(r.width), h: Math.round(r.height), hasBtn: btn !== null, btnCls: btn?.getAttribute('class') ?? null };
      }),
      ring: (() => {
        const b = document.querySelector(".usage-ring");
        if (!b) return null;
        const bar = b.querySelector(".ur-bar"), track = b.querySelector(".ur-track");
        const g = (el) => el === null ? null : { stroke: getComputedStyle(el).stroke, w: getComputedStyle(el).strokeWidth, op: getComputedStyle(el).opacity, off: el.style.strokeDashoffset };
        return { dataUsage: b.getAttribute("data-usage"), bar: g(bar), track: g(track) };
      })(),
      accountInner: (() => { const el = document.querySelector(".account-row"); if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), w: Math.round(r.width), html: el.innerHTML.slice(0, 160) }; })(),
    };
  })()`);
  console.log("[sidebar] geometry", JSON.stringify(probe));

  const shot = async (name) => {
    const img = await win.webContents.capturePage();
    writeFileSync(join(abs, name + ".png"), img.toPNG());
    console.log("[sidebar] shot", name);
  };

  // ① 折叠态（能力默认折叠）
  await shot("43-dark-sidebar-collapsed");

  // ② 展开「能力」
  await js(`(() => { const b = document.querySelector(".rail-group-label"); if (b) { b.click(); return true; } return false; })()`);
  await pause(600);
  await shot("44-dark-sidebar-capabilities-open");
  const sessionGeom = await js(`(() => {
    const c = document.querySelector('.composer-card');
    const row3 = document.querySelector('.row3');
    const add = document.querySelector('[data-composer-control="add"]');
    const g = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), w: Math.round(r.width) }; };
    return { card: g(c), row3: g(row3), add: g(add), row3Scroll: row3?.scrollWidth ?? null, vw: innerWidth, sidebar: document.querySelector('.side-wrap')?.getBoundingClientRect().width ?? null };
  })()`);
  console.log("SESSIONGEOM " + JSON.stringify(sessionGeom));
  const openProbe = await js(`(() => ({
    capOpen: document.querySelector('.rail-group[data-rail-group="capabilities"]')?.getAttribute("data-open"),
    rows: [...document.querySelectorAll(".app-rail-item")].map((el) => el.getAttribute("data-row")),
    persisted: JSON.parse(window.localStorage.getItem("cairn.sidebar.groups.v1") ?? "[]"),
  }))()`);
  console.log("[sidebar] after open", JSON.stringify(openProbe));

  // 收回去，为第三张准备
  await js(`(() => { const b = document.querySelector(".rail-group-label"); if (b) b.click(); return true; })()`);
  await pause(400);

  // ③ 两个工作区（只有 --two 那一轮才有）
  if (process.argv.includes("--two")) {
    const twoWs = await js(`(() => {
      const heads = [...document.querySelectorAll(".group-head")];
      return { count: heads.length, names: heads.map((h) => h.querySelector(".g-name")?.textContent?.trim() ?? null) };
    })()`);
    console.log("[sidebar] workspace headings", JSON.stringify(twoWs));
    await shot("45-dark-sidebar-two-workspaces");
  }

  app.quit();
});
