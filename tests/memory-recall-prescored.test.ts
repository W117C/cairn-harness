// RECALL 的预筛与终选必须用同一把尺（2026-12-10 审计：4 个真实问句 3 个丢条、1 个空召回）。
// 预筛在**全库**语料上算 idf 并过线，终选若在 ≤12 条候选的子集上重算，n 与 df 一起漂移，
// 过线条目会被再筛一次。prescored 把预筛分原样带进终选，本判卷钉住这口子。
import { describe, expect, it } from "vitest";
import { selectRecall, type RecallInput } from "../src/agent/memory/retrieval";
import { selectRecallHybrid } from "../src/agent/memory/semantic";

const candidates: RecallInput[] = [
  { topic: "alpha-topic", type: "project", digest: "alpha 条目", body: "alpha 正文" },
  { topic: "beta-topic", type: "project", digest: "beta 条目", body: "beta 正文" },
];

describe("RECALL 预筛与终选共用同一把尺", () => {
  it("无 prescored：子集只有 2 条时 idf 落到 1.098，过不了 1.5——旧行为就在这一格丢条", () => {
    expect(selectRecall("alpha", candidates)).toEqual([]);
  });

  it("prescored：全库过线的候选原样进终选，score 不被子集重算改写", () => {
    const picks = selectRecall("alpha", candidates, {
      prescored: [{ topic: "alpha-topic", score: 2.77, matched: ["alpha"] }],
    });
    expect(picks.map((p) => p.topic)).toEqual(["alpha-topic"]);
    expect(picks[0]!.score).toBe(2.77);
    expect(picks[0]!.matched).toEqual(["alpha"]);
  });

  it("prescored 也用于休眠唤醒门槛（不被 4.0 的二次判定误杀）", () => {
    const dormant: RecallInput[] = [
      {
        ...candidates[0]!,
        stat: { topic: "alpha-topic", hits: 2, lastRetrieved: "2026-01-01T00:00:00.000Z", strength: 0.2, dormant: true },
      },
    ];
    expect(selectRecall("alpha", dormant, { nowISO: "2026-10-25T00:00:00.000Z" })).toEqual([]);
    const picks = selectRecall("alpha", dormant, {
      nowISO: "2026-10-25T00:00:00.000Z",
      prescored: [{ topic: "alpha-topic", score: 4.2, matched: ["alpha"] }],
    });
    expect(picks).toHaveLength(1);
    expect(picks[0]!.woke).toBe(true);
  });

  it("selectRecallHybrid 的词面分支透传 prescored", async () => {
    const out = await selectRecallHybrid("alpha", candidates, {
      prescored: [{ topic: "alpha-topic", score: 2.77, matched: ["alpha"] }],
    });
    expect(out.mode).toBe("lexical");
    expect(out.picks.map((p) => p.topic)).toEqual(["alpha-topic"]);
  });
});
