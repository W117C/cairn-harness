import { describe, expect, it } from "vitest";
import {
  compareHistoryHits,
  insertBoundedHistoryHit,
  searchHistory,
  type HistorySearchHit,
} from "../src/agent/history-search";
import type { AgentEvent, EventRef } from "../src/events";

const WORKSPACE = "/tmp/ws";
const SESSION = "session-1";

function ref(eventId: number): EventRef {
  return { workspace: WORKSPACE, sessionId: SESSION, eventId };
}

function entry(event: AgentEvent, eventId: number) {
  return { event, ref: ref(eventId) };
}

function hit(score: number, eventId: number, workspace = WORKSPACE, sessionId = SESSION): HistorySearchHit {
  return {
    ref: { workspace, sessionId, eventId },
    type: "user_message",
    excerpt: "hit-" + eventId,
    matched: ["alpha"],
    score,
  };
}

describe("bounded history hits", () => {
  it("orders by score, event id, workspace, then session", () => {
    const ordered = [
      hit(3, 99),
      hit(2, 1, "/tmp/a", "session-a"),
      hit(2, 1, "/tmp/a", "session-z"),
      hit(2, 1, "/tmp/b", "session-a"),
      hit(2, 2),
      hit(1, 1),
    ];

    expect(compareHistoryHits(ordered[0]!, ordered[1]!)).toBeLessThan(0);
    expect(compareHistoryHits(ordered[1]!, ordered[0]!)).toBeGreaterThan(0);
    expect(compareHistoryHits(hit(2, 1), hit(2, 1))).toBe(0);
    expect([...ordered].reverse().sort(compareHistoryHits)).toEqual(ordered);
  });

  it("retains only the best K hits without mutating the supplied array", () => {
    const retained = hit(2, 7);
    const initial: readonly HistorySearchHit[] = Object.freeze([retained]);
    const replacement = hit(3, 9);
    const filled = insertBoundedHistoryHit(initial, replacement, 2);

    expect(filled).toEqual([replacement, retained]);
    expect(filled[0]).toBe(replacement);
    expect(filled[1]).toBe(retained);
    // 进不了榜的候选不新建数组（同一引用）——不然 10k 扫描里每个落选命中都要拷一份 K 长数组。
    expect(insertBoundedHistoryHit(filled, hit(2, 8), 2)).toBe(filled);
    expect(insertBoundedHistoryHit(filled, hit(2, 7), 2)).toBe(filled);
    expect(insertBoundedHistoryHit(filled, hit(1, 0), 2)).toBe(filled);
    expect(initial).toEqual([retained]);
  });

  it("同分时 eventId 小的优先，落选的是 id 大的", () => {
    const rows = insertBoundedHistoryHit([], hit(2, 5), 1);
    expect(insertBoundedHistoryHit(rows, hit(2, 6), 1)).toBe(rows);
    const better = insertBoundedHistoryHit(rows, hit(2, 4), 1);
    expect(better).toHaveLength(1);
    expect(better[0]!.ref.eventId).toBe(4);
  });
});

