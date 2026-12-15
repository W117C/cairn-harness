import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { composeTurnMessages, gateToolSpecs } from "../src/agent/session-provider";
import { buildMemoryInjectionSafe } from "../src/agent/memory/inject";
import { projectContext } from "../src/agent/context";
import {
  ROOT_FILES,
  globalMemoryDir,
  initMemoryHome,
  readTopicBody,
} from "../src/agent/memory/store";
import { remember } from "../src/tools/remember";
import type { ToolContext } from "../src/tools";
import type { AgentEvent } from "../src/events";

let root: string;
let workspaceA: string;
let workspaceB: string;
let globalRoot: string;
let previousMemoryHome: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cairn-remember-lifetime-"));
  workspaceA = join(root, "workspace-a");
  workspaceB = join(root, "workspace-b");
  globalRoot = join(root, "global");
  mkdirSync(workspaceA, { recursive: true });
  mkdirSync(workspaceB, { recursive: true });
  mkdirSync(globalRoot, { recursive: true });
  previousMemoryHome = process.env.M2D_MEMORY_HOME;
  process.env.M2D_MEMORY_HOME = globalRoot;
  initMemoryHome(globalRoot);
});

afterEach(() => {
  if (previousMemoryHome === undefined) delete process.env.M2D_MEMORY_HOME;
  else process.env.M2D_MEMORY_HOME = previousMemoryHome;
  rmSync(root, { recursive: true, force: true });
});

function context(workspace: string, session: string): ToolContext {
  return { workspace, sessionLogPath: join(root, "sessions", session + ".jsonl") };
}

async function inject(workspace: string, queryText: string) {
  return await buildMemoryInjectionSafe({
    workspace,
    globalRoot,
    queryText,
    refState: { approved: [], declined: [] },
    persistRefDecision: async () => {},
  });
}

