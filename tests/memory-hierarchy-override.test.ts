import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEventLog, replay, type AgentEvent } from "../src/events";
import { DEFAULT_COMPACTION_CONFIG, createMockSummarizer, runCompaction } from "../src/agent/compaction";
import {
  buildMemoryInjection,
  extractSessionLifetimeNotes,
  flushRecallHits,
} from "../src/agent/memory/inject";
import {
  MemoryError,
  ROOT_FILES,
  globalMemoryDir,
  initMemoryHome,
  listTopics,
  parseTopicDoc,
  projectMemoryDir,
  readTopicBody,
  readTopicMeta,
  renderTopicDoc,
  setTopicStatus,
  topicDocRoundtrip,
  writeTopic,
} from "../src/agent/memory/store";
import { createSessionProvider, gateToolSpecs } from "../src/agent/session-provider";
import { handleMemorySetStatus, memorySnapshot } from "../src/main/memory-handlers";
import { setRunWorkspace } from "../src/main/runner-workspace";
import type { GlmMessage } from "../src/providers/glm";
import type { ToolContext } from "../src/tools";
import { remember } from "../src/tools/remember";

let root: string;
let wsA: string;
let wsB: string;
let globalRoot: string;
let previousMemoryHome: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cairn-mem-hierarchy-"));
  wsA = join(root, "project-a");
  wsB = join(root, "project-b");
  globalRoot = join(root, "global");
  mkdirSync(wsA, { recursive: true });
  mkdirSync(wsB, { recursive: true });
  mkdirSync(globalRoot, { recursive: true });
  previousMemoryHome = process.env.M2D_MEMORY_HOME;
  process.env.M2D_MEMORY_HOME = globalRoot;
  initMemoryHome(globalRoot);
});

afterEach(async () => {
  await flushRecallHits();
  setRunWorkspace(null);
  vi.unstubAllEnvs();
  if (previousMemoryHome === undefined) delete process.env.M2D_MEMORY_HOME;
  else process.env.M2D_MEMORY_HOME = previousMemoryHome;
  rmSync(root, { recursive: true, force: true });
});

const ctx = (workspace: string): ToolContext => ({ workspace });

