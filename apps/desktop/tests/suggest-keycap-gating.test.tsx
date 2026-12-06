// Tab 键帽的出现条件（2026-12-06 · 第二批验收小修 4）。
//
// 键帽 = 「按 Tab 让 Cairn 提一个下一步建议」的提示。
// 改前只要有 onSuggestNext 回调 + 输入为空 + 不在运行就亮 ——
// 新任务空会话按下去只得到「任务还没有内容」，键帽在骗人。
// 现在多一道 suggestReady，由 WorkbenchView 用 buildSuggestContext 判，
// 与 onSuggestNext 里那句是**同一个函数** ⇒ 键帽在不在 = 按下去有没有用。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/renderer/components/Composer";
import { readAppSurface } from "./helpers/app-surface";

const base = {
  mode: "default" as const, surfaceMode: "code" as const, onSurfaceModeChange: () => undefined,
  activeId: "s1", providerInfo: null, pickerValue: null, events: [],
  usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
  phaseLabel: "空闲", phase: "idle" as const, elapsedSec: 0, steps: 0,
  onSend: () => undefined, onCancel: () => undefined, onModeChange: () => undefined,
  onModelChange: () => undefined, onCompact: () => undefined,
  value: "", onChange: () => undefined,
  onSuggestNext: async () => ({ ok: true as const, text: "接着抓定价页" }),
} as unknown as Parameters<typeof Composer>[0];

const hasKeycap = (html: string): boolean => html.includes("suggest-kbd");

describe("Tab 键帽只在真有上下文时出现", () => {
  it("有上下文 ⇒ 亮键帽，且带悬停说明", () => {
    const html = renderToStaticMarkup(<Composer {...base} suggestReady />);
    expect(hasKeycap(html)).toBe(true);
    expect(html).toContain("想下一条：按 Tab 让 Cairn 提一个下一步建议");
  });

  it("没有上下文 ⇒ 不亮（改前这里也亮，按下去只得到「任务还没有内容」）", () => {
    expect(hasKeycap(renderToStaticMarkup(<Composer {...base} suggestReady={false} />))).toBe(false);
    // 缺省（没传）也不亮：宁可少提示，不摆一个按了没用的键帽。
    expect(hasKeycap(renderToStaticMarkup(<Composer {...base} />))).toBe(false);
  });

  it("运行中 ⇒ 不亮（原有闸不许退化）", () => {
    expect(hasKeycap(renderToStaticMarkup(<Composer {...base} suggestReady running />))).toBe(false);
    // 「输入非空」那道闸：text 是 Composer **内部 state**（非 prop），SSR 驱动不了，
    // 所以这里只钉源码里那道条件仍在；行为层由 composer-suggestion 那组盖。
    expect(readAppSurface()).toContain('props.suggestReady === true && !disabled && !props.running && text === ""');
  });
});

describe("判据单源", () => {
  it("suggestReady 与 onSuggestNext 用同一个 buildSuggestContext", () => {
    const s = readAppSurface();
    expect(s).toContain("const suggestReady = useMemo(() => buildSuggestContext(streamRows) !== null, [streamRows]);");
    expect(s).toContain("const excerpt = buildSuggestContext(streamRows);");
    // Composer 侧不许自己另判一套。
    expect(s).toContain("props.suggestReady === true");
  });
});