describe("remember lifetime", () => {
  it("schema exposes an explicit session lifetime", () => {
    const spec = gateToolSpecs("auto").find((candidate) => candidate.function.name === "remember");
    const parameters = spec?.function.parameters as {
      properties?: Record<string, { type?: string; enum?: string[]; description?: string }>;
    };
    const lifetime = parameters.properties?.lifetime;
    expect(lifetime).toMatchObject({ type: "string", enum: ["persistent", "session"] });
    expect(lifetime?.description).toContain("仅当前会话");
  });

  it("protects the original one-time exception even when lifetime is omitted", async () => {
    const originalRepro = "一次性例外：2026-12-18 可发布一次，仅限当前变更，结束后失效。";
    const result = await remember.run(
      {
        scope: "project",
        kind: "memory",
        type: "project",
        topic: "release-exception-2026-12-18",
        content: originalRepro,
      },
      context(workspaceA, "session-a"),
    );

    expect(result.ok).toBe(true);
    expect(result.output).toContain("仅当前会话生效");
    expect(result.output).toContain("当前聊天记录");
    expect(result.output).toContain("未写入项目或全局长期存储");
    expect(result.output).not.toContain("绝不落盘");
    expect(existsSync(join(workspaceA, ".agent", "memory", "release-exception-2026-12-18.md"))).toBe(false);

    const onlyThisTime = await remember.run(
      {
        scope: "project",
        kind: "preference",
        content: "仅这次：当前对话内使用简短格式。",
      },
      context(workspaceA, "session-a"),
    );
    expect(onlyThisTime.output).toContain("仅当前会话生效");
    expect(existsSync(join(workspaceA, ".agent", ROOT_FILES.preference))).toBe(false);
  });

  it("uses the same topic validation for session-only memory", async () => {
    await expect(remember.run(
      {
        scope: "project",
        kind: "memory",
        type: "project",
        topic: "../escape",
        content: "仅这次：当前对话内临时遵循。",
        lifetime: "session",
      },
      context(workspaceA, "session-a"),
    )).rejects.toThrow("topic 必须是");
  });

  it("does not persist a session-only preference or overwrite the old preference", async () => {
    const oldPreference = "发布规则：默认先跑完整检查。";
    const oneTimeException = "仅这次：本次评审只跑定向测试，结束对话后失效。";
    const preferencePath = join(workspaceA, ".agent", ROOT_FILES.preference);
    await remember.run(
      { scope: "project", kind: "preference", op: "append", content: oldPreference },
      context(workspaceA, "session-a"),
    );
    const before = readFileSync(preferencePath, "utf8");

    const result = await remember.run(
      {
        scope: "project",
        kind: "preference",
        op: "append",
        lifetime: "session",
        content: oneTimeException,
      },
      context(workspaceA, "session-a"),
    );

    expect(result.ok).toBe(true);
    expect(result.output).toContain("仅当前会话");
    expect(result.output).toContain("未写入项目或全局长期存储");
    expect(readFileSync(preferencePath, "utf8")).toBe(before);
    expect(existsSync(join(globalRoot, "MEMORY.md"))).toBe(false);

    await expect(remember.run(
      {
        scope: "project",
        kind: "preference",
        op: "replace",
        old_content: oldPreference,
        lifetime: "session",
        content: oneTimeException,
      },
      context(workspaceA, "session-a"),
    )).rejects.toThrow("lifetime=session 只支持 append");
    expect(readFileSync(preferencePath, "utf8")).toBe(before);
  });

  it("keeps the real one-time exception in later turns without persisting it", async () => {
    const projectException = "一次性例外：2026-12-18 可发布一次，仅限当前变更，结束后失效。";
    const globalException = "一次性全局例外：本次回复使用简短格式，结束后失效。";
    const projectArgs = {
      scope: "project",
      kind: "memory",
      type: "project",
      topic: "release-exception-2026-12-18",
      content: projectException,
      lifetime: "session",
    };
    const globalArgs = {
      scope: "global",
      kind: "memory",
      type: "user",
      topic: "reply-exception",
      content: globalException,
      lifetime: "session",
    };
    const projectResult = await remember.run(projectArgs, context(workspaceA, "session-a"));
    const globalResult = await remember.run(globalArgs, context(workspaceA, "session-a"));

    expect(existsSync(join(workspaceA, ".agent", "memory", "release-exception-2026-12-18.md"))).toBe(false);
    expect(existsSync(join(globalRoot, "reply-exception.md"))).toBe(false);

    const events: AgentEvent[] = [
      { type: "user_message", content: "请记住这个一次性例外，当前对话内生效。" },
      { type: "tool_call", id: "remember-project-once", name: "remember", args: projectArgs },
      { type: "tool_result", callId: "remember-project-once", ok: true, output: projectResult.output },
      { type: "tool_call", id: "remember-global-once", name: "remember", args: globalArgs },
      { type: "tool_result", callId: "remember-global-once", ok: true, output: globalResult.output },
    ];
    const messages = composeTurnMessages({ history: projectContext(events) });
    const wire = JSON.stringify(messages);
    expect(wire).toContain(projectException);
    expect(wire).toContain(globalException);
    expect(wire).toContain("仅当前会话生效");
    expect(wire).toContain("未写入项目或全局长期存储");

    const later = await inject(workspaceA, "2026-12-18 发布 一次性例外");
    expect(later.injection.project ?? "").not.toContain(projectException);
    expect(later.injection.global ?? "").not.toContain(globalException);

    const otherProject = await inject(workspaceB, "2026-12-18 发布 一次性例外");
    expect(otherProject.injection.project ?? "").not.toContain(projectException);
    expect(otherProject.injection.global ?? "").not.toContain(globalException);
  });

  it("keeps ordinary persistence and exact correction behavior", async () => {
    const oldRule = "评审规则：所有改动都必须运行完整测试套件。";
    const newRule = "评审规则：日常改动先跑定向测试，阶段收尾再跑完整套件。";
    const session = context(workspaceA, "session-a");
    await remember.run(
      {
        scope: "project",
        kind: "memory",
        type: "project",
        topic: "review-policy",
        content: oldRule,
      },
      session,
    );
    expect(await readTopicBody(join(workspaceA, ".agent", "memory"), "review-policy")).toBe(oldRule);

    const corrected = await remember.run(
      {
        scope: "project",
        kind: "memory",
        type: "project",
        topic: "review-policy",
        op: "replace",
        old_content: oldRule,
        content: newRule,
      },
      session,
    );
    expect(corrected.ok).toBe(true);
    expect(await readTopicBody(join(workspaceA, ".agent", "memory"), "review-policy")).toBe(newRule);

    const injected = await inject(workspaceA, "评审规则 定向测试 完整套件");
    expect(injected.injection.project).toContain(newRule);
    expect(injected.injection.project ?? "").not.toContain(oldRule);
  });

  it("does not infer session lifetime from ordinary words", async () => {
    const durableRule = "不要只看这次；以后每次发布前都要检查日志。";
    await remember.run(
      {
        scope: "project",
        kind: "preference",
        op: "append",
        content: durableRule,
      },
      context(workspaceA, "session-a"),
    );
    expect(readFileSync(join(workspaceA, ".agent", ROOT_FILES.preference), "utf8")).toContain(durableRule);

    const explicitPersistent = "一次性例外：调用方已明确要求把这条作为持久规则。";
    await remember.run(
      {
        scope: "project",
        kind: "memory",
        type: "project",
        topic: "explicit-persistent",
        content: explicitPersistent,
        lifetime: "persistent",
      },
      context(workspaceA, "session-a"),
    );
    expect(readFileSync(join(workspaceA, ".agent", "memory", "explicit-persistent.md"), "utf8"))
      .toContain(explicitPersistent);
  });
});
