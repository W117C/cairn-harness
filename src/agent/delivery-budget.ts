import { posix } from "node:path";
import type { AgentEvent } from "../events";
import { escapeControlTags } from "./control-tags";
import { deliveredPaths, eventsForCurrentRun, promisedCreates } from "./delivery-guard";
import {
  formatDeliveryArtifactStatuses,
  formatDeliveryArtifactStatusSequence,
  inspectDeliveryArtifacts,
  type DeliveryArtifactStatus,
} from "./delivery-artifact-status";

export const DELIVERY_BUDGET_HINT_PREFIX = "[harness 步数收尾]";
export const DELIVERY_WINDOW_HINT_PREFIX = "[harness 交付窗口]";
export const DELIVERY_BUDGET_SUMMARY_PREFIX = "[harness 步数上限]";

const MAX_PATHS = 4;
const MAX_PATH_CHARS = 96;
const MAX_INSTRUCTION_WINDOW = 180;

const WRITE_INTENT = /(生成|创建|新建|写入|写出|输出|保存|导出|制作|产出|交付|补写|更新|修改|编辑|create|write|generate|save|export|produce|output|update|deliver)/iu;
const WRITE_INTENT_ALL = new RegExp(WRITE_INTENT.source, "giu");
const NEGATED_WRITE = /(?:不要|不得|无需|禁止|不)(?:修改|写入|写出|创建|新建|生成|输出|保存|导出|制作|交付|补写|更新|编辑)[^。；\n]{0,24}/giu;
const WHOLE_TASK_READ_ONLY_START = /^\s*(?:请|任务[:：]?)?\s*(?:只读|只分析|只解释|仅分析|仅解释|仅回答)/iu;
const WHOLE_TASK_READ_ONLY = /(?:整个任务|本次任务|全程|整个会话)[^。；\n]{0,24}(?:只读|不要(?:修改|写入|创建|生成)|不得(?:修改|写入|创建|生成)|无需(?:修改|写入|创建|生成))/iu;
const ENGLISH_READ_ONLY = /^\s*(?:this is a )?read[- ]only (?:task|request|session)\b/iu;
const RETRACTED = /(?:撤回|取消|作废)[^。；\n]{0,24}(?:交付|文件|目标|任务)|(?:不要|不再|无需)(?:生成|创建|写入|交付)[^。；\n]{0,24}(?:旧|以上|这些|文件|目标)/iu;
const INPUT_BEFORE = /(输入(?:文件)?(?:是|为)?|源文件(?:是|为)?|读取|读入|核对|检查|参考|基于|从|使用|input(?: file)?(?: is|:)?|source(?: file)?(?: is|:)?|read|check|verify|from|use)[^。；\n]{0,16}$/iu;
const INPUT_AFTER = /^\s*(?:是|作为|为)?\s*(?:输入(?:文件)?|源文件|只读|仅供参考)/iu;
const DELIVERY_CONTEXT = /(最终(?:文件|工作簿|结果)|验证记录|验证凭据|交付物|输出文件|artifact|deliverable|evidence)/iu;
const CODE_SPAN = /`([^`\n]{1,160})`/gu;
const BARE_PATH = /(?:[\p{L}\p{N}._@+-]+\/)+[\p{L}\p{N}._@+-]+|[\p{L}\p{N}._@+-]+\.[\p{L}\p{N}]{1,12}/gu;
const STANDALONE_EXTENSION = /^\.(?:xlsx|xls|csv|json|md|txt|html|pdf|docx|pptx|yaml|yml|xml|log|tsv|zip)$/iu;

function displayPath(value: string): string | null {
  const flat = escapeControlTags(value).replace(/\s+/g, " ").trim();
  if (flat === "") return null;
  return flat.length <= MAX_PATH_CHARS ? flat : flat.slice(0, MAX_PATH_CHARS - 3) + "...";
}

function declaredPath(value: string): string | null {
  const candidate = value.trim().replace(/\\/g, "/");
  if (
    candidate === ""
    || candidate.length > MAX_PATH_CHARS
    || !/^[\p{L}\p{N}._@+\/-]+$/u.test(candidate)
    || candidate.startsWith("/")
    || /^[A-Za-z]:\//.test(candidate)
    || !/[\p{L}]/u.test(candidate)
    || (!candidate.includes(".") && !candidate.includes("/"))
  ) return null;
  const normalized = posix.normalize(candidate);
  if (normalized === "." || normalized === ".." || normalized.startsWith("../")) return null;
  if (STANDALONE_EXTENSION.test(posix.basename(normalized))) return null;
  return displayPath(normalized);
}

function uniquePaths(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (value === "" || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function describePaths(values: readonly string[], empty: string): string {
  const paths = uniquePaths(values);
  if (paths.length === 0) return empty;
  const shown = paths.slice(0, MAX_PATHS).join("、");
  return paths.length <= MAX_PATHS ? shown : shown + " 等 " + String(paths.length) + " 个";
}

function latestInstructionIn(current: readonly AgentEvent[]): { content: string; index: number } {
  for (let index = current.length - 1; index >= 0; index--) {
    const event = current[index]!;
    if (event.type === "user_message") return { content: event.content, index };
  }
  return { content: "", index: current.length };
}

function isWholeTaskReadOnly(instruction: string): boolean {
  return WHOLE_TASK_READ_ONLY_START.test(instruction)
    || WHOLE_TASK_READ_ONLY.test(instruction)
    || ENGLISH_READ_ONLY.test(instruction);
}

function hasPositiveWriteIntent(instruction: string): boolean {
  return WRITE_INTENT.test(instruction.replace(NEGATED_WRITE, " "));
}

function isInputMention(text: string, start: number, end: number): boolean {
  const before = text.slice(Math.max(0, start - 48), start);
  const after = text.slice(end, Math.min(text.length, end + 32));
  return INPUT_BEFORE.test(before) || INPUT_AFTER.test(after);
}

function userDeclaredPaths(instruction: string): string[] {
  const out: string[] = [];
  for (const match of instruction.matchAll(CODE_SPAN)) {
    const raw = match[1] ?? "";
    const path = declaredPath(raw);
    if (path === null) continue;
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (isInputMention(instruction, start, end)) continue;
    const context = instruction.slice(
      Math.max(0, start - 72),
      Math.min(instruction.length, end + 48),
    );
    if (!hasPositiveWriteIntent(context) && !DELIVERY_CONTEXT.test(context)) continue;
    out.push(path);
  }

  const masked = instruction.replace(CODE_SPAN, (value) => " ".repeat(value.length));
  const positiveMasked = masked.replace(NEGATED_WRITE, (value) => " ".repeat(value.length));
  for (const match of positiveMasked.matchAll(WRITE_INTENT_ALL)) {
    const tailStart = (match.index ?? 0) + match[0].length;
    const window = positiveMasked.slice(tailStart, tailStart + MAX_INSTRUCTION_WINDOW);
    const boundary = window.search(/[。；;\n]/u);
    const tail = boundary < 0 ? window : window.slice(0, boundary);
    for (const pathMatch of tail.matchAll(BARE_PATH)) {
      const path = declaredPath(pathMatch[0]);
      if (path === null) continue;
      const start = tailStart + (pathMatch.index ?? 0);
      const end = start + pathMatch[0].length;
      if (isInputMention(masked, start, end)) continue;
      out.push(path);
    }
  }
  return uniquePaths(out).slice(0, MAX_PATHS);
}

interface DeliveryIntent {
  readOnly: boolean;
  retracted: boolean;
  writeIntent: boolean;
  declared: string[];
  attempted: string[];
}

function inspectDelivery(events: readonly AgentEvent[], modeReadOnly = false): DeliveryIntent {
  const current = eventsForCurrentRun(events);
  const latest = latestInstructionIn(current);
  const scoped = current.slice(latest.index);
  const instruction = latest.content;
  const readOnly = modeReadOnly || isWholeTaskReadOnly(instruction);
  const retracted = RETRACTED.test(instruction);
  const planned = (retracted ? [] : promisedCreates(scoped))
    .map((item) => displayPath(item.path))
    .filter((path): path is string => path !== null);
  const attempted: string[] = [];
  for (const event of retracted ? [] : scoped) {
    if (event.type !== "tool_call" || (event.name !== "write_file" && event.name !== "edit_file")) continue;
    const path = (event.args as { path?: unknown }).path;
    if (typeof path === "string") {
      const display = displayPath(path);
      if (display !== null) attempted.push(display);
    }
  }
  const declared = uniquePaths([...userDeclaredPaths(instruction), ...planned]).slice(0, MAX_PATHS);
  const attemptedOnly = uniquePaths(attempted).filter((path) => !declared.includes(path)).slice(0, MAX_PATHS);
  return {
    readOnly,
    retracted,
    writeIntent: !readOnly && !retracted
      && (hasPositiveWriteIntent(instruction) || declared.length > 0 || attemptedOnly.length > 0),
    declared,
    attempted: attemptedOnly,
  };
}

export interface DeliveryBudgetHintOptions {
  readOnly?: boolean;
  probeAllowed?: boolean;
  artifactStatuses?: readonly DeliveryArtifactStatus[];
}

/** Disk checks are limited to paths the latest user message explicitly names.
 * A real tool result must already exist, and model prose/tool output are never
 * mined for extra paths. */
export function deliveryBudgetArtifactPaths(
  events: readonly AgentEvent[],
  options: { readOnly?: boolean; probeAllowed?: boolean } = {},
): string[] {
  if (options.probeAllowed === false) return [];
  const current = eventsForCurrentRun(events);
  const latest = latestInstructionIn(current);
  const scoped = current.slice(latest.index);
  const hasExecutedToolResult = scoped.some(
    (event) => event.type === "tool_result" && event.blockedBy === undefined,
  );
  if (!hasExecutedToolResult) return [];

  const intent = inspectDelivery(events, options.readOnly === true);
  if (intent.readOnly || intent.retracted) return [];
  return userDeclaredPaths(latest.content).slice(0, MAX_PATHS);
}

export async function checkDeliveryArtifactStatuses(
  workspace: string,
  events: readonly AgentEvent[],
  options: { readOnly?: boolean; probeAllowed?: boolean } = {},
): Promise<DeliveryArtifactStatus[]> {
  const paths = deliveryBudgetArtifactPaths(events, options);
  return paths.length === 0 ? [] : inspectDeliveryArtifacts(workspace, paths);
}

function deliveryWindowCandidates(events: readonly AgentEvent[], readOnly: boolean): string[] {
  const current = eventsForCurrentRun(events);
  const latest = latestInstructionIn(current);
  const instruction = latest.content;
  if (readOnly || isWholeTaskReadOnly(instruction) || RETRACTED.test(instruction)) return [];
  if (!hasPositiveWriteIntent(instruction)) return [];

  const candidates = userDeclaredPaths(instruction);
  if (candidates.length === 0) return [];

  const scoped = current.slice(latest.index);
  const callIds = new Set(
    scoped
      .filter((event) => event.type === "tool_call")
      .map((event) => event.id),
  );
  const hasRealToolRecord = scoped.some(
    (event) => event.type === "tool_result"
      && event.blockedBy === undefined
      && callIds.has(event.callId),
  );
  return hasRealToolRecord ? candidates : [];
}

function deliveryWindowGap(statuses: readonly DeliveryArtifactStatus[]): string {
  if (statuses.some((status) => status.state !== "present-non-empty")) {
    return "有未生成、为空或无法确认的候选；内容与真实验证仍需确认";
  }
  if (statuses.length > 0) return "磁盘非空，但内容与真实验证仍需确认";
  return "候选文件内容与真实验证尚未确认";
}

export interface DeliveryWindowHintOptions {
  readOnly?: boolean;
  artifactStatuses?: readonly DeliveryArtifactStatus[];
}

/** One short, request-only nudge when a budgeted write task first reaches four steps left. */
export function deliveryWindowHint(
  events: readonly AgentEvent[],
  remainingSteps: number,
  options: DeliveryWindowHintOptions = {},
): string | null {
  if (remainingSteps !== 4) return null;
  const candidates = deliveryWindowCandidates(events, options.readOnly === true);
  if (candidates.length === 0) return null;
  return formatDeliveryWindowHint(candidates, options.artifactStatuses ?? []);
}

function formatDeliveryWindowHint(
  candidates: readonly string[],
  statuses: readonly DeliveryArtifactStatus[],
): string {
  const artifactSequence = formatDeliveryArtifactStatusSequence(statuses);
  return DELIVERY_WINDOW_HINT_PREFIX + " 仅剩 4 步。候选交付："
    + describePaths(candidates, "未识别到明确文件名")
    + (artifactSequence === "" ? "" : "；当前状态依次：" + artifactSequence)
    + "。缺口：" + deliveryWindowGap(statuses) + "。"
    + "先产出最小成品并预留真实验证与最后一步直接答复；已验证且交付齐全时立即答复，停止润色。"
    + "存在且非空只表示磁盘状态，不代表本轮创建、内容或验收通过。";
}

export async function deliveryWindowHintWithArtifacts(
  workspace: string,
  events: readonly AgentEvent[],
  remainingSteps: number,
  options: { readOnly?: boolean; probeAllowed?: boolean } = {},
): Promise<string | null> {
  if (remainingSteps !== 4) return null;
  const candidates = deliveryWindowCandidates(events, options.readOnly === true);
  if (candidates.length === 0) return null;
  const artifactStatuses = options.probeAllowed === false
    ? []
    : await inspectDeliveryArtifacts(workspace, candidates);
  return formatDeliveryWindowHint(candidates, artifactStatuses);
}

export function deliveryBudgetHint(
  events: readonly AgentEvent[],
  remainingSteps: number,
  options: DeliveryBudgetHintOptions = {},
): string {
  const intent = inspectDelivery(events, options.readOnly === true);
  const head = DELIVERY_BUDGET_HINT_PREFIX + " 仅剩 " + String(remainingSteps) + " 步。";
  const finalStepDirective = remainingSteps === 1
    ? "满足所有要求时直接给最终答复，不再调用工具或润色；缺项不得虚报。"
    : "";
  if (intent.readOnly) {
    return head
      + "当前任务为只读，不要新增或修改文件。优先完成最后核对，再给用户可用的简短答复。"
      + "答复要写真实命令结果，并明确未验证的部分；普通命令成功不等于测试通过。"
      + finalStepDirective;
  }
  if (intent.retracted) {
    return head
      + "以最新插话为准，不恢复已撤回的交付。按最新要求给用户可用的简短答复。"
      + "普通命令成功不等于测试通过。"
      + finalStepDirective;
  }
  if (!intent.writeIntent) {
    return head
      + "按用户最新要求和当前证据给出可用答复。"
      + "答复要写真实命令结果，并明确未验证的部分；普通命令成功不等于测试通过。"
      + finalStepDirective;
  }

  const declared = describePaths(
    intent.declared,
    "未识别到明确文件名，以用户最新要求为准",
  );
  const attempted = describePaths(intent.attempted, "");
  const artifactStatuses = options.artifactStatuses ?? [];
  const artifactSequence = formatDeliveryArtifactStatusSequence(artifactStatuses);
  const candidateNote = artifactSequence === ""
    ? "仅作提醒，不覆盖用户最新要求"
    : "仅提醒，不覆盖最新要求；状态依次：" + artifactSequence;
  const attemptedNote = attempted === ""
    ? "不能只留生成脚本。"
    : "本轮已尝试修改：" + attempted + "，不能只留生成脚本。";
  const artifactCaveat = artifactStatuses.length === 0
    ? ""
    : "存在且非空不代表本轮创建、内容或验收通过。";
  if (remainingSteps === 1) {
    return head
      + "最后一步。"
      + "候选交付：" + declared + "（" + candidateNote + "）。"
      + attemptedNote
      + "仅当交付与验证均满足才答复；否则补救必需项并做最后验证。"
      + "必需项已齐且验证通过时，直接给最终答复，不再调用工具或润色；缺项不得虚报。"
      + artifactCaveat
      + "普通命令成功不等于测试通过。";
  }
  return head
    + "候选交付：" + declared + "（" + candidateNote + "）。"
    + attemptedNote
    + "先收敛到最小可交付范围并补齐缺口。"
    + "预留最后一步给最后验证与直接答复；已验证且交付齐全时停止扩展和润色。"
    + artifactCaveat
    + "普通命令成功不等于测试通过。";
}

export async function deliveryBudgetHintWithArtifacts(
  workspace: string,
  events: readonly AgentEvent[],
  remainingSteps: number,
  options: { readOnly?: boolean; probeAllowed?: boolean } = {},
): Promise<string> {
  const artifactStatuses = await checkDeliveryArtifactStatuses(workspace, events, options);
  return deliveryBudgetHint(events, remainingSteps, { ...options, artifactStatuses });
}

export interface DeliveryBudgetSummaryInput {
  readOnly: boolean;
  wroteThisRun: boolean;
  writesAfterLastVerify: boolean;
  artifactStatuses?: readonly DeliveryArtifactStatus[];
}

export function formatDeliveryBudgetSummary(
  events: readonly AgentEvent[],
  input: DeliveryBudgetSummaryInput,
): string {
  const current = eventsForCurrentRun(events);
  const intent = inspectDelivery(events, input.readOnly);
  const paths = describePaths(
    [...deliveredPaths(current)],
    "没有可确认的结构化写入路径",
  );

  const toolNames = new Map<string, string>();
  let latestShell: {
    ok: boolean;
    exitCode: number | null | undefined;
    timedOut: boolean;
  } | null = null;
  let latestVerify: Extract<AgentEvent, { type: "verify_result" }> | null = null;
  for (const event of current) {
    if (event.type === "tool_call") {
      toolNames.set(event.id, event.name);
    } else if (event.type === "tool_result" && toolNames.get(event.callId) === "run_shell") {
      latestShell = {
        ok: event.ok,
        exitCode: event.exitCode,
        timedOut: event.timedOut === true,
      };
    } else if (event.type === "verify_result") {
      latestVerify = event;
    }
  }

  const lines = [
    DELIVERY_BUDGET_SUMMARY_PREFIX + " 本次任务因达到步数上限而未完成。",
    "已修改路径：" + paths + "。",
  ];
  const artifactNote = formatDeliveryArtifactStatuses(input.artifactStatuses ?? []);
  if (artifactNote !== "") lines.push(artifactNote);
  if (latestShell !== null) {
    let command: string;
    if (latestShell.timedOut) {
      command = typeof latestShell.exitCode === "number"
        ? "超时，exitCode=" + String(latestShell.exitCode)
        : "未成功，未返回退出码（超时）";
    } else if (typeof latestShell.exitCode === "number") {
      command = (latestShell.ok ? "" : "未成功，") + "exitCode=" + String(latestShell.exitCode);
    } else {
      command = latestShell.ok ? "未返回退出码" : "未成功，未返回退出码";
    }
    lines.push(
      "最近命令：run_shell " + command + "。命令成功不等于测试通过。",
    );
  }

  if (latestVerify === null) {
    lines.push("验证状态：尚未运行项目验证。");
    lines.push(
      input.wroteThisRun
        ? "证据时效：修改后尚未验证。"
        : "证据时效：本轮没有结构化写入。",
    );
  } else {
    const passed = latestVerify.results.filter((result) => result.ok === true).length;
    lines.push(
      "验证状态：最近一次验证" + (latestVerify.ok ? "通过" : "失败")
        + "（" + String(passed) + "/" + String(latestVerify.results.length) + " 条命令通过）。",
    );
    if (input.writesAfterLastVerify) {
      lines.push("证据时效：最近验证之后又有修改，验证结果已过期，必须重新验证。");
    } else if (!latestVerify.ok) {
      lines.push("证据时效：验证未通过，任务仍未完成。");
    } else {
      lines.push("证据时效：验证后未发现结构化修改。");
    }
  }

  lines.push(intent.readOnly
    ? "继续操作：若仍需完整结论，可提高可用步数后继续只读分析。"
    : intent.retracted
      ? "继续操作：只按最新插话完成剩余答复，不恢复已撤回的交付。"
    : intent.writeIntent
      ? "继续操作：核对用户最新要求的最终文件或验证记录，再重新运行真实验证。"
      : "继续操作：按最新要求完成剩余答复，并说明未完成部分。");
  return lines.join("\n");
}

export async function formatDeliveryBudgetSummaryWithArtifacts(
  workspace: string,
  events: readonly AgentEvent[],
  input: Omit<DeliveryBudgetSummaryInput, "artifactStatuses"> & { probeAllowed?: boolean },
): Promise<string> {
  const artifactStatuses = await checkDeliveryArtifactStatuses(workspace, events, {
    readOnly: input.readOnly,
    probeAllowed: input.probeAllowed,
  });
  return formatDeliveryBudgetSummary(events, { ...input, artifactStatuses });
}
