// 2026-12-07（运行状态第二批）：turn_boundary 在渲染层的两个消费点。
//   ① 让上一段回复**落定**（live=false）——轮界是流式行的天然收口，比等下一条 user_message 准；
//   ② 自动返修那一拍（带 repair）落一行系统提示「自动返修 1/2」；普通轮界不摆行（否则每轮一条噪声）。
// 实时提示挂在最近的原记录上；它没有自己的历史行号。
import { describe, expect, it } from "vitest";
import { attachLiveTurnBoundary, projectStream } from "../src/renderer/derived/stream";
import type { AgentEvent } from "../../../src/events";

describe("turn_boundary 的界面消费（2026-12-07 运行状态第二批）", () => {
  it("轮界让上一段 live 回复落定（live=false）", () => {
    const rows = projectStream(attachLiveTurnBoundary(
      [{ type: "assistant_delta", callId: "c1", text: "我在改" }],
      { type: "turn_boundary", turn: 1, reason: "model_done" },
    ));
    const assistant = rows.filter((r) => r.kind === "assistant");
    expect(assistant).toHaveLength(1);
    expect(assistant[0]).toMatchObject({ text: "我在改", live: false });
  });

  it("普通轮界不产行；带 repair 的轮界产一行「自动返修 N/M」", () => {
    const events: AgentEvent[] = [{ type: "assistant_message", content: "已写完" }];
    const plain = projectStream(attachLiveTurnBoundary(events, { type: "turn_boundary", turn: 1, reason: "model_done" }));
    expect(plain.filter((r) => r.kind === "notice")).toHaveLength(0);

    const repair = projectStream(attachLiveTurnBoundary(events, {
      type: "turn_boundary", turn: 2, reason: "model_done", repair: { index: 1, max: 2 },
    }));
    expect(repair.filter((r) => r.kind === "notice").map((r) => r.text)).toEqual(["自动返修 1/2"]);
  });
});

it("实时轮界显示 1/1，后面的回复仍指向原来的历史行号", () => {
  const original: AgentEvent[] = [
    { type: "user_message", content: "改一点" },
    { type: "assistant_delta", callId: "first", text: "第一段" },
  ];
  const live = attachLiveTurnBoundary(original, {
    type: "turn_boundary", turn: 1, reason: "model_done", repair: { index: 1, max: 1 },
  });
  expect(JSON.stringify(live)).toBe(JSON.stringify(original));
  const rows = projectStream([...live, { type: "assistant_delta", callId: "second", text: "第二段" }]);
  expect(rows.slice(1)).toMatchObject([
    { kind: "assistant", text: "第一段", live: false, eventId: 2 },
    { kind: "notice", text: "自动返修 1/1" },
    { kind: "assistant", text: "第二段", live: true, eventId: 3 },
  ]);
});
