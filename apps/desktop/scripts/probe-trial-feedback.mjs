// 试用反馈 7 项复现探针（2026-12-07）：量运行中的 computed 值，不猜。
// 用法：node scripts/probe-trial-feedback.mjs [outDir]
import { _electron as electron } from "playwright";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { buildSeedFixture } from "./seed-fixture.mjs";

const DESKTOP = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(DESKTOP, process.argv[2] ?? "screenshots/trial-feedback-before");
mkdirSync(OUT, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), "cairn-trial-"));
const workspace = join(profile, "ws");
const built = buildSeedFixture({ profileDir: profile, workspaceDir: workspace, clean: true, perm: true });
writeFileSync(join(workspace, ".agent", "providers.json"), JSON.stringify({
  version: 1,
  providers: [{
    id: "cn", label: "本地测试供应商", protocol: "openai",
    baseURL: "http://127.0.0.1:9/v1", apiKeyEnv: "CAIRN_FIXTURE_KEY", allowLocalEndpoint: true,
    models: [
      { id: "hy4-flash-free", model: "hy4-flash-free", tier: "standard", contextWindow: 128000,
        reasoningEfforts: ["off", "low", "medium", "high", "xhigh", "max"], reasoningDefault: "off" },
      { id: "no-think", model: "no-think-model", tier: "cheap", contextWindow: 32000 },
    ],
  }],
}, null, 2) + "\n");
const sp = join(profile, "settings.json");
writeFileSync(sp, JSON.stringify({ ...JSON.parse(readFileSync(sp, "utf8")), provider: "cn", model: "hy4-flash-free" }, null, 2) + "\n");

const app = await electron.launch({
  args: [DESKTOP, "--no-sandbox", `--user-data-dir=${profile}`], cwd: DESKTOP,
  env: { ...process.env, CAIRN_SNAPSHOT: "1", VITE_DEV_SERVER_URL: "http://localhost:5173",
    ...built.env, CAIRN_FIXTURE_KEY: "fixture", M0A_MOCK_DELTA: "1" },
  headless: true, timeout: 120000,
});
const page = await app.firstWindow({ timeout: 120000 });
await page.waitForLoadState("domcontentloaded");
await page.waitForFunction(() => document.getElementById("root")?.children.length > 0, null, { timeout: 60000 });
await page.waitForTimeout(1500);
await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(600);
const click = async (loc) => {
  if ((await loc.count()) === 0) return false;
  await loc.click({ timeout: 5000 }).catch(() => {});
  return true;
};
const shot = async (name) => { await page.mouse.move(-10, -10); await page.waitForTimeout(350); const p = join(OUT, name + ".png"); await page.screenshot({ path: p }); return p; };
const openSession = async (id) => {
  for (let i = 0; i < 4; i++) {
    const bs = page.locator(".s-bucket");
    for (let k = 0; k < (await bs.count()); k++) {
      const b = bs.nth(k);
      if ((await b.getAttribute("aria-expanded")) === "false") { await click(b); await page.waitForTimeout(150); }
    }
    if (await click(page.locator(`.session[data-session-id="${id}"]`).first())) {
      await page.waitForTimeout(1500);
      if ((await page.locator(`.session[data-session-id="${id}"][data-active="true"]`).count()) > 0) return true;
    }
  }
  return false;
};
// 补一条带思考的会话：直接写 jsonl 到隔离工作区（真实事件形制：thinking_delta → assistant_delta → usage）
{
  const { mkdirSync, writeFileSync: wfs } = await import("node:fs");
  const dir = join(workspace, ".agent", "sessions");
  mkdirSync(dir, { recursive: true });
  const t0 = Date.parse("2026-12-07T02:00:00Z");
  const ev = (type, off, extra) => ({ type, ts: new Date(t0 + off * 1000).toISOString(), ...extra });
  const lines = [
    ev("session_meta", 0, {}),
    ev("user_message", 1, { content: "你好" }),
    ev("thinking_delta", 2, { callId: "c1", text: "先判断用户在打招呼，这是一句问候。\n回复应该简短自然，不需要调用工具。\n再想一下语气：友好即可。" }),
    { type: "assistant_delta", ts: new Date(t0 + 5000).toISOString(), callId: "c1", text: "你好！有什么可以帮你的？" },
    ev("usage", 6, { callId: "c1", inputTokens: 12, outputTokens: 8 }),
    // 输出中场景（第 1 项第三张图）：第二轮 live —— thinking_delta 后不落定，
    // 思考行 live=true、ticker 显示最后一行
    ev("user_message", 10, { content: "第二问" }),
    ev("thinking_delta", 11, { callId: "c2", text: "正在想第二问的答案。\n需要查一下数据。\n先确认口径再回答。" }),
  ].map((x) => JSON.stringify(x)).join("\n") + "\n";
  wfs(join(dir, "fixture-thinking.jsonl"), lines);
  const metaP = join(dir, "session-metadata.json");
  const meta = JSON.parse(readFileSync(metaP, "utf8"));
  const iso = new Date(t0).toISOString();
  meta.sessions["fixture-thinking"] = { id: "fixture-thinking", workspaceScoped: true, title: "打招呼", pinned: false, archived: false, createdAt: iso, updatedAt: iso };
  wfs(metaP, JSON.stringify(meta, null, 2) + "\n");
}
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
await openSession("fixture-thinking");

