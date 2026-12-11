// 工具连续调用与重试时的「一闪一闪」防抖回归（2026-12-09 业主反馈）。
//
// 覆盖 4 处病灶：
//   1. 「等待模型输出」占位行：紧跟 tool 行后防抖 280ms，连续 tool_call ↔ tool_result 间不反复挂载卸载；
//      首发送（rows=[] / user 行后）仍 0ms 立即显现。
//   2. 工具簇（ToolCluster）：流式期从 pending 落成完成/失败后保持 350ms 尾随 pending，
//      避免毫秒级重试时标题流光（.tool-group-toggle[data-pending]）与失败副行反复闪跳；轮次停止时立即落定。
//   3. 思考-only 流式桶：只挂 ThinkingLive，不先挂空 .row.assistant 再随 usage 到达卸载。
//   4. 粘底滚动 useStickyScroll：观察真正长高的 .reading，而不是固定 2px 的 .gen-bar。
import "./helpers/dom-host-install";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { Stream } from "../src/renderer/components/Stream";
import { projectStream, type StreamRow } from "../src/renderer/projections";
import { useStickyScroll } from "../src/renderer/useStickyScroll";
import type { ElementNode } from "./helpers/dom-host";

const origWinSetTimeout = (globalThis.window as unknown as { setTimeout: typeof setTimeout }).setTimeout;
const origWinClearTimeout = (globalThis.window as unknown as { clearTimeout: typeof clearTimeout }).clearTimeout;
let observedByResize: unknown[] = [];

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
  await act(async () => { await Promise.resolve(); });
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
}

async function mount(node: ReactNode) {
  const host = globalThis.document.createElement("div") as unknown as HTMLElement & ElementNode;
  (globalThis.document.body as unknown as ElementNode).appendChild(host);
  let root: Root | null = null;
  await act(async () => {
    root = createRoot(host as unknown as Element);
    root.render(node);
  });
  const put = async (next: ReactNode): Promise<void> => {
    await act(async () => { root?.render(next); });
  };
  const unmount = async (): Promise<void> => {
    await act(async () => { root?.unmount(); });
  };
  return { host, put, unmount };
}

