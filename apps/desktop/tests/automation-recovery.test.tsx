import "./helpers/dom-host-install";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { HistoryEntry, ScheduleSnapshot } from "../../../src/main/scheduler";
import { AutomationPane } from "../src/renderer/components/AutomationPane";
import { fire, type ElementNode } from "./helpers/dom-host";

function buttons(node: ElementNode): ElementNode[] {
  return [...(node.tagName === "BUTTON" ? [node] : []), ...node.childNodes.flatMap(buttons)];
}

it("运行历史只提供已确认未启动的补跑，点击时提交同一次触发的标识", async () => {
  const time = "2026-12-06T10:00:00Z";
  const base = { task_id: "daily", at: time, due_at: time, state: "failed", decision: "triggered" } as const;
  const history: HistoryEntry[] = [
    { ...base, occurrence_key: "original", task_name: "早报", recovery: { kind: "not-started", canResume: true } },
    { ...base, occurrence_key: "other", task_name: "更新报表", reason: "重新运行前请核对会话和实际结果。",
      recovery: { kind: "possibly-executed", canResume: false } },
  ];
  const snap: ScheduleSnapshot = {
    history, tasks: [], running: 0, queued: 0, cap: 2, startupDone: true, tzNotes: {}, warnings: [], definitionsCorrupt: false,
  };
  const scheduleRunNow = vi.fn(async () => ({ ok: true }));
  const refresh = vi.fn();
  const onError = vi.fn();
  const savedAgent = Reflect.get(window, "agent");
  Reflect.set(window, "agent", { scheduleRunNow, getSettings: async () => ({ keepAwake: false }) });
  const doc: { createElement(tag: string, options?: ElementCreationOptions): HTMLElement } = document;
  const create = doc.createElement.bind(doc);
  const selects = vi.spyOn(doc, "createElement").mockImplementation((tag, options) => {
    const element = create(tag, options);
    if (tag === "select") Object.defineProperty(element, "options", { get: () => element.children });
    if (tag === "option") Object.defineProperty(element, "value", { get: () => element.getAttribute("value") ?? element.textContent });
    return element;
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<AutomationPane snap={snap} onError={onError} refresh={refresh} />); });
    expect(host.textContent).toContain("未开始");
    expect(host.textContent).toContain("结果待核对");
    expect(host.textContent).toContain("重新运行前请核对会话和实际结果。");
    const resume = buttons(host as unknown as ElementNode).filter((node) => node.textContent === "补跑这次");
    expect(resume).toHaveLength(1);
    await act(async () => { fire(resume[0]!, "onClick"); });
    expect(scheduleRunNow).toHaveBeenCalledExactlyOnceWith({ taskId: "daily", occurrenceKey: "original" });
    expect(onError).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => { root.unmount(); });
    selects.mockRestore();
    Reflect.set(window, "agent", savedAgent);
  }
});
