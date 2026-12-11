import "./helpers/dom-host-install";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { AgentApi, AgentEvent, AskPayload, ProjectRecord } from "../../../src/main/ipc-protocol";
import type { ElementNode } from "./helpers/dom-host";
import { shouldBufferOpenEvent, useSessionSubscription } from "../src/renderer/state/session-subscription";
import { runKey } from "../src/renderer/state/session-identity";
import { createRunStore } from "../src/renderer/state/run-store";
import type { QueuedSend } from "../src/renderer/send-queue";
import type { SurfaceError } from "../src/renderer/surface-error";

const refreshSessions = async (): Promise<void> => undefined;
const refreshProviderInfo = async (): Promise<void> => undefined;
const refreshProviderKeys = async (): Promise<void> => undefined;
type NoticeFn = (message: string, sessionId?: string, workspace?: string | null) => void;

type Runtime = {
  onAsk?: (p: AskPayload) => void;
  /** 2026-12-07：终端事件要能推（denied 收束走 run_finished）。 */
  onEvent?: (e: AgentEvent) => void;
  /** 事件提交口（默认丢弃）：要观察合并粒度时替换成 spy。 */
  onEvents?: (update: React.SetStateAction<AgentEvent[]>) => void;
  /** 与 useSessionNotices 的 setLastError 同形（字符串或结构化载荷）。 */
  setLastError?: (message: string | SurfaceError, sessionId?: string, workspace?: string | null) => void;
  onAskDone?: (p: { askId: string; outcome: "approved" | "rejected"; reason: string }) => void;
  askById: { current: Map<string, AskPayload[]> };
  waitingByAsk: { current: Map<string, string> };
  waitingCounts: { current: Map<string, number> };
  sendQueue: { current: Map<string, QueuedSend[]> };
  setLastNotice: NoticeFn;
};

function Harness(props: { runtime: Runtime }): React.JSX.Element {
  const [asks, setAsks] = useState<ReadonlyMap<string, readonly AskPayload[]>>(new Map());
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [notice, setRegistryNotice] = useState<string | null>(null);
  const [, force] = useState(0);
  useSessionSubscription({
    refreshSessions,
    refreshProviderInfo,
    refreshProviderKeys,
    setProjects,
    setRegistryNotice,
    knownSessionIds: { current: new Set() },
    refetching: { current: false },
    openPending: { current: null },
    openSeq: { current: 0 },
    activeIdRef: { current: "same" },
    activeWorkspaceRef: { current: "/active" },
    runStore: createRunStore(),
    outcomes: { current: new Map() },
    force,
    setEvents: props.runtime.onEvents ?? (() => undefined),
    sendQueue: props.runtime.sendQueue,
    setLastNotice: props.runtime.setLastNotice,
    setLastError: props.runtime.setLastError ?? (() => undefined),
    askById: props.runtime.askById,
    setAskBySid: setAsks,
    waitingByAsk: props.runtime.waitingByAsk,
    waitingCounts: props.runtime.waitingCounts,
  });
  return (
    <div>
      <span data-asks>{JSON.stringify([...asks.keys()])}</span>
      <span data-projects>{String(projects.length)}</span>
      <span data-notice>{notice ?? ""}</span>
      <button data-force onClick={() => force((n) => n + 1)}>force</button>
    </div>
  );
}

