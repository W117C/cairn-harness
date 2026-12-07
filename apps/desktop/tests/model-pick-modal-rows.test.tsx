// 模型选择弹窗行形态（2026-12-07 试用反馈 2）：默认一行、高级收起、搜索、价格单位。
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPickModal } from "../src/renderer/components/CustomProviderForm";

const ROWS = [
  { id: "deepseek-chat-with-a-very-long-name-for-truncation-test", origin: "discovery" as const, contextWindow: 131072,
    price: { inputPerMTok: 0.27, outputPerMTok: 1.1 }, reasoningEfforts: ["low", "high"] },
  { id: "no-think-model", origin: "catalog" as const, contextWindow: 32000 },
] as never;

const html = (thinking: Record<string, { levels: string[]; default: string }>) =>
  renderToStaticMarkup(
    <ModelPickModal rows={ROWS} selected={{ "deepseek-chat-with-a-very-long-name-for-truncation-test": true, "no-think-model": true }}
      onChange={() => undefined} onDone={() => undefined} thinking={thinking} onThinkingChange={() => undefined} />,
  );

describe("模型启用弹窗行形态", () => {
  it("默认一行：档位组不出现、高级钮出现（已勾选且支持思考）", () => {
    const out = html({ "deepseek-chat-with-a-very-long-name-for-truncation-test": { levels: ["low", "high"], default: "high" }, "no-think-model": { levels: [], default: "off" } });
    expect(out).toContain('aria-label="deepseek-chat-with-a-very-long-name-for-truncation-test 的高级设置"');
    expect(out).not.toContain('aria-label="deepseek-chat-with-a-very-long-name-for-truncation-test 的思考档位"');
  });
  it("不支持思考的模型不显示高级钮、不显示思考徽标", () => {
    const out = html({ "no-think-model": { levels: [], default: "off" } });
    expect(out).not.toContain('aria-label="no-think-model 的高级设置"');
    expect(out).not.toContain(">思考 不支持<");
  });
  it("价格带单位 USD/M", () => {
    const out = html({});
    expect(out).toContain("USD/M");
  });
  it("有搜索框", () => {
    const out = html({});
    expect(out).toContain('aria-label="搜索模型"');
  });
  it("说明句只在顶部出现一次", () => {
    const out = html({});
    expect((out.match(/未勾选档位 = 该模型不支持思考/g) ?? []).length).toBe(1);
  });
});
