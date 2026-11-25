// goal 模式的数据面：入参收窄 / 续跑判据 / 每轮提醒块 / 从事件流投影当前目标态。
// 全部纯函数（零 I/O、不 import electron）——「什么时候该停」是唯一会被真模型行为绕过去的那一步，
// 它必须能在没有进程、没有密钥的环境里被逐条判卷；且「价格算不出来」绝不允许被读成「还没花钱」
// （本仓点名的「把不可知记成免费」）。
// 完成判据不自造：直接吃 worker-report 的四态（verified/failed/stale/absent），
// 主会话、worker、级联三处说的必须是同一件事，否则又是一份第二事实源。
import type { AgentEvent, WorkerEvidence } from "../events";
import { clampToTokenBudget } from "./text-budget";
import { hasWorkerAttribution } from "./context";
import { hasSessionWrites, workerVerificationEvidence } from "./worker-report";
import { GOAL_TURN_CAP_DEFAULT, GOAL_TURN_CAP_MAX, GOAL_TURN_CAP_MIN, traceGoal } from "./goal-trace";
import { bucketsSpendUsd, priceForModel, roundUsd } from "./orchestrator-join";
import type { GoalSpec } from "./goal-trace";
import { isRecord } from "../is-record";

// GoalSpec 与轮次帽的定义挪进了 goal-trace.ts（渲染层要用同一份 reduce 与同一份数，但不能
// import 本文件的 worker-report 链）。在这里再导出一次：既有 importer 与验收脚本零改动。
export type { GoalSpec };
export { GOAL_TURN_CAP_DEFAULT, GOAL_TURN_CAP_MAX, GOAL_TURN_CAP_MIN };

/** 提醒块里目标原文的帽：目标是锚点不是正文，超了就截断（全文在 `goal_set` 事件里，不靠这块携带）。 */
const GOAL_OBJECTIVE_TOKEN_CAP = 400;
/** 整块帽。这块**每轮重送** ⇒ 整会话付 maxTurns 次，所以按"最坏 8 倍"估：帽值本身就是成本上限。 */
export const GOAL_REMINDER_TOKEN_CAP = 700;
/** 读数含未标定占位价时的固定说法：判卷与文案共用一份，避免各抄一遍。 */
export const UNCALIBRATED_UPPER_BOUND_NOTE = "未标定上界";

export interface GoalParseResult {
  spec: GoalSpec | null;
  errors: string[];
  /** 被钳制/改写的字段逐条点名——静默收下越界输入等于把用户设的预算改掉还不说。 */
  clamped: string[];
}

export type GoalCostCompleteness = "complete" | "upper-bound" | "unknown";

export interface GoalSpendReadout {
  spentUsd: number | null;
  unbookedWorkers: number;
  priceCalibrated: boolean;
  costCompleteness: GoalCostCompleteness;
}

export interface GoalDecisionInput {
  /** 已完成的 run 轮数（≥1）。 */
  turn: number;
  spec: GoalSpec;
  /** 已花美元；**null = 价格不可知**（不是 0，也不是"没花钱"）。 */
  spentUsd: number | null;
  /** false = 这笔读数含有未标定行的占位价 ⇒ 它是上界，不是实付（缺省 true）。 */
  priceCalibrated?: boolean;
  /** 成本口径；缺省时按 spentUsd / priceCalibrated 保守推导。 */
  costCompleteness?: GoalCostCompleteness;
  /** 已 spawn 但尚无终态回执的 worker 数；它们的成本尚未入账。 */
  unbookedWorkers?: number;
  evidence: WorkerEvidence;
  /** 本会话写过盘吗（write_file/edit_file 成功过）。 */
  wrote: boolean;
  /** **收尾那一轮**是被收走的（输出预算/内容策略），还是模型自己说完了。
   *  缺了它，「被 max_tokens 砍断」与「模型宣称done」在判据里是同一个形状。 */
  truncated: boolean;
}