describe("M3 Track B: Hierarchical Memory, Explicit Override & Zero Cross-Project Leak", () => {
  it("extracts session-lifetime notes across compaction without touching .agent/ or global memory", async () => {
    const res = await remember.run(
      {
        scope: "project",
        kind: "memory",
        type: "project",
        topic: "session_doi_exception",
        lifetime: "session",
        content: "本次对话临时允许引用 doi-paper.md，结束对话后立即失效。",
      },
      ctx(wsA),
    );
    expect(res.ok).toBe(true);
    expect(res.output.startsWith("当前对话临时遵循")).toBe(true);
    expect(existsSync(join(wsA, ".agent", "memory", "session_doi_exception.md"))).toBe(false);
    expect(existsSync(join(globalRoot, "session_doi_exception.md"))).toBe(false);

    const logPath = join(root, "session.jsonl");
    const log = createEventLog(logPath);
    const baseEvents: AgentEvent[] = [
      { type: "user_message", content: "请临时放宽本次会话规则" },
      {
        type: "tool_call",
        id: "rem-sess-1",
        name: "remember",
        args: {
          scope: "project",
          kind: "memory",
          type: "project",
          topic: "session_doi_exception",
          lifetime: "session",
          content: "本次对话临时允许引用 doi-paper.md，结束对话后立即失效。",
        },
      },
      { type: "tool_result", callId: "rem-sess-1", ok: true, output: res.output },
      {
        type: "tool_call",
        id: "rem-sess-fail",
        name: "remember",
        args: {
          scope: "project",
          kind: "preference",
          lifetime: "session",
          content: "失败的不应被提取",
        },
      },
      { type: "tool_result", callId: "rem-sess-fail", ok: false, output: "failed" },
      {
        type: "tool_call",
        id: "rem-inferred",
        name: "remember",
        args: {
          scope: "global",
          kind: "memory",
          type: "user",
          topic: "one-off-reply",
          content: "一次性例外：本轮回答保持三行以内。",
        },
      },
      {
        type: "tool_result",
        callId: "rem-inferred",
        ok: true,
        output: "当前对话临时遵循（仅当前会话生效；只保留在当前聊天记录，未写入项目或全局长期存储；结束本对话后失效）：一次性例外：本轮回答保持三行以内。（memory/one-off-reply.md，append）",
      },
      { type: "assistant_message", content: "收到，已按临时约束处理。" },
      { type: "user_message", content: "继续总结文档" },
    ];
    for (const ev of baseEvents) await log.append(ev);

    const compacted = await runCompaction({
      events: baseEvents,
      trigger: "auto",
      reason: "threshold",
      summarizer: createMockSummarizer("早期对话摘要"),
      config: {
        ...DEFAULT_COMPACTION_CONFIG,
        ratio: 0.05,
        inputLimit: 120,
        maxOutputReserve: 0,
        tailMinTokens: 1,
        tailMaxTokens: 2,
        summaryCapTokens: 64,
        minProgress: 0,
      },
    });
    expect(compacted.ok).toBe(true);
    if (compacted.ok) await log.append(compacted.event);

    const replayed = await replay(logPath);
    const notes = extractSessionLifetimeNotes(replayed);
    expect(notes).toHaveLength(2);
    expect(notes.map((n) => n.content)).toEqual([
      "本次对话临时允许引用 doi-paper.md，结束对话后立即失效。",
      "一次性例外：本轮回答保持三行以内。",
    ]);

    let capturedMessages: GlmMessage[] = [];
    const provider = createSessionProvider(logPath, {
      workspace: wsA,
      map: false,
      transport: async function* (messages) {
        capturedMessages = [...messages];
        yield { type: "assistant_message", content: "ok" };
      },
    });
    for await (const _chunk of provider.stream([], undefined)) {
      // drain
    }

    const systemWire = capturedMessages
      .filter((m) => m.role === "system")
      .map((m) => String(m.content))
      .join("\n");
    expect(systemWire).toContain("[SESSION 仅本次对话临时约束");
    expect(systemWire).toContain("本次对话临时允许引用 doi-paper.md");
    expect(systemWire).toContain("一次性例外：本轮回答保持三行以内。");

    // Still zero disk persistence for session notes
    const nextProject = await buildMemoryInjection({ workspace: wsA, globalRoot, queryText: "doi-paper" });
    expect(nextProject.project ?? "").not.toContain("doi-paper");
    expect(nextProject.global ?? "").not.toContain("三行以内");
  });

  it("TopicMeta roundtrips optional hierarchy fields while remaining backward-compatible", () => {
    const minimal = topicDocRoundtrip({ type: "project", modified: "2026-10-01T00:00:00.000Z" }, "plain body");
    expect(minimal.meta).toEqual({ type: "project", modified: "2026-10-01T00:00:00.000Z" });
    expect(minimal.body).toBe("plain body");
    expect(renderTopicDoc({ type: "project", modified: "2026-10-01T00:00:00.000Z" }, "plain body"))
      .toBe("---\ntype: project\nmodified: 2026-10-01T00:00:00.000Z\n---\nplain body");

    const rich = topicDocRoundtrip(
      {
        type: "user",
        modified: "2026-10-02T00:00:00.000Z",
        tier: "preference",
        status: "paused",
        source: "user_override",
        confirmedAt: "2026-10-02T00:00:00.000Z",
        supersedes: "old rule summary",
      },
      "new body",
    );
    expect(rich.meta).toEqual({
      type: "user",
      modified: "2026-10-02T00:00:00.000Z",
      tier: "preference",
      status: "paused",
      source: "user_override",
      confirmedAt: "2026-10-02T00:00:00.000Z",
      supersedes: "old rule summary",
    });
    expect(rich.body).toBe("new body");
  });

  it("supports op=override on topic, preference, architecture, and decision (decision requires exact old_content)", async () => {
    const spec = gateToolSpecs("auto").find((s) => s.function.name === "remember");
    const opEnum = ((spec?.function.parameters as { properties?: Record<string, { enum?: string[] }> })?.properties?.op?.enum) ?? [];
    expect(opEnum).toContain("override");

    // Disallow op=override on lifetime=session
    await expect(remember.run({
      scope: "project",
      kind: "preference",
      op: "override",
      lifetime: "session",
      content: "不可用",
    }, ctx(wsA))).rejects.toThrow("lifetime=session 只支持 append");

    // 1) kind=memory override
    await remember.run({
      scope: "project",
      kind: "memory",
      type: "project",
      topic: "indent-rule",
      content: "代码格式化统一使用 2 个空格缩进。",
    }, ctx(wsA));
    const overTopic = await remember.run({
      scope: "project",
      kind: "memory",
      type: "project",
      topic: "indent-rule",
      op: "override",
      content: "代码格式化统一改为使用制表符（tabs）缩进。",
    }, ctx(wsA));
    expect(overTopic.ok).toBe(true);
    const topicMeta = await readTopicMeta(projectMemoryDir(wsA), "indent-rule");
    expect(topicMeta?.status).toBe("active");
    expect(topicMeta?.source).toBe("user_override");
    expect(topicMeta?.tier).toBe("rule");
    expect(topicMeta?.supersedes).toContain("2 个空格缩进");
    expect(await readTopicBody(projectMemoryDir(wsA), "indent-rule")).toBe("代码格式化统一改为使用制表符（tabs）缩进。");

    // 2) kind=preference override
    await remember.run({
      scope: "project",
      kind: "preference",
      op: "append",
      content: "偏好旧规则：使用 npm 作为包管理器。",
    }, ctx(wsA));
    await remember.run({
      scope: "project",
      kind: "preference",
      op: "override",
      content: "偏好新规则：统一使用 pnpm 作为包管理器。",
    }, ctx(wsA));

    // 3) kind=architecture override
    await remember.run({
      scope: "project",
      kind: "architecture",
      op: "append",
      content: "旧架构：单仓单体服务。",
    }, ctx(wsA));
    await remember.run({
      scope: "project",
      kind: "architecture",
      op: "override",
      content: "新架构：按 core 与 desktop 分层构建。",
    }, ctx(wsA));

    // 4) kind=decision override (supersedes matching old rule, keeps unrelated decision)
    await remember.run({
      scope: "project",
      kind: "decision",
      content: "测试框架选型：统一使用 Vitest。",
    }, ctx(wsA));
    await remember.run({
      scope: "project",
      kind: "decision",
      content: "部署窗口决定：每周五下午全量发布。",
    }, ctx(wsA));
    const missingOld = await remember.run({
      scope: "project",
      kind: "decision",
      op: "override",
      content: "部署窗口修订：禁止周五发布，改为周二上午发布。",
    }, ctx(wsA)).catch((e: unknown) => e);
    expect(missingOld).toBeInstanceOf(MemoryError);
    expect((missingOld as MemoryError).code).toBe("call_failed");
    const partialOld = await remember.run({
      scope: "project",
      kind: "decision",
      op: "override",
      old_content: "部署窗口",
      content: "部署窗口修订：禁止周五发布，改为周二上午发布。",
    }, ctx(wsA)).catch((e: unknown) => e);
    expect(partialOld).toBeInstanceOf(MemoryError);
    expect((partialOld as MemoryError).code).toBe("old_content_mismatch");
    expect(readFileSync(join(wsA, ".agent", "DECISIONS.md"), "utf8")).not.toContain("禁止周五发布");
    await remember.run({
      scope: "project",
      kind: "decision",
      op: "override",
      old_content: "部署窗口决定：每周五下午全量发布。",
      content: "部署窗口修订：禁止周五发布，改为周二上午发布。",
    }, ctx(wsA));

    const injected = await buildMemoryInjection({
      workspace: wsA,
      globalRoot,
      queryText: "代码格式化缩进规则是什么",
    });
    const proj = injected.project ?? "";
    expect(proj).toContain("制表符（tabs）缩进");
    expect(proj).not.toContain("2 个空格缩进");
    expect(proj).toContain("统一使用 pnpm");
    expect(proj).not.toContain("使用 npm");
    expect(proj).toContain("按 core 与 desktop 分层");
    expect(proj).not.toContain("单仓单体服务");
    expect(proj).toContain("禁止周五发布，改为周二上午发布");
    expect(proj).not.toContain("每周五下午全量发布");
    expect(proj).toContain("统一使用 Vitest");
  });

  it("filters paused and revoked memories across MEMORY.md, RECALL, LESSONS, and root .agent/ files", async () => {
    const projDir = projectMemoryDir(wsA);
    // Project ordinary topic
    await writeTopic(projDir, "deploy-policy", "project", "部署超时阈值：网关 30 秒超时", "2026-01-01T00:00:00.000Z", {
      tier: "rule",
      status: "active",
      source: "user_explicit",
    });
    // Project lesson with valid evidence
    await writeTopic(
      projDir,
      "lesson-gateway-retry",
      "feedback",
      "部署超时阈值先查网关重试次数\nsession-line:s1\nevidence-line:[验证红] s1#call-1",
      "2026-01-02T00:00:00.000Z",
      { tier: "rule", status: "active", source: "session_distill" },
    );
    // Global topic
    await writeTopic(globalRoot, "global-deploy-tip", "user", "部署超时阈值全局提示：先看健康检查", "2026-01-03T00:00:00.000Z", {
      tier: "preference",
      status: "active",
      source: "user_explicit",
    });

    // Root preference paused
    writeFileSync(
      join(wsA, ".agent", ROOT_FILES.preference),
      "<!-- memory-meta: status=paused source=user_explicit -->\n暂停的偏好规则：不要注入。\n",
      "utf8",
    );
    // Root architecture revoked
    writeFileSync(
      join(wsA, ".agent", ROOT_FILES.architecture),
      "<!-- memory-meta: status=revoked source=user_explicit -->\n撤销的架构规则：不要注入。\n",
      "utf8",
    );
    // Root decision with one paused and one active entry
    writeFileSync(
      join(wsA, ".agent", ROOT_FILES.decision),
      "## 2026-01-01T00:00:00.000Z [status:paused]\n被暂停的旧决策\n## 2026-01-02T00:00:00.000Z\n仍在生效的新决策\n",
      "utf8",
    );

    // Pause project topic, revoke lesson, pause global topic
    expect(await setTopicStatus(projDir, "deploy-policy", "paused")).toBe(true);
    expect(await setTopicStatus(projDir, "lesson-gateway-retry", "revoked")).toBe(true);
    expect(await setTopicStatus(globalRoot, "global-deploy-tip", "paused")).toBe(true);

    const inj = await buildMemoryInjection({
      workspace: wsA,
      globalRoot,
      queryText: "部署超时阈值网关重试",
    });
    expect(inj.recall).toEqual([]);
    expect(inj.project ?? "").not.toContain("deploy-policy");
    expect(inj.project ?? "").not.toContain("网关 30 秒超时");
    expect(inj.project ?? "").not.toContain("部署超时阈值先查网关重试次数");
    expect(inj.project ?? "").not.toContain("暂停的偏好规则");
    expect(inj.project ?? "").not.toContain("撤销的架构规则");
    expect(inj.project ?? "").not.toContain("被暂停的旧决策");
    expect(inj.project ?? "").toContain("仍在生效的新决策");
    expect(inj.global ?? "").not.toContain("global-deploy-tip");
    expect(inj.global ?? "").not.toContain("先看健康检查");

    // Resume via handleMemorySetStatus + check snapshot metadata
    setRunWorkspace(wsA);
    vi.stubEnv("M2D_MEMORY_HOME", globalRoot);
    const snapBefore = await memorySnapshot(wsA);
    const policyRow = snapBefore.project.topics.find((t) => t.topic === "deploy-policy");
    expect(policyRow?.status).toBe("paused");
    expect(policyRow?.tier).toBe("rule");
    expect(policyRow?.source).toBe("user_explicit");

    expect(await handleMemorySetStatus("project", "deploy-policy", "active", wsA)).toEqual({ ok: true });
    expect(await handleMemorySetStatus("global", "global-deploy-tip", "active", wsA)).toEqual({ ok: true });

    const injAfter = await buildMemoryInjection({
      workspace: wsA,
      globalRoot,
      queryText: "部署超时阈值网关重试",
    });
    expect(injAfter.recall).toContain("deploy-policy");
    expect(injAfter.recall).toContain("global-deploy-tip");
    expect(injAfter.project ?? "").toContain("deploy-policy");
    expect(injAfter.project ?? "").not.toContain("部署超时阈值先查网关重试次数"); // still revoked
    expect((await listTopics(projDir)).find((t) => t.topic === "lesson-gateway-retry")?.status).toBe("revoked");
  });

  it("enforces zero cross-project leak with inverse preferences and project-tagged global notes (O4)", async () => {
    await remember.run({
      scope: "project",
      kind: "preference",
      op: "override",
      content: "Project A rule: use spaces for indentation.",
    }, ctx(wsA));
    await remember.run({
      scope: "project",
      kind: "memory",
      type: "project",
      topic: "formatting",
      content: "Project A formatting uses spaces exclusively.",
    }, ctx(wsA));

    await remember.run({
      scope: "project",
      kind: "preference",
      op: "override",
      content: "Project B rule: use tabs for indentation.",
    }, ctx(wsB));
    await remember.run({
      scope: "project",
      kind: "memory",
      type: "project",
      topic: "formatting",
      content: "Project B formatting uses tabs exclusively.",
    }, ctx(wsB));

    // Tagging a global note with project metadata / project tag must never leak into Project A or B .agent/
    await remember.run({
      scope: "global",
      kind: "memory",
      type: "user",
      topic: "project-a-tagged-global",
      content: "[project:project-a] Global personal note: prefer dark editor theme.",
      metadata: { scope: "project", project: "project-a" },
    } as Record<string, unknown>, ctx(wsA));

    expect(readFileSync(join(wsA, ".agent", ROOT_FILES.preference), "utf8")).toContain("use spaces");
    expect(readFileSync(join(wsB, ".agent", ROOT_FILES.preference), "utf8")).toContain("use tabs");
    expect(existsSync(join(wsA, ".agent", "memory", "project-a-tagged-global.md"))).toBe(false);
    expect(existsSync(join(wsB, ".agent", "memory", "project-a-tagged-global.md"))).toBe(false);
    expect(existsSync(join(globalMemoryDir(), "project-a-tagged-global.md"))).toBe(true);

    const injA = await buildMemoryInjection({ workspace: wsA, globalRoot, queryText: "formatting indentation" });
    const injB = await buildMemoryInjection({ workspace: wsB, globalRoot, queryText: "formatting indentation" });

    expect(injA.project).toContain("use spaces");
    expect(injA.project).not.toContain("use tabs");
    expect(injA.project).not.toContain("Project B");

    expect(injB.project).toContain("use tabs");
    expect(injB.project).not.toContain("use spaces");
    expect(injB.project).not.toContain("Project A");
  });
});
