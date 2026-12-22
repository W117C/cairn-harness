import { alwaysRulesPath, savePermissionRules } from "../src/permissions/rules";
// 能力 5 收束闸的**中间那一棒**（任务 #55）。两头各自早有判卷：读盘回退在 `tests/settings.test.ts`，
// 那一拍本身在 `tests/loop.test.ts` / `context-auto-verify-note.test.ts`——但把两者接起来的那一行
// （`src/main/agent-runner.ts:1559`：`autoVerify: over.autoVerify ?? (await store().get()).autoVerify`）
// 此前零观察着。动因是 2026-09-23 的裁决 6（§483 要求 lint/test 两拍默认开）：翻完默认之后
// "这条已生效"只到**装配完成**——实测 `pnpm e2e` 日志里那一拍出现 0 次。
//
// 本文件把链拆成三格量。②那一格修正了一个我此前写进文档的误判：
//   ① 直接 `runAgent({autoVerify:true, trustedRepo:true})` ⇒ 那一拍**会**发生（真跑了配置里的命令）；
//      `trustedRepo` 是 S3 信任闸（2026-10-05）：verify 命令来自仓库自带文件，本用例拥有这个 fixture，
//      所以自己断言可信；产品路径缺省即拒绝，缺这一位自动补拍整段跳过。
//   ② 走生产入口 `handleAgentRun` + 无人值守 + 没有批条 ⇒ 先被权限门拒写，
//      `wroteThisRun` 为假 ⇒ 那一拍**正确地**不补。我先前把它读成"生产入口那条路从不触发"的缺陷，
//      错了；那条误判同时说明"e2e 里 0 次出现"也不是缺陷证据（剧本自己调了 verify ⇒ 让位）。
//      ⇒ #55 剩下的正向观察是：**带批条**的 IPC 路径上要能看到那一拍（runner-gates 的 M1B_GATE_FLOW 有现成做法）。
//   ③ 代价上界与让位规则照旧成立（没可验面 ⇒ 零行为；模型自调过 ⇒ 不补第二拍）。
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAgentDecide, handleAgentRun, initSessionsDir, initSettingsStore, runAgent, setAppHooks } from "../src/main/agent-runner";
import { replay } from "../src/events";
import type { AgentEvent } from "../src/events";

let dir: string;
let appData: string;
let seq = 0;
let scriptPath: string;

const WRITE = { type: "tool_call", id: "w1", name: "write_file", args: { path: "target.txt", content: "changed\n" } };
const TEXT = { type: "assistant_message", content: "改完了，可以直接收工。" };

const autoBeats = (events: AgentEvent[]) =>
  events.filter((e) => e.type === "verify_result" && e.auto === true);
const verifyResults = (events: AgentEvent[]) => events.filter((e) => e.type === "verify_result");

async function script(lines: unknown[]): Promise<void> {
  scriptPath = join(dir, `script-${String(seq++)}.jsonl`);
  await writeFile(scriptPath, lines.map((l) => JSON.stringify(l)).join("\n"), "utf8");
}

async function settings(raw: Record<string, unknown>): Promise<void> {
  await writeFile(join(dir, "settings.json"), JSON.stringify(raw), "utf8");
}

/** 走生产入口跑一轮（剧本经 M3A_MAIN_SCRIPT 显式通道，不动冻结夹具），读回事件日志。 */
async function runViaIpc(overrides: Record<string, unknown> = {}): Promise<AgentEvent[]> {
  vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
  const logPath = join(dir, `events-${String(seq++)}.jsonl`);
  const res = await handleAgentRun(
    { message: "改一下 target", mode: "auto" },
    { workspace: dir, logPath, unattended: true, ...overrides },
  );
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return replay(logPath);
}

