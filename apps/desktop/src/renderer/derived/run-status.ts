// 运行状态行的读数（2026-12-22 参考版式）：`4m 11s` 与「本轮什么时候开始」。
//
// 纯函数（I3）：只吃事件流 / 毫秒数，不读时钟（当前时间由组件侧 useNow 提供）。
import type { AgentEvent } from "../../../../../src/events";

/** 已运行时长：≥60s 走「分 秒」（参照图 `4m 11s`，中间留空格），否则 `45s`。 */
export function formatRunElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}

/** 本轮起点：最后一条**主会话**的 user_message（插话、worker 子流不算）的 `ts`；读不到就是 null。 */
export function turnStartedAtOf(events: readonly AgentEvent[]): number | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i] as { type?: string; origin?: { kind?: string }; agent_id?: string; ts?: unknown } | undefined;
    if (e === undefined || e.type !== "user_message") continue;
    if (e.origin?.kind === "steering") continue;
    if (e.agent_id !== undefined && e.agent_id !== "") continue;
    return typeof e.ts === "number" ? e.ts : null;
  }
  return null;
}
