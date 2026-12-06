// 任务 C 判卷：**发送预检**必须发生在 createSession 之前。
//
// 业主原话（2026-12-03）：「密钥缺失导致发送失败，但侧栏里仍然新建了一个带红点的任务，
// 输入框里还留着"你好"，对话区空白，用户不知道消息有没有发出去。」
//
// 缺陷本体（第一组用例就是那条可复现证据，改前红、改后绿）：
//   run-queue.ts 的 send() 先 `await window.agent.createSession(...)` + activate + refreshSessions，
//   再 `await runOn(...)`；缺 key 的失败发生在 runOn **里面** ⇒ 会话行（连带侧栏那一枚标记）
//   已经在主进程落盘，用户的这句话却一个字都没送达。
//
// 修法：解析得出的「明确不可用」在 createSession 之前就返回失败——
//   不建会话、不 activate、不 refreshSessions、不产生会话行；原文与附件还给输入框；错误就地显示。
// 「读不到」（providerInfo === null）**不拦截**：不拿「不知道」冒充「坏了」。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useRunQueue } from "../src/renderer/state/run-queue";
import type { QueuedSend } from "../src/renderer/send-queue";
import type { ProviderInfo } from "../../../src/main/ipc-protocol";
import { providerInfoFixture } from "./helpers/provider-info-fixture";

type Deps = Parameters<typeof useRunQueue>[0];
const ref = <T,>(current: T) => ({ current });

/** 只换进程边界；被断言的东西（createSession / activate / refreshSessions / 错误条载荷）都是真的。 */
function harness(providerInfo: ProviderInfo | null, sessionId: string | null = null) {
  const agent = {
    createSession: vi.fn(async () => ({ id: "created", workspace: "/workspace" })),
    run: vi.fn(async (_request: unknown): Promise<{ ok: boolean; error?: string; accepted?: boolean }> => ({ ok: true })),
    runSteer: vi.fn(async () => ({ ok: true })),
    runCancel: vi.fn(async () => ({ ok: true })),
    setGoal: vi.fn(async () => ({ ok: true })),
    queueSet: vi.fn(async () => ({ ok: true })),
    sessionPrefsSet: vi.fn(async () => ({ ok: true })),
  };
  vi.stubGlobal("window", { agent });
  const sendQueue = ref(new Map<string, QueuedSend[]>());
  const setQueueLocal = vi.fn((key: string, list: QueuedSend[]) => { sendQueue.current.set(key, list); });
  const setLastError = vi.fn();
  const setDraftRestore = vi.fn();
  const setPendingSend = vi.fn();
  const activate = vi.fn();
  const refreshSessions = vi.fn(async () => undefined);
  const deps: Deps = {
    setQueueLocal,
    queueWrites: ref(new Map()), queueDirty: ref(new Set()), setLastError,
    sendQueue, setStoppedIds: vi.fn(), runningSet: ref(new Set()),
    lastDeltaAt: ref(new Map()), runGen: ref(new Map()), runStartBySession: ref(new Map()),
    force: vi.fn(), thinkingBySession: ref(new Map()), pendingThinking: "off",
    modeRef: ref("default"), selections: ref(new Map()),
    surfaceModeBySession: ref(new Map()), pendingSurfaceMode: "code",
    modeBySession: { current: new Map() },
    activeId: sessionId, activeIdRef: ref(sessionId), editCtxRef: ref(null), setEditCtx: vi.fn(),
    askById: ref(new Map()), setLastNotice: vi.fn(), queueSeq: ref(0), setPendingSend,
    activeWorkspace: null, setActiveWorkspace: vi.fn(), activate,
    refreshSessions, setDraftRestore,
    draftRestoreSeq: ref(0), compactNow: vi.fn(), eventsRef: ref([]),
    providerInfo,
  };
  let actions: ReturnType<typeof useRunQueue>;
  function Probe() { actions = useRunQueue(deps); return null; }
  renderToStaticMarkup(createElement(Probe));
  return {
    agent, deps, setLastError, setDraftRestore, setQueueLocal, setPendingSend, activate, refreshSessions,
    actions: actions!,
  };
}

/** 错误条载荷的读法（不渲染也能比字段）。 */
type Payload = { title: string; body?: string; tone?: string; detail?: string; actions?: readonly string[] };

const unconfigured = providerInfoFixture({ kind: "custom", provider: "My DeepSeek", keyConfigured: false });

afterEach(() => vi.unstubAllGlobals());

