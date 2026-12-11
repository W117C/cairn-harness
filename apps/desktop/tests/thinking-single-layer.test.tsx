// 思考合并成一层（2026-12-07 试用反馈 1 续）：折叠体内思考行 flat——只有一个可点层。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { Stream } from "../src/renderer/components/Stream";
import { projectStream } from "../src/renderer/projections";

const events = [
  { type: "user_message", content: "你好", ts: 1 },
  { type: "thinking_delta", callId: "c1", text: "先判断问候，回复简短。", ts: 2 },
  { type: "assistant_delta", callId: "c1", text: "你好！", ts: 3 },
  { type: "usage", inputTokens: 10, outputTokens: 5, ts: 4 },
] as never;

const rows = projectStream(events, false);

describe("一轮只要一层折叠", () => {
  it("折叠体内思考行 flat：无第二个 aria-expanded 钮（只有外层一个）", () => {
    const html = renderToStaticMarkup(<Stream rows={rows} view="normal" streaming={false} />);
    const expanded = html.match(/aria-expanded=/g) ?? [];
    expect(expanded.length).toBe(1); // 只有 ProcessFold 那一枚
    expect(html).toContain("think-flat-body");
    // 正文常显（在 DOM 且不在任何折叠体里）
    expect(html).toContain("先判断问候，回复简短。");
  });

  it("折叠体外（最终答复自己的思考行仍是可点开合）", () => {
    // 非折叠路径：thinking-only 行仍走 ThinkingLive 的 toggle（live 行前）
    const liveHtml = renderToStaticMarkup(<Stream rows={rows} view="normal" streaming />);
    expect(liveHtml).toContain('aria-expanded="false"');
  });
});
