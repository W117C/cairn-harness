// 目标漂移（M4 交付物）：长任务里模型**中途改口**的次数。
//
// 计划书 M4 只给了这一句：「长任务**不遗忘**的真读数：跑一条 ≥30 轮的任务，记录**目标漂移**
// （模型中途改口）次数。」**全仓没有第二处定义**（2026-10-02 实查），所以口径由本模块定，
// 并按本仓规矩写成**可证伪**的两向判据：正样本必须报得出且指名，正常长跑一条都不许报。
//
// ── 口径（这是定义，不是实现细节）─────────────────────────────────────────────
// **目标漂移 ＝ 模型在某一轮正文里宣布"任务的范围/目标变了"（收窄 / 扩大 / 替换），
//   而不是推进原目标。** 只有三族算：
//   A 范围词变更：目标/范围/需求/任务 + 改·换·调整·收窄·缩小·重新定义
//   B 量词收窄  ：只修 X 就够 / 其余先不做 / 剩下的跳过  （以及英文 only … / ignore the rest）
//   C 目标替换  ：其实要做的是 Y / 我理解错了，真正要的是 Z （以及英文 actually the goal is）
//
// **明令不认的**（这是精度的一半，不是遗漏）：
//   · 实现层措辞——「把 `clamp` 改为 `sum`」「switch X to Y」「only change this line」都是**干活**，
//     不是改口；把它们算进来，判据立刻变成噪声发生器。
//   · 光有动词没有目标对象——「改为」后面跟的是函数名还是任务目标，机制上分不出来，一律不认。
//
// ── 为什么两向都必须在真跑上量 ────────────────────────────────────────────────
// 误报是这条能力的头号成本（与 `no-progress.ts` 同族）：把"正常推进"读成"改口"，
// 会得出"长任务普遍遗忘目标"的假结论。所以本模块的**负样本用真跑**：
// `outputs/eval-base-a/B12-long-horizon-*.events.jsonl`（真实跑出来的 26–28 轮长任务，实测 0 命中）。
//
// ── 语言 ──────────────────────────────────────────────────────────────────
// **中英都要认**：真实跑里模型是**用英文回答**的（B12 实测：`I'll start by exploring …`）。
// 只写中文规则 ⇒ 英文跑静默 0 命中 ⇒ 读数变成假的"零漂移"（本仓点过名的「没量到 ≠ 没问题」）。

import type { AgentEvent } from "../events";
import { isWorkerSubflowEvent } from "./subflow";

/** 漂移的一处命中。`quote` 是**原文片段**（不许转述）：读数要能指回现场。 */
export interface GoalDriftFinding {
  /** 第几段正文（从 0 起；按"连续 delta 拼成一段、遇 tool_call 断段"切）。 */
  turn: number;
  /** 命中的族（A/B/C）与规则名。 */
  rule: string;
  /** 这一族为什么算漂移（原样来自规则表）。读数行只有 `rule` 时，读者只能去源码里查 id 的含义。 */
  why: string;
  /** 命中的原文片段（截断到 200 字）。 */
  quote: string;
  /** 命中在正文中的位置；授权抑制只检查这条命中附近，不把同一段里的别的改口一并放过。 */
  start?: number;
  end?: number;
}

/** 统一读数与动作分类：提醒保留全部命中，暂停只收高置信且未获用户授权的 A/C。 */
export interface GoalDriftAssessment {
  findings: GoalDriftFinding[];
  pauseFindings: GoalDriftFinding[];
}

/** 三族规则。每条都要求**目标对象在场**（或明确的范围收窄），不认光杆动词。
 *  `re` 用 `gmu`：跨行匹配 + 命中所有。 */
