// 崩溃恢复「重派」时，父会话档位从哪儿来（能力 7：最小权限、可审计）。
//
// 病灶：`ensureSessionOrchestrator()`（agent-runner.ts:258）把 `parentMode` 取自
// `(await store().get()).mode` —— 而设置盘那个键的**名字就是「新对话开始时使用的权限档」**
// （渲染层 app.js:4176 原话：此前 settings.mode 只被用来点亮设置页那一格）。
// 于是：一条 read-only 会话崩溃后重启，只要用户的全局默认档是 auto，重派出来的 worker
// 就拿 auto 当父档 ⇒ `clampTier(请求档, 父档)` 与「read-only 父不得派 write worker」这两道闸
// 一起被换松一档（orchestrator.ts:513-516）。方向是**单向变宽**，所以它属于权限问题，不是读数问题。
//
// 为什么这条判据挂在事件流上：档位**早就有持久记录**——每次权限判定都留 `tool_result.gate`，
// 其中 `mode` 在 evaluate 一侧必带（构造口 `gateBase` 要求入参，另有用例钉着）。
// 所以修法不是新增字段，是把已经落盘的那份事实读回来。
//
// 反向一侧为什么只钉到纯函数：非只读那一支要真派 worker ⇒ 要模型 ⇒ 花真钱；
// 本文件最后一格能便宜地跑，正是因为 read-only 的拒绝发生在任何模型调用**之前**。
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { recoveryParentMode } from "../src/agent/recovery";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../src/agent/memory/principal";
import type { MemoryScopeName } from "../src/agent/memory/scope";
import type { AgentEvent } from "../src/events";
import { handleAgentRun, handleCardAction, initSettingsStore } from "../src/main/agent-runner";
import { replay } from "../src/events";

const { readEventsStrictMock } = vi.hoisted(() => ({ readEventsStrictMock: vi.fn() }));
vi.mock("../src/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/events")>();
  readEventsStrictMock.mockImplementation(actual.readEventsStrict);
  return { ...actual, readEventsStrict: readEventsStrictMock };
});

const dirs: string[] = [];
let resetRecoveryAuthority: ((authority: MemoryAuthority | null) => void) | undefined;
let closeRecoveryLogs: (() => Promise<void>) | undefined;
afterEach(async () => {
  resetRecoveryAuthority?.(null);
  resetRecoveryAuthority = undefined;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await closeRecoveryLogs?.();
  closeRecoveryLogs = undefined;
});
afterAll(async () => {
  delete process.env.M3A_MAIN_SCRIPT;
  for (const d of dirs) await rm(d, { recursive: true, force: true }).catch(() => {});
});

const gateResult = (mode: string | undefined, agentId?: string): AgentEvent =>
  ({
    type: "tool_result", callId: "c", ok: false, output: "denied",
    ...(agentId ? { agent_id: agentId } : {}),
    gate: { layer: "L2-risk", verdict: "denied", ...(mode === undefined ? {} : { mode }) },
  }) as unknown as AgentEvent;
const spawned = (permissionMode: string): AgentEvent =>
  ({
    type: "agent_spawned", agent_id: "a1", parent_event_id: 1, mode: "read", task: "t",
    max_turns: 8, permission_mode: permissionMode,
  }) as unknown as AgentEvent;

/** Fresh module graph = restart: no active orchestrator, session, or lastLogPath survives. */
async function freshRecovery(lines: string[], options: { createLog?: boolean } = {}) {
  vi.resetModules();
  readEventsStrictMock.mockClear();
  const runner = await import("../src/main/agent-runner");
  const assembly = await import("../src/main/session-assembly");
  const settings = await import("../src/main/settings-handlers");
  const sessionHandlers = await import("../src/main/session-handlers");
  const sessions = await import("../src/main/sessions");
  const events = await import("../src/events");
  const home = await mkdtemp(join(tmpdir(), "rec-identity-home-"));
  const workspace = await mkdtemp(join(tmpdir(), "rec-identity-ws-"));
  dirs.push(home, workspace);
  const sessionsDir = join(home, "sessions");
  await mkdir(sessionsDir, { recursive: true });
  sessionHandlers.initSessionsDir(sessionsDir);
  settings.initSettingsStore(join(home, "settings.json"));
  await writeFile(join(home, "settings.json"), JSON.stringify({ mode: "auto", currentSession: "s-identity" }), "utf8");
  const logPath = sessions.pathOf(sessionsDir, "s-identity");
  if (options.createLog !== false) {
    await writeFile(logPath, lines.join("\n") + (lines.length > 0 ? "\n" : ""), "utf8");
  }
  resetRecoveryAuthority = (runner as unknown as {
    setRecoveryMemoryAuthority?: (authority: MemoryAuthority | null) => void;
  }).setRecoveryMemoryAuthority;
  closeRecoveryLogs = events.closeAllEventLogs;
  return { runner, assembly, logPath };
}

