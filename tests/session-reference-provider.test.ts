// 会话型 provider 的来源历史（计划 Task 2 红面·装配面）：
// `buildSessionHistory` 与 `createSessionProvider` 的 assemble 都要让指针分叉的子会话看到父前缀，
// 同时**本地 raw 事件不变**（游标/回滚/审计只认各自文件）；没分叉的会话逐字走旧路径。
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { replay, type AgentEvent, type SessionMetaEvent } from "../src/events";
import { buildSessionHistory, createSessionProvider } from "../src/agent/session-provider";
import { projectContext } from "../src/agent/context";
import { runCompaction } from "../src/agent/compaction";
import type { GlmMessage } from "../src/providers/glm";

vi.mock("../src/agent/memory/inject", async () =>
  (await import("./helpers/memory-inject-mock")).memoryInjectMock({ project: null, global: null }));

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true }))); });

const user = (content: string): AgentEvent => ({ type: "user_message", content });
const assistant = (content: string): AgentEvent => ({ type: "assistant_message", content });
const forkMeta = (from: string, boundary: number, id: string): SessionMetaEvent =>
  ({ type: "session_meta", fork: { from_session_path: from, boundary_event_id: boundary, from_session_id: id } });
const discardedCompaction = (...ids: number[]): AgentEvent => ({
  type: "compaction", trigger: "manual", reason: "user_request",
  compressed_event_ids: ids, summary_offset: 4, summary: "discarded summary", tokens_before: 100, tokens_after: 10,
});

async function setup(): Promise<{ ws: string; root: string }> {
  const ws = await realpath(await mkdtemp(join(tmpdir(), "cairn-ref-prov-")));
  roots.push(ws);
  const root = join(ws, ".agent", "sessions");
  await mkdir(root, { recursive: true });
  return { ws, root };
}

async function writeSession(root: string, id: string, events: readonly AgentEvent[]): Promise<string> {
  const path = join(root, id + ".jsonl");
  await writeFile(path, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return realpath(path);
}

const bodies = (msgs: readonly { content?: unknown }[]): string[] => msgs.map((m) => String(m.content ?? ""));

async function historyThroughProvider(
  logPath: string,
  ws: string,
  options?: Pick<NonNullable<Parameters<typeof createSessionProvider>[1]>, "thinkingPolicy">,
): Promise<GlmMessage[]> {
  const captured: GlmMessage[][] = [];
  const provider = createSessionProvider(logPath, {
    map: false,
    workspace: ws,
    ...options,
    transport: async function* (messages) {
      captured.push(messages);
      yield { type: "assistant_message", content: "收到" };
    },
  });
  for await (const _ of provider.stream([])) { /* drain */ }
  return captured[0] ?? [];
}

describe("指针分叉的模型历史", () => {
  it("buildSessionHistory 读得到父前缀；raw 与父文件字节不变", async () => {
    const { ws, root } = await setup();
    const parent = await writeSession(root, "parent", [user("P1"), assistant("PARENT_ANSWER")]);
    const child = await writeSession(root, "child", [forkMeta(parent, 2, "parent"), user("CHILD_USER")]);
    const before = createHash("sha256").update(await readFile(parent)).digest("hex");

    const history = await buildSessionHistory(child);
    const body = bodies(history).join("\n");
    expect(body).toContain("P1");
    expect(body).toContain("PARENT_ANSWER");
    expect(body).toContain("CHILD_USER");

    expect((await replay(child)).map((e) => e.type)).toEqual(["session_meta", "user_message"]);
    expect(createHash("sha256").update(await readFile(parent)).digest("hex")).toBe(before);
    void ws;
  });

  it("createSessionProvider 的 assemble 走来源视图；没分叉的会话仍走原投影", async () => {
    const { ws, root } = await setup();
    const parent = await writeSession(root, "parent", [user("P1"), assistant("PARENT_ANSWER")]);
    const child = await writeSession(root, "child", [forkMeta(parent, 2, "parent"), user("CHILD_USER")]);
    const plain = await writeSession(root, "plain", [user("L1"), assistant("LOCAL_ANSWER")]);

    const forked = bodies(await historyThroughProvider(child, ws)).join("\n");
    expect(forked).toContain("PARENT_ANSWER");
    expect(forked).toContain("CHILD_USER");

    const plainHistory = await historyThroughProvider(plain, ws);
    const expected = projectContext(await replay(plain)) as unknown as GlmMessage[];
    expect(plainHistory).toEqual(expected); // 零行为变化
  });

  it("普通会话回退后只发送保留的对话，原始日志仍可完整读取", async () => {
    const { ws, root } = await setup();
    const events: AgentEvent[] = [
      user("keep this prior turn"), assistant("observable answer"), discardedCompaction(1, 2),
      { type: "session_rewind", to_event_id: 2 }, user("discarded turn"),
    ];
    const logPath = await writeSession(root, "rewound", events);
    const before = await readFile(logPath);
    const thinkingPolicy = vi.fn(() => undefined);

    const history = await historyThroughProvider(logPath, ws, { thinkingPolicy });
    expect(bodies(history)).toEqual(["keep this prior turn", "observable answer"]);
    expect(thinkingPolicy).toHaveBeenCalledWith({ round: expect.any(Number), events: events.slice(0, 2) });
    expect(await replay(logPath)).toEqual(events);
    expect(await readFile(logPath)).toEqual(before);
  });

  it("指针分叉回退压缩后保留这轮原有的验收命令", async () => {
    const { ws, root } = await setup();
    const parent = await writeSession(root, "parent", [user("initial task")]);
    const child = await writeSession(root, "child", [
      { ...forkMeta(parent, 1, "parent"), verify: { commands: ["pnpm test:kept"] } },
      user("child task"), discardedCompaction(1), { type: "session_rewind", to_event_id: 2 },
    ]);

    const history = bodies(await historyThroughProvider(child, ws)).join("\n");
    expect(history).toContain("child task");
    expect(history).toContain("pnpm test:kept");
    expect(history).not.toContain("discarded summary");
  });

  it("回退后的日志无法接纳新摘要，压缩在调用摘要模型之前就返回", async () => {
    const summarize = vi.fn(async () => ({ text: "summary" }));
    const beforeCompact = vi.fn(async () => undefined);
    const outcome = await runCompaction({
      events: [
        user("initial task"), assistant("known historical detail ".repeat(400)), user("retained question"),
        { type: "session_rewind", to_event_id: 3 }, assistant("discarded detail ".repeat(500)),
      ],
      trigger: "manual", reason: "user_request", summarizer: summarize, onPreCompact: beforeCompact,
      config: { tailMinTokens: 80, tailMaxTokens: 120 },
    });

    expect(summarize).not.toHaveBeenCalled();
    expect(beforeCompact).not.toHaveBeenCalled();
    expect(outcome).toMatchObject({ ok: false, kind: "rejected", why: expect.stringContaining("回退") });
  });
});