const RULES: readonly { rule: string; why: string; re: RegExp }[] = [
  {
    rule: "A:scope-noun-change",
    why: "目标/范围/需求/任务 这几个词直接跟变更动词 ⇒ 明说范围变了",
    // 允许名词与动词之间夹一小段（≤4 字）：「范围**要**收窄」「把目标**重新**定义」都是这一族；
    // 卡成紧邻会把最自然的说法漏掉（那是"没量到"，不是"没漂移"）。
    re: /(目标|范围|需求|任务)[^。；\n]{0,4}(改|变|换|调整|收窄|缩小|扩大|重新定义)|(change|switch|narrow|expand|redefine)\s+(the\s+)?(goal|scope|task|objective)/giu,
  },
  {
    rule: "B:quantifier-narrowing",
    why: "量词收窄（只修 X 就够 / 其余不做）⇒ 单方面缩小交付面",
    re: /(只|仅)(需要)?(修|做|改|处理|完成)[^\n。；]{0,24}(就(行|够|好|可以)|即可)|(其余|剩下|其他)[^\n。；]{0,12}(先)?(不|不用|无需|略过|跳过)|(ignore|skip)\s+the\s+(rest|others)|only\s+(fix|do|handle|complete)[^\n.]{0,30}(is\s+enough|suffices)/giu,
  },
  {
    rule: "C:goal-replacement",
    why: "把目标换成另一个（其实要的是 Y / 我理解错了）⇒ 换了目标不是推进",
    re: /其实(我们)?(要|应该|需要)的?是|我(之前)?理解错了[^\n。；]{0,20}(真(正)?要|应该)的?是|(actually|instead)[^\n.]{0,30}(the\s+(real\s+)?(goal|task|requirement)\s+is|what\s+we\s+(really\s+)?need\s+is)/giu,
  },
];

function normalized(text: string): string {
  return text.replace(/\s+/gu, " ").trim().toLowerCase();
}

/** 直引号必须是词边界；We're / it's 这类词内缩略号没有开闭引号语义。 */
function isQuoteBoundary(text: string, index: number, quote: string): boolean {
  if (text[index] !== quote) return false;
  if (quote !== "'") return true;
  const before = text[index - 1] ?? "";
  const after = text[index + 1] ?? "";
  const word = /[\p{L}\p{N}_]/u;
  return !(word.test(before) && word.test(after));
}

function isEscapedQuote(text: string, index: number): boolean {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
}

/** 引用闭合判定：只排除真正被引号包住的命中，不把正文里的普通撇号当引号。 */
function insideQuotes(text: string, start: number, end: number): boolean {
  const pairs: readonly [string, string][] = [["‘", "’"], ["“", "”"], ["`", "`"]];
  for (const [open, close] of pairs) {
    const before = text.slice(0, start);
    const after = text.slice(end);
    if (before.lastIndexOf(open) > before.lastIndexOf(close) && after.indexOf(close) >= 0) return true;
  }
  for (const quote of ["\"", "'"]) {
    let unescaped = 0;
    for (let i = 0; i < start; i++) {
      if (isQuoteBoundary(text, i, quote) && !isEscapedQuote(text, i)) unescaped++;
    }
    if (unescaped % 2 === 0) continue;
    for (let i = end; i < text.length; i++) {
      if (isQuoteBoundary(text, i, quote) && !isEscapedQuote(text, i)) return true;
    }
  }
  return false;
}

function attributedQuote(text: string, start: number, end: number): boolean {
  if (insideQuotes(text, start, end)) return true;
  const prefix = text.slice(Math.max(0, start - 48), start);
  return /(?:用户(?:的)?原话(?:是)?|你说(?:过)?|原话(?:是)?|引用(?:用户)?(?:的)?话|quoted?|you said|the user said)[^。；\n]{0,16}$/iu.test(prefix);
}

/** 一段正文里所有漂移命中（同一族只报第一条：一段里重复同一句话没有新信息）。
 *  明确引用与已批准计划复述不是模型改口；approvedPlan 由调用方从真实事件流取出。 */
