// 三家的「这一轮为什么停了」 vocabulary 解码器（§3.3 provider 协议层）。
// 这个字段一直在线上（fixtures/providers/**/*.sse 逐字记着 end_turn / stop / STOP / tool_use），
// 但四个适配器只声明了类型、从不读它 ⇒ 被 max_tokens 拦腰砍断的一轮与答完的一轮
// 在事件流里长得一模一样，loop 据「有没有 tool_call」判定任务结束，于是截断＝成功。
import type { TurnStopMissingEvent, TurnTruncatedEvent } from "../events";

/** 归一化后的单轮收尾结局。 */
export type TurnOutcome =
  /** 模型自己认为答完了（或命中 stop_sequence）。 */
  | "completed"
  /** 本轮以工具调用收尾——不是终态，loop 会继续。 */
  | "tool_use"
  /** 输出预算到点，正文被拦腰砍断。 */
  | "output_budget"
  /** 内容策略拦停（拒绝 / 审查 / 安全）。 */
  | "content_blocked"
  /** 词表里没有：可能是新 provider，也可能上游自己加了值——不猜。 */
  | "unknown";

// 键一律小写：Anthropic/OpenAI 用 lower_snake，Gemini 用 UPPER_SNAKE，一家一个大小写体系，
// 不归一就得为每家维护两份表。
const OUTCOMES: Readonly<Record<string, TurnOutcome>> = {
  // 正常收尾
  end_turn: "completed", // anthropic
  stop_sequence: "completed", // anthropic：命中调用方给的停止序列，正文是完整的
  stop: "completed", // openai / glm
  // 工具调用
  tool_use: "tool_use", // anthropic
  tool_calls: "tool_use", // openai / glm
  function_call: "tool_use", // gemini 旧形态
  // 输出预算
  max_tokens: "output_budget", // anthropic
  length: "output_budget", // openai / glm
  // 内容策略
  refusal: "content_blocked", // anthropic
  content_filter: "content_blocked", // openai / glm
  safety: "content_blocked", // gemini
  blocklist: "content_blocked", // gemini
  prohibited_content: "content_blocked", // gemini
  recitation: "content_blocked", // gemini
  // `SPII`（敏感个人信息）—— 2026-12-10 修：这里原先写成 `spi`，而归一化会先小写
  // （`raw.trim().toLowerCase()`），`"SPII"` → `"spii"` 与 `"spi"` **永远不相等**
  // ⇒ 这条键没有任何上游能命中，真实被拦的一轮退化成 unknown（零证据）。
  spii: "content_blocked", // gemini
  image_safety: "content_blocked", // gemini
  language: "content_blocked", // gemini：不支持的语言，与 recitation 同族的内容面拦停
  // **故意不收录**（2026-12-10 说明缺口，不猜）：
  //  · `MALFORMED_FUNCTION_CALL`——模型想调工具但参数坏了。它不是内容策略拦停，把它归
  //    `content_blocked` 是把一种坏说成另一种坏（自造证据）。真正的代价是这一轮零 `tool_call`
  //    也零截断证据，loop 会当成「模型说完了」静默收束；要修得新开一类结局（会动
  //    TurnTruncation 联合类型与全部消费者），留案不在这一轮硬塞。
  //  · `OTHER`——名字本身就是「未分类」，归任何一种具体结局都是编。
};

/** 把 provider 原生停止原因解码成中立结局。缺失 / 非字符串 / 未收录 → "unknown"。 */
export function normalizeStopReason(raw: unknown): TurnOutcome {
  if (typeof raw !== "string") return "unknown";
  const key = raw.trim().toLowerCase();
  if (key === "") return "unknown";
  return OUTCOMES[key] ?? "unknown";
}

/** 「没说完就被收走」的两种（也是仅有两种）可判原因——turn_truncated 事件的 outcome 真身。 */
export type TurnTruncation = "output_budget" | "content_blocked";

/** 这一轮是不是「没说完就被收走」，是哪一种。
 *  tool_use 与 unknown 都返回 null：前者本来就还要继续，后者是「不知道」不是「知道它坏了」，
 *  把不知道说成坏就是自造证据。 */
export function truncationOf(raw: unknown): TurnTruncation | null {
  const o = normalizeStopReason(raw);
  return o === "output_budget" || o === "content_blocked" ? o : null;
}

/** 三个适配器共用的那一跳：把「停止原因」折成证据事件，正常收尾返回 null（不落、不多一个字节）。
 *  刻意收在这里而不让各家自己拼 payload——一份政策两份实现，其中一支迟早悄悄少做几件事
 *  （sidechat 与 worker 回传的输出扫描就是这么撞车的，见 worker-report.scanModelOutput）。 */
export function turnTruncatedEvent(
  callId: string,
  raw: unknown,
  outputTokens?: number | null,
): TurnTruncatedEvent | null {
  const outcome = truncationOf(raw);
  if (outcome === null || typeof raw !== "string") return null;
  // 第二支运行时是冗余的（truncationOf 已证明过），但 TS 不能穿过返回值收窄 raw，
  // 去掉它下面 raw.trim() 就不过编译——留着，别当重复守卫删。
  const tokens = asTokenCount(outputTokens);
  return {
    type: "turn_truncated",
    callId,
    outcome,
    // 存 trim 后的原文，不存未 trim 的线上值：查表只保证 trim+小写后的值在表内，
    // 原文可以带任意空白。大小写**故意保留**——max_tokens 与 MAX_TOKENS 是两家的不同观测。
    // 这条事件是模型可见文本（投影与摘要输入都会读它），不剪就等于把长度交给网关心情。
    stop_reason: raw.trim(),
    ...(tokens !== null ? { output_tokens: tokens } : {}),
  };
}

/** 第三个出口：流结束了，而**任何非空停止原因原文都没收到**（2026-10-13 第 471 页）。
 *
 *  为什么单开一扇而不并进 `turn_truncated`：后者是「知道它没说完」（有可判原因），
 *  而这一枚是「不知道它说没说」——模型自己收尾与上游静默掐流在事件流里此前**长得一模一样**
 *  （都零新事件），于是「叙述后停住」不可归因。把「不知道」折进「知道它坏了」是自造证据，
 *  折进「正常收尾」是掩盖；所以它自成一枚，且**只在源头缺失时落**：
 *  · 报到词表里的（stop/end_turn/tool_use/…）⇒ null（正常收尾）；
 *  · 报到篇幅/策略那两种的 ⇒ null（归 turn_truncated）；
 *  · 报了但词表认不得的 ⇒ null——那是「尺要补」，不是「缺席」，两个成因的修法不同；
 *  · 只有 undefined / null / 空串 / 非字符串 ⇒ 落事件。
 *  观测 only：不进模型上下文、不参与判定（同 surface_account 的口径）。 */
export function turnStopMissingEvent(
  callId: string,
  raw: unknown,
  outputTokens?: number | null,
): TurnStopMissingEvent | null {
  if (typeof raw === "string" && raw.trim() !== "") return null;
  const tokens = asTokenCount(outputTokens);
  return {
    type: "turn_stop_missing",
    callId,
    ...(tokens !== null ? { output_tokens: tokens } : {}),
  };
}

/** 线上 JSON 的数字字段没有编译期保证：`?? 0` 会把字符串原样放过（gemini 那行的 `+` 于是变拼接）。
 *  这个数会被拼进摘要输入的**散文行**（compaction.serializeConversation），非有限值等于让上游
 *  往滚动摘要里塞任意文本 ⇒ 宁可缺字段，也不存一个不能当数用的值。 */
function asTokenCount(v: number | null | undefined): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return null;
  return Math.floor(v);
}
