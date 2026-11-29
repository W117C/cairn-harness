import "./helpers/dom-host-install";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentEvent } from "../../../src/main/ipc-protocol";
import { projectStream, type StreamRow } from "../src/renderer/projections";
import { fire, type ElementNode } from "./helpers/dom-host";

const statsCalls = vi.hoisted(() => ({ count: 0 }));

vi.mock("../src/renderer/derived/tool-cluster-stats", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/renderer/derived/tool-cluster-stats")>();
  return {
    ...actual,
    collectToolClusterStats: (...args: Parameters<typeof actual.collectToolClusterStats>) => {
      statsCalls.count += 1;
      return actual.collectToolClusterStats(...args);
    },
  };
});

import { Stream } from "../src/renderer/components/Stream";

const tool = (seq: number): Extract<StreamRow, { kind: "tool" }> => ({
  kind: "tool",
  seq,
  tool: "read_file",
  summary: `src/${String(seq)}.ts`,
  ok: true,
});

describe("Stream 工具簇 memo 边界", () => {
  it("真实投影追加助手行不重渲染历史工具簇", async () => {
    statsCalls.count = 0;
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    const events = [
      { type: "tool_call", id: "read", name: "read_file", args: { path: "src/example.ts" }, ts: 1 },
      { type: "tool_result", callId: "read", ok: true, output: "content", ts: 2 },
    ] as unknown as AgentEvent[];
    const before = projectStream(events, false);
    try {
      await act(async () => {
        root = createRoot(host as unknown as HTMLElement);
        root.render(<Stream rows={before} view="verbose" streaming={false} />);
      });
      expect(statsCalls.count).toBe(1);

      const after = projectStream([
        ...events,
        { type: "assistant_message", content: "完成。", ts: 3 },
      ] as unknown as AgentEvent[], false);
      expect(after[0]?.seq).toBe(before[0]?.seq);
      expect(after[0]).not.toBe(before[0]);
      await act(async () => {
        root?.render(<Stream rows={after} view="verbose" streaming={false} />);
      });
      expect(statsCalls.count).toBe(1);
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });

  it("单簇展开状态变化只重渲染包含该行的工具簇", async () => {
    statsCalls.count = 0;
    const host = document.createElement("div") as unknown as ElementNode;
    document.body.appendChild(host as unknown as HTMLElement);
    let root: Root | null = null;
    try {
      await act(async () => {
        root = createRoot(host as unknown as HTMLElement);
        root.render(<Stream rows={[
          tool(0),
          { kind: "assistant", seq: 1, eventId: 2, round: 1, text: "中间。", live: false },
          tool(2),
        ]} view="thinking" streaming={false} />);
      });
      expect(statsCalls.count).toBe(2);
      const heads = (host as unknown as { querySelectorAll(selector: string): ElementNode[] }).querySelectorAll(".tool-head");
      expect(heads).toHaveLength(2);
      await act(async () => { fire(heads[1]!, "onClick"); });
      expect(statsCalls.count).toBe(3);
    } finally {
      act(() => { root?.unmount(); });
      host.parentNode?.removeChild(host);
    }
  });
});
