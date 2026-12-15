import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { buildMemoryInjection, flushRecallHits, LESSONS_RECENT_DEFAULT } from "../src/agent/memory/inject";
import { writeLessons } from "../src/agent/memory/distill";
import { scoreRecallCandidates } from "../src/agent/memory/retrieval";
import { projectMemoryDir, readStats, writeTopic } from "../src/agent/memory/store";
import type { AgentEvent } from "../src/events";

const live: string[] = [];

afterEach(async () => {
  await flushRecallHits();
  await Promise.all(live.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(): Promise<{ workspace: string; globalRoot: string; memoryDir: string }> {
  const root = await mkdtemp(join(tmpdir(), "memory-lesson-relevance-"));
  live.push(root);
  const workspace = join(root, "workspace");
  const globalRoot = join(root, "global");
  await mkdir(workspace, { recursive: true });
  await mkdir(globalRoot, { recursive: true });
  return { workspace, globalRoot, memoryDir: projectMemoryDir(workspace) };
}

function lessonBody(headline: string, session: string): string {
  return headline + "\nsession-line:" + session + "\nevidence-line:[验证红] " + session + "#call-1";
}

function lessonLines(project: string | null): string[] {
  return (project ?? "").split("\n").filter((line) => line.startsWith("- ") && line.includes("证据:"));
}

describe("LESSONS relevance", () => {
  it("a strongly relevant old lesson outranks a newer unrelated lesson", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-deploy-timeout",
      "feedback",
      lessonBody("部署超时阈值先查网关重试预算", "old-session"),
      "2025-01-01T00:00:00.000Z",
    );
    await writeTopic(
      f.memoryDir,
      "lesson-style",
      "feedback",
      lessonBody("命名风格保持简洁", "shared-session"),
      "2026-01-01T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值应该怎么排查",
      lessonsLimit: 1,
      recallLimit: 0,
    });

    expect(lessonLines(injection.project)).toEqual([
      "- 部署超时阈值先查网关重试预算　〔证据: [验证红] old-session#call-1〕",
    ]);
    expect(injection.project).toContain("[LESSONS 相关优先 1 条");
    await flushRecallHits();
    expect((await readStats(f.memoryDir))["lesson-deploy-timeout"]?.hits).toBe(1);

    await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值应该怎么排查",
      lessonsLimit: 2,
      recallLimit: 0,
    });
    await flushRecallHits();
    const stats = await readStats(f.memoryDir);
    expect(stats["lesson-deploy-timeout"]?.hits).toBe(2);
    expect(stats["lesson-style"]).toBeUndefined();
  });

  it("does not leak another project's lessons", async () => {
    const f = await fixture();
    const otherWorkspace = join(f.workspace, "..", "other-workspace");
    await mkdir(otherWorkspace, { recursive: true });
    await writeTopic(
      projectMemoryDir(otherWorkspace),
      "lesson-other-project",
      "feedback",
      lessonBody("部署超时阈值来自另一个项目", "other-project"),
      "2025-01-01T00:00:00.000Z",
    );
    await writeTopic(
      f.memoryDir,
      "lesson-local",
      "feedback",
      lessonBody("本项目的普通经验", "local"),
      "2026-01-01T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 0,
      lessonsLimit: 1,
    });

    expect(lessonLines(injection.project)).toEqual([
      "- 本项目的普通经验　〔证据: [验证红] local#call-1〕",
    ]);
    expect(injection.project).not.toContain("另一个项目");
  });

  it("does not let malformed, unreadable, or source-less entries consume valid slots", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-valid-old",
      "feedback",
      lessonBody("部署超时阈值先检查网关", "valid"),
      "2025-01-01T00:00:00.000Z",
    );
    for (let index = 1; index <= 5; index += 1) {
      await writeTopic(
        f.memoryDir,
        "lesson-no-source-" + String(index),
        "feedback",
        "部署超时阈值冲突经验 " + String(index) + "（无出处）",
        new Date(Date.UTC(2026, 2, index)).toISOString(),
      );
    }
    await writeFile(
      join(f.memoryDir, "lesson-bad name.md"),
      "---\ntype: feedback\nmodified: 2026-04-01T00:00:00.000Z\n---\n坏名字\n",
      "utf8",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 0,
      lessonsLimit: 1,
    });

    expect(lessonLines(injection.project)).toEqual([
      "- 部署超时阈值先检查网关　〔证据: [验证红] valid#call-1〕",
    ]);
    expect(injection.project).toContain("[lessons] 有 1 个 lesson 文件本轮没读进来");
    expect(injection.project).not.toContain("部署超时阈值冲突经验 1（无出处）　〔证据");
  });

  it("routes lessons only through LESSONS so RECALL cannot duplicate or hide them", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-deploy-timeout",
      "feedback",
      lessonBody("部署超时阈值先检查网关重试预算", "recalled"),
      "2025-01-01T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 1,
      lessonsLimit: 1,
    });

    expect(injection.recall).toEqual([]);
    expect(injection.project).not.toContain("[RECALL");
    expect(lessonLines(injection.project)).toEqual([
      "- 部署超时阈值先检查网关重试预算　〔证据: [验证红] recalled#call-1〕",
    ]);
    expect(injection.project).toContain("[LESSONS 相关优先 1 条");
  });

  it("keeps source-less lessons out of default RECALL without crowding valid memory", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-no-source",
      "feedback",
      "部署超时阈值无出处教训",
      "2026-02-01T00:00:00.000Z",
    );
    await writeTopic(
      f.memoryDir,
      "deploy-runbook",
      "project",
      "部署超时阈值：网关统一三十秒，失败先查重试预算",
      "2026-01-01T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 1,
      lessonsLimit: 1,
    });

    expect(injection.recall).toEqual(["deploy-runbook"]);
    expect(injection.project).toContain("[RECALL");
    expect(injection.project).not.toContain("- lesson-no-source ｜");
    expect(lessonLines(injection.project)).toEqual([]);
    await flushRecallHits();
    const stats = await readStats(f.memoryDir);
    expect(stats["deploy-runbook"]?.hits).toBe(1);
    expect(stats["lesson-no-source"]).toBeUndefined();
  });

  it("keeps project and global lesson-prefixed ordinary notes in RECALL", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-project-reference",
      "reference",
      "部署超时阈值项目参考笔记",
      "2026-01-01T00:00:00.000Z",
    );
    await writeTopic(
      f.globalRoot,
      "lesson-global-note",
      "project",
      "部署超时阈值全局普通笔记",
      "2026-01-02T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 2,
      lessonsLimit: 1,
    });

    expect(injection.recall).toEqual(["lesson-project-reference", "lesson-global-note"]);
    expect(injection.project).toContain("- lesson-project-reference ｜ reference");
    expect(injection.global).toContain("- lesson-global-note ｜ project");
    expect(lessonLines(injection.project)).toEqual([]);
    await flushRecallHits();
    expect((await readStats(f.memoryDir))["lesson-project-reference"]?.hits).toBe(1);
    expect((await readStats(f.globalRoot))["lesson-global-note"]?.hits).toBe(1);
  });

  it("uses topic frontmatter rather than a stale index type to classify feedback lessons", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-stale-index-type",
      "reference",
      "部署超时阈值普通参考笔记",
      "2026-01-01T00:00:00.000Z",
    );
    const indexPath = join(f.memoryDir, "MEMORY.md");
    const index = await readFile(indexPath, "utf8");
    await writeFile(indexPath, index.replace("· reference ·", "· feedback ·"), "utf8");

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 1,
      lessonsLimit: 1,
    });

    expect(injection.recall).toEqual(["lesson-stale-index-type"]);
    expect(injection.project).toContain("- lesson-stale-index-type ｜ feedback");
    expect(lessonLines(injection.project)).toEqual([]);
  });

  it("auto-written lessons create a usable first index and remain injectable", async () => {
    const f = await fixture();
    const verifyRed: AgentEvent = {
      type: "verify_result",
      callId: "verify-1",
      ok: false,
      attempt: 1,
      maxAttempts: 3,
      results: [{ command: "pnpm test", ok: false, output: "FAIL 2 tests" }],
    };
    const written = await writeLessons({
      events: [verifyRed],
      logPath: "/logs/auto-lesson.jsonl",
      workspace: f.workspace,
      emit: () => Promise.resolve(),
      nowISO: "2026-01-01T00:00:00.000Z",
    });

    expect(written.failed).toEqual([]);
    expect(written.written).toEqual(["lesson-verify-red-1"]);
    const index = await readFile(join(f.memoryDir, "MEMORY.md"), "utf8");
    expect(index).toContain("- lesson-verify-red-1 · feedback · 2026-01-01T00:00:00.000Z · 验证第 1/3 拍红");

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "验证拍红后先看失败原文",
      lessonsLimit: 1,
    });
    expect(injection.recall).toEqual([]);
    expect(lessonLines(injection.project)).toEqual([
      "- 验证第 1/3 拍红（pnpm test）——先看失败原文再动手　〔证据: [验证红] auto-lesson#verify-1〕",
    ]);
    expect(injection.project).toContain("[LESSONS 相关优先 1 条");
  });

  it("keeps the lesson when the RECALL section is fully removed by budget", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-deploy",
      "feedback",
      lessonBody("部署超时阈值先查重试预算", "lesson"),
      "2025-01-01T00:00:00.000Z",
    );
    await writeTopic(
      f.memoryDir,
      "deploy-runbook",
      "project",
      "部署超时阈值：" + "先查网关再查重试预算。".repeat(120),
      "2026-01-01T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      tokenBudget: 180,
      lessonsLimit: 1,
    });

    expect(injection.recall).toEqual([]);
    expect(injection.project).not.toContain("[RECALL");
    expect(lessonLines(injection.project)).toEqual([
      "- 部署超时阈值先查重试预算　〔证据: [验证红] lesson#call-1〕",
    ]);
    expect(injection.truncated).toBe(true);
  });

  it("keeps the strong lesson when a similar-length one-line budget fits only one", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-archive",
      "feedback",
      lessonBody("导出月报前检查货币精度和舍入策略", "log-archive"),
      "2024-06-12T00:00:00.000Z",
    );
    await writeTopic(
      f.memoryDir,
      "lesson-recent",
      "feedback",
      lessonBody("组件配色应兼顾暗色模式", "log-recent"),
      "2025-06-12T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "月报导出货币精度如何控制",
      tokenBudget: 85,
      recallLimit: 0,
      lessonsLimit: 2,
    });

    expect(lessonLines(injection.project)).toEqual([
      "- 导出月报前检查货币精度和舍入策略　〔证据: [验证红] log-archive#call-1〕",
    ]);
    expect(injection.project).toContain("[LESSONS 相关优先 1 条");
    await flushRecallHits();
    const stats = await readStats(f.memoryDir);
    expect(stats["lesson-archive"]?.hits).toBe(1);
    expect(stats["lesson-recent"]).toBeUndefined();
  });

  it("keeps the recent fallback and cap for missing, blank, or non-matching queries", async () => {
    const f = await fixture();
    for (let index = 1; index <= 12; index += 1) {
      await writeTopic(
        f.memoryDir,
        "lesson-recent-" + String(index),
        "feedback",
        lessonBody("近期经验 " + String(index), "recent-" + String(index)),
        new Date(Date.UTC(2026, 0, index)).toISOString(),
      );
    }

    const missing = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      recallLimit: 0,
    });
    const blank = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "   ",
      recallLimit: 0,
    });
    const nonMatching = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "完全无关的问题",
      recallLimit: 0,
    });

    expect(LESSONS_RECENT_DEFAULT).toBe(10);
    expect(lessonLines(missing.project)).toHaveLength(10);
    expect(lessonLines(missing.project)[0]).toContain("近期经验 12");
    expect(missing.project).toContain("[LESSONS 最近 10 条");
    expect(lessonLines(blank.project)).toEqual(lessonLines(missing.project));
    expect(lessonLines(nonMatching.project)).toEqual(lessonLines(missing.project));
    await flushRecallHits();
    expect(await readStats(f.memoryDir)).toEqual({});
  });

  it("keeps zero token budget and zero lessons limit as hard caps", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-deploy",
      "feedback",
      lessonBody("部署超时阈值经验", "deploy"),
      "2026-01-01T00:00:00.000Z",
    );

    const zeroBudget = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      tokenBudget: 0,
    });
    const zeroLessons = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 0,
      lessonsLimit: 0,
    });

    expect(zeroBudget.tokens).toBe(0);
    expect(zeroBudget.project).toBeNull();
    expect(zeroBudget.global).toBeNull();
    expect(lessonLines(zeroLessons.project)).toEqual([]);
  });

  it("falls back safely when the index is corrupt or missing", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-valid",
      "feedback",
      lessonBody("部署超时阈值经验", "valid"),
      "2026-01-01T00:00:00.000Z",
    );
    await writeFile(join(f.memoryDir, "MEMORY.md"), "not an index line\n", "utf8");

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 0,
      lessonsLimit: 1,
    });

    expect(lessonLines(injection.project)).toEqual([
      "- 部署超时阈值经验　〔证据: [验证红] valid#call-1〕",
    ]);
  });

  it("does not rank on one English word or a library-wide stopword", async () => {
    const f = await fixture();
    for (let index = 1; index <= 5; index += 1) {
      await writeTopic(
        f.memoryDir,
        "lesson-generic-" + String(index),
        "feedback",
        lessonBody("通用经验 " + String(index), "generic-" + String(index)),
        new Date(Date.UTC(2026, 0, index)).toISOString(),
      );
    }
    await writeTopic(
      f.memoryDir,
      "lesson-deploy",
      "feedback",
      lessonBody("旧 deploy 单词经验", "deploy"),
      "2025-01-01T00:00:00.000Z",
    );
    await writeTopic(
      f.memoryDir,
      "lesson-timeout-fragment",
      "feedback",
      lessonBody("部署超时单片段经验", "fragment"),
      "2025-01-02T00:00:00.000Z",
    );

    const singleWord = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "deploy",
      recallLimit: 0,
      lessonsLimit: 1,
    });
    expect(lessonLines(singleWord.project)).toEqual([
      "- 通用经验 5　〔证据: [验证红] generic-5#call-1〕",
    ]);

    const stopword = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "经验",
      recallLimit: 0,
      lessonsLimit: 1,
    });
    expect(lessonLines(stopword.project)).toEqual([
      "- 通用经验 5　〔证据: [验证红] generic-5#call-1〕",
    ]);

    const singleFragment = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "超时",
      recallLimit: 0,
      lessonsLimit: 1,
    });
    expect(lessonLines(singleFragment.project)).toEqual([
      "- 通用经验 5　〔证据: [验证红] generic-5#call-1〕",
    ]);

    expect(scoreRecallCandidates("完全不匹配的英文 clue", [
      { topic: "lesson-a", type: "feedback", digest: "通用经验" },
      { topic: "lesson-b", type: "feedback", digest: "另一条经验" },
    ])).toEqual([]);
  });

  it("keeps external-reference protection on a newly recalled old lesson", async () => {
    const f = await fixture();
    await writeTopic(
      f.memoryDir,
      "lesson-deploy-ref",
      "feedback",
      lessonBody("部署超时阈值参考 @/etc/hosts", "ref"),
      "2025-01-01T00:00:00.000Z",
    );
    await writeTopic(
      f.memoryDir,
      "lesson-new-unrelated",
      "feedback",
      lessonBody("无关的新经验", "new"),
      "2026-01-01T00:00:00.000Z",
    );

    const injection = await buildMemoryInjection({
      workspace: f.workspace,
      globalRoot: f.globalRoot,
      queryText: "部署超时阈值",
      recallLimit: 0,
      lessonsLimit: 1,
      refState: { approved: [], declined: [] },
      persistRefDecision: () => {},
    });

    expect(lessonLines(injection.project)[0]).toContain("[外部引用已停用: @/etc/hosts]");
  });
});