function nodes(root: ElementNode): ElementNode[] {
  const out: ElementNode[] = [];
  const walk = (node: ElementNode): void => {
    for (const child of node.childNodes) {
      if (child.nodeType !== 1) continue;
      out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

afterEach(() => {
  (globalThis.window as unknown as { agent?: unknown }).agent = undefined;
});

describe("useSessionSubscription workspace keys", () => {
  it("读盘缓冲只收同一工作区的同名会话事件", () => {
    const open = { id: "same", workspace: "/a" };
    expect(shouldBufferOpenEvent({ sessionId: "same", eventWorkspace: "/a", open })).toBe(true);
    expect(shouldBufferOpenEvent({ sessionId: "same", eventWorkspace: "/b", open })).toBe(false);
    expect(shouldBufferOpenEvent({ sessionId: "other", eventWorkspace: "/a", open })).toBe(false);
    expect(shouldBufferOpenEvent({ sessionId: "same", eventWorkspace: undefined, open })).toBe(true);
    expect(shouldBufferOpenEvent({ sessionId: "same", eventWorkspace: "", open })).toBe(true);
    expect(shouldBufferOpenEvent({ sessionId: "same", eventWorkspace: "/b", open: { id: "same", workspace: null } })).toBe(true);
  });

  it("同 id 的审批卡、等门计数与沉淀守卫都按 workspace + session 分开", async () => {
    const notice = vi.fn();
    const runtime: Runtime = {
      askById: { current: new Map() },
      waitingByAsk: { current: new Map() },
      waitingCounts: { current: new Map() },
      sendQueue: { current: new Map() },
      setLastNotice: notice as unknown as NoticeFn,
    };
    const decide = vi.fn(async () => true);
    (globalThis.window as unknown as { agent: unknown }).agent = {
      listProjects: async () => [],
      onEvent: (_cb: (e: AgentEvent) => void) => () => undefined,
      onAsk: (cb: (p: AskPayload) => void) => { runtime.onAsk = cb; return () => undefined; },
      onAskDone: (cb: (p: { askId: string; outcome: "approved" | "rejected"; reason: string }) => void) => {
        runtime.onAskDone = cb;
        return () => undefined;
      },
      decide,
    } as unknown as AgentApi;

    const host = globalThis.document.createElement("div") as unknown as ElementNode;
    (globalThis.document.body as unknown as ElementNode).appendChild(host);
    let root: Root = null as unknown as Root;
    await act(async () => {
      root = createRoot(host as unknown as HTMLElement);
      root.render(<Harness runtime={runtime} />);
    });
    try {
      const node = (attr: string): ElementNode => {
        const found = nodes(host).find((n) => n.getAttribute(attr) !== null);
        if (found === undefined) throw new Error("missing " + attr);
        return found;
      };
      const keyA = runKey("/a", "same");
      runtime.sendQueue.current.set(keyA, [{ id: 1, text: "waiting", attachments: [] }]);
      await act(async () => {
        runtime.onAsk?.({
          askId: "distill-a",
          tool: "remember",
          args: { trigger: "session_end_distill" },
          sessionId: "same",
          workspace: "/a",
        });
      });
      expect(decide).toHaveBeenCalledExactlyOnceWith("distill-a", false, "once", "superseded");
      expect(notice).toHaveBeenCalledWith(expect.any(String), "same", "/a");
      expect(runtime.askById.current.has(keyA)).toBe(false);

      await act(async () => {
        runtime.onAsk?.({ askId: "ask-a", tool: "run_shell", args: {}, sessionId: "same", workspace: "/a" });
        runtime.onAsk?.({ askId: "ask-b", tool: "run_shell", args: {}, sessionId: "same", workspace: "/b" });
      });
      expect([...runtime.askById.current.keys()].sort()).toEqual([runKey("/a", "same"), runKey("/b", "same")].sort());
      expect(JSON.parse(node("data-asks").textContent ?? "[]").sort()).toEqual([
        runKey("/a", "same"),
        runKey("/b", "same"),
      ].sort());
      expect(runtime.waitingCounts.current.get(keyA)).toBe(1);
      expect(runtime.waitingCounts.current.get(runKey("/b", "same"))).toBe(1);

      await act(async () => {
        runtime.onAskDone?.({ askId: "ask-a", outcome: "approved", reason: "user" });
      });
      expect(runtime.waitingCounts.current.has(keyA)).toBe(false);
      expect(runtime.askById.current.has(runKey("/b", "same"))).toBe(true);
    } finally {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });
});

describe("thinking_delta 按帧合并（61k 事件会话 14% 主线程税）", () => {
  it("一帧内 N 条思考 delta 只提交一次，文本顺序不变", async () => {
    const frames: Array<() => void> = [];
    vi.stubGlobal("requestAnimationFrame", (cb: () => void) => { frames.push(cb); return frames.length; });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const commits: AgentEvent[][] = [];
    const runtime: Runtime = {
      askById: { current: new Map() },
      waitingByAsk: { current: new Map() },
      waitingCounts: { current: new Map() },
      sendQueue: { current: new Map() },
      setLastNotice: vi.fn() as unknown as NoticeFn,
      onEvents: (update) => {
        const next = typeof update === "function" ? update([]) : update;
        commits.push(next as AgentEvent[]);
      },
    };
    (globalThis.window as unknown as { agent: unknown }).agent = {
      listProjects: async () => [],
      onEvent: (cb: (e: AgentEvent) => void) => { runtime.onEvent = cb; return () => undefined; },
      onAsk: () => () => undefined,
      onAskDone: () => () => undefined,
    } as unknown as AgentApi;
    const host = globalThis.document.createElement("div") as unknown as ElementNode;
    (globalThis.document.body as unknown as ElementNode).appendChild(host);
    let root: Root = null as unknown as Root;
    await act(async () => {
      root = createRoot(host as unknown as HTMLElement);
      root.render(<Harness runtime={runtime} />);
    });
    try {
      const thinking = (text: string): AgentEvent => ({
        type: "thinking_delta", callId: "call-1", text,
        session_id: "same", workspace: "/active",
      } as unknown as AgentEvent);
      await act(async () => { runtime.onEvent?.(thinking("甲")); });
      expect(commits.length, "首条 delta 立即上屏").toBe(1);
      await act(async () => {
        for (const text of ["乙", "丙", "丁", "戊"]) runtime.onEvent?.(thinking(text));
      });
      expect(commits.length, "同一帧内的后四条不得逐条提交").toBe(1);
      act(() => { frames[0]?.(); });
      expect(commits.length).toBe(2);
      expect(commits[1].map((e) => (e as { text?: string }).text)).toEqual(["乙", "丙", "丁", "戊"]);
      expect(commits.flat().length).toBe(5);
    } finally {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
      vi.unstubAllGlobals();
    }
  });
});

// 2026-12-07（运行状态第二批）：用户亲手拒绝 ⇒ 本轮收束为 denied（不是 failed）。
// 渲染层据此摆一条结构化提示 + 「换个办法继续」（重发上一条，模型重新选路），
// 而不是一个红点说「失败了」——用户自己拒的不叫失败。
describe("denied 收束（2026-12-07 运行状态第二批）", () => {
  it("run_finished status=denied ⇒ 结构化提示 + retry-last 动作", async () => {
    const setLastError = vi.fn();
    const workspace = "review-workspace";
    const runtime: Runtime = {
      askById: { current: new Map() },
      waitingByAsk: { current: new Map() },
      waitingCounts: { current: new Map() },
      sendQueue: { current: new Map() },
      setLastNotice: vi.fn() as unknown as NoticeFn,
      setLastError: setLastError as unknown as NonNullable<Runtime["setLastError"]>,
    };
    (globalThis.window as unknown as { agent: unknown }).agent = {
      listProjects: async () => [],
      onEvent: (cb: (e: AgentEvent) => void) => { runtime.onEvent = cb; return () => undefined; },
      onAsk: () => () => undefined,
      onAskDone: () => () => undefined,
    } as unknown as AgentApi;
    const host = globalThis.document.createElement("div") as unknown as ElementNode;
    (globalThis.document.body as unknown as ElementNode).appendChild(host);
    let root: Root = null as unknown as Root;
    await act(async () => {
      root = createRoot(host as unknown as HTMLElement);
      root.render(<Harness runtime={runtime} />);
    });
    try {
      await act(async () => {
        runtime.onEvent?.({ type: "run_started", session_id: "s1", run_id: "r1", ts: Date.now(), workspace } as unknown as AgentEvent);
        runtime.onEvent?.({ type: "run_finished", session_id: "s1", run_id: "old-run", status: "denied", ts: Date.now(), workspace } as unknown as AgentEvent);
        expect(setLastError).not.toHaveBeenCalled();
        runtime.onEvent?.({ type: "run_finished", session_id: "s1", run_id: "r1", status: "denied", ts: Date.now(), workspace } as unknown as AgentEvent);
      });
      expect(setLastError).toHaveBeenCalledWith(
        expect.objectContaining({ tone: "warning", actions: ["retry-last"] }),
        "s1",
        workspace,
      );
      const payload = setLastError.mock.calls[0]?.[0] as { title?: string } | undefined;
      expect(payload?.title, "说人话，不写 denied 这个代号").toContain("拒绝");
    } finally {
      act(() => { root.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });
});