/** `note` = 这一决策的人类可读解释（审计/测试面，逐轮都带）；`hint` = **要替模型改掉的那句话**：
 *  默认续跑块教模型「针对上一轮的红字继续」，而被收走的那一轮根本没有红字——那种轮次不给 hint，
 *  教的就是错的方向。给了 hint 是**替换**那一子句而不是追加一行：两种说法同时在场只会互相打脸。 */
export type GoalStop =
  | { kind: "done" }
  | { kind: "continue"; note: string; hint?: string }
  | { kind: "pause"; reason: string }
  | { kind: "stop"; reason: string };

/** 证据态的措辞表。**导出是为了让取料面能枚举这一族**（`prompt-surface-check` 逐态渲染续跑提醒）——
 *  在别处再抄一份四元素名单就是第二份副本，加一态就会漂（第十三族）。 */
export const EVIDENCE_TEXT: Record<WorkerEvidence, string> = {
  verified: "verified（验证通过且没被后续写入作废）",
  stale: "stale（验过之后又写了盘 ⇒ 那份绿证据已作废，要重新 verify 才算）",
  failed: "failed（最近一次验证未通过）",
  absent: "absent（从头到尾没有验证记录）",
};

const usd = (n: number): string => "$" + n.toFixed(4);

/** 边界一律 fail-visible：形状不对就整条拒收并点名，不给"半个目标"跑起来的机会。 */
export function parseGoalSpec(raw: unknown): GoalParseResult {
  const errors: string[] = [];
  const clamped: string[] = [];
  if (!isRecord(raw)) {
    return { spec: null, errors: ["goal 必须是一个对象（objective / maxTurns / maxUsd）"], clamped };
  }

  const objective = typeof raw.objective === "string" ? raw.objective.trim() : "";
  if (objective === "") errors.push("objective 必须是非空字符串（给了空目标就等于让 agent 自己猜要干什么）");

  let maxTurns = GOAL_TURN_CAP_DEFAULT;
  if (typeof raw.maxTurns === "number" && Number.isFinite(raw.maxTurns)) {
    maxTurns = Math.floor(raw.maxTurns);
    if (maxTurns < GOAL_TURN_CAP_MIN) {
      clamped.push("轮次上限低于 " + String(GOAL_TURN_CAP_MIN) + " ⇒ 钳到 " + String(GOAL_TURN_CAP_MIN) + "（实得 " + String(raw.maxTurns) + "）");
      maxTurns = GOAL_TURN_CAP_MIN;
    } else if (maxTurns > GOAL_TURN_CAP_MAX) {
      clamped.push("轮次上限高于 " + String(GOAL_TURN_CAP_MAX) + " ⇒ 钳到 " + String(GOAL_TURN_CAP_MAX) + "（实得 " + String(raw.maxTurns) + "）");
      maxTurns = GOAL_TURN_CAP_MAX;
    }
  } else if (raw.maxTurns !== undefined) {
    clamped.push("轮次上限不是有限数 ⇒ 用缺省 " + String(GOAL_TURN_CAP_DEFAULT) + "（实得 " + String(raw.maxTurns) + "）");
  }

  let maxUsd = 0;
  if (raw.maxUsd !== undefined) {
    if (typeof raw.maxUsd !== "number" || !Number.isFinite(raw.maxUsd) || raw.maxUsd < 0) {
      errors.push("maxUsd 必须是有限非负数（0 表示关闭美元闸）");
    } else {
      maxUsd = raw.maxUsd;
    }
  }

  if (errors.length > 0) return { spec: null, errors, clamped };
  return { spec: { objective, maxTurns, maxUsd }, errors, clamped };
}

/** 续跑判据。次序即优先级：先认「已达成」，再认「轮次用尽」，再认成本闸，最后才问要不要再来一轮。
 *  done 只由绿证据成立——散文自述不算数（顶尖与普通差在「能证明代码真的能跑」）。 */