function recoveryAuthority(overrides: Partial<MemoryAuthority> = {}): MemoryAuthority {
  return {
    resolveSession: vi.fn(async () => anonymousMemoryPrincipal("session")),
    resolveAgent: vi.fn(async () => memberMemoryPrincipal("m1", "11111111-1111-4111-8111-111111111111", "worker")),
    assertCurrent: vi.fn(async () => {}),
    withMemberLock: async (_id, fn) => fn(),
    ...overrides,
  };
}

/** Observe the two effects that would prove recovery constructed/published an orchestrator. */
function watchRecoveryConstruction(assembly: typeof import("../src/main/session-assembly")) {
  const setActiveOrchestrator = vi.fn();
  const orchestratorExtras = vi.fn(async () => ({}));
  assembly.setSessionAssemblyDeps({
    activeOrchestrator: () => null,
    setActiveOrchestrator,
    lastLogPath: () => null,
    onEvent: () => {},
    sandboxState: () => ({ available: false }),
    memoryAuthority: () => null,
    orchestratorExtras,
  });
  return { setActiveOrchestrator, orchestratorExtras };
}

describe("恢复路径的记忆身份与严格日志读取", () => {
  it.each(["m1", ""])("present member patch %j without injected authority rejects anonymous recovery", async (member) => {
    const { assembly } = await freshRecovery([
      JSON.stringify({ type: "session_meta_update", patch: { member } }),
    ]);
    const { setActiveOrchestrator, orchestratorExtras } = watchRecoveryConstruction(assembly);
    await expect(assembly.ensureSessionOrchestrator()).rejects.toMatchObject({
      name: "MemoryIdentityError", code: "invalid_principal",
    });
    expect(orchestratorExtras).not.toHaveBeenCalled();
    expect(setActiveOrchestrator).not.toHaveBeenCalled();
  });

  it("rejects a worker-source principal returned by the session authority", async () => {
    const { assembly } = await freshRecovery([
      JSON.stringify({ type: "session_meta_update", patch: { member: "m1" } }),
    ]);
    resetRecoveryAuthority!(recoveryAuthority({
      resolveSession: async () => memberMemoryPrincipal("m1", "11111111-1111-4111-8111-111111111111", "worker"),
    }));
    await expect(assembly.ensureSessionOrchestrator()).rejects.toMatchObject({
      name: "MemoryIdentityError", code: "invalid_principal",
    });
  });

  it.each([
    {
      label: "unknown event type",
      record: { type: "private-future-event", content: "private-unknown-content" },
      error: "日志包含未知事件类型",
    },
    {
      label: "non-string member patch",
      record: { type: "session_meta_update", patch: { member: 123, title: "private-member-content" } },
      error: "日志包含非法的 session_meta_update 补丁",
    },
    {
      label: "null patch container",
      record: { type: "session_meta_update", patch: null, reason: "private-null-patch-content" },
      error: "日志包含非法的 session_meta_update 补丁",
    },
    {
      label: "array patch container",
      record: { type: "session_meta_update", patch: [], reason: "private-array-patch-content" },
      error: "日志包含非法的 session_meta_update 补丁",
    },
    {
      label: "non-positive rewind target",
      record: { type: "session_rewind", to_event_id: 0, reason: "private-rewind-content" },
      error: "日志包含非法的 session_rewind 目标",
    },
    {
      label: "non-integer rewind target",
      record: { type: "session_rewind", to_event_id: "1", reason: "private-rewind-content" },
      error: "日志包含非法的 session_rewind 目标",
    },
  ])("rejects $label before constructing or activating an anonymous orchestrator", async ({ record, error: message }) => {
    const { assembly, logPath } = await freshRecovery([JSON.stringify(record)]);
    const { setActiveOrchestrator, orchestratorExtras } = watchRecoveryConstruction(assembly);
    const error = await assembly.ensureSessionOrchestrator().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(message);
    expect((error as Error).message).not.toContain(logPath);
    expect((error as Error).message).not.toContain("private-");
    expect(orchestratorExtras).not.toHaveBeenCalled();
    expect(setActiveOrchestrator).not.toHaveBeenCalled();
  });

  it("accepts valid metadata and rewind controls, then publishes one recovered orchestrator", async () => {
    const records = [
      { type: "session_meta_update", patch: { member: "m1" } },
      { type: "user_message", content: "before" },
      { type: "session_rewind", to_event_id: 2, reason: "valid control" },
    ];
    const { assembly } = await freshRecovery(records.map((record) => JSON.stringify(record)));
    const resolveSession = vi.fn(async () => memberMemoryPrincipal(
      "m1", "11111111-1111-4111-8111-111111111111", "session",
    ));
    resetRecoveryAuthority!(recoveryAuthority({ resolveSession }));

    const recovered = await assembly.ensureSessionOrchestrator();
    expect(recovered).not.toBeNull();
    expect(await assembly.ensureSessionOrchestrator()).toBe(recovered);
    expect(resolveSession).toHaveBeenCalledTimes(1);
    expect(resolveSession).toHaveBeenCalledWith(records);
    expect(readEventsStrictMock).toHaveBeenCalledTimes(1);
  });

  it("malformed JSON tail rejects recovery instead of becoming empty history", async () => {
    const { assembly } = await freshRecovery([
      JSON.stringify({ type: "session_meta_update", patch: {} }),
      '{"type":"user_mes',
    ]);
    await expect(assembly.ensureSessionOrchestrator()).rejects.toThrow("不是合法 JSON");
  });

  it("valid JSON that is not an event rejects recovery instead of becoming empty history", async () => {
    const { assembly } = await freshRecovery([
      JSON.stringify({ type: "session_meta_update", patch: {} }),
      "42",
    ]);
    await expect(assembly.ensureSessionOrchestrator()).rejects.toThrow("不是事件记录");
  });

  it("absent session keeps the established null result", async () => {
    const { assembly } = await freshRecovery([], { createLog: false });
    await expect(assembly.ensureSessionOrchestrator()).resolves.toBeNull();
  });

  it("strictly reads once, reuses events for parent mode, and forwards the recovery authority", async () => {
    const patch = { type: "session_meta_update", patch: { member: "m1" } };
    const gate = gateResult("read-only");
    const { assembly, logPath } = await freshRecovery([patch, gate].map((event) => JSON.stringify(event)));
    expect(resetRecoveryAuthority).toBeTypeOf("function");
    const callerScopes: MemoryScopeName[] = [];
    const resolved: MemoryPrincipal = {
      kind: "member", source: "session", memberId: "m1",
      memoryGeneration: "11111111-1111-4111-8111-111111111111", scopes: callerScopes,
    };
    const resolveSession = vi.fn(async () => {
      // A second read would now see corruption. Parent mode must use the first strict snapshot.
      await writeFile(logPath, (await readFile(logPath, "utf8")) + '{"type":\n', "utf8");
      return resolved;
    });
    const memoryAuthority = recoveryAuthority({ resolveSession });
    resetRecoveryAuthority!(memoryAuthority);

    const orch = await assembly.ensureSessionOrchestrator();
    if (orch === null) throw new Error("member recovery unexpectedly returned null");

    expect(resolveSession).toHaveBeenCalledTimes(1);
    expect(resolveSession).toHaveBeenCalledWith([patch, gate]);
    expect(readEventsStrictMock).toHaveBeenCalledTimes(1);
    expect(readEventsStrictMock).toHaveBeenCalledWith(logPath);
    expect(callerScopes).toEqual([]);
    expect(Object.isFrozen(resolved)).toBe(false);
    const write = await orch.spawn({ mode: "write", task: "write" }, {});
    expect(write.ok).toBe(false);
    expect(write.output).toContain("read-only");

    vi.stubEnv("CAIRN_API_KEY", "test-only");
    vi.stubEnv("CAIRN_ENDPOINT", "http://127.0.0.1:9/v1");
    const read = await (orch as unknown as {
      spawnInternal(args: { mode: "read"; task: string; member: string }, ctx: { callId: string }, task: string):
        Promise<{ ok: boolean; output: string }>;
    }).spawnInternal({ mode: "read", task: "read", member: "m1" }, { callId: "recovery-member" }, "read");
    expect(read.ok, read.output).toBe(true);
    await vi.waitFor(() => expect(memoryAuthority.resolveAgent).toHaveBeenCalledWith("member:m1"));
    orch.cancelAll();
    await orch.waitAll(10_000);
  });
});

