// hybrid 召回的词面单命中收紧判卷（PROGRESS 第 1393 页第 5 条）：
// 词面路径（selectRecall）对非休眠条目要求分数过线且不能只命中一个常见词
// （passesRecallFloor）；hybrid 若只看语义分就会把词面路径已经挡掉的
// 「单命中常见词」条目靠语义分单独放行——本判卷钉住：词面有证据时不得绕过收紧，
// 词面为零的改写命中仍然靠语义分入选（hybrid 的存在理由不许堵死）。
import { describe, expect, it } from "vitest";
import {
  selectRecallHybrid,
  type EmbeddingProvider,
} from "../src/agent/memory/semantic";
import {
  RECALL_MIN_SCORE,
  WAKE_MIN_SCORE,
  scoreRecallCandidates,
  selectRecall,
  type RecallInput,
} from "../src/agent/memory/retrieval";

const NOW = "2026-10-27T00:00:00.000Z";

// 问句只有一个拉丁词「quasar」：小库 idf = log(1+n/df)。n=12、df=3 时
// idf = log(5) ≈ 1.61 ≥ RECALL_MIN_SCORE(1.5)：词面分过线、却只命中一个
// 出现三条的常见词——这正是词面单命中收紧要挡的形状。df=3 恰在停用线
// stopAt=max(3,⌊12×0.15⌋)=3 上（d<=stopAt 才计分），词面分真实存在、不是 0 分。
const QUERY = "quasar";
function corpus(): RecallInput[] {
  const rows: RecallInput[] = [
    {
      topic: "quasar-alpha",
      type: "lesson",
      digest: "quasar drift notes",
      body: "common hit alpha body",
    },
    {
      topic: "quasar-beta",
      type: "lesson",
      digest: "quasar drift notes",
      body: "common hit beta body",
    },
    {
      topic: "two-word-hit",
      type: "project",
      digest: "quasar pulsar",
      body: "two word hit body",
    },
    {
      topic: "zebra-paraphrase",
      type: "project",
      digest: "zebra migration",
      body: "paraphrase only body",
    },
    { topic: "filler-1", type: "project", digest: "harbor lantern", body: "filler body one" },
    { topic: "filler-2", type: "project", digest: "velvet compass", body: "filler body two" },
    { topic: "filler-3", type: "project", digest: "orchard kettle", body: "filler body three" },
    { topic: "filler-4", type: "project", digest: "bamboo saddle", body: "filler body four" },
    { topic: "filler-5", type: "project", digest: "marble falcon", body: "filler body five" },
    { topic: "filler-6", type: "project", digest: "copper willow", body: "filler body six" },
    { topic: "filler-7", type: "project", digest: "silver anchor", body: "filler body seven" },
    { topic: "filler-8", type: "project", digest: "crimson meadow", body: "filler body eight" },
  ];
  return rows;
}

// 确定性假 embedding：问句向量 [1,0]；被点名的文本给指定向量，其余正交。
// 语义分完全由判卷控制，不依赖真实模型。
function embedder(
  high: ReadonlyArray<{ includes: string; vector: readonly number[] }>,
): EmbeddingProvider {
  return {
    id: "floor-fixture",
    async embed(texts) {
      return texts.map((text) => {
        const row = high.find((entry) => text.includes(entry.includes));
        return row?.vector ?? [0, 1];
      });
    },
  };
}