export function goalStopDecision(input: GoalDecisionInput): GoalStop {
  const { turn, spec, spentUsd, evidence, wrote, truncated } = input;
  const priceCalibrated = input.priceCalibrated !== false;
  // 调用方即使误报 complete，只要金额本身不可知就必须保守暂停；unknown 不是 $0。
  const costCompleteness = spentUsd === null
    ? "unknown"
    : input.costCompleteness ?? (priceCalibrated ? "complete" : "upper-bound");

  if (evidence === "verified") return { kind: "done" };

  if (turn >= spec.maxTurns) {
    return {
      kind: "stop",
      reason:
        "轮次上限 " + String(spec.maxTurns) + " 已用尽而目标未达成（证据 " + evidence + "）⇒ 停在这里，把剩余部分交回用户或换个目标",
    };
  }

  if (spec.maxUsd > 0) {
    const pending = input.unbookedWorkers ?? 0;
    if (costCompleteness === "unknown") {
      return { kind: "pause", reason: "成本不完整：无法证明当前花费低于美元上限，自动续跑已暂停" };
    }
    if (pending > 0) {
      return { kind: "pause", reason: `尚有 ${String(pending)} 个 worker 成本未入账，自动续跑已暂停` };
    }
    if (spentUsd !== null && spentUsd >= spec.maxUsd) {
      const qualification = priceCalibrated && costCompleteness !== "upper-bound"
        ? ""
        : `，含${UNCALIBRATED_UPPER_BOUND_NOTE}，不是实付`;
      return { kind: "pause", reason: `美元上限 ${usd(spec.maxUsd)} 已达到（当前读数 ${usd(spentUsd)}${qualification}），自动续跑已暂停` };
    }
  }

  if (evidence === "absent" && !wrote) {
    // 「没写盘也没证据」有两种完全不同的成因，而旧判据只看形状不看原因：
    // 模型自己说完了 → 续跑确实白花钱；**上一轮被输出预算砍断** → 它根本没说完了，
    // 此时停是把「被打断」擦成「没产出」。轮次闸与美元闸都在本分支之前判过，
    // 所以这一支 continue 不可能造成无界花费。
    if (truncated) {
      return {
        kind: "continue",
        note: "上一轮是被收走的（输出预算/内容策略），不是模型宣布完成 ⇒ 先让它把这一轮说完",
        hint: "上一轮没写完就被收走（没有红字，也没有验证）⇒ 从断点接着写完它，先别开新方向",
      };
    }
    return {
      kind: "stop",
      reason:
        "没有写过任何文件、也没有任何验证证据 ⇒ 这个目标没有可验证的产出，自动续跑只会白花钱；纯问答/查代码类目标请关掉 goal 模式",
    };
  }

  return { kind: "continue", note: "证据 " + EVIDENCE_TEXT[evidence] + "；" + budgetLine(spec, spentUsd, priceCalibrated, costCompleteness) + "；第 " + String(turn) + "/" + String(spec.maxTurns) + " 轮" };
}

/** 收尾那一轮是不是「没说完就被收走」。
 *  从流尾往回走，第一个**内容事件**决定答案：截断事件本身 → 是；模型正文/工具调用/新一轮提问 → 否。
 *  只认主 loop 的截断（`agent_id` 在场的是 worker 子流，父目标不替 worker 的轮次表态，§4.4.4）。
 *  usage / session_meta / verify_result 等纯计量与纯证据事件继续往回找——自动验证拍就落在截断之后，
 *  把它当「新内容」会让这条判据在最该 continue 的那一格失灵。 */
export function lastTurnWasTruncated(events: AgentEvent[]): boolean {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === "turn_truncated") return e.agent_id === undefined;
    if (
      e.type === "assistant_message" || e.type === "assistant_delta" ||
      e.type === "tool_call" || e.type === "user_message"
    ) {
      return false;
    }
  }
  return false;
}

/** 钱的一句话：没设闸 / 成本未知 / 价格不可知 / 正常读数，四种分开说。**未知那一支必须自己出现**，
 *  否则"没提美元"会被读成"还没花"，已知子集也会被冒充实付。 */