describe("recoveryParentMode：只采信这条会话历史上真用过的档位", () => {
  it("主会话判过一次 read-only 的门 ⇒ 采信它，不是设置盘的 auto", () => {
    expect(recoveryParentMode([gateResult("read-only")], "auto")).toBe("read-only");
  });

  it("中途改过档 ⇒ 取最后一条留痕", () => {
    expect(recoveryParentMode([gateResult("read-only"), gateResult("default")], "auto")).toBe("default");
  });

  // worker 子流的 tool_result 也落在同一条主流 JSONL 上（M3a），但它带 agent_id。
  // 把它当父档 = 拿一个**被裁过**的子档去当父档上限，两向都可能错（§11.7.6 单调继承）。
  it("worker 子流的留痕不算父档位（agent_id 在场即排除）", () => {
    expect(recoveryParentMode([gateResult("read-only"), gateResult("auto", "a1")], "auto")).toBe("read-only");
    expect(recoveryParentMode([gateResult("auto", "a1")], "default")).toBe("default");
  });

  it("gate 里 mode 缺席（档位机之外的判定，宁缺不编）⇒ 不许当成任何一档", () => {
    expect(recoveryParentMode([gateResult(undefined), gateResult("read-only")], "auto")).toBe("read-only");
    expect(recoveryParentMode([gateResult(undefined)], "auto")).toBe("auto");
  });

  it("没有任何门留痕 ⇒ 退到最近一次 spawn 记的 worker 有效档（它 ≤ 父，宁可更严）", () => {
    expect(recoveryParentMode([spawned("read-only")], "auto")).toBe("read-only");
  });

  it("两条来源都没有 ⇒ 才用设置盘那个值（并如实是兜底）", () => {
    expect(recoveryParentMode([], "auto")).toBe("auto");
    expect(recoveryParentMode([{ type: "user_message", content: "hi" } as AgentEvent], "default")).toBe("default");
  });
});

