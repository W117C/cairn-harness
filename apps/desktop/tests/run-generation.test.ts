
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

const app = readAppSurface();

describe("run 身份守卫（2026-12-07 第一批 b：runId 取代代际号）", () => {
  it("每轮起跑在状态机里领身份；收束按 runId 匹配", () => {
    expect(app).toContain("runStore.begin(key);");
    expect(app).toContain("runStore.adoptRunId(key, runId);");
    expect(app).toContain("runStore.finish(key, runId, res.aborted === true ? \"cancelled\" : res.ok === true ? \"done\" : \"failed\");");
    // 旧形状清零：五份内存态不再逐份维护（同一件事只留一个真相）。
    expect(app).not.toContain("runGen.current");
    expect(app).not.toContain("runningSet.current.delete");
  });

  it("停止态由 finish 的 cancelled 写入（旧 run 的 aborted 不能改新 run）", () => {
    // 迟到旧终态的拒绝在 run-store.finish 的身份校验（单测见 run-store.test.ts）；这里钉接线。
    expect(app).toContain('res.aborted === true ? "cancelled"');
    expect(app).not.toContain("setStoppedIds(");
  });

  it("起点随同一条记录收（旧 run 收尾不会删掉新 run 的起点）", () => {
    expect(app).not.toContain("runStartBySession.current.delete");
    expect(app).toContain("runStore.startedAt(activeKey)");
  });
});
