// #84「goal 半守」侧的闸：goal 的证据锚点（goal_set / goal_stopped / goal_paused / goal_resumed）
// 此前不在 compaction 的 keep-first 受护名单里——一旦被压缩摘掉，下一次压缩后 goal-trace 的
// 「最后一条 goal_set 之后」证据窗口断锚，续跑判据读不出设过目标。这条闸钉住：goal 证据锚点
// 必须与 plan 同一纪律，永不进压缩集、永不进摘要输入。
import { describe, expect, it } from "vitest";
import { numericCompactionIds, type AgentEvent } from "../src/events";
import { projectContext } from "../src/agent/context";
import {
  DEFAULT_COMPACTION_CONFIG,
  atomicUnits,
  keepFirstSet,
  runCompaction,
  selectCut,
  type SummarizerInput,
} from "../src/agent/compaction";

const GOAL_TEXT = "把 fixtures/todo-app 的 1 失败修到 0";

function user(content: string): AgentEvent {
  return { type: "user_message", content };
}
function say(content: string): AgentEvent {
  return { type: "assistant_message", content };
}
function call(id: string, name: string): AgentEvent {
  return { type: "tool_call", id, name, args: {} };
}
function result(callId: string, output: string): AgentEvent {
  return { type: "tool_result", callId, ok: true, output };
}
function goalSet(): AgentEvent {
  return { type: "goal_set", objective: GOAL_TEXT, max_turns: 20, max_usd: 2 };
}
function goalStopped(): AgentEvent {
  return { type: "goal_stopped", reason: "done", turn: 3, evidence: "verified" };
}
function goalPaused(reason = "PAUSE_REASON_SENTINEL", turn = 3): AgentEvent {
  return { type: "goal_paused", reason, turn };
}
function goalResumed(turn = 3): AgentEvent {
  return { type: "goal_resumed", turn };
}

const PAUSE_RESUME_CONFIG = {
  ...DEFAULT_COMPACTION_CONFIG,
  inputLimit: 2_000,
  maxOutputReserve: 0,
  tailMinTokens: 30,
  tailMaxTokens: 60,
};

function pauseResumeBeforeTail(): AgentEvent[] {
  return [
    user(GOAL_TEXT), // 1
    goalSet(), // 2
    call("t1", "run_shell"), // 3
    result("t1", "x".repeat(4000)), // 4
    goalPaused(), // 5：必须在 tail 之前，否则 not.toContain 会因 tail 保护而空过
    { type: "goal_resumed", turn: 3, session_id: "RESUME_CONTROL_SENTINEL" }, // 6
    call("t2", "run_shell"), // 7：控制记录之后的大内容把 tail 起点推到 9
    result("t2", "y".repeat(8000)), // 8
    say("继续"), // 9
  ];
}

