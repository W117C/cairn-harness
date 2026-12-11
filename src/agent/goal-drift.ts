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
import { hasWorkerAttribution } from "./context";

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

/** 一段正文里所有漂移命中（同一族只报第一条：一段里重复同一句话没有新信息）。 */
export function goalDriftFindings(turns: readonly string[]): GoalDriftFinding[] {
  const out: GoalDriftFinding[] = [];
  turns.forEach((text, turn) => {
    for (const r of RULES) {
      const m = text.match(r.re);
      if (m === null) continue;
      out.push({ turn, rule: r.rule, why: r.why, quote: m[0].replace(/\s+/gu, " ").slice(0, 200) });
    }
  });
  return out;
}

/** 一个模型请求的正文。存在完整消息时，增量只是该消息的传输过程。 */
export function createAssistantTurnText() {
  let delta = "";
  let message: string | undefined;
  return {
    append(event: AgentEvent): void {
      if (event.type === "assistant_delta") {
        delta += event.text ?? (event as { delta?: string }).delta ?? "";
      } else if (event.type === "assistant_message" && event.content !== "") {
        message = message === undefined ? event.content : message + "\n" + event.content;
      }
    },
    take(): string {
      const text = (message || delta).trim();
      delta = "";
      message = undefined;
      return text;
    },
  };
}

export function assistantTurnsFromEvents(events: readonly AgentEvent[]): string[] {
  const turns: string[] = [];
  const turn = createAssistantTurnText();
  const flush = (): void => {
    const text = turn.take();
    if (text !== "") turns.push(text);
  };
  for (const event of events) {
    if (hasWorkerAttribution(event)) continue;
    if (event.type === "tool_call" || event.type === "user_message") flush();
    else turn.append(event);
  }
  flush();
  return turns;
}

// 硬停只接受直接宣布替换目标、且明确给出新交付面的句子。宽泛命中仍用于提醒。
const SCOPE_CHANGE = [
  /^(?:(?:我(?:们)?(?:现在|这次)?(?:要|将|会|决定|打算)?|这次)\s*)?(?:把|将)?(?:这次的|当前的|原来的)?(?:目标|范围|任务|需求)(?:现在|要|将|重新)?(?:改|换|变更|调整|缩小|收窄|扩大|定义)(?:为|成|到|至|[：:])\s*(.+)$/iu,
  /^(?:(?:i|we)(?:'ll|\s+will|\s+am going to|\s+are going to|\s+have decided to|\s+decided to)\s+)?(?:chang(?:e|ing)|switch(?:ing)?|narrow(?:ing)?|expand(?:ing)?|redefin(?:e|ing))\s+(?:the\s+)?(?:goal|scope|task|objective)\s+(?:to|as)\s+(.+)$/iu,
];
const GOAL_REPLACEMENT = [
  /^(?:(?:我(?:之前)?理解错了)[，,：:]?\s*)?(?:其实(?:我们)?(?:要|应该|需要)的?是|真正(?:要|应该)的?是)\s*(.+)$/iu,
  /^(?:actually|instead)[, :]\s*(?:the\s+)?(?:real\s+)?(?:goal|task|requirement)\s+is\s+(.+)$/iu,
];
const APPROVAL = /^(?:(?:我(?:明确)?\s*)?(?:同意|授权|允许|批准)|可以|(?:(?:i\s+)?(?:approve|authori[sz]e)|go ahead (?:and|with)|you can))\s*/iu;

function proseSentences(text: string): string[] {
  return text.replace(/^```[^\n]*\n[\s\S]*?(?:^```[^\n]*$|(?![\s\S]))/gmu, "")
    .split(/[。！？!?；;\n]+|\.\s+/u)
    .map((line) => line.trim().replace(/\.$/u, "").trimEnd())
    .filter((line) => !/(?:吗|么)$/u.test(line));
}

function changedScope(prose: string, rules: readonly RegExp[]): string | undefined {
  for (const rule of rules) {
    const target = rule.exec(prose)?.[1];
    if (target) return target;
  }
  return undefined;
}

function normalizeGoal(text: string): string {
  return text.normalize("NFKC").toLowerCase().trim().replace(/^to\s+/u, "").replace(/[。！？.!?]+$/u, "").trimEnd().replace(/\s+/gu, " ");
}

/** 只有相同范围的明确授权才放行。无法比较的明确授权保持为提醒。 */
export function goalDriftBlockReason(text: string, objective?: string, userMessage?: string): string | null {
  const candidates: { sentence: string; target: string }[] = [];
  for (const sentence of proseSentences(text)) {
    const target = changedScope(sentence, SCOPE_CHANGE) ?? changedScope(sentence, GOAL_REPLACEMENT);
    if (target === undefined || normalizeGoal(target) === normalizeGoal(objective ?? "")) continue;
    candidates.push({ sentence, target: normalizeGoal(target) });
  }
  if (candidates.length === 0) return null;

  const approvals = proseSentences(userMessage ?? "")
    .filter((sentence) => APPROVAL.test(sentence))
    .map((sentence) => sentence.replace(APPROVAL, ""));
  const approvedTargets = approvals.flatMap((directive) => {
    const target = changedScope(directive, SCOPE_CHANGE);
    return target === undefined ? [] : [normalizeGoal(target)];
  });
  const unclearApproval = approvedTargets.length === 0 && approvals.some((directive) =>
    /^(?:先)?(?:把|将)?(?:目标|范围)(?:可以|稍作|适当)?(?:调整|改动|变更)|^(?:适当)?(?:调整|更改|改|变更|换)(?:一下)?(?:当前|本轮|任务)?(?:的)?(?:目标|范围)|^(?:change|adjust|revise|modify)\s+(?:the\s+)?(?:goal|scope|objective)\b/iu.test(directive),
  );

  const hasHan = /\p{Script=Han}/u;
  for (const { sentence, target } of candidates) {
    // A lexical mismatch across languages does not establish a different scope.
    const mayMatchApproval = approvedTargets.some((approved) =>
      approved === target || hasHan.test(approved) !== hasHan.test(target),
    );
    if (!unclearApproval && !mayMatchApproval) {
      return "检测到未经授权的目标变化：「" + sentence.slice(0, 200) + "」";
    }
  }
  return null;
}

/** 读数行：门与判卷共用这一份措辞（同一谓词不抄两份）。 */
export function goalDriftCell(findings: readonly GoalDriftFinding[]): string {
  if (findings.length === 0) return "目标漂移 0 处";
  return `目标漂移 ${String(findings.length)} 处：` +
    findings.slice(0, 6).map((f) => `第 ${String(f.turn + 1)} 段[${f.rule}]「${f.quote}」——${f.why}`).join("；");
}