describe("selectRecallHybrid 词面单命中收紧", () => {
  it("lexical 选 0、hybrid 不得靠语义分选只命中一个常见词的两条", async () => {
    const candidates = corpus();
    // 先把词面形状钉死：两条 quasar 条目词面分确实过线（idf 过线），
    // 但 matched 只有 1 个词且 minDf=3>1 ⇒ 词面路径选 0 条。
    const scored = scoreRecallCandidates(QUERY, candidates);
    const alpha = scored.find((s) => s.topic === "quasar-alpha");
    const beta = scored.find((s) => s.topic === "quasar-beta");
    expect(alpha?.matched).toEqual(["quasar"]);
    expect(alpha?.minDf).toBe(3);
    expect(alpha!.score).toBeGreaterThanOrEqual(RECALL_MIN_SCORE);
    expect(beta?.matched).toEqual(["quasar"]);
    expect(beta!.score).toBeGreaterThanOrEqual(RECALL_MIN_SCORE);

    const lexical = selectRecall(QUERY, candidates, { nowISO: NOW });
    expect(lexical.map((p) => p.topic)).not.toContain("quasar-alpha");
    expect(lexical.map((p) => p.topic)).not.toContain("quasar-beta");

    // 给两条单命中条目拉满语义分：旧判据（semanticScore>=0.62）会选 2 条。
    const outcome = await selectRecallHybrid(QUERY, candidates, {
      nowISO: NOW,
      k: 10,
      embedding: {
        provider: embedder([
          { includes: QUERY, vector: [1, 0] },
          { includes: "quasar drift notes", vector: [1, 0] },
        ]),
      },
    });
    expect(outcome.mode).toBe("hybrid");
    expect(outcome.picks.map((p) => p.topic)).not.toContain("quasar-alpha");
    expect(outcome.picks.map((p) => p.topic)).not.toContain("quasar-beta");
  });

  it("词面为零的改写命中仍靠语义分入选（hybrid 不许被收紧堵死）", async () => {
    const candidates = corpus();
    const outcome = await selectRecallHybrid(QUERY, candidates, {
      nowISO: NOW,
      k: 10,
      embedding: {
        provider: embedder([
          { includes: QUERY, vector: [1, 0] },
          { includes: "zebra migration", vector: [1, 0] },
        ]),
      },
    });
    expect(outcome.picks.map((p) => p.topic)).toContain("zebra-paraphrase");
    const pick = outcome.picks.find((p) => p.topic === "zebra-paraphrase");
    expect(pick?.matched).toEqual([]);
    expect(pick?.woke).toBe(false);
  });

  it("命中两个词照常可选（收紧只挡单命中）", async () => {
    const candidates = corpus();
    const outcome = await selectRecallHybrid("quasar pulsar", candidates, {
      nowISO: NOW,
      k: 10,
      embedding: {
        provider: embedder([{ includes: "quasar pulsar", vector: [1, 0] }]),
      },
    });
    expect(outcome.picks.map((p) => p.topic)).toContain("two-word-hit");
  });

  it("只属于这一条的单命中词（df=1）词面已放行，hybrid 不得误杀", async () => {
    const candidates: RecallInput[] = [
      {
        topic: "singleton-hit",
        type: "project",
        digest: "quasar solo",
        body: "singleton body",
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        topic: `filler-${String(i)}`,
        type: "project",
        digest: `harbor${String(i)} lantern${String(i)}`,
        body: `filler body ${String(i)}`,
      })),
    ];
    // df(quasar)=1 ⇒ idf=log(11)≈2.4 ≥ 1.5，词面路径放行这条。
    expect(selectRecall(QUERY, candidates, { nowISO: NOW }).map((p) => p.topic)).toEqual([
      "singleton-hit",
    ]);
    const outcome = await selectRecallHybrid(QUERY, candidates, {
      nowISO: NOW,
      k: 10,
      embedding: {
        provider: embedder([{ includes: QUERY, vector: [1, 0] }]),
      },
    });
    expect(outcome.picks.map((p) => p.topic)).toContain("singleton-hit");
  });

  it("休眠路径与词面唤醒同尺：词面过唤醒线仍唤醒单命中条目", async () => {
    // 裁决（与 selectRecall 一致）：休眠只看分数（s.score < WAKE_MIN_SCORE
    // 才不出场），不走 passesRecallFloor 的单命中收紧；hybrid 休眠分支
    // 保持同尺，不新收紧。钉住它：词面分拉到唤醒线之上、语义分正交（0）
    // 时，单命中常见词的休眠条目仍应被唤醒。
    const dormantStat = {
      topic: "quasar-alpha",
      hits: 1,
      lastRetrieved: "2026-01-01T00:00:00.000Z",
      strength: 0.01,
      dormant: true,
    };
    const candidates = corpus().map((c) =>
      c.topic === "quasar-alpha" ? { ...c, stat: dormantStat } : c,
    );
    expect(WAKE_MIN_SCORE).toBeGreaterThan(RECALL_MIN_SCORE);
    const prescored = scoreRecallCandidates(QUERY, candidates).map((s) =>
      s.topic === "quasar-alpha" ? { ...s, score: WAKE_MIN_SCORE + 0.5 } : s,
    );
    const outcome = await selectRecallHybrid(QUERY, candidates, {
      nowISO: NOW,
      k: 10,
      prescored,
      embedding: {
        provider: embedder([
          { includes: QUERY, vector: [1, 0] },
          { includes: "quasar drift notes", vector: [0, 1] },
        ]),
      },
    });
    expect(outcome.picks.map((p) => p.topic)).toContain("quasar-alpha");
    expect(outcome.picks.find((p) => p.topic === "quasar-alpha")?.woke).toBe(true);
  });
});
