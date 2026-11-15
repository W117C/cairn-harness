// #93 关联的一格（第 382 页并行取证挖出来的「假完成」）：worker 的绿拍不许替父会话宣布 verified。
//
// 形状：worker 子流的 verify_result 带 `agent_id` 落进**同一份**会话 JSONL。四处消费者
// （context 投影／tool-choice 销账／prune／compaction）都过 `hasWorkerAttribution` 这一道闸，
// 而 `projectGoal` 是唯一没滤的那一支 ⇒ 父会话一个字没验、只要有个 worker 验绿过，goal 判据就
// 直接 `done` 收场（能力 5 最忌的假绿：说了＝验了）。
//
// 判卷写三向，缺一向都会让修法退化：
//   ① 正向：只滤父流（本笔的缺陷格）；② 零回归：父流自己验过照旧 verified／stale；
//   ③ **反向半边**：worker 自己那份流直接进共用判据仍要出 verified——否则会有人把过滤塞进
//      `workerVerificationEvidence` 内部，那样 worker 四态全塌成 absent，supervisor 跟着说谎。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import { acceptanceViewOf, goalStopDecision, projectGoal } from "../src/agent/goal";
import { workerVerificationEvidence } from "../src/agent/worker-report";

const G = (objective = "把测试跑绿"): AgentEvent =>
  ({ type: "goal_set", objective, max_turns: 6, max_usd: 0 });

/** 一次成功的工具落盘（write_file 的 tool_call↔tool_result 成对，判据靠 callId 链接）。 */
const writePair = (id: string, agentId?: string): AgentEvent[] => [
  { type: "tool_call", id, name: "write_file", args: { path: "a.ts", content: "x" }, ...(agentId ? { agent_id: agentId } : {}) },
  { type: "tool_result", callId: id, ok: true, output: "written", ...(agentId ? { agent_id: agentId } : {}) },
];
const verifyBeat = (id: string, ok: boolean, agentId?: string): AgentEvent =>
  ({ type: "verify_result", callId: id, auto: true, ok, attempt: 1, maxAttempts: 3, results: [], ...(agentId ? { agent_id: agentId } : {}) });

const decision = (evidence: string, wrote: boolean) => goalStopDecision({
  turn: 2,
  spec: { objective: "把测试跑绿", maxTurns: 6, maxUsd: 0 },
  spentUsd: 0.01,
  evidence: evidence as never,
  wrote,
  truncated: false,
});

describe("projectGoal 的证据取料：只认父流那一拍", () => {
  it("只有 worker 验绿过 ⇒ 父会话证据是 absent，判据不许收 done（这就是假完成那一格）", () => {
    const view = projectGoal([
      G(),
      ...writePair("w1"),
      verifyBeat("v1", true, "agent-7"), // worker 子流的自动拍
    ]);
    expect(view?.evidence).toBe("absent");
    expect(view?.wrote).toBe(true); // 写过盘这件事仍算（worker 真改了东西）
    expect(decision(String(view?.evidence), Boolean(view?.wrote)).kind).not.toBe("done");
  });

  it("父流自己验绿 ⇒ verified 且判据收 done（零回归：这条改动不许把真绿也滤掉）", () => {
    const view = projectGoal([G(), ...writePair("w1"), verifyBeat("v1", true)]);
    expect(view?.evidence).toBe("verified");
    expect(decision(String(view?.evidence), true).kind).toBe("done");
  });

  it("父验之后父又写盘 ⇒ stale（次序判据不在这次改动范围内，不许被顺手洗成 verified）", () => {
    const view = projectGoal([G(), verifyBeat("v1", true), ...writePair("w2")]);
    expect(view?.evidence).toBe("stale");
  });

  it("worker 红拍也不许替父会话判 failed（同一道闸的另一极性）", () => {
    const view = projectGoal([G(), ...writePair("w1"), verifyBeat("v1", false, "agent-7")]);
    expect(view?.evidence).toBe("absent");
  });

  it("反向半边：worker 自己那份流（每条都带 agent_id）进共用判据仍出 verified", () => {
    // 这一格钉的是「修法住在调用点」：把过滤塞进 workerVerificationEvidence 里面，
    // 下面这条立刻红，而 supervisor／orchestrator 那两处会集体读成 absent——那才是更大的谎。
    expect(workerVerificationEvidence([...writePair("w1", "agent-7"), verifyBeat("v1", true, "agent-7")])).toBe("verified");
  });
});

// 验收合同闭环：与 `context.ts` 投影给模型的「Task Acceptance Contract」同一份窗口判据。
// 从前那一纸合同只进了上下文，done 却只认「任意一拍绿验证」⇒ 考卷与盖章不是同一份来源。
// 这里用**事件流**证明：判据读到的 required/verified 与盘上事实一致，且不许 worker 替父答考卷。
const DECLARE = (commands: string[] = ["pnpm test:task"]): AgentEvent =>
  ({ type: "session_meta_update", patch: {}, verify: { commands } });
