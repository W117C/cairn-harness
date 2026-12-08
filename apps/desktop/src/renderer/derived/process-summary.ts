// 过程带纯投影层（Codex 过程摘要与子项格式化）：
// 100% 纯函数，不导入 React 或 strings.ts，不触及 IO/时钟。
import { toolVerb } from "./tool-verbs";

export type ToolActionCategory =
  | "edit"
  | "read"
  | "search"
  | "command"
  | "browser"
  | "agent"
  | "plan"
  | "other";

const EDIT_TOOLS = new Set(["write_file", "edit_file", "apply_patch", "fs_ops"]);
const READ_TOOLS = new Set(["read_file", "read_doc", "read_image", "list_dir", "git_read", "obs_recall"]);
const SEARCH_TOOLS = new Set([
  "grep",
  "glob",
  "lsp",
  "web_search",
  "web_fetch",
  "web_doc",
  "search_history",
  "tool_search",
  "impact_query",
]);
const COMMAND_TOOLS = new Set(["run_shell", "verify", "calc", "task_output", "task_stop", "diagnose"]);
const BROWSER_TOOLS = new Set(["browser_navigate", "browser_snapshot", "browser_pick"]);
const AGENT_TOOLS = new Set([
  "spawn_agent",
  "send_agent",
  "wait_for_agents",
  "cancel_agents",
  "list_agents",
  "resume_agent",
  "close_agent",
]);
const PLAN_TOOLS = new Set(["todo_write", "propose_plan", "clarify", "remember", "skill", "refine_goal"]);

const CATEGORY_PAST_PHRASE: Readonly<Record<ToolActionCategory, string>> = {
  edit: "编辑了文件",
  read: "读取了文件",
  search: "搜索了内容",
  command: "运行了命令",
  browser: "浏览了网页",
  agent: "调度了子任务",
  plan: "更新了计划",
  other: "执行了工具",
};

const CATEGORY_ACTIVE_PHRASE: Readonly<Record<ToolActionCategory, string>> = {
  edit: "正在编辑文件",
  read: "正在读取文件",
  search: "正在搜索",
  command: "正在运行命令",
  browser: "正在操作网页",
  agent: "正在调度子任务",
  plan: "正在更新计划",
  other: "正在执行工具",
};

export function classifyToolCategory(tool: string): ToolActionCategory {
  if (EDIT_TOOLS.has(tool)) return "edit";
  if (READ_TOOLS.has(tool)) return "read";
  if (SEARCH_TOOLS.has(tool)) return "search";
  if (COMMAND_TOOLS.has(tool)) return "command";
  if (BROWSER_TOOLS.has(tool)) return "browser";
  if (AGENT_TOOLS.has(tool)) return "agent";
  if (PLAN_TOOLS.has(tool)) return "plan";
  return "other";
}

export interface ToolGroupActionSummary {
  primaryCategory: ToolActionCategory;
  phrase: string;
  categories: readonly ToolActionCategory[];
  failedCount: number;
  pendingCount: number;
}

/** 将同簇工具按动作类别去重聚合为 Codex 式动词短语串（以「 · 」分隔，最多 3 类）。 */
export function summarizeToolGroupActions(
  rows: readonly { tool: string; pending?: boolean; ok?: boolean }[],
  maxCategories = 3,
): ToolGroupActionSummary {
  const distinct: ToolActionCategory[] = [];
  const seen = new Set<ToolActionCategory>();
  let failedCount = 0;
  let pendingCount = 0;

  for (const r of rows) {
    const cat = classifyToolCategory(r.tool);
    if (!seen.has(cat)) {
      seen.add(cat);
      distinct.push(cat);
    }
    if (r.ok === false) failedCount += 1;
    if (r.pending === true) pendingCount += 1;
  }

  const primaryCategory = distinct[0] ?? "other";
  if (distinct.length === 0) {
    return {
      primaryCategory,
      phrase: CATEGORY_PAST_PHRASE.other,
      categories: [],
      failedCount,
      pendingCount,
    };
  }

  let phrase: string;
  if (distinct.length === 1 && pendingCount > 0) {
    phrase = CATEGORY_ACTIVE_PHRASE[primaryCategory];
  } else {
    const head = distinct.slice(0, maxCategories).map((c) => CATEGORY_PAST_PHRASE[c]);
    phrase = head.join(" · ");
    if (distinct.length > maxCategories) {
      phrase += ` · 等 ${String(distinct.length)} 类`;
    }
  }

  return {
    primaryCategory,
    phrase,
    categories: distinct,
    failedCount,
    pendingCount,
  };
}

export function basenameOf(filePath: string): string {
  const parts = filePath.split(/[/\\]+/).filter(Boolean);
  return parts[parts.length - 1] ?? filePath;
}

export interface CompactToolLabel {
  prefix: string;
  target: string;
  isCommand: boolean;
}

const COMPACT_EDIT_TOOLS = new Set(["write_file", "edit_file", "apply_patch"]);
const COMPACT_READ_TOOLS = new Set(["read_file", "read_doc", "read_image"]);
const COMPACT_SEARCH_TOOLS = new Set(["grep", "glob", "web_search", "search_history"]);

export function formatCompactToolLabel(row: {
  tool: string;
  summary: string;
  path?: string;
  command?: string;
}): CompactToolLabel {
  if (COMPACT_EDIT_TOOLS.has(row.tool)) {
    const target = row.path !== undefined && row.path !== "" ? basenameOf(row.path) : row.summary;
    return { prefix: "已编辑", target, isCommand: false };
  }
  if (COMPACT_READ_TOOLS.has(row.tool)) {
    const target = row.path !== undefined && row.path !== "" ? basenameOf(row.path) : row.summary;
    return { prefix: "已读取", target, isCommand: false };
  }
  if (COMPACT_SEARCH_TOOLS.has(row.tool)) {
    return { prefix: "已搜索", target: row.summary, isCommand: false };
  }
  if (row.tool === "run_shell" || row.tool === "verify") {
    return {
      prefix: "",
      target: row.command !== undefined && row.command !== "" ? row.command : row.summary,
      isCommand: true,
    };
  }
  const verb = toolVerb(row.tool) ?? row.tool;
  return { prefix: verb, target: row.summary, isCommand: false };
}

export const DEFAULT_VISIBLE_CHILDREN = 8;

export function deriveVisibleChildren<T>(
  rows: readonly T[],
  showAll: boolean,
  limit = DEFAULT_VISIBLE_CHILDREN,
): { visible: readonly T[]; hiddenCount: number } {
  if (showAll || rows.length <= limit) {
    return { visible: rows, hiddenCount: 0 };
  }
  return {
    visible: rows.slice(0, limit),
    hiddenCount: rows.length - limit,
  };
}

export function previewLinesOf(
  rows: readonly { tool: string; summary: string; path?: string; command?: string }[],
  limit = 3,
): string[] {
  return rows.slice(0, limit).map((row) => {
    const label = formatCompactToolLabel(row);
    if (label.isCommand) return `$ ${label.target}`;
    return label.target !== "" ? `${label.prefix} ${label.target}` : label.prefix;
  });
}

/** 从已加载 DiffView 的真实 hunks 统计 +N / -M（绝不估算或编造）。 */
export function countDiffHunkStats(
  hunks: readonly { lines: readonly { kind: string }[] }[],
): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "del") removed += 1;
    }
  }
  return { added, removed };
}
