import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "./helpers/render";
import { fire, type ElementNode } from "./helpers/dom-host";
import { readAppSurface } from "./helpers/app-surface";
import { getStrings } from "../src/renderer/state/locale";
import { Stream } from "../src/renderer/components/Stream";
import { projectPostSendSuggestions } from "../src/renderer/derived/post-send-suggestions";
import type { StreamRow } from "../src/renderer/derived/stream";

afterEach(() => { vi.unstubAllGlobals(); });

const user: StreamRow = { kind: "user", seq: 0, round: 1, text: "任务" };
const assistant: StreamRow = { kind: "assistant", seq: 1, eventId: 2, round: 1, text: "完成", live: false };

describe("post-send suggestions", () => {
  it("only appears after a completed assistant response", () => {
    expect(projectPostSendSuggestions([], ["继续"]).visible).toBe(false);
    expect(projectPostSendSuggestions([user], ["继续"]).visible).toBe(false);
    expect(projectPostSendSuggestions([user, { ...assistant, live: true }], ["继续"]).visible).toBe(false);
    expect(projectPostSendSuggestions([user, assistant], ["继续"])).toEqual({ visible: true, items: ["继续"] });
  });

  it("stays hidden while running, after an error, and without candidates", () => {
    expect(projectPostSendSuggestions([user, assistant], ["继续"], true).visible).toBe(false);
    expect(projectPostSendSuggestions([user, assistant, { kind: "error", seq: 2, text: "失败" }], ["继续"]).visible).toBe(false);
    expect(projectPostSendSuggestions([user, assistant], []).visible).toBe(false);
  });

  it("caps the region at four candidates", () => {
    expect(projectPostSendSuggestions([user, assistant], ["1", "2", "3", "4", "5"]).items).toEqual(["1", "2", "3", "4"]);
  });

  it("renders inside the completed stream and preserves no-auto-send callback semantics", () => {
    const html = renderToStaticMarkup(<Stream rows={[user, assistant]} streaming={false} suggestions={["继续", "解释"]} onSuggestionPick={() => undefined} />);
    expect(html).toContain('data-cds="PostSendSuggestions"');
    expect(html).toContain("继续");
    expect(html.indexOf('data-cds="PostSendSuggestions"')).toBeGreaterThan(html.indexOf("完成"));
  });

  it("selection emits the picked text without sending", () => {
    vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
    const host = document.createElement("div");
    const picked: string[] = [];
    render(<Stream rows={[user, assistant]} streaming={false} suggestions={["继续"]} onSuggestionPick={(text) => { picked.push(text); }} />, host as unknown as HTMLElement);
    const region = host.querySelector('[data-cds="PostSendSuggestions"]');
    expect(region).not.toBeNull();
    const pending: ElementNode[] = [...(region?.children ?? [])] as unknown as ElementNode[];
    let button: ElementNode | undefined;
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (node.tagName === "BUTTON") { button = node; break; }
      pending.push(...node.children);
    }
    expect(button).toBeDefined();
    fire(button!, "onClick");
    expect(picked).toEqual(["继续"]);
  });

  it("uses distinct Chinese and English candidate catalogs", () => {
    expect(getStrings("en-US").quickStarts.suggestExplain).toBe("Explain the project structure");
    expect(getStrings("zh-CN").quickStarts.suggestExplain).toBe("解释这个项目的结构");
  });

  it("workbench 不再喂候选（2026-12-07 试用反馈 5：暂不显示建议行）", () => {
    const surface = readAppSurface();
    // 数据源摘掉：候选数组为空——接回三行即红，防「决定了不显示又悄悄回来」。
    expect(surface).toContain("const postSendSuggestions = useMemo<readonly string[]>(() => [], [headerStrings])");
    expect(surface).not.toContain("quickStarts.suggestExplain");
    // 投影在无候选时不渲染（既有口径保留）。
    expect(projectPostSendSuggestions([user, assistant], []).visible).toBe(false);
  });

  it("does not mount on an empty stream or during a live response", () => {
    const empty = renderToStaticMarkup(<Stream rows={[]} streaming={false} suggestions={["继续"]} onSuggestionPick={() => undefined} />);
    const live = renderToStaticMarkup(<Stream rows={[user, { ...assistant, live: true }]} streaming suggestions={["继续"]} onSuggestionPick={() => undefined} />);
    expect(empty).not.toContain('data-cds="PostSendSuggestions"');
    expect(live).not.toContain('data-cds="PostSendSuggestions"');
  });
});