function queryAll(root: ElementNode, selector: string): ElementNode[] {
  return root.querySelectorAll(selector);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] });
  const win = globalThis.window as unknown as { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
  win.setTimeout = globalThis.setTimeout.bind(globalThis);
  win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
  observedByResize = [];
  vi.stubGlobal("ResizeObserver", class {
    observe(target: unknown): void { observedByResize.push(target); }
    disconnect(): void {}
    unobserve(): void {}
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  const win = globalThis.window as unknown as { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };
  win.setTimeout = origWinSetTimeout;
  win.clearTimeout = origWinClearTimeout;
  vi.useRealTimers();
  (globalThis.document.body as unknown as ElementNode).childNodes.length = 0;
});

const toolRow = (over: Partial<Extract<StreamRow, { kind: "tool" }>> = {}): Extract<StreamRow, { kind: "tool" }> => ({
  kind: "tool",
  tool: "web_fetch",
  summary: "https://example.com",
  ts: 1000,
  seq: 1,
  ...over,
});

describe("连续调工具防闪回归（2026-12-09）", () => {
  it("等待占位在 tool 行之后延迟 280ms 才出现，连续 tool_call 期间全程不闪跳", async () => {
    const firstPending = toolRow({ seq: 1, pending: true });
    const firstFailed = toolRow({ seq: 1, pending: false, ok: false, then: 1020, output: "failed" });
    const secondPending = toolRow({ seq: 2, pending: true, ts: 1120 });

    const { host, put, unmount } = await mount(
      createElement(Stream, { rows: [firstPending], view: "normal", streaming: true, waiting: false }),
    );
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(0);

    // 第 1 次失败返回：waiting 翻真，但在 280ms 防抖窗口内不挂载等待行
    await put(createElement(Stream, { rows: [firstFailed], view: "normal", streaming: true, waiting: true }));
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(0);

    await tick(200);
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(0);

    // 200ms 时第 2 次 tool_call 到达（waiting 翻假），再过足够长时间也从未闪出等待行
    await put(createElement(Stream, { rows: [firstFailed, secondPending], view: "normal", streaming: true, waiting: false }));
    await tick(500);
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(0);

    // 若第 2 次结束后真的进入模型等待且超过 280ms，则正常显示等待占位
    const secondFailed = toolRow({ seq: 2, pending: false, ok: false, ts: 1120, then: 1140, output: "failed" });
    await put(createElement(Stream, { rows: [firstFailed, secondFailed], view: "normal", streaming: true, waiting: true }));
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(0);

    await tick(280);
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(1);
    await unmount();
  });

  it("非工具尾部（空态或 user 行后）的等待占位仍 0ms 立即显现", async () => {
    const userRow: StreamRow = { kind: "user", text: "查一下网页", seq: 0, round: 1, ts: 900 };
    const { host, put, unmount } = await mount(
      createElement(Stream, { rows: [], view: "normal", streaming: true, waiting: true }),
    );
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(1);

    await put(createElement(Stream, { rows: [userRow], view: "normal", streaming: true, waiting: true }));
    expect(queryAll(host, ".assistant-waiting")).toHaveLength(1);
    await unmount();
  });

  it("ToolCluster 在流式重试间保持 350ms pending 连续态，不在毫秒内闪断流光并保持失败副行稳定不跳动", async () => {
    const firstPending = toolRow({ seq: 1, pending: true });
    const firstFailed = toolRow({ seq: 1, pending: false, ok: false, then: 1020, output: "failed" });
    const secondPending = toolRow({ seq: 2, pending: true, ts: 1120 });
    const secondFailed = toolRow({ seq: 2, pending: false, ok: false, ts: 1120, then: 1140, output: "failed" });

    const { host, put, unmount } = await mount(
      createElement(Stream, { rows: [firstPending, secondPending], view: "normal", streaming: true, waiting: false }),
    );
    const pendingToggle = (): string | null => queryAll(host, ".tool-group-toggle")[0]?.getAttribute("data-pending") ?? null;
    expect(pendingToggle()).toBe("true");

    // 第 1、2 次瞬时失败（streaming=true）：350ms 内 data-pending 与流光保持连续，不闪烁回 failed；
    // 多条簇下的失败副行保持稳定（满足 stream-process 契约，不反复隐藏/重现导致高度跳动）
    await put(createElement(Stream, { rows: [firstFailed, secondFailed], view: "normal", streaming: true, waiting: true }));
    expect(pendingToggle()).toBe("true");
    expect(queryAll(host, ".tool-group-failure")).toHaveLength(1);

    await tick(250);
    expect(pendingToggle()).toBe("true");
    expect(queryAll(host, ".tool-group-failure")).toHaveLength(1);

    // 250ms 时新重试进入，随后再次失败，期间 data-pending 与失败副行持续稳定不闪烁
    await put(createElement(Stream, { rows: [firstFailed, secondPending], view: "normal", streaming: true, waiting: false }));
    expect(pendingToggle()).toBe("true");
    expect(queryAll(host, ".tool-group-failure")).toHaveLength(1);

    await put(createElement(Stream, { rows: [firstFailed, secondFailed], view: "normal", streaming: true, waiting: true }));
    expect(pendingToggle()).toBe("true");

    // 超过 350ms 后无新调用：收束为 settled
    await tick(350);
    expect(pendingToggle()).toBe("false");
    expect(queryAll(host, ".tool-group-failure")).toHaveLength(1);

    // streaming 翻 false 时立即收束，不再等 350ms
    await put(createElement(Stream, { rows: [firstFailed, secondPending], view: "normal", streaming: true, waiting: false }));
    expect(pendingToggle()).toBe("true");
    await put(createElement(Stream, { rows: [firstFailed, secondFailed], view: "normal", streaming: false, waiting: false }));
    expect(pendingToggle()).toBe("false");
    expect(queryAll(host, ".tool-group-failure")).toHaveLength(1);
    await unmount();
  });

  it("思考-only 流式行只渲染思考行，不提前挂载空 .row.assistant 气泡", async () => {
    const events: AgentEvent[] = [
      { type: "user_message", content: "测试", ts: 100 },
      { type: "thinking_delta", callId: "c1", text: "先分析一下", ts: 110 },
    ];
    const rowsThinkingOnly = projectStream(events, true);
    const { host, put, unmount } = await mount(
      createElement(Stream, { rows: rowsThinkingOnly, view: "normal", streaming: true, waiting: false }),
    );
    expect(queryAll(host, ".row.think")).toHaveLength(1);
    expect(queryAll(host, ".row.assistant")).toHaveLength(0);
    expect(queryAll(host, ".cursor")).toHaveLength(0);

    // 正文增量到达后，助手行正常现身
    const rowsWithText = projectStream([
      ...events,
      { type: "assistant_delta", callId: "c1", text: "分析结论", ts: 120 },
    ], true);
    await put(createElement(Stream, { rows: rowsWithText, view: "normal", streaming: true, waiting: false }));
    expect(queryAll(host, ".row.assistant")).toHaveLength(1);
    await unmount();
  });

  it("useStickyScroll 观察真正长高的 .reading 容器，而非固定的 .gen-bar 首子节点", async () => {
    const streamEl = globalThis.document.createElement("div") as unknown as HTMLDivElement & ElementNode;
    streamEl.className = "stream";
    const genBar = globalThis.document.createElement("div") as unknown as ElementNode;
    genBar.className = "gen-bar";
    const reading = globalThis.document.createElement("div") as unknown as ElementNode;
    reading.className = "reading";
    streamEl.appendChild(genBar);
    streamEl.appendChild(reading);

    function Harness() {
      useStickyScroll(streamEl);
      return null;
    }

    const { unmount } = await mount(createElement(Harness));
    expect(observedByResize).toContain(reading);
    expect(observedByResize).not.toContain(genBar);
    await unmount();
  });
});