describe("C · 缺 key 时发送不建会话（业主截图那条）", () => {
  it("明确不可用 ⇒ createSession / activate / refreshSessions 一次都不许调，消息留在输入框", async () => {
    const { actions, agent, setLastError, setDraftRestore, activate, refreshSessions } = harness(unconfigured);
    await actions.send("你好");

    // 缺陷本体：改前这四行会依次红（会话行已建、已切过去、侧栏已刷新、真发了 run）。
    expect(agent.createSession).not.toHaveBeenCalled();
    expect(activate).not.toHaveBeenCalled();
    expect(refreshSessions).not.toHaveBeenCalled();
    expect(agent.run).not.toHaveBeenCalled();

    // 原文与附件还给输入框（Composer 提交时已清空）。
    expect(setDraftRestore).toHaveBeenCalledWith(expect.objectContaining({ text: "你好", forSession: null }));
    // 就地显示：配置类走琥珀语气（D），不是整块红字。
    expect(setLastError).toHaveBeenCalledTimes(1);
    expect(setLastError.mock.calls[0]?.[0]).toMatchObject({ tone: "warning" });
  });

  it("选择解不开（selectionIssue）同样在 createSession 之前拦下", async () => {
    const { actions, agent, setLastError } = harness(providerInfoFixture({
      kind: "demo", keyConfigured: false, selectionIssue: { reason: "未登记的选择", provider: "custom" },
    }));
    await actions.send("你好");
    expect(agent.createSession).not.toHaveBeenCalled();
    expect(setLastError.mock.calls[0]?.[0]).toMatchObject({ tone: "warning" });
  });

  it("读不到（providerInfo === null）不拦截：不拿「不知道」冒充「坏了」", async () => {
    const { actions, agent } = harness(null);
    await actions.send("你好");
    expect(agent.createSession).toHaveBeenCalledTimes(1);
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it("明确可用（keyConfigured=true）照常发", async () => {
    const { actions, agent } = harness(providerInfoFixture());
    await actions.send("你好");
    expect(agent.createSession).toHaveBeenCalledTimes(1);
    expect(agent.run).toHaveBeenCalledTimes(1);
  });

  it("demo 通道不拦（demo 不需要 key）", async () => {
    const { actions, agent } = harness(providerInfoFixture({ kind: "demo", keyConfigured: false }));
    await actions.send("你好");
    expect(agent.createSession).toHaveBeenCalledTimes(1);
  });

  it("续聊既有会话不受全局 providerInfo 影响（会话可能带着自己的模型）", async () => {
    const { actions, agent, deps } = harness(unconfigured, "current");
    deps.activeWorkspace = "/workspace";
    await actions.send("接着聊");
    expect(agent.createSession).not.toHaveBeenCalled();
    expect(agent.run).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "current" }));
  });
});

describe("C · 运行期失败的结构化载荷（预检不看得到的那些会话）", () => {
  it("RunResponse.failure 转成人话 + 配置类语气；技术原串只进详情", async () => {
    const { actions, agent, deps, setLastError } = harness(providerInfoFixture(), "current");
    deps.activeWorkspace = "/workspace";
    agent.run.mockResolvedValueOnce({
      ok: false,
      accepted: false,
      error: "provider=custom 未配置 API key（CUSTOM_API_KEY 缺失）：真实模型通道不可用",
      failure: { kind: "provider-key-missing", provider: "custom", envName: "CUSTOM_API_KEY" },
    } as never);
    await actions.send("你好");

    const payload = setLastError.mock.calls[0]?.[0] as Payload;
    expect(payload.tone).toBe("warning");
    // 人话里不许出现内部词——它们只在「查看详情」里。
    expect(payload.title).not.toContain("provider=");
    expect(payload.body ?? "").not.toContain("CUSTOM_API_KEY");
    expect(payload.detail).toContain("CUSTOM_API_KEY");
    // 两个可点的下一步（D 的实质：不是只有关闭按钮）。
    expect(payload.actions).toEqual(["open-provider-settings", "switch-to-demo"]);
  });

  it("没有结构化字段的失败仍按运行时失败（红色串），正文是原错误", async () => {
    const { actions, agent, deps, setLastError } = harness(providerInfoFixture(), "current");
    deps.activeWorkspace = "/workspace";
    agent.run.mockResolvedValueOnce({ ok: false, error: "工具调用被拒", accepted: true });
    await actions.send("你好");
    // 没有 `failure` ⇒ 原串原样当正文（旧行为不变，不去猜它是不是配置问题）。
    expect(setLastError.mock.calls[0]?.[0]).toBe("工具调用被拒");
  });
});

describe("C · 预检不破坏队列语义", () => {
  it("被拦下的这条不进发送队列（用户没排过队），也不点亮「正在发送」", async () => {
    const { actions, setQueueLocal, setPendingSend, deps } = harness(unconfigured);
    await actions.send("你好");
    expect(deps.sendQueue.current.size).toBe(0);
    expect(setQueueLocal).not.toHaveBeenCalled();
    expect(setPendingSend).not.toHaveBeenCalledWith(true);
  });

  it("返回 failed（调用方据此不把这一发当成「已入队」去打断当前轮）", async () => {
    const { actions } = harness(unconfigured);
    await expect(actions.send("你好")).resolves.toBe("failed");
  });
});