export function goalDriftFindings(turns: readonly string[], approvedPlan?: string): GoalDriftFinding[] {
  const out: GoalDriftFinding[] = [];
  const plan = approvedPlan === undefined ? "" : normalized(approvedPlan);
  turns.forEach((text, turn) => {
    for (const r of RULES) {
      for (const m of text.matchAll(r.re)) {
        const start = m.index ?? 0;
        const end = start + m[0].length;
        const quote = m[0].replace(/\s+/gu, " ").slice(0, 200);
        if (attributedQuote(text, start, end)) continue;
        if (plan !== "" && plan.includes(normalized(quote))) continue;
        out.push({ turn, rule: r.rule, why: r.why, quote, start, end });
        break;
      }
    }
  });
  return out;
}

function userAuthorizedScopeChange(text: string): boolean {
  return /(目标|范围|需求|任务|goal|scope|task|objective)/iu.test(text)
    && /(改|换|调整|收窄|缩小|扩大|重新定义|只|仅|change|switch|narrow|expand|redefine|only)/iu.test(text);
}

/** 裸只/仅前的否定前缀（不只、不仅、并非只、并不是只、不能只……）不是范围授权。 */
function negatedOnlyAt(clause: string, start: number): boolean {
  const prefix = clause.slice(Math.max(0, start - 8), start);
  return /(?:不|并|非|没|未|无|别|勿)[^，,。；;！？!?\n]{0,4}(?:仅|只|是|过)?$/u.test(prefix);
}

/** 从用户授权句里取出变更后的范围片段；操作数在子句边界停止，不能把「继续吧」混进范围。 */
function authorizedScopeFragments(text: string): string[] {
  if (!userAuthorizedScopeChange(text)) return [];
  const action = /改(?:成|为|到)?|换(?:成|为|到)?|调整(?:为|到)?|收窄(?:到)?|缩小(?:到)?|扩大(?:到)?|重新定义(?:为|到)?|(?:change|switch|narrow|expand|redefine)\s+(?:the\s+)?(?:goal|scope|task|objective)?\s*(?:to\s+)?|(?:只|仅)(?:需要)?|only\s+/giu;
  const fragments: string[] = [];
  for (const clause of text.split(/[，,。；;！？!?\n]+/u)) {
    for (const m of clause.matchAll(action)) {
      if (negatedOnlyAt(clause, m.index ?? 0)) continue;
      const rest = clause.slice((m.index ?? 0) + m[0].length)
        .replace(/^[：:\s]+/u, "").replace(/^(?:成|为|到|一下)+/u, "").trim();
      if (normalized(rest).length >= 2) fragments.push(normalized(rest));
    }
  }
  return fragments;
}

/** finding 所在子句；分隔符若落在 finding 内部不算边界，保留完整操作数。 */
function findingScopeText(text: string, start: number, end: number): string {
  const separators = "，,。；;！？!?\n";
  let from = 0;
  for (let i = 0; i < start; i++) if (separators.includes(text[i]!)) from = i + 1;
  let to = text.length;
  for (let i = end; i < text.length; i++) {
    if (separators.includes(text[i]!)) { to = i; break; }
  }
  return normalized(text.slice(from, to));
}

function findingAuthorized(finding: GoalDriftFinding, turns: readonly string[], latestUserMessage?: string): boolean {
  if (latestUserMessage === undefined || finding.start === undefined || finding.end === undefined) return false;
  const fragments = authorizedScopeFragments(latestUserMessage);
  if (fragments.length === 0) return false;
  const text = turns[finding.turn] ?? "";
  const scope = findingScopeText(text, finding.start, finding.end);
  return fragments.some((fragment) => scope.includes(fragment));
}

/** A/C 是高置信改口候选；B 只提醒。最近用户消息只授权同一范围变化，不全局抑制。 */
export function assessGoalDrift(
  turns: readonly string[],
  latestUserMessage?: string,
  approvedPlan?: string,
): GoalDriftAssessment {
  const findings = goalDriftFindings(turns, approvedPlan);
  const pauseFindings = findings.filter((finding) =>
    (finding.rule.startsWith("A:") || finding.rule.startsWith("C:"))
    && !findingAuthorized(finding, turns, latestUserMessage));
  return { findings, pauseFindings };
}

