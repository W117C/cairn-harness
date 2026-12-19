// 工具簇展开状态跨「收口」存活（2026-12-18 真机缺陷）。
//
// 现场：一轮的最终答复落地后，过程带把工具簇折进 `.process-fold-body`；展开过程带时
// 这一簇是**卸载重挂**的。旧实现把 expanded 放在 ToolCluster 内部 state 里 ⇒ 重挂即归零，
// 用户展开过的调用在收口后自己收回去（源码注释却承诺「展开选择不随收口重置」）。
// 这里用真 DOM + createRoot 跑一遍：展开 → 收口（加最终答复）→ 展开过程带 → 仍是展开态。
import "./helpers/dom-host-install";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { StreamRow } from "../src/renderer/projections";
import { Stream } from "../src/renderer/components/Stream";
import { fire, reactPropsOf, type ElementNode } from "./helpers/dom-host";

const tool = (over: Partial<Extract<StreamRow, { kind: "tool" }>> = {}): StreamRow => ({
  kind: "tool", seq: 0, tool: "read_file", summary: "src/example.ts", ok: true, output: "content", ...over,
});

function find(node: ElementNode, pred: (n: ElementNode) => boolean): ElementNode | null {
  if (pred(node)) return node;
  for (const child of node.childNodes) {
    const hit = find(child, pred);
    if (hit !== null) return hit;
  }
  return null;
}

const byClass = (name: string) => (n: ElementNode): boolean => n.getAttribute?.("class")?.split(" ").includes(name) === true;

let root: Root | null = null;
let host: ElementNode | null = null;

async function mount(rows: StreamRow[]): Promise<void> {
  if (root === null) {
    host = globalThis.document.createElement("div") as unknown as ElementNode;
    (globalThis.document.body as unknown as ElementNode).appendChild(host);
    await act(async () => { root = createRoot(host as unknown as Element); });
  }
  await act(async () => {
    root?.render(createElement(Stream, { rows, view: "normal", streaming: false }) as ReactNode);
  });
}

afterEach(async () => {
  await act(async () => { root?.unmount(); });
  root = null;
  host = null;
  (globalThis.document.body as unknown as ElementNode).childNodes.length = 0;
});

describe("工具簇展开状态", () => {
  it.each(["连续工具", "思考与工具"])("%s收口后仍保持用户展开的工具簇和调用详情", async (mode) => {
    const head = [tool({ seq: 0 }), tool({ seq: 1, tool: "run_shell", summary: "pnpm test" })];
    // 运行中：没有最终答复 ⇒ 不折，工具簇直接可点。
    await mount(head);
    const clusterToggle = (): ElementNode | null => find(host!, byClass("tool-group-toggle"));
    expect(clusterToggle()).not.toBeNull();
    expect(clusterToggle()!.getAttribute("aria-expanded")).toBe("false");
    await act(async () => { fire(clusterToggle()!, "onClick"); });
    expect(clusterToggle()!.getAttribute("aria-expanded")).toBe("true");
    // 单次调用那一行也展开（此前 ToolRow 自己持有 open，重挂即归零）。
    const rowHeads = (): ElementNode[] => {
      const out: ElementNode[] = [];
      const walk = (n: ElementNode): void => {
        if (n.getAttribute?.("class") === "tool-head") out.push(n);
        for (const c of n.childNodes) walk(c);
      };
      walk(host!);
      return out;
    };
    expect(rowHeads().length).toBe(2);
    await act(async () => { fire(rowHeads()[0]!, "onClick"); });
    expect(rowHeads()[0]!.getAttribute("aria-expanded")).toBe("true");

    const mixed = mode === "思考与工具";
    await mount([...head, { kind: "assistant", seq: 2, eventId: 3, round: 1, text: "完成。",
      ...(mixed ? { thinking: "核对测试结果" } : {}) }]);
    const foldToggle = (): ElementNode | null => find(host!, byClass("process-fold-toggle"));
    if (mixed) {
      expect(foldToggle()).not.toBeNull();
      // 混合过程重挂到折叠体中，展开前就应保留原选择。
      const insideFold = find(host!, byClass("process-fold-body"))!;
      const afterFold = find(insideFold, byClass("tool-group-toggle"))!;
      expect(afterFold.getAttribute("aria-expanded")).toBe("true");
      await act(async () => { fire(foldToggle()!, "onClick"); });
    } else {
      expect(foldToggle()).toBeNull();
    }
    const remounted = clusterToggle();
    expect(remounted).not.toBeNull();
    expect(remounted!.getAttribute("aria-expanded")).toBe("true");
    expect(rowHeads()[0]!.getAttribute("aria-expanded")).toBe("true");
    expect(reactPropsOf(remounted!)?.["onClick"]).toBeTypeOf("function");
  });
});
