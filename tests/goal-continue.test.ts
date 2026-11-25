// goal 模式的端到端判卷（spec §5 J5）。走的是**生产入口**：handleGoalSet 真写 goal_set 进会话 JSONL，
// handleAgentRun 真跑一轮再自己决定要不要续——不是"手工造一份本该由别人产出的输入"（那是本仓点名的假绿形状）。
// 剧本走 M3A_MAIN_SCRIPT 这条显式通道（冻结的 fixtures/mock 是判卷文件，不往里加东西）。
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { replay, type AgentEvent } from "../src/events";
import { handleAgentRun, handleGoalSet, initSessionsDir, initSettingsStore, setAppHooks, setSettings } from "../src/main/agent-runner";
import { pathOf } from "../src/main/sessions";
import { projectGoal } from "../src/agent/goal";

let root = "";
let workspace = "";
let sessions = "";
let scriptPath = "";
let logPath = "";

const TEXT_ONLY = '{"type":"assistant_message","content":"我说完了，但没有产出。"}\n';
const DRIFT_TEXT = "其实我们要的是另一个目标。";
const DRIFT_SECRET = "bf9ccaa2dab744fa83c232deef772ad0";
// C 规则只截取 actually … the real goal is：让 quote 带上可脱敏的 api_key 前缀，
// 完整密钥仍留在模型正文里，真实入口才能比较 live 与 replay 两条出口。
const DRIFT_TEXT_WITH_SECRET =
  `Actually api_key=${DRIFT_SECRET.slice(0, 20)} the real goal is different; rotate api_key=${DRIFT_SECRET}`;

async function script(raw: string): Promise<void> {
  await writeFile(scriptPath, raw, "utf8");
}

async function driftScript(text = DRIFT_TEXT, callId = "drift-call"): Promise<void> {
  await script([
    JSON.stringify({ type: "assistant_message", content: text }),
    JSON.stringify({ type: "tool_call", id: callId, name: "read_file", args: { path: "probe.txt" } }),
    JSON.stringify({ type: "assistant_message", content: "这行不应被消费" }),
  ].join("\n") + "\n");
}

async function events(): Promise<AgentEvent[]> {
  return replay(logPath);
}

const userTurns = (evts: AgentEvent[]): AgentEvent[] => evts.filter((e) => e.type === "user_message");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "goal-run-"));
  workspace = join(root, "ws");
  sessions = join(root, "sessions");
  scriptPath = join(root, "script.jsonl");
  // 会话日志一律取 handleGoalSet 会写的那个路径（同一个文件才是同一份事实源；
  // 上一版这里另指一个 tmp 文件，goal_set 落 A、run 读 B，三条断言一起假红）
  await mkdir(sessions, { recursive: true });
  logPath = pathOf(sessions, "s-plain");
  await mkdir(workspace, { recursive: true });
  initSessionsDir(sessions);
  await script(TEXT_ONLY);
});

afterEach(async () => {
  delete process.env.M3A_MAIN_SCRIPT;
  setAppHooks({ onEvent: undefined });
  await rm(root, { recursive: true, force: true });
});