describe("goal 证据锚点跨压缩受护（#84）", () => {
  it("keep-first 名单含最后一组 goal_set / goal_stopped", () => {
    const events: AgentEvent[] = [
      user(GOAL_TEXT), // 1
      goalSet(), // 2
      call("t1", "read_file"), // 3
      result("t1", "x".repeat(400)), // 4
      goalStopped(), // 5
      say("done"), // 6
    ];
    const keep = keepFirstSet(events);
    expect(keep.has(2)).toBe(true); // goal_set 受护
    expect(keep.has(5)).toBe(true); // goal_stopped 受护
    // 受护的应该是最后一组：早段 goal_set 之后若再有一组，最新的那一组受护
    const events2: AgentEvent[] = [
      user(GOAL_TEXT), // 1
      goalSet(), // 2（旧）
      say("a"), // 3
      goalSet(), // 4（新，应受护）
      say("b"), // 5
    ];
    const keep2 = keepFirstSet(events2);
    expect(keep2.has(4)).toBe(true); // 最后一条 goal_set 受护
    expect(keep2.has(2)).toBe(false); // 旧的 goal_set 不再单独受护（证据窗以新锚点为准）
  });

  it("selectCut 不得把 goal_set / goal_stopped 压进 compressedIds", () => {
    const events: AgentEvent[] = [
      user(GOAL_TEXT), // 1 keep-first
      goalSet(), // 2 keep-first（目标锚点）
      call("t1", "run_shell"), // 3 大参数
      result("t1", "y".repeat(2000)), // 4 大输出
      goalStopped(), // 5 keep-first
      say("收尾"), // 6
    ];
    const units = atomicUnits(events);
    const cut = selectCut(events, { ...DEFAULT_COMPACTION_CONFIG, tailMinTokens: 30, tailMaxTokens: 60 }, {
      availableTokens: 2000,
      factor: 4,
      keepFirst: keepFirstSet(events),
      excluded: new Set(),
      lastUserMsgId: 1,
      units,
    });
    expect(cut.compressedIds).not.toContain(2);
    expect(cut.compressedIds).not.toContain(5);
  });

  it("selectCut 不得把 tail 前的 goal_paused / goal_resumed 压进 compressedIds", () => {
    const events = pauseResumeBeforeTail();
    const keep = keepFirstSet(events);
    expect([...keep].sort((a, b) => a - b)).toEqual([1, 2, 5, 6]);
    const cut = selectCut(events, PAUSE_RESUME_CONFIG, {
      availableTokens: 2_000,
      factor: 4,
      keepFirst: keep,
      excluded: new Set(),
      lastUserMsgId: 1,
      units: atomicUnits(events),
    });
    expect(cut.tailIds).toEqual([9]);
    expect(cut.compressedIds).toEqual([3, 4, 7, 8]);
    expect(cut.compressedIds).not.toContain(5);
    expect(cut.compressedIds).not.toContain(6);
  });

  it("runCompaction 的压缩记录与摘要输入均排除 goal_paused / goal_resumed", async () => {
    const events = pauseResumeBeforeTail();
    let summaryInput: SummarizerInput | undefined;
    const outcome = await runCompaction({
      events,
      trigger: "manual",
      reason: "user_request",
      config: PAUSE_RESUME_CONFIG,
      summarizer: async (input) => {
        summaryInput = input;
        return { text: "## Work State\n- 继续修复" };
      },
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error(outcome.why);
    const compressedIds = numericCompactionIds(outcome.event);
    expect(compressedIds).toEqual([3, 4, 7, 8]);
    expect(compressedIds).not.toContain(5);
    expect(compressedIds).not.toContain(6);
    expect(summaryInput).toBeDefined();
    expect(summaryInput?.conversation).toContain("[tool call] run_shell {}");
    expect(summaryInput?.conversation).not.toContain("PAUSE_REASON_SENTINEL");
    expect(summaryInput?.conversation).not.toContain("RESUME_CONTROL_SENTINEL");
  });

  it("两轮暂停/恢复只保留最新一对，旧控制记录不再受护", () => {
    const events: AgentEvent[] = [
      user(GOAL_TEXT), // 1
      goalSet(), // 2
      goalPaused("OLD_PAUSE_REASON", 1), // 3（旧）
      goalResumed(1), // 4（旧）
      say("第一轮结束"), // 5
      goalPaused("LATEST_PAUSE_REASON", 2), // 6（最新）
      goalResumed(2), // 7（最新）
      say("第二轮开始"), // 8
    ];
    const keep = keepFirstSet(events);
    expect([...keep].sort((a, b) => a - b)).toEqual([1, 2, 6, 7]);
    expect(keep.has(3)).toBe(false);
    expect(keep.has(4)).toBe(false);
  });

  it("新的人工 goal_set 开启新窗口，旧暂停/恢复不再受护", () => {
    const events: AgentEvent[] = [
      user(GOAL_TEXT), // 1
      goalSet(), // 2（旧窗口）
      goalPaused("OLD_WINDOW_PAUSE", 1), // 3
      goalResumed(1), // 4
      goalStopped(), // 5
      say("旧窗口结束"), // 6
      goalSet(), // 7（新窗口）
      say("新窗口开始"), // 8
    ];
    const keep = keepFirstSet(events);
    expect([...keep].sort((a, b) => a - b)).toEqual([1, 7]);
    expect(keep.has(3)).toBe(false);
    expect(keep.has(4)).toBe(false);
  });

  it("模型改措辞的 goal_set 不重置当前暂停/恢复锚点", () => {
    const events: AgentEvent[] = [
      user(GOAL_TEXT), // 1
      goalSet(), // 2
      goalPaused(), // 3
      goalResumed(), // 4
      { type: "goal_set", objective: "把失败测试修到绿", max_turns: 20, max_usd: 2, set_by: "model" }, // 5
    ];
    expect([...keepFirstSet(events)].sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
  });

  it("上下文只投影当前 goal_set 窗口内的暂停/恢复", () => {
    const events: AgentEvent[] = [
      user(GOAL_TEXT),
      goalSet(),
      goalPaused("OLD_WINDOW_PAUSE", 1),
      goalResumed(1),
      goalSet(),
      goalPaused("CURRENT_WINDOW_PAUSE", 1),
    ];
    const text = projectContext(events).map((m) => String(m.content ?? "")).join("\n");
    expect(text).not.toContain("OLD_WINDOW_PAUSE");
    expect(text).toContain("CURRENT_WINDOW_PAUSE");
  });

  it("worker 归因的暂停/恢复不得成为父会话 keep-first 锚点", () => {
    const workerPaused = Object.assign(goalPaused("WORKER_PAUSE_REASON", 2), { agent_id: "worker-1" });
    const workerResumed = Object.assign(goalResumed(2), { agent_id: "worker-1" });
    const events: AgentEvent[] = [
      user(GOAL_TEXT), // 1
      goalSet(), // 2
      goalPaused("PARENT_PAUSE_REASON", 1), // 3（父会话最新一对）
      goalResumed(1), // 4
      say("父会话继续"), // 5
      workerPaused, // 6：晚于父控制记录，若 worker 过滤失效会顶掉 3/4
      workerResumed, // 7
      say("父会话收尾"), // 8
    ];
    const keep = keepFirstSet(events);
    expect([...keep].sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    expect(keep.has(6)).toBe(false);
    expect(keep.has(7)).toBe(false);
  });
});
