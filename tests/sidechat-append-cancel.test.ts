import { mkdir, mkdtemp, rm } from "node:fs/promises";import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { compactSidechatHistory, runSidechatTurn, scriptedSidechatModel, sidechatWriteDrain } from "../src/agent/sidechat";
import {
  handleSidechatAsk, handleSidechatCancel, handleSidechatCreate, setSidechatHandlerDeps,
} from "../src/main/sidechat-handlers";
import { initSessionsDir } from "../src/main/session-handlers";
import { createEventLog, replay, type AgentEvent, type EventAppendOptions } from "../src/events";

vi.mock("../src/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/events")>();
  return { ...actual, createEventLog: vi.fn(actual.createEventLog) };
});

let actualEvents: typeof import("../src/events");
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), "sidechat-append-cancel-"));
  actualEvents = await vi.importActual("../src/events");
  vi.mocked(createEventLog).mockImplementation(actualEvents.createEventLog);
});

afterEach(async () => {
  vi.mocked(createEventLog).mockReset();
  vi.mocked(createEventLog).mockImplementation(actualEvents.createEventLog);
  await rm(dir, { recursive: true, force: true }).catch(() => {});
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function outcomeWithin(pending: Promise<unknown>, ms = 500): Promise<"resolved" | "rejected" | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending.then(() => "resolved" as const, () => "rejected" as const),
      new Promise<"timeout">((resolve) => { timer = setTimeout(() => resolve("timeout"), ms); }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function seedOwnHistory(sidechatDir: string): Promise<void> {
  await mkdir(sidechatDir, { recursive: true });
  const log = actualEvents.createEventLog(join(sidechatDir, "events.jsonl"));
  await log.append({ type: "user_message", content: "旁路开场" });
  for (let i = 0; i < 40; i++) {
    await log.append({ type: "assistant_message", content: "分析 " + String(i) + "：" + "细节".repeat(400) });
    await log.append({ type: "tool_call", id: "t" + String(i), name: "read_file", args: { path: "src/x.ts" } });
    await log.append({ type: "tool_result", callId: "t" + String(i), ok: true, output: "内容 " + "数据".repeat(400) });
  }
}

const CANCEL_TIGHT = {
  inputLimit: 100_000,
  maxOutputReserve: 500,
  ratio: 0.05,
  tailMinTokens: 100,
  tailMaxTokens: 300,
  minProgress: 0.05,
  summaryCapTokens: 2_000,
};

describe("sidechat append cancellation", () => {
  it("压缩落盘挂起时取消立即拒绝，不等文件写入结束", async () => {
    const sidechatDir = join(dir, "sidechats", "compact");
    const eventsPath = join(sidechatDir, "events.jsonl");
    await seedOwnHistory(sidechatDir);
    const controller = new AbortController();
    let release!: () => void;
    let started!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const actualLog = actualEvents.createEventLog(eventsPath);
    vi.mocked(createEventLog).mockImplementationOnce(() => ({
      append: async (event: AgentEvent, options?: EventAppendOptions) => {
        started();
        await blocked;
        await actualLog.append(event, options);
      },
      close: async () => {},
    }));
    const pending = compactSidechatHistory({
      sidechatLogPath: eventsPath,
      config: CANCEL_TIGHT,
      summarizer: async () => ({ text: "## Objective\n- 摘要\n" }),
      signal: controller.signal,
    });
    try {
      await entered;
      controller.abort();
      expect(await outcomeWithin(pending)).toBe("rejected");
    } finally {
      release();
      await pending.catch(() => {});
      await vi.waitFor(() => expect(sidechatWriteDrain(eventsPath)).toBeNull());
      expect((await replay(eventsPath)).some((event) => event.type === "compaction")).toBe(false);
    }
  });

  it("assistant 落盘挂起时取消立即拒绝，且不推送迟到输出", async () => {
    const sidechatDir = join(dir, "sidechats", "turn");
    const eventsPath = join(sidechatDir, "events.jsonl");
    await mkdir(sidechatDir, { recursive: true });
    const actualLog = actualEvents.createEventLog(eventsPath);
    const controller = new AbortController();
    const onEvent = vi.fn();
    let release!: () => void;
    let started!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const entered = new Promise<void>((resolve) => { started = resolve; });
    vi.mocked(createEventLog).mockImplementationOnce(() => ({
      append: async (event: AgentEvent, options?: EventAppendOptions) => {
        if (event.type === "assistant_message") {
          started();
          await blocked;
          return;
        }
        await actualLog.append(event, options);
      },
      close: async () => {},
    }));
    const pending = runSidechatTurn({
      sidechatDir,
      mainLogPath: join(dir, "main.jsonl"),
      workspace: dir,
      message: "问一句",
      model: scriptedSidechatModel([{ type: "assistant_message", content: "迟到回答" }]),
      onEvent,
      signal: controller.signal,
    });
    try {
      await entered;
      controller.abort();
      expect(await outcomeWithin(pending)).toBe("rejected");
      expect(onEvent.mock.calls.some(([event]) => event.type === "assistant_message")).toBe(false);
      expect((await replay(eventsPath)).some((e) => e.type === "assistant_message")).toBe(false);
    } finally {
      release();
      await pending.catch(() => {});
    }
  });

  it("取消后写入排空前不放行同一 sidechat 的第二次提问", async () => {
    const root = join(dir, ".agent", "sessions");
    await mkdir(root, { recursive: true });
    initSessionsDir(root);
    const parentLog = join(root, "parent.jsonl");
    await actualEvents.createEventLog(parentLog).append({ type: "session_meta" });
    const created = await handleSidechatCreate("parent", undefined, root);
    const sidechatId = created.id;

    let releaseAppend!: () => void;
    const appendGate = new Promise<void>((resolve) => { releaseAppend = resolve; });
    const entered = deferred();
    vi.mocked(createEventLog).mockImplementation((path) => {
      const actual = actualEvents.createEventLog(path);
      if (!String(path).includes(`${join("sidechats", sidechatId)}`)) return actual;
      return {
        append: async (event: AgentEvent, options?: EventAppendOptions) => {
          if (event.type !== "assistant_message") return actual.append(event, options);
          entered.resolve();
          await appendGate;
          return actual.append(event, options);
        },
      };
    });
    setSidechatHandlerDeps({
      onEvent: () => {},
      lastLogPath: () => null,
      currentWorkspace: async () => dir,
    });

    const first = handleSidechatAsk(sidechatId, "blocked", {
      parentSessionId: "parent",
      sessionsRoot: root,
      model: scriptedSidechatModel([{ type: "assistant_message", content: "late" }]),
    });
    await entered.promise;
    await expect(handleSidechatCancel(sidechatId, { parentSessionId: "parent", sessionsRoot: root }))
      .resolves.toEqual({ ok: true });
    await expect(first).resolves.toMatchObject({ ok: false });

    const prematurePromise = handleSidechatAsk(sidechatId, "must wait", {
      parentSessionId: "parent",
      sessionsRoot: root,
      model: scriptedSidechatModel([{ type: "assistant_message", content: "second" }]),
    });
    const prematureState = await outcomeWithin(prematurePromise, 200);
    if (prematureState === "timeout") {
      releaseAppend();
      await prematurePromise.catch(() => {});
      expect(prematureState).toBe("resolved");
      return;
    }
    expect(prematureState).toBe("resolved");
    expect((await prematurePromise).ok).toBe(false);

    releaseAppend();
    const eventsPath = join(root, "sidechats", sidechatId, "events.jsonl");
    await vi.waitFor(() => expect(sidechatWriteDrain(eventsPath)).toBeNull());
    expect((await replay(eventsPath)).some((event) => event.type === "assistant_message" && event.content === "late"))
      .toBe(false);
    await vi.waitFor(async () => {
      const retry = await handleSidechatAsk(sidechatId, "after drain", {
        parentSessionId: "parent",
        sessionsRoot: root,
        model: scriptedSidechatModel([{ type: "assistant_message", content: "second" }]),
      });
      expect(retry.ok).toBe(true);
    });
  });
});
