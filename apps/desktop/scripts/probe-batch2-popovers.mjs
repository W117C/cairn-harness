// 第二批验收补拍（2026-12-06）：880 / 1280，右侧面板打开，各拍弹层与芯片。
//
// 拍什么：
//   ① 权限弹层三种形态（任务态 / 对话模式 / 首页）—— 确认不被右面板裁切，
//      风险色、底部小字、对话模式说明都要入镜
//   ② 顶栏项目下拉（含工作树动作）
//   ③ 模型弹层三种模型态 + 底栏芯片 + 收成图标后的样子
//
// 三个模型态怎么来（全部走真实路径，不 DOM 注入）：
//   A 友好名：fixture 里种一个自定义 provider，从菜单里选它
//   B 映射不上的原始名：settings.model = cn:hy4flash-free（注册表里没有这条）—— fixture 初值
//   C 40 字长名：同样种进注册表，从菜单里选它
//
// 已知几何：880 下侧栏展开与右面板打开互斥（展开侧栏会自动折叠检查器），
// 所以 880 那档取「侧栏折叠 + 面板打开」，主列更窄，是更严的用例。读数一并打印。
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DESKTOP = resolve(HERE, "..");
const OUT = resolve(DESKTOP, "screenshots/batch2-popovers");
mkdirSync(OUT, { recursive: true });

const profile = mkdtempSync(join(tmpdir(), "cairn-pop-"));
const workspace = join(profile, "ws");
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });

// 种两个可映射的模型：一个短友好名、一个 40 字长名。
const LONG40 = "超长模型名称压力测试用例abcdefghijklmnopqrst";
writeFileSync(join(workspace, ".agent", "providers.json"), JSON.stringify({
  version: 1,
  providers: [{
    id: "cn", label: "本地测试供应商", protocol: "openai",
    baseURL: "http://127.0.0.1:9/v1", apiKeyEnv: "CAIRN_FIXTURE_KEY", allowLocalEndpoint: true,
    models: [
      { id: "hy4-flash-free", model: "hy4-flash-free", tier: "standard", contextWindow: 128_000,
        reasoningEfforts: ["off", "low", "medium", "high", "xhigh", "max"], reasoningDefault: "off" },
      { id: "long40", model: LONG40, tier: "strong", contextWindow: 200_000 },
    ],
  }],
}, null, 2) + "\n");