function budgetLine(
  spec: GoalSpec,
  spentUsd: number | null,
  priceCalibrated = true,
  costCompleteness: GoalCostCompleteness = spentUsd === null ? "unknown" : priceCalibrated ? "complete" : "upper-bound",
): string {
  if (spec.maxUsd <= 0) return "美元闸未设（只按轮次闸停）";
  if (spentUsd === null) costCompleteness = "unknown";
  if (costCompleteness === "unknown") {
    if (spentUsd === null) return "已知花费未知，另有未知成本未计入，美元上限 " + usd(spec.maxUsd);
    return "已知花费 ≥ " + usd(spentUsd) + "，另有未知成本未计入，美元上限 " + usd(spec.maxUsd);
  }
  if (spentUsd === null) return "花费价格未知 ⇒ 美元闸本次不生效（不把不可知记成免费），只按轮次闸停";
  const calibrated = priceCalibrated && costCompleteness !== "upper-bound";
  return "已花 " + usd(spentUsd) + (calibrated ? "" : "（含" + UNCALIBRATED_UPPER_BOUND_NOTE + "，不是实付）") + "，美元上限 " + usd(spec.maxUsd);
}

/** 块里那句「下一步该干什么」按**证据态**给，不写死一句。
 *  原先只有一句「红字逐条已在上下文里，对着它继续」——那是 `failed` 的话：
 *  `absent` 从没跑过验证（根本没有红字可对着），`stale` 是绿证据过期（同样没有红字），
 *  两种情况下教模型「对着红字改」都是把它指向不存在的东西，而 goal 模式最缺的恰恰是
 *  「去拿证据」这一步（顶尖与普通差在能证明代码真的能跑）。 */
const FOLLOW: Record<WorkerEvidence, string> = {
  verified: "上一轮验证已通过 ⇒ 这一轮只该收束，别再往目标里加东西",
  stale: "验过之后又写了盘 ⇒ 那份绿证据已作废，本轮针对新改动重跑一次验证，确保无次生破坏",
  failed: "红字逐条已在上一轮上下文里，直接针对它继续：先定位根因假设，针对机理修复后重跑 verify，切忌盲目掩盖报错；不要重述已经完成的部分",
  absent: "这个目标至今没有任何验证记录 ⇒ 本轮先把验证跑起来拿到基线证据，别在没跑过测试的情况下盲目加东西",
};

/** 每个续跑轮起点注入的块：目标 + 第几轮 + 上一轮证据态 + 预算口径 + 收束条件。
 *  红字的**逐条输出**不重复携带——#17 的回流通道已经把它送进上下文了，这里再抄一份就是双份付费。
 *  `hint` 由 goalStopDecision 给出时**替换**证据态那句默认指令（不是另起一行）：
 *  本轮没有红字、只有一段被收走的正文时，默认那句会把模型指向不存在的东西。 */
export function goalReminder(
  spec: GoalSpec,
  turn: number,
  spentUsd: number | null,
  evidence: WorkerEvidence,
  hint?: string,
  /** 窗口里还没到终态的 worker 数：它们的钱要等回执才入账 ⇒ 本拍这个数**偏小**。
   *  不写出来的话，下一轮数字突然跳升会被模型（和人）读成"上一轮什么都没花"。0 = 不提。 */
  pendingWorkerSpend = 0,
  /** false = 读数含未标定占位价 ⇒ 提醒里必须写成「上界」，不能读成实付。 */
  priceCalibrated = true,
  /** 成本完整性；unknown 的已知金额只能写成下界，不能冒充实付。 */
  costCompleteness: GoalCostCompleteness = spentUsd === null ? "unknown" : priceCalibrated ? "complete" : "upper-bound",
): string {
  const lag = pendingWorkerSpend > 0
    ? "（另有 " + String(pendingWorkerSpend) + " 个 worker 的花费要等终态回执才入账，本拍未计）"
    : "";
  const body =
    "[goal 续跑 第 " + String(turn) + "/" + String(spec.maxTurns) + " 轮] 目标：" +
    clampToTokenBudget(spec.objective, GOAL_OBJECTIVE_TOKEN_CAP, "目标") +
    "\n上一轮终态：证据 " + EVIDENCE_TEXT[evidence] +
    "（" + (hint ?? FOLLOW[evidence]) + "）。" +
    "\n预算：" + budgetLine(spec, spentUsd, priceCalibrated, costCompleteness) + lag + "；轮次上限 " + String(spec.maxTurns) + "。" +
    "\n收束条件：只有 verify 通过且之后不再写盘才算完成；认为已达成就调用 verify 拿绿证据再收束。";
  return clampToTokenBudget(body, GOAL_REMINDER_TOKEN_CAP, "goal 提醒");
}