beforeEach(async () => {
  dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "auto-verify-wiring-"));
  await mkdir(join(dir, ".agent"));
  // 仓库有可验面：没有它，那一拍本就该整段跳过（下面第三条用例正是量这件事）
  await writeFile(
    join(dir, ".agent/config.json"),
    JSON.stringify({ verify: { lint: ["printf LINT > lint-ran"], test: ["printf TEST > test-ran"] } }),
    "utf8",
  );
  await script([WRITE, TEXT]);
  vi.stubEnv("M0A_PROVIDER", "mock");
  vi.stubEnv("M1E_SAFE_MODE", "off");
  appData = await mkdtemp(join(tmpdir(), "auto-verify-appdata-"));
  vi.stubEnv("DSH_APPDATA", appData);
  vi.stubEnv("M2E_USER_PLUGINS", join(dir, "plugins"));
  vi.stubEnv("M2E_LOOSE_SKILLS", join(dir, "skills"));
  vi.stubEnv("M2E_PLUGIN_DATA", join(dir, "plugin-data"));
  vi.stubEnv("M2E_TRUST_FILE", join(dir, "trust.json"));
  initSettingsStore(join(dir, "settings.json"));
  initSessionsDir(join(dir, "sessions"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all([dir, appData].map((path) => rm(path, { recursive: true, force: true })));
});

