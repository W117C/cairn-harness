import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ApprovalCard } from "../src/renderer/components/ApprovalCard";
import { getStrings } from "../src/renderer/state/locale";
import type { AskPayload } from "../../../src/main/ipc-protocol";

// 2026-12-07 第二批：卡上的「总是允许」必须说真话——
//   host       = web_fetch 按域名生效，按钮写「总是允许此域名」；
//   downgraded = 点了也会被 L4-risk 降回逐次确认 ⇒ 不摆那枚钮，改给说明 + 联网免批入口；
//   tool/缺省  = 既有「总是允许」不变。
const ask = (alwaysEffect?: AskPayload["alwaysEffect"]): AskPayload => ({
  askId: "ask-1",
  tool: "web_fetch",
  args: { url: "https://api-docs.deepseek.com/news" },
  risk: "high",
  reason: "网络出网",
  ...(alwaysEffect !== undefined ? { alwaysEffect } : {}),
});

describe("审批卡的「总是允许」按实际效果渲染", () => {
  const strings = getStrings();

  it("downgraded：不摆「总是允许」钮，改给「每次都需确认 + 联网免批」说明", () => {
    const html = renderToStaticMarkup(<ApprovalCard ask={ask("downgraded")} onDecide={() => undefined} />);
    expect(html).not.toContain(">总是允许</span>");
    expect(html).toContain(strings.gate.alwaysDowngradedNote);
  });

  it("host：按钮写「总是允许此域名」", () => {
    const html = renderToStaticMarkup(<ApprovalCard ask={ask("host")} onDecide={() => undefined} />);
    expect(html).toContain(">总是允许此域名</span>");
    expect(html).not.toContain(strings.gate.alwaysDowngradedNote);
  });

  it("tool（缺省）：既有「总是允许」不变", () => {
    const html = renderToStaticMarkup(<ApprovalCard ask={ask()} onDecide={() => undefined} />);
    expect(html).toContain(">总是允许</span>");
  });
});