// provider 必须一起钉：只写 model 不写 provider，getProviderInfo 返回的是缺省供应商，
// 自定义注册表根本不进 flattenModels ⇒ 芯片恒显「未选模型」（第一版就是这么空拍的）。
const settingsPath = join(profile, "settings.json");
const seeded = JSON.parse(readFileSync(settingsPath, "utf8"));
writeFileSync(settingsPath, JSON.stringify({ ...seeded, provider: "cn", model: "ghost-unregistered-model" }, null, 2) + "\n");

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`],
  cwd: DESKTOP,
  // 摘掉剧本通道：provider-assembly 只要 M3A_MAIN_SCRIPT 非空就走 createMockProvider，
  // **与 provider 选择无关** ⇒ 自定义注册表永远不进芯片，三态全拍成「未选模型」。
  // 本探针不需要运行态，只需要真实模型目录。
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: process.env.DEV_URL ?? "http://localhost:5173",
    ...Object.fromEntries(Object.entries(built.env).filter(([k]) => k !== "M3A_MAIN_SCRIPT")), CAIRN_FIXTURE_KEY: "fixture" },
  headless: true, timeout: 120_000,
});
const page = await app.firstWindow({ timeout: 120_000 });
await page.waitForLoadState("domcontentloaded");
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60_000 });
await page.waitForTimeout(1500);

const click = async (loc) => {
  if ((await loc.count()) === 0) return false;
  if (!(await loc.isVisible().catch(() => false))) return false;
  await loc.click({ timeout: 5000 }).catch(() => {});
  return true;
};
const shot = async (name) => {
  await page.mouse.move(-10, -10);
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
  return name;
};
const geom = () => page.evaluate(() => {
  const main = document.querySelector(".main");
  const panel = document.querySelector(".inspector-col");
  const pb = panel?.getBoundingClientRect();
  const pop = document.querySelector(".pop.show");
  const pr = pop?.getBoundingClientRect();
  return {
    sidebar: document.querySelector(".app")?.getAttribute("data-sidebar"),
    panelOpen: panel !== null && !panel.hasAttribute("inert") && (pb?.width ?? 0) > 1,
    mainWidth: main === null ? null : +main.getBoundingClientRect().width.toFixed(0),
    popRight: pr === undefined ? null : +pr.right.toFixed(0),
    clipRight: main === null ? null : +main.getBoundingClientRect().right.toFixed(0),
    overflowRight: pr === undefined || main === null ? null : +(pr.right - main.getBoundingClientRect().right).toFixed(1),
    chipText: document.querySelector('[data-perm-chip="true"]')?.textContent?.trim() ?? null,
    modelChip: document.querySelector(".mp-model-name")?.textContent?.trim() ?? null,
    modelCollapsed: (() => { const n = document.querySelector(".mp-name"); return n === null ? null : getComputedStyle(n).display === "none"; })(),
  };
});
const openSession = async (id) => {
  for (let i = 0; i < 4; i += 1) {
    const bs = page.locator(".s-bucket");
    for (let k = 0; k < (await bs.count()); k += 1) {
      const b = bs.nth(k);
      if ((await b.getAttribute("aria-expanded")) === "false") { await click(b); await page.waitForTimeout(180); }
    }
    if (await click(page.locator(`.session[data-session-id="${id}"]`).first())) {
      await page.waitForTimeout(1300);
      if ((await page.locator(`.session[data-session-id="${id}"][data-active="true"]`).count()) > 0) return true;
    }
  }
  return false;
};
const ensurePanel = async () => {
  const open = await page.evaluate(() => {
    const el = document.querySelector(".inspector-col");
    return el !== null && !el.hasAttribute("inert") && el.getBoundingClientRect().width > 1;
  });
  if (!open) { await page.keyboard.press("Meta+Alt+KeyI"); await page.waitForTimeout(1200); }
};

const rows = [];
for (const w of [880, 1280]) {
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(700);
  if (!(await openSession("fixture-perm-auto"))) { rows.push({ w, error: "打不开会话" }); continue; }
  await ensurePanel();

  // ① 任务态权限弹层
  await click(page.locator('[data-perm-chip="true"]').first());
  await page.waitForTimeout(450);
  rows.push({ w, shot: await shot(`${w}-01-perm-task`), ...(await geom()) });
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);

  // ② 对话模式弹层
  if (!(await openSession("fixture-perm-chat"))) await openSession("fixture-perm-chat");
  if (await page.locator('.session[data-session-id="fixture-perm-chat"][data-active="true"]').count() > 0) {
    await ensurePanel();
    await click(page.locator('[data-perm-chip="true"]').first());
    await page.waitForTimeout(450);
    rows.push({ w, shot: await shot(`${w}-02-perm-chat`), ...(await geom()) });
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  }

  // ③ 顶栏项目下拉（含工作树）
  await openSession("fixture-perm-auto"); await ensurePanel();
  if (await click(page.locator('[data-project-picker="header"] button').first())) {
    await page.waitForTimeout(400);
    rows.push({ w, shot: await shot(`${w}-03-project-dropdown`), ...(await geom()) });
    // 展开工作树动作
    if (await click(page.locator('[data-project-picker="header"] [data-composer-control="worktree"] button, [data-project-picker="header"] .menu-item').last())) {
      await page.waitForTimeout(350);
      rows.push({ w, shot: await shot(`${w}-03b-project-worktree`), ...(await geom()) });
    }
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  }

  // ④ 模型三态
  const states = [
    { key: "B-unmapped", pick: null },
    { key: "A-friendly", pick: "hy4-flash-free" },
    { key: "C-long40", pick: LONG40 },
  ];
  for (const st of states) {
    if (st.pick !== null) {
      await click(page.locator(".mp-trigger").first());
      await page.waitForTimeout(400);
      await click(page.locator(`.mp-models .menu-item:has-text("${st.pick}")`).first());
      await page.waitForTimeout(600);
    }
    // 先 Escape 关闭弹层再重开。
    await page.keyboard.press("Escape"); await page.waitForTimeout(250);
    await click(page.locator(".mp-trigger").first());
    await page.waitForTimeout(450);
    rows.push({ w, shot: await shot(`${w}-04-model-${st.key}`), state: st.key, ...(await geom()) });
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    rows.push({ w, shot: await shot(`${w}-05-chip-${st.key}`), state: st.key, ...(await geom()) });
  }

  // ⑤ 首页权限弹层
  await click(page.locator('.app-rail-item[data-row="new"]').first());
  await page.waitForTimeout(900);
  await click(page.locator('[data-perm-chip="true"]').first());
  await page.waitForTimeout(450);
  rows.push({ w, shot: await shot(`${w}-06-perm-home`), ...(await geom()) });
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);
}
console.log(JSON.stringify(rows, null, 1));
// ── 验收小修补拍（2026-12-06 第二轮）：1280 面板开，权限/对话/首页 + 模型（含思考强度）+ 项目下拉。
// 数据面已就绪：fixture 种了当前项目 + 两个最近项目（projects.json）。
{
  const w = 1280;
  await page.setViewportSize({ width: w, height: 900 });
  await page.waitForTimeout(700);
  if (await openSession("fixture-perm-auto")) {
    await ensurePanel();
    await click(page.locator('[data-perm-chip="true"]').first());
    await page.waitForTimeout(450);
    rows.push({ w, shot: await shot("1280-fix-perm-task"), ...(await geom()) });
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    // 模型弹层（含思考强度段，验中文档位 + 标题行 + 整行勾）
    await click(page.locator(".mp-trigger").first());
    await page.waitForTimeout(500);
    rows.push({ w, shot: await shot("1280-fix-model"), ...(await geom()) });
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
    // 项目下拉（含最近项目 + 当前勾选 + 工作树置灰说明）
    await click(page.locator('[data-project-picker="header"] button').first());
    await page.waitForTimeout(450);
    rows.push({ w, shot: await shot("1280-fix-project"), ...(await geom()) });
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  }
  if (!(await openSession("fixture-perm-chat"))) await openSession("fixture-perm-chat");
  if (await page.locator('.session[data-session-id="fixture-perm-chat"][data-active="true"]').count() > 0) {
    await ensurePanel();
    await click(page.locator('[data-perm-chip="true"]').first());
    await page.waitForTimeout(450);
    rows.push({ w, shot: await shot("1280-fix-perm-chat"), ...(await geom()) });
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  }
  await click(page.locator('.app-rail-item[data-row="new"]').first());
  await page.waitForFunction(() => document.querySelector('[data-new-session-home="true"]') !== null, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(800);
  await click(page.locator('[data-perm-chip="true"]').first());
  await page.waitForTimeout(450);
  const _homeTitle = await page.evaluate(() => { const el = document.querySelector('.pop.show'); return el === null ? null : el.textContent.slice(0, 60); });
  rows.push({ w, shot: await shot("1280-fix-perm-home"), homePermTitle: _homeTitle, ...(await geom()) });
  await page.keyboard.press("Escape"); await page.waitForTimeout(300);

  // 验收小修 2c 两张：非 git（当前 ws 普通文件夹）置灰 / git 仓库可用。
  // ws 本身非 git —— 上面 fix-project 已是非-git 置灰态；这里再把 recent-a 初始化为 git 并切过去拍。
  try {
    const { execFileSync } = await import("node:child_process");
    execFileSync("git", ["init", "-q"], { cwd: join(workspace, "..", "recent-a") });
    await click(page.locator('[data-project-picker="header"] button').first());
    await page.waitForTimeout(400);
    await click(page.locator('.slash-menu .menu-item:has-text("最近项目甲")').first());
    await page.waitForTimeout(900);
    // 切项目后落在首页：底栏同款 ProjectPicker（同一份菜单 + footer），其上开下拉即可。
    await page.waitForTimeout(600);
    const foot = page.locator('[data-composer-control="environment"] button').first();
    if (await foot.isVisible().catch(() => false)) {
      await click(foot);
      await page.waitForTimeout(450);
      rows.push({ w, shot: await shot("1280-fix-project-git"), ...(await geom()) });
    } else {
      rows.push({ w, shot: "1280-fix-project-git", error: "底栏项目下拉未出现" });
    }
    await page.keyboard.press("Escape"); await page.waitForTimeout(300);
  } catch (e) { rows.push({ w, shot: "1280-fix-project-git", error: String(e) }); }

    console.log("FIXSHOTS=" + JSON.stringify(rows.filter((r) => String(r.shot).includes("fix-"))));
}

await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);
