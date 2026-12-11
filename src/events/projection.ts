// 日志结构控制记录的**投影层**（ADR 0005）。
//
// 为什么控制记录的解释在这一层、而不在 `replay()` 里：
// `replay()` 逐字原样返回落盘的事件（含控制记录），「JSONL 逐字重放」与
// 「事件 id = 1-based 行号」两条契约因此同时为真。控制记录**说了什么**（回退到哪、元数据改了哪些键）
// 是**读侧**的问题——读侧要的是「有效历史」，不是「日志原样」。那份解读就是本文件。
//
// 纯度：本文件零 IO、零时钟、零随机、零 promise 等待——同一份输入必得同一份输出。
// 投影结果不得反过来影响日志（控制记录照旧留在盘上，占着自己的行号）。
import type { AgentEvent, SessionMetaUpdateEvent, SessionRewindEvent } from "./types";

/** 投影层抛错的分型（fail loud：坏控制记录不许被静默忽略）。 */
export type ProjectionErrorCode = "rewind-invalid-target" | "rewind-out-of-range";

/** 投影层错误：控制记录本身不合法。**不吞、不回落成"当作没有这条记录"**——
 * 一条坏控制记录会让整份历史变得不可判读，静默忽略它等于交出一份看着没事、其实算错的历史。 */
export class ProjectionError extends Error {
  readonly code: ProjectionErrorCode;
  constructor(code: ProjectionErrorCode, message: string) {
    super(message);
    this.name = "ProjectionError";
    this.code = code;
  }
}

function isRewind(e: AgentEvent): e is SessionRewindEvent {
  return e.type === "session_rewind";
}

function isMetaUpdate(e: AgentEvent): e is SessionMetaUpdateEvent {
  return e.type === "session_meta_update";
}

/** 一份投影结果：有效历史 + 累积的元数据补丁 + 回退后的边界水位。 */
export interface Projection {
  /** 有效历史：去掉控制记录、按回退截断后的消息历史。 */
  events: AgentEvent[];
  /** 累积的会话元数据补丁（后写的键覆盖先写的）。 */
  patch: Record<string, string>;
  /** 回退后的边界水位（1-based 行号口径）：当前有效历史覆盖到日志的第几行。
   *  0 = 还没覆盖任何行（空日志）。 */
  boundary: number;
}

/** 一条有效历史事件 + 它在**原文件**里的 1-based 行号（来源视图用；不重编号）。 */
export interface ProjectedEvent {
  event: AgentEvent;
  eventId: number;
}

/** 有效历史是日志前缀。回退之后只需检查后续回退标记，它们可以继续缩短边界。
 *  `through` 限定要读取的原始前缀，供已经核验过分叉点的来源视图使用。 */
export function effectiveBoundary(events: readonly AgentEvent[], through = events.length): number {
  const end = Math.min(events.length, through);
  let boundary = end;
  for (let i = 0; i < end; i++) {
    const e = events[i]!;
    if (!isRewind(e)) continue;
    const id = i + 1;
    const target = e.to_event_id;
    if (typeof target !== "number" || !Number.isInteger(target)) {
      throw new ProjectionError(
        "rewind-invalid-target",
        `session_rewind（第 ${String(id)} 行）的 to_event_id 不是整数：${JSON.stringify(target)}`,
      );
    }
    if (target < 1) {
      throw new ProjectionError(
        "rewind-invalid-target",
        `session_rewind（第 ${String(id)} 行）的 to_event_id 必须 ≥ 1：${JSON.stringify(target)}`,
      );
    }
    const previous = Math.min(i, boundary);
    if (target > previous) {
      throw new ProjectionError(
        "rewind-out-of-range",
        `session_rewind（第 ${String(id)} 行）指向第 ${String(target)} 条，越过当前边界（第 ${String(previous)} 条）`,
      );
    }
    boundary = target;
  }
  return boundary;
}

/** 有效事件 + 原行号，保留控制记录，给 `session_meta_update` 这类声明读侧用。
 *  与 `effectiveEntries` 同一份回退解释：回退之后的事件一律丢弃；控制记录虽不进消息历史，
 *  却仍是「这一轮按什么判」的合法凭据。拼接后数组的下标不是任何文件的物理行号。 */
export function effectiveControlEntries(events: readonly AgentEvent[]): ProjectedEvent[] {
  const end = effectiveBoundary(events);
  const entries: ProjectedEvent[] = [];
  for (let i = 0; i < end; i++) entries.push({ event: events[i]!, eventId: i + 1 });
  return entries;
}

export function effectiveEntries(events: readonly AgentEvent[]): ProjectedEvent[] {
  return effectiveControlEntries(events).filter(({ event }) => !isMetaUpdate(event));
}

/**
 * 有效历史：应用全部回退后的消息历史。
 *
 * 控制记录（`session_rewind` / `session_meta_update`）**不在**其中：
 * · 回退标记是对日志的记录，不是历史的一环；
 * · 元数据补丁改的是会话属性，不是消息。
 *
 * 纯函数：同一份输入必得同一份输出；不改动传入的数组与其中的事件。
 */
export function effectiveEvents(events: readonly AgentEvent[]): AgentEvent[] {
  const end = effectiveBoundary(events);
  const kept: AgentEvent[] = [];
  for (let i = 0; i < end; i++) {
    const event = events[i]!;
    if (!isMetaUpdate(event)) kept.push(event);
  }
  return kept;
}

/**
 * 累积的会话元数据补丁（后写的键覆盖先写的）。
 *
 * 键缺席 = 该键不变（不是"清空"）；空补丁 = 什么都没改。
 * 回退会连带丢弃它**之后**的补丁（那些行已被回退从有效历史里砍掉）。
 */
export function sessionMetaPatch(events: readonly AgentEvent[]): Record<string, string> {
  const end = effectiveBoundary(events);
  const patch: Record<string, string> = {};
  for (let i = 0; i < end; i++) {
    const event = events[i]!;
    if (!isMetaUpdate(event) || !event.patch || typeof event.patch !== "object") continue;
    for (const [key, value] of Object.entries(event.patch)) {
      if (typeof value === "string") patch[key] = value;
    }
  }
  return patch;
}
