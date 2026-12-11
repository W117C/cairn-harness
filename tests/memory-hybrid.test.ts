import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  selectRecallHybrid,
  type EmbeddingProvider,
} from "../src/agent/memory/semantic";
import { selectRecall, type RecallInput } from "../src/agent/memory/retrieval";
import { buildMemoryInjection } from "../src/agent/memory/inject";
import { writeTopic } from "../src/agent/memory/store";

const NOW = "2026-10-27T00:00:00.000Z";

function candidate(topic: string, digest: string, body: string): RecallInput {
  return { topic, type: "project", digest, body };
}

function fakeEmbedder(table: ReadonlyArray<{ includes: string; vector: readonly number[] }>): EmbeddingProvider {
  return {
    id: "fixture",
    async embed(texts) {
      return texts.map((text) => {
        const row = table.find((entry) => text.includes(entry.includes));
        return row?.vector ?? [0, 1];
      });
    },
  };
}

describe("selectRecallHybrid", () => {
  it("private candidates never reach lexical scoring or embedding", async () => {
    const embed = vi.fn(async (texts: readonly string[]) => texts.map((_, i) => [1, i === 0 ? 0 : 1]));
    const result = await selectRecallHybrid("public", [
      { topic: "public", type: "project", digest: "public", body: "PUBLIC", scope: "team" },
      { topic: "secret", type: "reference", digest: "secret", body: "SECRET", scope: "member" },
    ], { scopes: ["team"], embedding: { provider: { id: "fake", embed } } });
    expect(result.picks.map((p) => p.topic)).toEqual(["public"]);
    expect(embed.mock.calls[0]?.[0]).toEqual(["public", "public\npublic\nPUBLIC"]);
    // Visible-only lexical IDF is log(2); including the private row would make it log(3).
    const lexical = Math.log(2);
    expect(result.picks[0]?.score).toBeCloseTo(0.65 * lexical / (1 + lexical) + 0.35 / Math.sqrt(2), 12);
  });

  it("does not call the embedder when every candidate is hidden", async () => {
    const embed = vi.fn(async (texts: readonly string[]) => texts.map(() => [1, 0]));
    const result = await selectRecallHybrid("secret", [
      { topic: "secret", type: "reference", digest: "secret", body: "SECRET", scope: "member" },
    ], { scopes: ["team"], embedding: { provider: { id: "fake", embed } } });
    expect(result).toEqual({ mode: "hybrid", picks: [] });
    expect(embed).not.toHaveBeenCalled();
  });

  it("keeps embedding fallback on the same visible set", async () => {
    const embed = vi.fn(async (_texts: readonly string[]): Promise<readonly (readonly number[])[]> => {
      throw new Error("embedding unavailable");
    });
    const result = await selectRecallHybrid("shared alpha beta", [
      { topic: "public", type: "project", digest: "shared alpha beta", body: "PUBLIC", scope: "team" },
      { topic: "secret", type: "reference", digest: "shared alpha beta", body: "SECRET", scope: "member" },
    ], { scopes: ["team"], embedding: { provider: { id: "fake", embed } } });
    expect(result.mode).toBe("hybrid-fallback");
    expect(result.picks.map((p) => p.topic)).toEqual(["public"]);
    expect(result.picks[0]?.score).toBeCloseTo(3 * Math.log(2), 12);
    expect(embed.mock.calls[0]?.[0]).toEqual(["shared alpha beta", "public\nshared alpha beta\nPUBLIC"]);
  });

  it("recovers a paraphrase that lexical recall misses", async () => {
    const candidates = [
      candidate("prod-runbook", "production failure runbook", "check the gateway health endpoint"),
      candidate("style-guide", "naming conventions", "use descriptive identifiers"),
    ];
    const lexical = selectRecall("deploy outage", candidates, { nowISO: NOW });
    expect(lexical.map((pick) => pick.topic)).not.toContain("prod-runbook");

    const outcome = await selectRecallHybrid("deploy outage", candidates, {
      nowISO: NOW,
      embedding: {
        provider: fakeEmbedder([
          { includes: "deploy outage", vector: [1, 0] },
          { includes: "production failure", vector: [0.98, 0.2] },
        ]),
      },
    });

    expect(outcome.mode).toBe("hybrid");
    expect(outcome.picks.map((pick) => pick.topic)).toContain("prod-runbook");
  });

  it("preserves lexical recall when no embedder is configured", async () => {
    const candidates = [
      candidate("deploy-timeout", "deploy timeout gateway retry", "retry twice"),
      candidate("style-guide", "naming conventions", "use descriptive identifiers"),
    ];
    const lexical = selectRecall("deploy timeout gateway retry", candidates, { nowISO: NOW });
    const outcome = await selectRecallHybrid("deploy timeout gateway retry", candidates, { nowISO: NOW });
    expect(outcome.mode).toBe("lexical");
    expect(outcome.picks).toEqual(lexical);
  });

  it("falls back visibly when the configured embedder fails", async () => {
    const failure = "embedding service unavailable";
    const candidates = [
      candidate("deploy-timeout", "deploy timeout gateway retry", "retry twice"),
      candidate("style-guide", "naming conventions", "use descriptive identifiers"),
    ];
    const outcome = await selectRecallHybrid("deploy timeout gateway retry", candidates, {
      nowISO: NOW,
      embedding: {
        provider: {
          id: "broken",
          async embed() {
            throw new Error(failure);
          },
        },
      },
    });

    expect(outcome.mode).toBe("hybrid-fallback");
    expect(outcome.reason).toBe(failure);
    expect(outcome.picks.map((pick) => pick.topic)).toEqual(["deploy-timeout"]);
  });

  it("rejects malformed vectors and falls back instead of inventing similarity", async () => {
    const candidates = [candidate("deploy-timeout", "deploy timeout gateway retry", "retry twice")];
    const outcome = await selectRecallHybrid("deploy timeout gateway retry", candidates, {
      nowISO: NOW,
      embedding: {
        provider: {
          id: "bad-shape",
          async embed(texts) {
            return texts.map(() => [Number.NaN, 0]);
          },
        },
      },
    });
    expect(outcome.mode).toBe("hybrid-fallback");
    expect(outcome.reason).toContain("embedding values must be finite numbers");
    expect(outcome.picks.map((pick) => pick.topic)).toEqual(["deploy-timeout"]);
  });
});