export interface GoalView {
  spec: GoalSpec;
  /** 已发生的 run 轮数（含本轮）：1 + 该 `goal_set` 之后 origin.kind==="goal" 的续跑轮数。
   *  人手发的下一条消息**不**计入——那是人在接管，不是 agent 自己烧的一轮。 */
  turn: number;
  evidence: WorkerEvidence;
  wrote: boolean;
  /** 收尾那一轮是被收走的还是说完了（与 goalStopDecision 的 truncated 同源，同一个函数算）。 */
  truncated: boolean;
  /** 已停下来的原因（`goal_stopped` 原文）；null = 还没停。 */
  stopped: string | null;
  /** 已挂起的理由（`goal_paused` 原文）；null = 没挂起。与 `stopped` 分开：
   *  挂起只停自动续跑、可恢复；停止是终态（用户再发一条也不复活）。 */
  paused: string | null;
  /** **本目标窗口内**（与证据/写盘同一段）的累计 token。美元闸必须量这个，不能量整段会话：
   *  设 $0.5 上限之前会话已经花掉 $0.6 是常事，按全会话算会"第一轮就以已花 $0.6000 停下"，
   *  把用户设的闸变成随机数（审查 C2：闸与其余 goal 量不同轴）。 */
  usage: { inputTokens: number; outputTokens: number };
  /** 上面那个 `usage` 的**取材窗口**（同一刀 slice，不留第二份切法）。
   *  美元闸要按桶分别计价（主会话一档、每个 worker 一档），只给累计 token 就只能把两半混着乘，
   *  那正是 2026-09-23 修掉的"闸与回执分叉"。 */
  window: readonly AgentEvent[];
}

/** 会话当前目标态：一律从事件流重算，live 与 replay 同一份函数（不变量 2：不写第二份会话态）。
 *  证据、「有没有写过盘」与「花了多少 token」只看**最后一条 goal_set 之后**的那段——上一段工作里的
 *  绿证据不能替新目标宣布达成，上一段花的钱也不能替新目标触发美元闸。
 *  设/轮次/停止三项走 goal-trace（渲染层芯片用的是同一个函数）。 */
export function projectGoal(events: AgentEvent[]): GoalView | null {
  const trace = traceGoal(events);
  if (trace === null) return null;
  const window = events.slice(trace.at + 1);
  // 证据只认**父流**那一拍：worker 的 verify_result 带 agent_id 落进同一份 JSONL，不滤就等于
  // 让 worker 替父会话宣布 verified——而父会话此后可能一个字都没验过（能力 5 最忌的假绿）。
  // 同一条归因谓词四处消费者都在用（context 投影／tool-choice 销账／prune／compaction），
  // 这一处是漏的那一支；`wrote` 刻意仍看合并面：worker 真写过盘就不许把目标判成「压根没产出」，
  // 那是反方向的假阴。worker 自己那份证据走 orchestrator 那条（吃未装饰的 w.events），不经这里。
  const parentWindow = window.filter((e) => !hasWorkerAttribution(e));
  return {
    spec: trace.spec,
    turn: trace.turn,
    evidence: workerVerificationEvidence(parentWindow),
    wrote: hasSessionWrites(window),
    truncated: lastTurnWasTruncated(window),
    stopped: trace.stopped,
    paused: trace.paused,
    usage: sumWindowUsage(window),
    window,
  };
}

/** 目标窗口的花费读数（美元闸的输入）。
 *  主会话那一段按**会话那一档**折；worker 那一段**只用它终态回执里已入账的表价**
 *  （`agent_result.artifacts.spent_usd`），绝不再按会话档位估 —— worker 可以跑在别的档上
 *  （本仓价表 flash/standard/strong 对同一份用量差 40 倍），一乘就和同一屏上那条
 *  「这份交付花了多少钱」的回执分叉。2026-09-23 实测：会话成本闸正是这样比实付晚几十倍才触发的。
 *  代价写清楚：worker 的钱在**终态**才落账 ⇒ 在途那一段本拍不计（`unbookedWorkers` 报出来，
 *  由提醒块说"可能晚一步"）；已结算 worker 有用量却没有有效花费时，整体口径标成 `unknown`，
 *  已知子集仍保留，但绝不当成完整成本。`spentUsd === null` 只留给「主会话价不可知 且 一笔 worker 钱都没入账」：
 *  不可知不当免费，也不当 0。 */