describe("生产入口那一腿：重派 write worker 时被这条会话的档位拦住", () => {
  it(
    "会话历史是 read-only + 设置盘默认 auto ⇒ 重派 write worker 必须被拒（拒因点名 read-only）",
    { timeout: 180_000 },
    async () => {
      const home = await mkdtemp(join(tmpdir(), "rec-mode-home-"));
      const ws = await mkdtemp(join(tmpdir(), "rec-mode-ws-"));
      dirs.push(home, ws);
      initSettingsStore(join(home, "settings.json"));
      // 干扰值：全局默认档是 auto —— 旧实现读的就是它。
      await writeFile(join(home, "settings.json"), JSON.stringify({ mode: "auto" }), "utf8");
      const script = join(home, "main.jsonl");
      await writeFile(
        script,
        [
          { type: "tool_call", id: "w1", name: "write_file", args: { path: "src/a.ts", content: "x" } },
          { type: "assistant_message", content: "试着改了一下。" },
        ].map((o) => JSON.stringify(o)).join("\n") + "\n",
        "utf8",
      );
      process.env.M3A_MAIN_SCRIPT = script;
      const logPath = join(home, "events.jsonl");
      // 这一条会话当时用的是 read-only 档（unattended ⇒ 不设交互 askGate；read-only 档下写盘被门**直接拒**，
      // 于是那次判定把 mode 留在 `tool_result.gate` 上——这正是恢复时要读回来的那份事实）。
      const run = await handleAgentRun(
        { message: "改一版", mode: "read-only" },
        { workspace: ws, logPath, unattended: true, onEvent: () => {} },
      );
      expect(run.ok, JSON.stringify(run)).toBe(true);
      // 前置自检：留痕真落盘了（少了它，下面的"被拒"可以是"根本没读到东西"）。
      const log = await replay(logPath);
      expect(
        log.some((e) => e.type === "tool_result" && (e as { gate?: { mode?: string } }).gate?.mode === "read-only"),
        "read-only 档的那次判定没落 gate 留痕 ⇒ 这一格测的不是恢复路径读的那份来源",
      ).toBe(true);

      const res = await handleCardAction({
        cardId: "recovery-card-1", sourceEventId: 1,
        action: "respawn", cardType: "agent_result",
        payload: { respawn: { mode: "write", task: "把那个 bug 修了" } },
      });
      expect(res.ok, "重派竟然被放行了 ⇒ 父档位读的不是这条会话的留痕").toBe(false);
      expect(res.error, "拒因没点名 read-only ⇒ 拦它的不是这条闸（可能是别的错误，读数不可信）").toContain("read-only");
    },
  );
});
