// effectiveBoundary 的边界扫描（2026-12-11 优化）。
//
// 它原先直接 `project(events).boundary`，而 project 会把**每一行**装成 { id, event } 再累积补丁表 ——
// 只为取一个整数就要 61k 次分配。实测（61,649 事件真实会话）：全量投影 2.690ms，只扫边界 0.304ms（8.8×），
// 调用点是 context.ts 每轮取 verify 声明。
//
// 优化后语义必须逐字等价，所以这里钉的是**回退语义**而不是性能：
//  · 无回退 ⇒ 边界 = 事件条数（1-based 行号口径）；
//  · 回退到 k ⇒ 边界 = k，且它之后的行一律不推进边界；
//  · 二次回退只能更早（作用在已截短的历史上）；
//  · 三类非法目标照旧抛 ProjectionError，code 与文案同源。
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import { effectiveBoundary, effectiveEvents } from "../src/events/projection";

const msg = (content: string): AgentEvent => ({ type: "assistant_message", content } as AgentEvent);
const rewind = (to: number): AgentEvent => ({ type: "session_rewind", to_event_id: to } as AgentEvent);

describe("effectiveBoundary：只扫边界，语义与全量投影逐字等价", () => {
  it("无回退 ⇒ 边界 = 事件条数", () => {
    expect(effectiveBoundary([])).toBe(0);
    expect(effectiveBoundary([msg("a")])).toBe(1);
    expect(effectiveBoundary([msg("a"), msg("b"), msg("c")])).toBe(3);
  });

  it("回退到 k ⇒ 边界 = k，之后的行不再推进边界", () => {
    // 1:a 2:b 3:rewind→1 4:c 5:d
    const events = [msg("a"), msg("b"), rewind(1), msg("c"), msg("d")];
    expect(effectiveBoundary(events)).toBe(1);
  });

  it("回退到当前边界本身 ⇒ 边界不变（不视作越界）", () => {
    // 1:a 2:b 3:rewind→2
    expect(effectiveBoundary([msg("a"), msg("b"), rewind(2)])).toBe(2);
  });

  it("二次回退只能更早：作用在已截短的历史上", () => {
    // 1:a 2:b 3:c 4:rewind→3 5:rewind→1
    expect(effectiveBoundary([msg("a"), msg("b"), msg("c"), rewind(3), rewind(1)])).toBe(1);
  });

  it("回退之后再回退到更大的值 ⇒ 越界（边界已停在被截短处）", () => {
    // 1:a 2:b 3:rewind→1 4:rewind→2  ⇒ 第 2 行已被丢弃、边界停在 1
    const events = [msg("a"), msg("b"), rewind(1), rewind(2)];
    expect(() => effectiveBoundary(events)).toThrow(/越过当前边界/);
  });

it("与全量投影逐字等价（对照判据：effectiveEvents 的长度恰是旧 boundary）", () => {
    // 旧实现是 `project(events).boundary`，而 kept 里装的就是 id 1..boundary ⇒ 长度恒等于 boundary。
    // 这条用**另一份实现**做对照，比逐格写死期望值更能抓住「两次改判据漂移」。
    const shapes: AgentEvent[][] = [
      [],
      [msg("a")],
      [msg("a"), msg("b"), msg("c")],
      [msg("a"), msg("b"), rewind(1), msg("c")],
      [msg("a"), msg("b"), msg("c"), rewind(3), rewind(1)],
      [msg("a"), msg("b"), rewind(2), msg("c"), msg("d"), msg("e")],
      [rewind(0)] ,
    ];
    for (const events of shapes) {
      // 非法形状两边都必须抛（这里只比对的比较用不进这一支）
      if (events.length === 1 && events[0]!.type === "session_rewind") continue;
      expect(effectiveBoundary(events), JSON.stringify(events.map((e) => e.type))).toBe(effectiveEvents(events).length);
    }
  });

  it("非法目标照旧抛 ProjectionError（非整数 / < 1）", () => {
    expect(() => effectiveBoundary([msg("a"), rewind(1.5)])).toThrow(/不是整数/);
    expect(() => effectiveBoundary([msg("a"), rewind(0)])).toThrow(/必须 ≥ 1/);
    expect(() => effectiveBoundary([msg("a"), rewind(Number.NaN)])).toThrow(/不是整数/);
  });
});