export function goalWindowSpend(
  window: readonly AgentEvent[],
  sessionPriceModel: string,
): GoalSpendReadout {
  let mainIn = 0;
  let mainOut = 0;
  let mainUsageObserved = false;
  let mainActivityObserved = false;
  let booked = 0;
  let costCompleteness: GoalCostCompleteness = "complete";
  const spawnedIds: string[] = [];
  const settledIds = new Set<string>();
  const usedWorkerIds = new Set<string>();
  for (const e of window) {
    if (e.type === "usage") {
      if (!hasWorkerAttribution(e)) {
        mainUsageObserved = true;
        mainIn += e.inputTokens;
        mainOut += e.outputTokens;
      } else {
        usedWorkerIds.add(e.agent_id);
      }
    } else if (!hasWorkerAttribution(e) && (
      e.type === "assistant_delta" || e.type === "assistant_message"
      || e.type === "tool_call" || e.type === "tool_result" || e.type === "turn_truncated"
    )) {
      mainActivityObserved = true;
    } else if (e.type === "agent_spawned") {
      spawnedIds.push(e.agent_id);
    } else if (e.type === "agent_result") {
      settledIds.add(e.agent_id);
      const s = e.artifacts?.spent_usd;
      const validSpend = typeof s === "number" && Number.isFinite(s) && s >= 0;
      // worker 回执自报标定态；旧日志/缺字段按「未标定」处理（宁可标上界，不冒充实付）。
      if (e.artifacts?.price_calibrated !== true && costCompleteness !== "unknown") costCompleteness = "upper-bound";
      if (validSpend) {
        booked += s;
      } else if (usedWorkerIds.has(e.agent_id) || e.usage.inputTokens + e.usage.outputTokens > 0) {
        // 已结算且确实用过 token，却没有有限非负花费 ⇒ 已知金额只是子集，不能标成完整。
        costCompleteness = "unknown";
      }
    }
  }
  let mainUsd: number | null = 0;
  if (mainIn + mainOut > 0) {
    const r = bucketsSpendUsd([{ usage: { inputTokens: mainIn, outputTokens: mainOut }, price: priceForModel(sessionPriceModel) }]);
    mainUsd = r === null ? null : r.usd;
    if (r === null) costCompleteness = "unknown";
    else if (!r.calibrated && costCompleteness !== "unknown") costCompleteness = "upper-bound";
  }
  // 有用量事件才有权宣称真零；模型已经活动过却完全缺 usage ⇒ 未知，不能报 complete $0。
  if (mainActivityObserved && !mainUsageObserved) {
    mainUsd = null;
    costCompleteness = "unknown";
  }
  const unbookedWorkers = spawnedIds.filter((id) => !settledIds.has(id)).length;
  const priceCalibrated = costCompleteness === "complete";
  if (mainUsd === null && booked === 0) return { spentUsd: null, unbookedWorkers, priceCalibrated, costCompleteness };
  return { spentUsd: roundUsd((mainUsd ?? 0) + booked), unbookedWorkers, priceCalibrated, costCompleteness };
}

/** 窗口累计 token（从 `usage` 事件重算，不留第二份账）。provider 没上报 ⇒ 0/0，
 *  价格闸自然算不出 ⇒ 由 goalStopDecision 暂停并明写成本不完整，而不是当成没花钱。 */
function sumWindowUsage(events: AgentEvent[]): { inputTokens: number; outputTokens: number } {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const e of events) {
    if (e.type === "usage") {
      inputTokens += e.inputTokens;
      outputTokens += e.outputTokens;
    }
  }
  return { inputTokens, outputTokens };
}