const taskBeat = (id: string, ok: boolean, agentId?: string): AgentEvent =>
  ({ ...verifyBeat(id, ok, agentId), source: "task" } as AgentEvent);
const repoBeat = (id: string): AgentEvent =>
  ({ ...verifyBeat(id, true), source: "config" } as AgentEvent);

describe("acceptanceViewOf / projectGoal：验收合同投影与完成判据同源", () => {
  it("零回归：没人声明过判据 ⇒ required=false，旧日志的绿验证照旧 done", () => {
    const events = [G(), ...writePair("w1"), verifyBeat("v1", true)];
    expect(acceptanceViewOf(events)).toEqual({ required: false, verified: false });
    const view = projectGoal(events)!;
    expect(view.acceptance).toEqual({ required: false, verified: false });
    expect(goalStopDecision({
      turn: 1, spec: { objective: "x", maxTurns: 6, maxUsd: 0 }, spentUsd: 0,
      evidence: view.evidence, wrote: view.wrote, truncated: view.truncated,
      acceptanceRequired: view.acceptance.required, acceptanceVerified: view.acceptance.verified,
    }).kind).toBe("done");
  });

  it("声明了判据 + 最后一拍 source:task 绿 ⇒ 合同答对，done", () => {
    const events = [G(), DECLARE(), ...writePair("w1"), repoBeat("v0"), taskBeat("v1", true)];
    expect(acceptanceViewOf(events)).toEqual({ required: true, verified: true });
    expect(projectGoal(events)?.acceptance.verified).toBe(true);
  });

  it("声明了判据但绿的是仓库 lint（source:config）⇒ 有考卷没答卷，不许 done", () => {
    const events = [G(), DECLARE(), ...writePair("w1"), repoBeat("v1")];
    expect(acceptanceViewOf(events)).toEqual({ required: true, verified: false });
    const view = projectGoal(events)!;
    expect(view.acceptance.verified).toBe(false);
    const d = goalStopDecision({
      turn: 1, spec: { objective: "x", maxTurns: 6, maxUsd: 0 }, spentUsd: 0,
      evidence: view.evidence, wrote: view.wrote, truncated: view.truncated,
      acceptanceRequired: view.acceptance.required, acceptanceVerified: view.acceptance.verified,
    });
    expect(d.kind).toBe("continue");
    expect(d.kind === "continue" && d.hint).toContain("验收命令");
  });

  it("旧记录没标 source ⇒ 不许猜成 task（缺省缺席 = 未标，fail-closed）", () => {
    const events = [G(), DECLARE(), ...writePair("w1"), verifyBeat("v1", true)];
    expect(acceptanceViewOf(events).verified).toBe(false);
  });

  it("worker 的 task 绿拍不替父会话答考卷；父流随后真答对才 verified", () => {
    const workerOnly = [G(), DECLARE(), taskBeat("v1", true, "agent-7")];
    expect(acceptanceViewOf(workerOnly).verified).toBe(false);
    expect(acceptanceViewOf([...workerOnly, taskBeat("v2", true)]).verified).toBe(true);
  });

  it("答对之后又跑一拍别的面 / 代码红 ⇒ 最后一次绿证据不再成立", () => {
    expect(acceptanceViewOf([G(), DECLARE(), taskBeat("v1", true), repoBeat("v2")]).verified).toBe(false);
    expect(acceptanceViewOf([G(), DECLARE(), taskBeat("v1", true), taskBeat("v2", false)]).verified).toBe(false);
  });

  it("环境红没跑到代码 ⇒ 不顶掉先前那份 task 绿证据（与 W4b 同一口径）", () => {
    const envRed: AgentEvent = { ...taskBeat("v2", false), cause: "toolchain-missing" } as AgentEvent;
    expect(acceptanceViewOf([G(), DECLARE(), taskBeat("v1", true), envRed]).verified).toBe(true);
  });

  it("坏声明不投影成合同（fail-closed，不退回更早一条合法声明）", () => {
    const events: AgentEvent[] = [G(), DECLARE(), { type: "session_meta_update", patch: {}, verify: { commands: [] } } as AgentEvent];
    expect(acceptanceViewOf(events).required).toBe(false);
  });

  it("生产接线：goalNextTurn 真把投影喂给 goalStopDecision（纯函数全绿不等于入口接了线）", () => {
    const src = readFileSync(fileURLToPath(new URL("../src/main/goal-handlers.ts", import.meta.url)), "utf8");
    const call = /goalStopDecision\(\{[\s\S]*?\}\)/.exec(src)?.[0] ?? "";
    expect(call).toContain("acceptanceRequired: view.acceptance.required");
    expect(call).toContain("acceptanceVerified: view.acceptance.verified");
    // 续跑轮的判据也必须仍是人声明的那一套（否则第二轮退回仓库配置，合同永远答不对）。
    const runner = readFileSync(fileURLToPath(new URL("../src/main/agent-runner.ts", import.meta.url)), "utf8");
    expect(runner).toContain("...(over.verifyDeclaration === undefined ? {} : { verifyDeclaration: over.verifyDeclaration })");
  });
});