const R = {};
// 1) 思考记录折叠：标题、默认开合、颜色/字号
R.thinking = await page.evaluate(() => {
  const pick = (sel) => [...document.querySelectorAll(sel)];
  const folds = pick('[data-process-kind]').map((el) => ({
    kind: el.getAttribute("data-process-kind"), open: el.getAttribute("data-open"),
    label: el.querySelector(".process-fold-label,.think-label")?.textContent?.trim(),
  }));
  const tt = document.querySelector(".think-text");
  const cs = tt === null ? null : getComputedStyle(tt);
  const body = document.querySelector(".think-body-inner");
  const bcs = body === null ? null : getComputedStyle(body);
  return { folds, textColor: cs?.color, textSize: cs?.fontSize, bodyColor: bcs?.color, bodyBorderLeft: bcs?.borderLeftWidth + " " + bcs?.borderLeftStyle };
});
// 5) 建议行
R.suggestions = await page.evaluate(() => {
  const el = document.querySelector('[data-cds="PostSendSuggestions"]');
  return { present: el !== null, text: el?.textContent?.slice(0, 80) ?? null };
});
R.thinkingLive = await page.evaluate(() => {
  const live = document.querySelector('[data-running="true"]');
  return { livePresent: live !== null, ticker: live?.querySelector(".think-ticker")?.textContent?.trim() ?? null };
});
await shot("after-thinking-folded");
// 展开外层折叠看内层（合并后：思考正文直接可见，无第二层钮）
await click(page.locator(".process-fold-toggle").first());
await page.waitForTimeout(600);
R.thinkingExpanded = await page.evaluate(() => {
  const toggles = [...document.querySelectorAll(".process-fold-body [aria-expanded]")].length;
  const flat = document.querySelector(".think-flat-body") !== null;
  return { innerToggles: toggles, flatVisible: flat };
});
await shot("after-thinking-open");

// 输出中第三张：新任务 → 发一条 → 剧本 run 里 thinking_delta 正在流（live ticker）
{
  await click(page.locator('.app-rail-item[data-row="new"]').first());
  await page.waitForTimeout(900);
  const composer = page.locator("[data-composer-input]").first();
  if ((await composer.count()) > 0) {
    await composer.fill("想一想再回答");
    await page.waitForTimeout(300);
    await composer.press("Enter");
    for (let i = 0; i < 25; i += 1) {
      await page.waitForTimeout(400);
      const n = await page.locator('.row.think[data-running="true"] .think-ticker').count();
      if (n > 0) break;
    }
    R.thinkingLiveTicker = await page.evaluate(() => document.querySelector('.row.think[data-running="true"] .think-ticker')?.textContent?.trim() ?? null);
    await shot("after-thinking-live");
  }
}

// 6) 提示条：切权限看长文案
await click(page.locator('[data-perm-chip="true"]').first());
await page.waitForTimeout(500);
await click(page.locator(".perm-item[data-mode='auto']").first());
await page.waitForTimeout(600);
R.notice = await page.evaluate(() => document.querySelector(".notice-strip .msg")?.textContent ?? null);
await page.waitForTimeout(2300);
R.noticeAfter2s = await page.evaluate(() => document.querySelector(".notice-strip .msg")?.textContent ?? null);
await shot("after-notice");
await page.keyboard.press("Escape");

// 2/3) 设置页模型区：开设置 → 供应商
await page.keyboard.press("Meta+,");
await page.waitForTimeout(1200);
R.settings = {};
R.settings.modalText = await page.evaluate(() => document.querySelector("[class*='cp-modal']")?.textContent?.slice(0, 120) ?? null);
await shot("after-settings");
console.log("RESULT=" + JSON.stringify(R, null, 1));
await app.close();
rmSync(profile, { recursive: true, force: true });
process.exit(0);
