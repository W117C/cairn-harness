import { describe, expect, it } from "vitest";
import { createRunStore, RUN_STALE_MS } from "../src/renderer/state/run-store";
import { parseRunKey, runKey } from "../src/renderer/state/session-identity";

// 2026-12-07 第一批 b：一轮 run 的唯一状态机。
// 事故形状：runningSet/draining/runGen/lastDeltaAt/stoppedIds 五份内存态各自维护同一件事，
// 且没有身份——主进程一次迟到的收束、一次切走会话，就能让「运行中」永远挂在界面上。

const KEY = "/ws/s1";

describe("身份：迟到旧终态不许摘新旗", () => {
  it("finish 的 runId 与当前记录不一致 ⇒ 忽略", () => {
    const s = createRunStore();
    s.begin(KEY, { runId: "r2" });
    expect(s.finish(KEY, "r1", "failed")).toBe(false);
    expect(s.isRunning(KEY)).toBe(true);
    expect(s.runIdOf(KEY)).toBe("r2");
  });

  it("runId 未知（渲染层本地起跑、响应未回）⇒ finish 接受；adopt 后必须匹配", () => {
    const s = createRunStore();
    s.begin(KEY);
    expect(s.runIdOf(KEY)).toBeNull();
    s.adoptRunId(KEY, "r1");
    expect(s.runIdOf(KEY)).toBe("r1");
    expect(s.finish(KEY, "r0", "done")).toBe(false);
    expect(s.finish(KEY, "r1", "done")).toBe(true);
    expect(s.isRunning(KEY)).toBe(false);
  });

  it("adoptRunId 不覆盖已有身份；不在跑时不采纳", () => {
    const s = createRunStore();
    s.begin(KEY, { runId: "r1" });
    s.adoptRunId(KEY, "r2");
    expect(s.runIdOf(KEY)).toBe("r1");
    s.finish(KEY, "r1", "done");
    s.adoptRunId(KEY, "r3");
    expect(s.runIdOf(KEY)).toBe("r1");
  });

  it("finish 幂等：已收束的记录再收返回 false", () => {
    const s = createRunStore();
    s.begin(KEY, { runId: "r1" });
    expect(s.finish(KEY, "r1", "done")).toBe(true);
    expect(s.finish(KEY, "r1", "failed")).toBe(false);
    expect(s.statusOf(KEY)).toBe("done");
  });
});

describe("begin / 停止 / 活动时间", () => {
  it("begin 清 stopped、gen +1、起点与活动时间同拍", () => {
    const s = createRunStore();
    s.markStopped(KEY);
    expect(s.isStopped(KEY)).toBe(true);
    s.begin(KEY, { startedAt: 1000 });
    expect(s.isStopped(KEY)).toBe(false);
    expect(s.startedAt(KEY)).toBe(1000);
    expect(s.lastActivity(KEY)).toBe(1000);
    expect(s.genOf(KEY)).toBe(1);
    s.begin(KEY);
    expect(s.genOf(KEY)).toBe(2);
  });

  it("用户停止 ⇒ finish(cancelled) 写 stopped；done/failed 不写", () => {
    const s = createRunStore();
    s.begin(KEY);
    s.finish(KEY, null, "cancelled");
    expect(s.isStopped(KEY)).toBe(true);
    s.begin(KEY);
    s.finish(KEY, null, "failed");
    expect(s.isStopped(KEY)).toBe(false);
  });

  it("noteActivity 只动活动时间，不改运行旗", () => {
    const s = createRunStore();
    s.begin(KEY, { startedAt: 1000 });
    s.noteActivity(KEY, 5000);
    expect(s.lastActivity(KEY)).toBe(5000);
    expect(s.isRunning(KEY)).toBe(true);
  });
});