describe("searchHistory", () => {
  it("finds exact English facts in user and tool history and returns source refs", () => {
    const result = searchHistory({
      query: "ALPHA-417",
      entries: [
        entry({ type: "user_message", content: "remember ALPHA-417" }, 2),
        entry({ type: "assistant_message", content: "unrelated" }, 3),
        entry({ type: "tool_result", callId: "c1", ok: true, output: "value=ALPHA-417" }, 4),
      ],
    });

    expect(result.kind).toBe("ok");
    if (result.kind === "unavailable") throw new Error(result.reason);
    expect(result.hits.map((hit) => hit.ref)).toEqual([ref(2), ref(4)]);
    expect(result.hits[0]!.matched).toContain("alpha");
    expect(result.hits[0]!.excerpt).toContain("ALPHA-417");
  });

  it("finds CJK bigrams and reports the matched terms", () => {
    const result = searchHistory({
      query: "部署超时怎么处理",
      entries: [
        entry({ type: "assistant_message", content: "部署超时后先检查网关" }, 1),
        entry({ type: "assistant_message", content: "命名风格问题" }, 2),
      ],
    });

    expect(result.kind).toBe("ok");
    if (result.kind === "unavailable") throw new Error(result.reason);
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]!.matched).toEqual(expect.arrayContaining(["部署", "超时"]));
  });

  it("distinguishes an empty query from an empty completed search", () => {
    const empty = searchHistory({ query: "   ", entries: [] });
    expect(empty).toEqual({ kind: "unavailable", reason: "empty-query" });

    const noHits = searchHistory({ query: "not-present", entries: [] });
    expect(noHits).toEqual({
      kind: "ok",
      hits: [],
      scannedEvents: 0,
      totalEvents: 0,
    });
  });

  it("scans the newest bounded window and reports partial instead of no-match", () => {
    const entries = Array.from({ length: 5 }, (_, index) =>
      entry({
        type: "user_message",
        content: index === 0 ? "old ALPHA-417" : "new-" + String(index),
      }, index + 1),
    );
    const result = searchHistory({ query: "ALPHA-417", entries, maxEvents: 3 });

    expect(result).toMatchObject({
      kind: "partial",
      hits: [],
      scannedEvents: 3,
      totalEvents: 5,
      reason: "event-limit",
    });
  });

  it("orders equal scores by event id and de-duplicates matched tokens", () => {
    const result = searchHistory({
      query: "same token",
      entries: [
        entry({ type: "user_message", content: "same same token" }, 9),
        entry({ type: "user_message", content: "token same" }, 4),
      ],
      maxResults: 2,
    });

    expect(result.kind).toBe("ok");
    if (result.kind === "unavailable") throw new Error(result.reason);
    expect(result.hits.map((hit) => hit.ref.eventId)).toEqual([4, 9]);
    expect(result.hits[0]!.matched).toEqual(["same", "token"]);
  });

  it("excludes hidden reasoning and clips excerpts by Unicode code point", () => {
    const hidden = searchHistory({
      query: "SECRET",
      entries: [entry({ type: "thinking_delta", callId: "reasoning-1", text: "SECRET plan" }, 1)],
    });
    expect(hidden).toMatchObject({ kind: "ok", hits: [] });

    const emoji = "😀".repeat(80);
    const clipped = searchHistory({
      query: "needle",
      entries: [entry({ type: "user_message", content: emoji + " needle " + emoji }, 1)],
      maxExcerptChars: 24,
    });
    expect(clipped.kind).toBe("ok");
    if (clipped.kind === "unavailable") throw new Error(clipped.reason);
    const excerptChars = Array.from(clipped.hits[0]!.excerpt);
    expect(excerptChars.length).toBeLessThanOrEqual(24);
    expect(excerptChars.every((char) => char === "😀" || char === "…" || " needle".includes(char))).toBe(true);
  });

  it("reports unreadable source entries as partial", () => {
    const result = searchHistory({
      query: "needle",
      entries: [entry({ type: "user_message", content: "needle" }, 1)],
      unreadableEntries: 2,
    });
    expect(result).toMatchObject({ kind: "partial", unreadableEntries: 2 });
  });
});


describe("searchHistory：大量命中也有界且确定性", () => {
  it("10k 条全部命中时返回稳定的 Top-6（旧实现先收全量再排序）", () => {
    const entries = Array.from({ length: 10_000 }, (_, index) => {
      const content = index === 1234 || index === 4321
        ? "alpha beta gamma"
        : index % 997 === 0 ? "alpha beta" : "alpha";
      return entry({ type: "user_message", content }, 10_000 - index);
    });

    const result = searchHistory({
      query: "alpha beta gamma",
      entries,
      maxResults: 6,
      maxEvents: 10_000,
    });

    expect(result.kind).toBe("ok");
    if (result.kind === "unavailable") throw new Error(result.reason);
    expect(result.hits.map((h) => h.ref.eventId)).toEqual([5679, 8766, 30, 1027, 2024, 3021]);
    expect(result.hits.map((h) => h.score)).toEqual([3, 3, 2, 2, 2, 2]);
    expect(result.hits[0]!.ref).toBe(entries[4321]!.ref);
    expect(result.hits[1]!.ref).toBe(entries[1234]!.ref);
    expect(result.scannedEvents).toBe(10_000);
    expect(result.totalEvents).toBe(10_000);
  });
});