describe("能力 5 收束闸的装配链（runAgent 直调 vs 生产入口）", () => {
  it("① 直接 runAgent(autoVerify:true) ⇒ 那一拍真发生：落 verify_result{auto:true} 且真跑了配置里的命令", async () => {
    vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
    const events = await runAgent({      // S3 信任闸：本用例拥有这个 fixture，自行断言可信（产品路径缺省即拒绝）。
      trustedRepo: true,
      workspace: dir,
      logPath: join(dir, `events-${String(seq++)}.jsonl`),
      message: "改一下 target",
      mode: "auto",
      unattended: true,
      autoVerify: true,
    });
    const beats = autoBeats(events);
    expect(beats.length).toBe(1);
    expect(beats[0]).toMatchObject({ callId: "harness-auto-verify", auto: true });
    expect(await readFile(join(dir, "test-ran"), "utf8")).toBe("TEST");
  });

  // 已知缺陷 #55（2026-09-23 量出，未修）：走生产入口时那一拍**从不**发生，
  // 即使把 autoVerify:true 放进 overrides 绕开 settings 读也一样 ⇒ 掉点在 `handleAgentRun` 的
  // 那次 runAgent 调用与 `runLoop` 之间，与 settings/默认值无关（settings 那头的读法另有判卷在 settings.test.ts）。
  // 这条断言钉的是**现态**：修好之后必须翻成正向断言（一拍 == 1），别让它变成"看起来像设计"。
  // 我一度把这条读成"生产入口那条路那一拍从不发生"的缺陷——量错了：同一条路径上
  // `write_file` 先被权限门拒（auto 档 + 无人值守 + 无批条 ⇒ fail-close），`wroteThisRun` 因此为假，
  // 那一拍**正确地**不补。所以这里钉的是真实形状；"带批条的 IPC 路径上那一拍会补"这半边正向观察仍在 #55。
  it("② auto + 无人值守 + 无批条 ⇒ 写被门拒，那一拍正确地不补（零行为，不是缺陷）", async () => {
    await settings({ provider: "demo", safeMode: "off" }); // settings 侧读到 true（读法另有判卷在 settings.test.ts）
    const events = await runViaIpc({ autoVerify: true });
    const results = events.filter((e) => e.type === "tool_result");
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((e) => e.ok === false)).toBe(true);
    expect(JSON.stringify(results)).toContain("permission denied");
    expect(verifyResults(events).length).toBe(0);
    expect(autoBeats(events).length).toBe(0);
  });

  // #55 的正向半边：**批条在场**（allow 规则）时，生产入口那一拍必须发生。
  // 上一格证伪了"入口那条路从不触发"，这一格才是它该钉的断言——两头都钉住，中间那一棒才算有观察着。
  it("②b 走 handleAgentRun + allow 批条 ⇒ 写成功，那一拍真补上（正向观察）", async () => {
    await savePermissionRules(alwaysRulesPath(dir), [{ behavior: "allow", tool: "write_file", scope: "always" }]);
    await settings({ provider: "demo", safeMode: "off", autoMemory: false }); // 无 autoVerify 键 ⇒ 吃到缺省开（裁决 6）
    // 本进程没自检沙箱（handleAgentRun 读模块级 sandboxState = 尚未自检）⇒ 降级：verify 命令逐条过审批卡
    // （verify_exec）。交互面走 appAskGate，按 action-fusion 的先例经 hooks 自动批准；unattended 门会当场拒。
    setAppHooks({ onAsk: (req) => { handleAgentDecide(req.askId, true); } });
    try {
      const events = await runViaIpc({ trustedRepo: true, unattended: false }); // S3：本目录是本用例现搭的 fixture，自行断言可信
      const results = events.filter((e) => e.type === "tool_result");
      expect(results.length).toBeGreaterThan(0);
      expect(results.every((e) => e.ok === true), JSON.stringify(results)).toBe(true);
      expect(await readFile(join(dir, "target.txt"), "utf8")).toBe("changed\n");
      const beats = autoBeats(events);
      expect(beats.length).toBe(1);
      expect(beats[0]).toMatchObject({ callId: "harness-auto-verify", auto: true });
    } finally { setAppHooks({ onAsk: undefined }); }
  });

  // 那一行是 `over.autoVerify ?? settings 的值`：右半边有 ②b 观察着，**左半边此前一格都没有**
  // （没有任何用例在 settings 为真时显式传 false）⇒ 把整行写成"只读 settings"今天没有任何用例会红。
  it("②c settings 侧为真、overrides 显式 false ⇒ 那一拍不补（override 那一半的观察着）", async () => {
    await savePermissionRules(alwaysRulesPath(dir), [{ behavior: "allow", tool: "write_file", scope: "always" }]);
    await settings({ provider: "demo", safeMode: "off" }); // 无键 ⇒ 缺省开，故只有 override 能关掉它
    // 第 449 页修：这一格原先没给 `trustedRepo`（②b 给了）⇒ 生产路径在 S3 信任闸就被拒、
    // 一个事件都不产生，而下面两条断言在**空集**上恒真（`[].every()` 是 true、`length` 是 0）
    // ⇒ 这条用例一直是**空过**的：变异验证当场读到「存活」（`autoverify-ipc-override-ignored`）。
    // 补信任位（本目录是本用例现搭的 fixture，自行断言可信）＋ 一行非空断言，把假绿堵死。
    const events = await runViaIpc({ trustedRepo: true, autoVerify: false });
    const results = events.filter((e) => e.type === "tool_result");
    expect(results.length, "一个 tool_result 都没有 ⇒ 下面的断言是在空集上恒真").toBeGreaterThan(0);
    expect(results.every((e) => e.ok === true), JSON.stringify(results)).toBe(true); // 写成功，排除"门拒了所以没拍"
    expect(autoBeats(events).length).toBe(0);
  });

  it("③a 代价上界：仓库没有可验面时零行为（这条不许被翻默认顺带打开）", async () => {
    await rm(join(dir, ".agent/config.json"), { force: true });
    vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
    const events = await runAgent({      // S3 信任闸：本用例拥有这个 fixture，自行断言可信（产品路径缺省即拒绝）。
      trustedRepo: true,
      workspace: dir,
      logPath: join(dir, `events-${String(seq++)}.jsonl`),
      message: "改一下 target",
      mode: "auto",
      unattended: true,
      autoVerify: true,
    });
    expect(verifyResults(events).length).toBe(0);
  });

  it("③b 至多一拍：模型自调过 verify 就让位（那一拍不补第二次）", async () => {
    await script([WRITE, { type: "tool_call", id: "v1", name: "verify", args: {} }, TEXT]);
    vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
    const events = await runAgent({      // S3 信任闸：本用例拥有这个 fixture，自行断言可信（产品路径缺省即拒绝）。
      trustedRepo: true,
      workspace: dir,
      logPath: join(dir, `events-${String(seq++)}.jsonl`),
      message: "改一下 target",
      mode: "auto",
      unattended: true,
      autoVerify: true,
    });
    const all = verifyResults(events);
    expect(all.length).toBeGreaterThan(0); // 模型自己那一拍落了
    expect(all.some((e) => e.auto === true)).toBe(false); // harness 不补第二拍
  });
});