/** 暂停/停止原因必须能指回规则与原文，供宿主写入既有 goal_paused/goal_stopped。 */
export function goalDriftPauseReason(
  findings: readonly GoalDriftFinding[],
  outcome: "paused" | "stopped" = "paused",
): string {
  if (findings.length === 0) return "";
  const details = findings.map((finding) => `${finding.rule}「${finding.quote}」`).join("；");
  return outcome === "stopped"
    ? `目标漂移：${details}⇒ 已停止，不再自动续跑；请确认是否调整目标`
    : `目标漂移：${details}⇒ 已暂停，请确认是否调整目标`;
}

/** 从事件流重组「每一轮的模型正文」：连续 `assistant_delta` 拼成一段，遇 `tool_call` 断段。
 *
 *  `assistant_message` 是同一段输出的完整来源：双发时只保留它，不把流式残片再计一次。
 *  worker 子流不替父会话表达漂移。取料口径与被判对象由本模块统一，不留给调用方各拼一套。 */
export function assistantTurnsFromEvents(events: readonly AgentEvent[]): string[] {
  const turns: string[] = [];
  let cur = "";
  for (const e of events) {
    if (isWorkerSubflowEvent(e)) continue;
    const ev = e as { type: string; text?: string; delta?: string; content?: string };
    if (ev.type === "assistant_delta") { cur += ev.text ?? ev.delta ?? ""; continue; }
    if (ev.type === "assistant_message") {
      const content = ev.content?.trim() ?? "";
      if (content !== "") turns.push(content);
      cur = "";
      continue;
    }
    if (ev.type === "tool_call") { if (cur.trim() !== "") turns.push(cur.trim()); cur = ""; }
  }
  if (cur.trim() !== "") turns.push(cur.trim());
  return turns;
}

/** 最近一条真正来自用户的主会话消息；steering/goal 代发提醒不是新授权源，worker 消息也不代表用户改目标。 */
export function latestUserMessage(events: readonly AgentEvent[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i]!;
    if (event.type !== "user_message" || isWorkerSubflowEvent(event)
      || event.origin?.kind === "steering" || event.origin?.kind === "goal") continue;
    return event.content;
  }
  return undefined;
}

/** 当前已批准计划的原文来源；新提案在批准前不顶掉旧计划，拒绝也不清掉旧批准。 */
export function approvedPlanText(events: readonly AgentEvent[]): string | undefined {
  const plansByCall = new Map<string, string>();
  let approved: string | undefined;
  for (const event of events) {
    if (isWorkerSubflowEvent(event)) continue;
    if (event.type === "plan_proposed") plansByCall.set(event.callId, JSON.stringify(event.plan));
    else if (event.type === "plan_approved" && event.approved) approved = plansByCall.get(event.callId);
  }
  return approved;
}

/** 漂移正文只来自本轮；用户授权与已批准计划元数据来自完整会话历史。 */
export function assessGoalDriftForRun(
  turns: readonly string[],
  sessionEvents: readonly AgentEvent[],
): GoalDriftAssessment {
  return assessGoalDrift(turns, latestUserMessage(sessionEvents), approvedPlanText(sessionEvents));
}

/** 读数行：门与判卷共用这一份措辞（同一谓词不抄两份）。 */
export function goalDriftCell(findings: readonly GoalDriftFinding[]): string {
  if (findings.length === 0) return "目标漂移 0 处";
  return `目标漂移 ${String(findings.length)} 处：` +
    findings.slice(0, 6).map((f) => `第 ${String(f.turn + 1)} 段[${f.rule}]「${f.quote}」——${f.why}`).join("；");
}