describe("reconcile：openSession 的真值优先", () => {
  it("main 说在跑而本地没有记录（换实例/漏开）⇒ 认领这一轮并补上真起点", () => {
    const s = createRunStore();
    const changed = s.reconcile(KEY, { running: true, runId: "r1", startedAt: 777 });
    expect(changed).toBe(true);
    expect(s.isRunning(KEY)).toBe(true);
    expect(s.runIdOf(KEY)).toBe("r1");
    expect(s.startedAt(KEY)).toBe(777);
  });

  it("本地已有一轮（正起跑）⇒ 身份一致时保留本地起点，不覆盖不重渲染", () => {
    const s = createRunStore();
    s.begin(KEY, { runId: "r1", startedAt: 500 });
    expect(s.reconcile(KEY, { running: true, runId: "r1", startedAt: 777 })).toBe(false);
    expect(s.startedAt(KEY)).toBe(500);
  });

  it("main 说在跑但 runId 不同 ⇒ 认领新一轮", () => {
    const s = createRunStore();
    s.begin(KEY, { runId: "r1" });
    s.reconcile(KEY, { running: true, runId: "r2", startedAt: 900 });
    expect(s.runIdOf(KEY)).toBe("r2");
    expect(s.genOf(KEY)).toBe(2);
  });

  it("main 说已收束 ⇒ 收旗但不冒充成败（status 回 idle）", () => {
    const s = createRunStore();
    s.begin(KEY, { runId: "r1" });
    expect(s.reconcile(KEY, { running: false })).toBe(true);
    expect(s.isRunning(KEY)).toBe(false);
    expect(s.statusOf(KEY)).toBe("idle");
    expect(s.isStopped(KEY)).toBe(false);
  });

  it("本就没在跑且 main 也说不在 ⇒ 无变化（不制造重渲染）", () => {
    const s = createRunStore();
    expect(s.reconcile(KEY, { running: false })).toBe(false);
  });
});

describe("watchdog 判据", () => {
  it("超过阈值、没有任何活动 ⇒ 列入 stale；有活动不列", () => {
    const s = createRunStore();
    s.begin(KEY, { startedAt: 0 });
    s.noteActivity(KEY, 100);
    const now = RUN_STALE_MS + 101;
    expect(s.staleKeys(now, RUN_STALE_MS)).toEqual([KEY]);
    expect(s.staleKeys(100 + RUN_STALE_MS - 1, RUN_STALE_MS)).toEqual([]);
  });

  it("没在跑 / 起点与活动都未知 ⇒ 不猜", () => {
    const s = createRunStore();
    expect(s.staleKeys(10 ** 12, RUN_STALE_MS)).toEqual([]);
    s.begin(KEY, { startedAt: 1 });
    s.finish(KEY, null, "done");
    expect(s.staleKeys(10 ** 12, RUN_STALE_MS)).toEqual([]);
  });
});

describe("只读视图是同一份记录的投影", () => {
  it("runningSet / stoppedIds / 起点与活动表随状态同步", () => {
    const s = createRunStore();
    const k2 = "/ws/s2";
    s.begin(KEY, { runId: "r1", startedAt: 100 });
    s.begin(k2, { runId: "r2", startedAt: 200 });
    expect([...s.runningSet.current].sort()).toEqual([KEY, k2].sort());
    expect(s.runStartBySession.current.get(KEY)).toBe(100);
    expect(s.lastDeltaAt.current.get(k2)).toBe(200);
    s.noteActivity(KEY, 500);
    expect(s.lastDeltaAt.current.get(KEY)).toBe(500);
    s.finish(KEY, "r1", "cancelled");
    expect(s.runningSet.current.has(KEY)).toBe(false);
    expect(s.runningSet.current.has(k2)).toBe(true);
    expect(s.stoppedIds.has(KEY)).toBe(true);
  });

  it("视图缓存失效正确：变更后再读拿到新集合", () => {
    const s = createRunStore();
    s.begin(KEY);
    const first = s.runningSet.current;
    s.finish(KEY, null, "done");
    const second = s.runningSet.current;
    expect(first.has(KEY)).toBe(true);
    expect(second.has(KEY)).toBe(false);
  });
});

describe("parseRunKey（watchdog 反解：stale 集合里只有键）", () => {
  it("ref 键能反解；裸 id/坏形状 ⇒ null（不猜归属，猜错会 cancel 另一个项目的同名会话）", () => {
    expect(parseRunKey(runKey("/ws", "s1"))).toEqual({ workspace: "/ws", sessionId: "s1" });
    expect(parseRunKey("s1")).toBeNull();
    expect(parseRunKey("[]")).toBeNull();
    expect(parseRunKey('["", "s1"]')).toBeNull();
    expect(parseRunKey("[\"/ws\", \"\"]")).toBeNull();
    expect(parseRunKey("not json")).toBeNull();
  });
});