describe("hybrid memory injection", () => {
  it("writes hybrid provenance and selects a paraphrase-only topic", async () => {
    const root = await mkdtemp(join(tmpdir(), "memory-hybrid-"));
    try {
      const workspace = join(root, "ws");
      const globalRoot = join(root, "global");
      const memory = join(workspace, ".agent", "memory");
      await mkdir(memory, { recursive: true });
      await mkdir(globalRoot, { recursive: true });
      await writeTopic(
        memory,
        "prod-runbook",
        "project",
        "production failure runbook\ncheck gateway health before retrying",
        NOW,
      );

      const result = await buildMemoryInjection({
        workspace,
        globalRoot,
        queryText: "deploy outage",
        embedding: {
          provider: fakeEmbedder([
            { includes: "deploy outage", vector: [1, 0] },
            { includes: "production failure", vector: [0.98, 0.2] },
          ]),
        },
      });

      expect(result.retrieval).toEqual({ mode: "hybrid" });
      expect(result.recall).toContain("prod-runbook");
      expect(result.recallBlock).toContain("[RECALL");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("最新的主题也在候选窗口里（词面/embedding 共用最近改动窗）", async () => {
    const root = await mkdtemp(join(tmpdir(), "memory-hybrid-newest-"));
    try {
      const workspace = join(root, "ws");
      const globalRoot = join(root, "global");
      const memory = join(workspace, ".agent", "memory");
      await mkdir(memory, { recursive: true });
      await mkdir(globalRoot, { recursive: true });
      for (let i = 0; i < 13; i++) {
        await writeTopic(memory, "old-" + String(i), "project", "unrelated filler " + String(i), new Date(Date.parse(NOW) + i * 1000).toISOString());
      }
      // 最新一条的摘要不含问句词，事实只在正文里（append 形状）；旧实现取索引前 12 条 ⇒ 永远看不到它。
      await writeTopic(memory, "latest-playbook", "project", "misc note\n\ngateway outage playbook", new Date(Date.parse(NOW) + 60_000).toISOString());
      const result = await buildMemoryInjection({
        workspace,
        globalRoot,
        queryText: "gateway outage",
        embedding: {
          provider: fakeEmbedder([
            { includes: "gateway outage", vector: [1, 0] },
            { includes: "unrelated filler", vector: [0, 1] },
            { includes: "misc note", vector: [0, 0.2] },
          ]),
        },
      });
      expect(result.retrieval).toEqual({ mode: "hybrid" });
      expect(result.recall).toContain("latest-playbook");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps lexical injection and exposes a visible fallback reason", async () => {
    const root = await mkdtemp(join(tmpdir(), "memory-hybrid-fallback-"));
    try {
      const workspace = join(root, "ws");
      const globalRoot = join(root, "global");
      const memory = join(workspace, ".agent", "memory");
      await mkdir(memory, { recursive: true });
      await mkdir(globalRoot, { recursive: true });
      await writeTopic(
        memory,
        "deploy-timeout",
        "project",
        "deploy timeout gateway retry\nretry twice after checking the gateway",
        NOW,
      );

      const failure = "provider 401";
      const result = await buildMemoryInjection({
        workspace,
        globalRoot,
        queryText: "deploy timeout gateway retry",
        embedding: {
          provider: {
            id: "broken",
            async embed() {
              throw new Error(failure);
            },
          },
        },
      });

      expect(result.recall).toEqual(["deploy-timeout"]);
      expect(result.retrieval.mode).toBe("hybrid-fallback");
      expect(result.retrieval.reason).toBe(failure);
      expect(result.recallBlock).toContain("hybrid-fallback");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

