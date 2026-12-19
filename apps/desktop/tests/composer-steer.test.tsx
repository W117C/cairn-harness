import { readAppSurface } from "./helpers/app-surface";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Composer } from "../src/renderer/components/Composer";
import { STR } from "../src/renderer/strings";
import { showQueueButton } from "../src/renderer/components/Composer";

const composerSrc = readAppSurface();

describe("运行中补充、排队和打断", () => {
  it("队列钮只排队", () => {
    expect(composerSrc).toMatch(/className="send-btn queue"[\s\S]{0,220}submit\("queue"\)/);
  });

  it("Enter 默认插话，⌘↩ 和 Ctrl+Enter 只排队，打断仅由显式按钮触发", () => {
    expect(composerSrc).toContain('submit(e.metaKey || e.ctrlKey ? "queue" : undefined)');
    expect(composerSrc.match(/submit\("interrupt"\)/g)).toHaveLength(1);
    expect(composerSrc).toContain('className="interrupt-btn" onClick={() => submit("interrupt")}');
    expect(composerSrc).toContain("props.onSend(outgoing, stripRenderFields(attachments), action)");
  });

  it("运行中且有草稿 ⇒ 队列钮出现（与插入话路径同一判据）", () => {
    expect(showQueueButton(true, true)).toBe(true);
    expect(showQueueButton(true, false)).toBe(false); // 空输入只留打断钮
    expect(showQueueButton(false, true)).toBe(false); // 空闲时不需要队列钮
  });

  it("运行中 SSR：打断钮在位、输入可用、不摆常驻「回车排队」", () => {
    // props 形状照 composer-running.test.tsx 的 base（Composer 有多处必填的读数面）
    const base = {
      mode: "default" as const,
      activeId: "s1",
      providerInfo: null,
      pickerValue: null,
      events: [],
      usage: { inputTokens: 0, outputTokens: 0, usageCount: 0, cacheReadTokens: 0, lastInputTokens: 0 },
      phaseLabel: "执行工具",
      phase: "tool" as const,
      steps: 2,
      onSend: () => undefined,
      onCancel: () => undefined,
      onModeChange: () => undefined,
      onModelChange: () => undefined,
      onCompact: () => undefined,
    };
    const html = renderToStaticMarkup(<Composer {...base} running disabled={false} stopped={false} />);
    expect(html).toContain(`aria-label="${STR.composer.stopAria}"`);
    expect(html).not.toContain("回车排队");
    const ta = /<textarea[^>]*>/.exec(html)?.[0] ?? "";
    expect(ta).not.toContain("disabled"); // 运行中仍可打字（插话的前提）
  });
});