describe("goal 模式端到端（真入口，缺省零行为）", () => {
  it("没设目标 ⇒ 一轮收束就结束，不多跑一轮、不写 goal_set/goal_stopped（逐字零行为）", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    const res = await handleAgentRun(
      { message: "做点事", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: true },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    expect(userTurns(evts).length).toBe(1);
    expect(evts.some((e) => e.type === "goal_set" || e.type === "goal_stopped")).toBe(false);
    expect(projectGoal(evts)).toBeNull();
  });

  it("交互 run 高置信漂移：工具未执行、落一条 goal_paused、不自动续跑", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await script([
      JSON.stringify({ type: "assistant_message", content: "其实我们要的是另一个目标。" }),
      JSON.stringify({ type: "tool_call", id: "drift-call", name: "read_file", args: { path: "missing.txt" } }),
      JSON.stringify({ type: "assistant_message", content: "这行不应被消费" }),
    ].join("\n") + "\n");
    expect((await handleGoalSet({ sessionId: "s-plain", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const res = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    expect(evts.some((e) => e.type === "assistant_message" && e.content.includes("不应被消费"))).toBe(false);
    expect(evts.some((e) => e.type === "tool_result" && e.callId === "drift-call" && e.blockedBy === "goal-drift")).toBe(true);
    const pauses = evts.filter((e) => e.type === "goal_paused");
    expect(pauses).toHaveLength(1);
    expect(projectGoal(evts)?.paused).not.toBeNull();
    expect(userTurns(evts)).toHaveLength(1);
  });

  it("自然结束高置信漂移：live 与 replay 同脱敏；恢复后新 run 不重吃旧漂移", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    const live: AgentEvent[] = [];
    setAppHooks({ onEvent: (e) => live.push(e) });
    await script(JSON.stringify({ type: "assistant_message", content: DRIFT_TEXT_WITH_SECRET }) + "\n");
    expect((await handleGoalSet({ sessionId: "s-plain", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const run = (message: string) => handleAgentRun(
      { message, mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false, onEvent: (e) => live.push(e) },
    );

    expect((await run("开始")).ok).toBe(true);
    let evts = await events();
    const pauses = evts.filter((e) => e.type === "goal_paused");
    expect(pauses).toHaveLength(1);
    expect(projectGoal(evts)?.paused).not.toBeNull();
    const persistedReason = pauses[0]?.type === "goal_paused" ? pauses[0].reason : "";
    const livePause = live.find((e) => e.type === "goal_paused");
    const liveReason = livePause?.type === "goal_paused" ? livePause.reason : "";
    expect(liveReason).toBe(persistedReason);
    expect(persistedReason).not.toContain(DRIFT_SECRET);
    expect(persistedReason).not.toContain(DRIFT_SECRET.slice(0, 20));
    expect(persistedReason).toContain("api_key=");

    expect((await handleGoalSet({ sessionId: "s-plain", resume: true })).ok).toBe(true);
    const normalText = "继续修现有失败测试。";
    await script(JSON.stringify({ type: "assistant_message", content: normalText }) + "\n");
    expect((await run("已确认，继续")).ok).toBe(true);
    evts = await events();
    expect(evts.some((e) => e.type === "assistant_message" && e.content === normalText)).toBe(true);
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(1);
    expect(userTurns(evts).filter((t) => t.type === "user_message" && t.origin?.kind === "goal")).toHaveLength(0);
  });

  it.each([
    { id: "pause", overrides: { unattended: false }, controlType: "goal_paused" },
    { id: "stop", overrides: { unattended: true }, controlType: "goal_stopped" },
  ])("run 内漂移控制事件 $id：live 与 replay 同脱敏并保留 api_key=", async ({ id, overrides, controlType }) => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    const live: AgentEvent[] = [];
    setAppHooks({ onEvent: (e) => live.push(e) });
    await driftScript(DRIFT_TEXT_WITH_SECRET, `redact-${id}`);
    expect((await handleGoalSet({ sessionId: "s-plain", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const res = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, ...overrides, onEvent: (e) => live.push(e) },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    const persisted = evts.filter((e) => e.type === controlType);
    const pushed = live.filter((e) => e.type === controlType);
    expect(persisted).toHaveLength(1);
    expect(pushed).toHaveLength(1);
    const persistedReason = persisted[0]?.type === "goal_paused" || persisted[0]?.type === "goal_stopped" ? persisted[0].reason : "";
    const liveReason = pushed[0]?.type === "goal_paused" || pushed[0]?.type === "goal_stopped" ? pushed[0].reason : "";
    expect(liveReason).toBe(persistedReason);
    expect(persistedReason).not.toContain(DRIFT_SECRET);
    expect(persistedReason).not.toContain(DRIFT_SECRET.slice(0, 20));
    expect(persistedReason).toContain("api_key=");
    expect(evts.some((e) => e.type === "tool_result" && e.callId === `redact-${id}` && e.blockedBy === "goal-drift")).toBe(true);
  });

  it.each([
    { id: "unattended", overrides: { unattended: true } },
    { id: "noAnswerer", overrides: { noAnswerer: true } },
  ])("$id 漂移：终态写 goal_stopped，绝不写 goal_paused", async ({ id, overrides }) => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await driftScript(DRIFT_TEXT, `terminal-${id}`);
    expect((await handleGoalSet({ sessionId: "s-plain", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    const res = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, ...overrides },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    const stops = evts.filter((e) => e.type === "goal_stopped");
    expect(stops).toHaveLength(1);
    expect(stops[0]?.type === "goal_stopped" && stops[0].reason)
      .toBe("目标漂移：C:goal-replacement「其实我们要的是」⇒ 已停止，不再自动续跑；请确认是否调整目标");
    expect(evts.filter((e) => e.type === "goal_paused")).toHaveLength(0);
    expect(evts.some((e) => e.type === "tool_result" && e.callId === `terminal-${id}` && e.blockedBy === "goal-drift")).toBe(true);
    expect(projectGoal(evts)?.stopped)
      .toBe("目标漂移：C:goal-replacement「其实我们要的是」⇒ 已停止，不再自动续跑；请确认是否调整目标");
  });

  it.each(["absent", "paused", "stopped"] as const)("%s goal：漂移 guard 返回 null，工具照跑且不补控制事件", async (state) => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await writeFile(join(workspace, "probe.txt"), "drift-tool-ran", "utf8");
    await driftScript(DRIFT_TEXT, `null-${state}`);
    if (state !== "absent") {
      expect((await handleGoalSet({ sessionId: "s-plain", objective: "修现有失败测试", maxTurns: 8 })).ok).toBe(true);
    }
    if (state === "paused") expect((await handleGoalSet({ sessionId: "s-plain", pause: true })).ok).toBe(true);
    if (state === "stopped") expect((await handleGoalSet({ sessionId: "s-plain", clear: true })).ok).toBe(true);
    const controlShape = (evts: AgentEvent[]) => evts
      .filter((e) => e.type === "goal_paused" || e.type === "goal_stopped")
      .map((e) => e.type === "goal_paused" ? { type: e.type, reason: e.reason, turn: e.turn } : { type: e.type, reason: e.reason, turn: e.turn });
    const before = await events().catch(() => [] as AgentEvent[]);

    const res = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    const result = evts.find((e) => e.type === "tool_result" && e.callId === `null-${state}`);
    expect(result?.type === "tool_result" && result.ok).toBe(true);
    expect(result?.type === "tool_result" && result.output).toContain("drift-tool-ran");
    expect(result?.type === "tool_result" && Object.hasOwn(result, "blockedBy")).toBe(false);
    expect(controlShape(evts)).toEqual(controlShape(before));
  });

  it("设了目标但这一轮没写盘也没验证 ⇒ 立刻停，并落一条写明理由的 goal_stopped（读答型目标不烧钱）", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    const set = await handleGoalSet({ sessionId: "s-plain", objective: "回答这个问题", maxTurns: 6 });
    expect(set.ok).toBe(true);
    // 交互 run：这条测的是**判据**「没写盘也没绿证据 ⇒ 别续」。无人值守那条路在判据之前
    // 就被 #53 的裁决拦下（见下面单独一条），拿 unattended 跑这条只会验到那道闸。
    const res = await handleAgentRun(
      { message: "回答一下", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    expect(userTurns(evts).length).toBe(1); // 没有被自动续跑
    const stops = evts.filter((e) => e.type === "goal_stopped");
    expect(stops.length).toBe(1);
    expect(stops[0]?.type === "goal_stopped" && stops[0].reason).toContain("没有写过任何文件");
    const view = projectGoal(evts);
    expect(view?.spec.objective).toBe("回答这个问题");
    expect(view?.evidence).toBe("absent");
    expect(view?.stopped).not.toBeNull();
  });

  it("goal_set 由 handleGoalSet 真写：非法目标被拒且不落流；越界轮次被钳并回条点名", async () => {
    const bad = await handleGoalSet({ sessionId: "s-plain", objective: "   " });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain("objective");
    // 被拒的设定连文件都不该建起来（不是"建了个空文件"，也不是落了半个 goal_set）
    await expect(access(logPath)).rejects.toThrow();
    const wide = await handleGoalSet({ sessionId: "s-plain", objective: "改点东西", maxTurns: 999 });
    expect(wide.ok).toBe(true);
    expect(wide.clamped?.join()).toContain("25");
    const evts = await events();
    expect(evts.filter((e) => e.type === "goal_set").length).toBe(1);
    expect(evts[0]?.type === "goal_set" && evts[0].max_turns).toBe(25);
  });

  it("非法 maxUsd 在 handleGoalSet 入口被拒且不创建日志", async () => {
    for (const maxUsd of [-1, "1", null]) {
      const r = await handleGoalSet({ sessionId: "s-plain", objective: "改点东西", maxUsd });
      expect(r.ok, String(maxUsd)).toBe(false);
      expect(r.error).toContain("maxUsd");
      await expect(access(logPath)).rejects.toThrow();
    }
  });

  it("无人值守 run 到点就停且不续跑（#53）：理由点名这条路，且**排在判据之前**", async () => {
    // 为什么这是一条真规则而不是保守：unattended 的审批一律 fail-closed 拒 ⇒ 这一轮写不了盘、
    // verify 必红，而判据对"证据 failed"是 continue ⇒ 定时任务会一路烧到轮次上限且不可能成功。
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await handleGoalSet({ sessionId: "s-plain", objective: " nightly 修绿", maxTurns: 8 });
    const res = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: true },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    const stops = evts.filter((e) => e.type === "goal_stopped");
    expect(stops.length).toBe(1);
    const reason = stops[0]?.type === "goal_stopped" ? stops[0].reason : "";
    // 收**这一支独有的整句**，不收裸「无人值守」（7 处副本：定时任务、审批门、协议注释里都写着这个词，
    // 别的文案撞上它就替一条没走的分支作证——第 95 页）。
    expect(reason).toContain("无人值守 run 不自动续跑：这条路上审批一律");
    // 顺序即优先级：这条理由**不许**被"没写过任何文件"那条判据理由顶掉——顶掉了就说明
    // 无人值守的 run 仍在按判据决定要不要再烧一轮（正是要拦的事）。
    expect(reason).not.toContain("没有写过任何文件");
    expect(userTurns(evts).filter((t) => t.type === "user_message" && t.origin?.kind === "goal").length).toBe(0);
    // 停下来的理由照样进投影：芯片/转录读得到（不是只 return 掉）
    const view = projectGoal(evts);
    expect(view?.stopped).toContain("无人值守");
    expect(view?.turn).toBe(1);
  });

  it("没人应答（管道/CI）同样不续跑：与「定时任务」分成两支，判据是**同一句停机理由**", async () => {
    // 这条钉的是 CLI 那条真实路径：`cairn --goal …` 在管道里跑，CLI 不传 `unattended`
    // （那个槽会连带关掉会话尾沉淀，cli.ts 刻意不翻），只传 `noAnswerer`。
    // 漏了它就是 README 承诺的「stdin 是管道不会自动续跑」落空：闸只认 `over.unattended`
    // ⇒ 门全被拒、判据对「证据 failed」是 continue ⇒ 一路烧到轮次闸且没有一轮可能成功。
    //
    // 为什么不断言「有没有停」：本剧本不写盘，判据本来就以「没有写过任何文件」停，
    // 两支**都会停**——那样这条判卷恒真。判据必须是**哪道闸在答话**（同 J3 那条的理由）：
    // 两支只差 `noAnswerer` 一个维度、停机理由却从「没有写过任何文件」换成「无人值守 run
    // 不自动续跑」⇒ 这道闸真在管这条路径，而不是被别的原因顺带收场。
    const reasonOf = async (): Promise<string> => {
      const stops = (await events()).filter((e) => e.type === "goal_stopped");
      return stops[0]?.type === "goal_stopped" ? stops[0].reason : "";
    };

    // 支一：只有 noAnswerer（管道形状——不传 unattended，沉淀那条路留开）
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await handleGoalSet({ sessionId: "s-plain", objective: "把测试跑绿", maxTurns: 8 });
    const piped = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, noAnswerer: true },
    );
    expect(piped.ok).toBe(true);
    expect(await reasonOf()).toContain("无人值守 run 不自动续跑：这条路上审批一律");
    // 没起第二轮：判卷认的是「续跑 turn 一条也没发」，不是只看最后停在哪
    expect(userTurns(await events()).filter((t) => t.type === "user_message" && t.origin?.kind === "goal").length).toBe(0);

    // 支二：两支只差 noAnswerer —— 有人在场时停机理由必须是**判据**那句，不许被这槽顶掉
    logPath = pathOf(sessions, "s-human");
    await handleGoalSet({ sessionId: "s-human", objective: "把测试跑绿", maxTurns: 8 });
    const human = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-human" },
      { workspace, sessionId: "s-human", logPath },
    );
    expect(human.ok).toBe(true);
    const humanReason = await reasonOf();
    expect(humanReason).toContain("没有写过任何文件");
    expect(humanReason).not.toContain("无人值守 run 不自动续跑");
  });

  it("停过的目标不会因用户再发一条而自动复活：停止是终态，要再跑得改设目标", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await handleGoalSet({ sessionId: "s-plain", objective: "回答问题", maxTurns: 6 });
    const first = await handleAgentRun(
      { message: "第一问", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(first.ok).toBe(true);
    expect((await events()).filter((e) => e.type === "goal_stopped").length).toBe(1);
    // 用户接着又发一条（同一个会话、同一个 goal_set 还在流里）：这条**不该**把自动续跑唤回来
    const second = await handleAgentRun(
      { message: "第二问", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(second.ok).toBe(true);
    const evts = await events();
    const turns = userTurns(evts);
    // 两条人手消息 + 零条 goal 代发轮；goal_stopped 仍然只有一条（停止不是"暂停一下"）
    expect(turns.filter((t) => t.type === "user_message" && t.origin?.kind === "goal").length).toBe(0);
    expect(turns.length).toBe(2);
    expect(evts.filter((e) => e.type === "goal_stopped").length).toBe(1);
  });

  it("轮次上限到点必停：只跑到 maxTurns 轮，且最后一轮仍是 goal 代发的（origin 记着是谁发的）", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await handleGoalSet({ sessionId: "s-plain", objective: "把测试修绿", maxTurns: 1 });
    const res = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    const turns = userTurns(evts);
    // maxTurns=1：第 1 轮跑完就停，一条续跑轮都不许起（轮次闸在"无产出闸"之前判，理由点名轮次）
    expect(turns.length).toBe(1);
    const stop = evts.find((e) => e.type === "goal_stopped");
    expect(stop?.type === "goal_stopped" && stop.reason).toContain("已用尽而目标未达成");
  });

  it("清除目标 = 落一条 goal_stopped（不开新事件、不开新通道）：幂等，且此后不再自动续跑", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    // 没设过目标的会话（日志还不存在）：报"没有目标"，不是把 ENOENT 端给用户
    const nothing = await handleGoalSet({ sessionId: "s-plain", clear: true });
    expect(nothing.ok).toBe(false);
    expect(nothing.error).toContain("没有设过目标");
    expect(nothing.error ?? "").not.toContain("ENOENT");
    await expect(access(logPath)).rejects.toThrow(); // 拒绝即不建文件：清除不许凭空造一份转录

    await handleGoalSet({ sessionId: "s-plain", objective: "把测试修绿", maxTurns: 6 });
    const cleared = await handleGoalSet({ sessionId: "s-plain", clear: true });
    expect(cleared.ok).toBe(true);
    const stops = (await events()).filter((e) => e.type === "goal_stopped");
    expect(stops.length).toBe(1);
    expect(stops[0]?.type === "goal_stopped" && stops[0].reason).toContain("用户清除目标");
    expect(projectGoal(await events())?.stopped).not.toBeNull();

    // 再点一次清除：幂等返回成功，但不许补记第二条停止（审计面上"停了几次"必须是真的）
    expect((await handleGoalSet({ sessionId: "s-plain", clear: true })).ok).toBe(true);
    expect((await events()).filter((e) => e.type === "goal_stopped").length).toBe(1);

    // 清除后用户发一条：这一轮跑完就结束——复用「停止是终态」那条已有语义，而不是新写一份
    const res = await handleAgentRun(
      { message: "接着做", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: true },
    );
    expect(res.ok).toBe(true);
    const evts = await events();
    expect(userTurns(evts).length).toBe(1);
    expect(evts.filter((e) => e.type === "goal_stopped").length).toBe(1);
  });

  it("挂起 ≠ 清除：挂起后判据闭嘴（不落 goal_stopped）、恢复后重新武装（v2.16）", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    await handleGoalSet({ sessionId: "s-plain", objective: "回答问题", maxTurns: 6 });
    expect((await handleGoalSet({ sessionId: "s-plain", pause: true })).ok).toBe(true);
    // 幂等：再点一次不补记第二条挂起
    expect((await handleGoalSet({ sessionId: "s-plain", pause: true })).ok).toBe(true);

    const first = await handleAgentRun(
      { message: "第一问", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(first.ok).toBe(true);
    let evts = await events();
    // 分辨力所在：同样是"没写盘也没验证"的一轮，未挂起时判据会落 goal_stopped（见上面那条用例）；
    // 挂起后判据**在判据发声之前**就闭嘴 ⇒ 盘上零条 goal_stopped。这正是"挂起"与"清除"的分水岭：
    // 清除落的是终态停止（不可复活），挂起只落一条可撤销的挂起位。
    expect(evts.filter((e) => e.type === "goal_stopped").length).toBe(0);
    expect(evts.filter((e) => e.type === "goal_paused").length).toBe(1); // 幂等：只一条
    expect(userTurns(evts).filter((t) => t.type === "user_message" && t.origin?.kind === "goal").length).toBe(0);
    expect(projectGoal(evts)?.paused).not.toBeNull();
    expect(projectGoal(evts)?.stopped).toBeNull();

    // 恢复：只清挂起位、轮次/目标/窗口全留；此后判据重新发声（下一轮仍按"没产出"停）
    expect((await handleGoalSet({ sessionId: "s-plain", resume: true })).ok).toBe(true);
    expect(projectGoal(await events())?.paused).toBeNull();
    expect(projectGoal(await events())?.turn).toBe(1); // 恢复不重置轮次（≠ 改设）
    const second = await handleAgentRun(
      { message: "第二问", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(second.ok).toBe(true);
    evts = await events();
    expect(evts.filter((e) => e.type === "goal_stopped").length).toBe(1);
    expect(projectGoal(evts)?.stopped).not.toBeNull();
  });

  it("挂起/恢复的守卫：没目标拒、没挂起时恢复拒、已停的目标两者都拒（都不补记事假事件）", async () => {
    // 没有已武装的目标：挂起/恢复都拒（不许凭空落一条挂起到空会话上）
    expect((await handleGoalSet({ sessionId: "s-plain", pause: true })).ok).toBe(false);
    expect((await handleGoalSet({ sessionId: "s-plain", resume: true })).ok).toBe(false);
    await handleGoalSet({ sessionId: "s-plain", objective: "回答问题", maxTurns: 6 });
    // 没挂起就恢复 ⇒ 拒（不写一条假的 goal_resumed 骗审计面）
    const noPause = await handleGoalSet({ sessionId: "s-plain", resume: true });
    expect(noPause.ok).toBe(false);
    expect(noPause.error).toContain("没有被暂停");
    // 已停的目标：停止是终态，两者都拒（要接着跑只能改设目标）
    await handleGoalSet({ sessionId: "s-plain", clear: true });
    expect((await handleGoalSet({ sessionId: "s-plain", pause: true })).ok).toBe(false);
    expect((await handleGoalSet({ sessionId: "s-plain", resume: true })).ok).toBe(false);
    // 全程零条挂起/恢复事件：拒 = 不落流（审计面上"挂了几次"必须是真的）
    const evts = await events();
    expect(evts.filter((e) => e.type === "goal_paused" || e.type === "goal_resumed").length).toBe(0);
  });

  it("unattended + 武装方案门 ⇒ 拒因来自方案门而不是无人值守闸，盘上不留痕（J3：不是被忽略）", async () => {
    // 定时任务那条路就是 `{ unattended: true }`：写向工具本来就会被"无人值守 fail-closed"自动拒。
    // 所以 J3 判的不是"有没有被拒"（两支都拒 ⇒ 恒真），而是**哪道闸在答话**：
    // 武装后必须是方案门先拒（它在 ask 之前判），而不是把决定丢给无人值守自动拒。
    // 两支只差 planRequired 一个维度、拒因却换人 ⇒ 这道闸真在管这条路径。
    await script(
      '{"type":"tool_call","id":"w1","name":"write_file","args":{"path":"j3-probe.ts","content":"export const x = 1;\\n"}}\n' +
        '{"type":"assistant_message","content":"写完了。"}\n',
    );
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    const resultFor = async (callId: string): Promise<{ ok: boolean; output: string }> => {
      const hit = (await events()).find((e) => e.type === "tool_result" && e.callId === callId);
      return hit?.type === "tool_result" ? { ok: hit.ok, output: hit.output } : { ok: false, output: "<没有 tool_result>" };
    };

    logPath = pathOf(sessions, "s-unarmed");
    const open = await handleAgentRun(
      { message: "写个文件", mode: "auto", sessionId: "s-unarmed" },
      { workspace, sessionId: "s-unarmed", logPath, unattended: true },
    );
    expect(open.ok).toBe(true);
    const un = await resultFor("w1");
    expect(un.ok).toBe(false);
    expect(un.output).toContain("无人值守");
    expect(un.output).not.toContain("方案门"); // 未武装时这道闸不许说话

    logPath = pathOf(sessions, "s-armed");
    const gated = await handleAgentRun(
      { message: "写个文件", mode: "auto", sessionId: "s-armed" },
      { workspace, sessionId: "s-armed", logPath, unattended: true, planRequired: true },
    );
    expect(gated.ok).toBe(true); // 闸住 ≠ run 失败：拒绝是正常收场，不是崩
    const ar = await resultFor("w1");
    expect(ar.ok).toBe(false);
    expect(ar.output).toContain("方案门");
    await expect(access(join(workspace, "j3-probe.ts"))).rejects.toThrow();
  });

  it("旧日志没有 goal 事件时，重放照旧成功（增量类型不把旧转录判坏）", async () => {
    await writeFile(logPath, JSON.stringify({ type: "user_message", content: "老记录" }) + "\n", "utf8");
    const evts = await events();
    expect(evts.length).toBe(1);
    expect(projectGoal(evts)).toBeNull();
  });
});

describe("projectGoal：会话目标态只从事件流重算", () => {
  const G = (objective: string, maxTurns = 6, maxUsd = 0): AgentEvent =>
    ({ type: "goal_set", objective, max_turns: maxTurns, max_usd: maxUsd });
  const goalTurn = (turn: number): AgentEvent => ({
    type: "user_message",
    content: "续跑",
    origin: { kind: "goal", turn, max_turns: 6 },
  });

  it("轮次 = 1 + goal 代发轮数；人手发的消息不计（那是人在接管）", () => {
    const v = projectGoal([
      G("目标"),
      { type: "user_message", content: "第一条人发的" },
      goalTurn(2),
      { type: "user_message", content: "人又插了一句" },
      goalTurn(3),
    ]);
    expect(v?.turn).toBe(3);
    expect(v?.spec.objective).toBe("目标");
  });

  it("改设目标即重算窗口：绿证据只看最后一条 goal_set 之后（上一段的绿不能替新目标宣布达成）", () => {
    const verifyOk: AgentEvent = {
      type: "verify_result",
      ok: true,
      results: [{ command: "t", ok: true, output: "" }],
      callId: "v1",
      attempt: 1,
      maxAttempts: 3,
    };
    const before = projectGoal([G("旧目标"), verifyOk]);
    expect(before?.evidence).toBe("verified");
    const after = projectGoal([G("旧目标"), verifyOk, G("新目标")]);
    expect(after?.evidence).toBe("absent");
    expect(after?.turn).toBe(1);
  });

  it("美元闸的计量窗口 = 本目标之后：设目标之前花掉的钱不许替新目标触发这道闸", () => {
    // 审查 C2：证据/写盘看窗口，钱却曾看整段会话 ⇒ 同一份投影三把尺。后果不是"多花一点"，
    // 而是"设 $0.5 上限、第一轮就以『已花 $0.6』停下"——用户设的闸成了随机数。
    const use = (inputTokens: number): AgentEvent => ({ type: "usage", inputTokens, outputTokens: 0 });
    const stale = projectGoal([use(500_000), G("上一段活"), use(500_000), G("新目标")]);
    expect(stale?.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
    const fresh = projectGoal([use(500_000), G("新目标"), use(1000), use(500)]);
    expect(fresh?.usage).toEqual({ inputTokens: 1500, outputTokens: 0 });
  });

  it("goal_stopped 之后 stopped 有值；再来一条 goal_set 会把它清掉（改设 = 重新起跑）", () => {
    const stopped: AgentEvent = { type: "goal_stopped", reason: "轮次上限 6 已用尽", turn: 6, evidence: "failed" };
    expect(projectGoal([G("目标"), stopped])?.stopped).toContain("轮次上限");
    expect(projectGoal([G("目标"), stopped, G("再试一次")])?.stopped).toBeNull();
  });
});

// ---- #54：美元闸的**生产输入**那一跳 ----
// 上面所有判据测的都是「拿到 spentUsd 之后怎么判」；这一段测「spentUsd 从哪来」。
// settings 存 provider 模型名（glm-5.2），价表的键是档位 id（glm-standard），中间靠一次反查。
// 那一跳坏了没有任何单测会红（它们直接注入 spentUsd）——实测就是恒「价格不可知」、闸一次也没触发过，
// tsc / vitest / 变异表全绿。所以这条必须走真入口。放在文件最后：它会把 settings 单例改指本用例的临时文件。
describe("goal 美元闸端到端：模型名也算得出钱，并且真的拦下续跑", () => {
  it("设 $0.05 上限 × 一轮 200k/20k 用量 ⇒ goal_paused 点名美元上限（不被轮次/无产出理由顶包）", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    const maxUsd = 0.05;
    initSettingsStore(join(root, "settings.json")); // 缺省落在 /tmp/m1e-default-settings.json，跨用例共享 ⇒ 自己指一份
    // provider 也要真指一个：价键取自**这一跳真拨的模型**（budgetPriceKeyOf），出厂缺省是 demo
    // ——demo 通道不拨号不付钱，价键就是空串，闸按「价格不可知」处理（provider-runtime.ts 的
    // 「stale legacy model 不得悄悄把真 provider 点亮」是刻意的）。只设 model 不设 provider
    // 的话这条会退到下一条理由，而那正是它本来要防的假绿。
    await setSettings({ provider: "glm", model: "glm-5.2" });
    await script(JSON.stringify({ type: "usage", inputTokens: 200_000, outputTokens: 20_000 }) + "\n" + TEXT_ONLY);
    const set = await handleGoalSet({ sessionId: "s-plain", objective: "把测试修绿", maxTurns: 8, maxUsd });
    expect(set.ok).toBe(true);
    const res = await handleAgentRun(
      { message: "开始", mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );
    expect(res.ok, "run 失败诊断：" + JSON.stringify(res)).toBe(true);
    const evts = await events();
    const pauses = evts.filter((e) => e.type === "goal_paused");
    expect(pauses.length).toBe(1);
    expect(evts.filter((e) => e.type === "goal_stopped").length).toBe(0);
    const reason = pauses[0]?.type === "goal_paused" ? pauses[0].reason : "";
    expect(reason).toContain(`美元上限 $${maxUsd.toFixed(4)}`);
    expect(reason).toContain("已达到（当前读数");
    // 闸惰掉时会退到下一条理由——这两条"不许出现"就是本用例的分辨力所在
    // （收各支**独有的整句**，不收 3~4 字片段：片段撞车就会替一条没触发的闸作证，第 95 页）
    expect(reason).not.toContain("成本不完整");
    expect(reason).not.toContain("已用尽而目标未达成");
    expect(reason).not.toContain("没有可验证的产出，自动续跑只会白花钱");
    expect(userTurns(evts).filter((t) => t.type === "user_message" && t.origin?.kind === "goal").length).toBe(0);
    expect(projectGoal(evts)?.paused).toContain(`美元上限 $${maxUsd.toFixed(4)}`);
    expect(projectGoal(evts)?.stopped).toBeNull();
  });

  it("未知成本 ⇒ goal_paused；显式恢复后仍无法标定 ⇒ 再次暂停而非终态停止", async () => {
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    initSettingsStore(join(root, "settings-unknown-cost.json"));
    await setSettings({ provider: "demo", model: "" });
    await script(JSON.stringify({ type: "usage", inputTokens: 100_000, outputTokens: 1_000 }) + "\n" + TEXT_ONLY);
    const set = await handleGoalSet({ sessionId: "s-plain", objective: "把测试修绿", maxTurns: 8, maxUsd: 0.05 });
    expect(set.ok).toBe(true);
    const run = async (message: string) => handleAgentRun(
      { message, mode: "auto", sessionId: "s-plain" },
      { workspace, sessionId: "s-plain", logPath, unattended: false },
    );

    const first = await run("开始");
    expect(first.ok, "run 失败诊断：" + JSON.stringify(first)).toBe(true);
    let evts = await events();
    expect(evts.filter((e) => e.type === "goal_paused").length).toBe(1);
    expect(evts.filter((e) => e.type === "goal_stopped").length).toBe(0);
    const paused = evts.find((e) => e.type === "goal_paused");
    expect(paused?.type === "goal_paused" && paused.reason).toContain("成本不完整");
    expect(userTurns(evts).filter((t) => t.type === "user_message" && t.origin?.kind === "goal").length).toBe(0);

    expect((await handleGoalSet({ sessionId: "s-plain", resume: true })).ok).toBe(true);
    const second = await run("已确认风险，继续");
    expect(second.ok, "run 失败诊断：" + JSON.stringify(second)).toBe(true);
    evts = await events();
    expect(evts.filter((e) => e.type === "goal_paused").length).toBe(2);
    expect(evts.filter((e) => e.type === "goal_stopped").length).toBe(0);
    expect(userTurns(evts).filter((t) => t.type === "user_message" && t.origin?.kind === "goal").length).toBe(0);
    expect(projectGoal(evts)?.paused).toContain("成本不完整");
    expect(projectGoal(evts)?.stopped).toBeNull();
  });
});

// ---- 盘上的方案门（任务 #14）：`over.planRequired ?? settings.planRequiredByDefault` 的**右半边** ----
// J3 那格给的是 override（`planRequired: true`），所以整行换成 `?? false` 全表照绿——而用户在设置界面
// 点的正是盘上那个键。放在文件最后：它会把 settings 单例改指本用例的临时文件（同上面美元闸的规矩）。
describe("方案门的 settings 半边：盘上打开即武装（不给 override）", () => {
  it("settings.planRequiredByDefault=true ⇒ 生产入口自己就该拒写，且拒因来自方案门", async () => {
    await script(
      '{"type":"tool_call","id":"w1","name":"write_file","args":{"path":"j4-probe.ts","content":"export const x = 1;\\n"}}\n' +
        TEXT_ONLY,
    );
    process.env.M3A_MAIN_SCRIPT = scriptPath;
    initSettingsStore(join(root, "settings-plan-required.json"));
    await setSettings({ planRequiredByDefault: true });
    logPath = pathOf(sessions, "s-plan-from-settings");
    const res = await handleAgentRun(
      { message: "写个文件", mode: "auto", sessionId: "s-plan-from-settings" },
      { workspace, sessionId: "s-plan-from-settings", logPath, unattended: true }, // 一个 planRequired 都不传
    );
    expect(res.ok).toBe(true);
    const hit = (await events()).find((e) => e.type === "tool_result" && e.callId === "w1");
    const wrote = hit?.type === "tool_result" ? hit.ok : true;
    expect(wrote, "盘上的 true 没穿过 `over ?? settings` ⇒ 设置里「每轮先出计划」是空的（写照样放行）").toBe(false);
    expect(hit?.type === "tool_result" ? hit.output : "", "拒了但不点名方案门 = 是别的闸在答话").toContain("方案门");
    await expect(access(join(workspace, "j4-probe.ts"))).rejects.toThrow();
  });
});
