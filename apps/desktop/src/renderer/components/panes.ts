// 窗格投影（纯函数，判卷面）：方案窗格 / 任务窗格的数据面。
// 全部从主会话事件流的原始事件投影（worker 子流事件直接按 agent_id 归组——projectStream 会滤掉，
// 本层不经过它）。diff 窗格复用既有 turnDelivery 投影，不在此重复。
import type { AgentEvent } from "../../../../../src/events";
import { deliveryAcceptanceFor, type DeliveryAcceptance } from "../../../../../src/agent/delivery-acceptance";
import { turnChanges } from "../projections";

// ── 窗格集合与路由（唯一事实源；PaneDock 与独立窗口路由共用）────────

import { PANE_META, type PaneKind } from "../pane-registry";
// 窗格登记表（类型/标签表/重排/⌘\ 选窗格）已搬到顶层 pane-registry.ts（Phase 2 · 批 2.3）：
// state/ 不许 import components/，而那份是数据与纯函数、不是组件。导出面照旧从本文件转出。
export { PANE_META, PANE_OPENABLE, lastOpenedPane, movePane, paneTabTargetForKey, type PaneKind } from "../pane-registry";

/** 独立窗口路由：`#pane=<kind>[&session=<id>][&workspace=<ws>]` → 目标窗格；非该形状（含未知 kind）返回 null
 *  （主窗口模式——不猜、不部分匹配）。 */
export function parsePaneHash(hash: string): { kind: PaneKind; sessionId: string | null; workspace?: string } | null {
  const raw = hash.startsWith("#") ? hash.slice(1) : hash;
  if (raw === "") return null;
  const params = new URLSearchParams(raw);
  const kind = params.get("pane");
  if (kind === null || !Object.hasOwn(PANE_META, kind)) return null;
  const session = params.get("session");
  const workspace = params.get("workspace");
  return {
    kind: kind as PaneKind,
    sessionId: session === null || session === "" ? null : session,
    ...(workspace !== null && workspace !== "" ? { workspace } : {}),
  };
}

// ── 方案窗格 ──────────────────────────────────────────────────────

export interface PlanPaneItem {
  callId: string;
  goal: string;
  /** 计划中的文件动作（action/path/summary 逐字来自 plan_proposed）。 */
  files: { action: string; path: string; summary: string }[];
  approach?: string;
  verify?: { lint?: string; test?: string };
  /** 决议状态：待决 / 已批准 / 已拒绝（plan_approved 配对；缺席 = 待决）。 */
  state: "pending" | "approved" | "rejected";
  ts?: number;
}

/** 全部方案（提交顺序）+ 决议配对。plan_approved 按 callId 收口；无对应提案的决议忽略（不编条目）。 */
export function projectPlans(events: readonly AgentEvent[]): PlanPaneItem[] {
  const out: PlanPaneItem[] = [];
  const byCall = new Map<string, PlanPaneItem>();
  for (const e of events) {
    if (e.type === "plan_proposed") {
      const plan = (e as { plan: { goal: string; files: { action: string; path: string; summary: string }[]; approach?: string; verify?: { lint?: string; test?: string } } }).plan;
      const item: PlanPaneItem = {
        callId: (e as { callId: string }).callId,
        goal: plan.goal,
        files: plan.files.map((f) => ({ action: f.action, path: f.path, summary: f.summary })),
        state: "pending",
        ...(plan.approach !== undefined ? { approach: plan.approach } : {}),
        ...(plan.verify !== undefined ? { verify: plan.verify } : {}),
        ...((e as { ts?: number }).ts !== undefined ? { ts: (e as { ts?: number }).ts } : {}),
      };
      out.push(item);
      byCall.set(item.callId, item);
    } else if (e.type === "plan_approved") {
      const callId = (e as { callId: string }).callId;
      const item = byCall.get(callId);
      if (item !== undefined) item.state = (e as { approved: boolean }).approved ? "approved" : "rejected";
    }
  }
  return out;
}

// ── 任务窗格（多 agent 状态）─────────────────────────────────────

export type WorkerVerified = "verified" | "failed" | "stale" | "absent";

export interface WorkerPaneItem {
  agentId: string;
  mode: string;
  task: string;
  role?: string;
  /** 本 worker 当时真正交给模型的工具名（agent_spawned.tool_names）。缺席 = 旧日志没记。 */
  toolNames?: string[];
  /** 上述工具规格的 JSON 字符数（与主面同口径）。缺席 = 旧日志没记。 */
  toolSpecChars?: number;
  /** spawn 时申报/路由选中的模型档 id（agent_spawned.model）。缺席 = 没路由也没点名。 */
  model?: string;
  /** 真拨的模型名（价表反查键，agent_spawned.usage_model）。缺席 = 剧本/演示通道或旧日志。 */
  usageModel?: string;
  /** worker 有效权限档（≤ 父档）。缺席 = 旧日志没记。 */
  permissionMode?: string;
  /** 单 worker 的步数上限（agent_spawned.max_turns）。 */
  maxTurns?: number;
  status: "running" | "waiting_approval" | "waiting_input" | "done" | "failed" | "cancelled";
  reason?: string;
  /** 进度行（agent_message.kind=progress，按到达顺序）。 */
  progress: string[];
  startedTs?: number;
  endedTs?: number;
  durationSec?: number;
  filesChanged?: string[];
  /** worker「代码能跑」的凭据（四态）；缺席 = 本轮没改过文件没有这张券。 */
  verified?: WorkerVerified;
  /** 表价花费（USD）；**缺席 = 价格不可知**，消费者不许当 0。 */
  spentUsd?: number;
  summary?: string;
  usage?: { inputTokens: number; outputTokens: number };
  /** agent_result 在会话事件流里的 1-based 行号（card_action 的 sourceEventId；worker 合并/拒绝用）。 */
  resultEventId?: number;
  /** worker 的 diff_ref（`<worktree>@<baseCommit>`）；有了它才能「看过再合」。 */
  diffRef?: string;
  /** 交付验收结论（终态 worker 由内核 deliveryAcceptanceFor 算出；与执行状态分离）。 */
  acceptance?: DeliveryAcceptance;
}

/** worker 四事件（spawned/status/message/result）按 agent_id 归组。spawned 缺席的孤儿事件忽略
 *  （没有派活记录就没有可信的任务面——不编一个空任务）。终态时长 = ended − started（缺一不算）。 */
/** worker 合并/拒绝的 card_action 请求（sourceEventId 必须是 agent_result 的行号；
 *  主进程的 merge/reject 路由按 targetAgentId 找 mergeOwners，cardId 只作审计标识）。 */
export function workerCardAction(agentId: string, sourceEventId: number, action: "merge" | "reject"): {
  cardId: string; sourceEventId: number; cardType: "diff"; action: "merge" | "reject"; targetAgentId: string;
} {
  return { cardId: "worker-diff-" + agentId, sourceEventId, cardType: "diff", action, targetAgentId: agentId };
}

export function projectWorkers(events: readonly AgentEvent[]): WorkerPaneItem[] {
  const out: WorkerPaneItem[] = [];
  const byId = new Map<string, WorkerPaneItem>();
  for (const [eventIndex, e] of events.entries()) {
    const agentId = (e as { agent_id?: string }).agent_id;
    if (typeof agentId !== "string") continue;
    if (e.type === "agent_spawned") {
      const sp = e as {
        agent_id: string; mode: string; task: string; role?: string; ts?: number;
        tool_names?: string[]; tool_spec_chars?: number;
        model?: string; usage_model?: string; permission_mode?: string; max_turns?: number;
      };
      const item: WorkerPaneItem = {
        agentId,
        mode: sp.mode,
        task: sp.task,
        status: "running",
        progress: [],
        ...(sp.role !== undefined ? { role: sp.role } : {}),
        ...(sp.ts !== undefined ? { startedTs: sp.ts } : {}),
        ...(Array.isArray(sp.tool_names) ? { toolNames: sp.tool_names } : {}),
        ...(typeof sp.tool_spec_chars === "number" ? { toolSpecChars: sp.tool_spec_chars } : {}),
        ...(typeof sp.model === "string" && sp.model !== "" ? { model: sp.model } : {}),
        ...(typeof sp.usage_model === "string" && sp.usage_model !== "" ? { usageModel: sp.usage_model } : {}),
        ...(typeof sp.permission_mode === "string" && sp.permission_mode !== "" ? { permissionMode: sp.permission_mode } : {}),
        ...(typeof sp.max_turns === "number" ? { maxTurns: sp.max_turns } : {}),
      };
      out.push(item);
      byId.set(agentId, item);
    } else if (e.type === "agent_status") {
      const item = byId.get(agentId);
      if (item === undefined) continue;
      const st = e as { status: WorkerPaneItem["status"]; reason?: string; ts?: number };
      item.status = st.status;
      if (st.reason !== undefined) item.reason = st.reason;
      if (st.ts !== undefined) item.endedTs = st.ts;
    } else if (e.type === "agent_message") {
      const item = byId.get(agentId);
      if (item === undefined) continue;
      const msg = e as { kind: string; text: string };
      if (msg.kind === "progress") item.progress.push(msg.text);
      else item.summary = msg.text;
    } else if (e.type === "agent_result") {
      const item = byId.get(agentId);
      if (item === undefined) continue;
      const r = e as {
        status: "done" | "failed"; summary: string;
        artifacts: { files_changed?: string[]; diff_ref?: string; verified?: WorkerVerified; spent_usd?: number };
        usage?: { inputTokens: number; outputTokens: number };
      };
      item.status = r.status;
      item.summary = r.summary;
      if (r.artifacts.files_changed !== undefined) item.filesChanged = r.artifacts.files_changed;
      if (r.artifacts.verified !== undefined) item.verified = r.artifacts.verified;
      if (r.artifacts.spent_usd !== undefined) item.spentUsd = r.artifacts.spent_usd;
      if (r.usage !== undefined) item.usage = { inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens };
      item.resultEventId = eventIndex + 1;
      if (r.artifacts.diff_ref !== undefined) item.diffRef = r.artifacts.diff_ref;
    }
  }
  // 终态时长（缺 started 或 ended 不算——不编）+ 终态交付验收结论。
  for (const w of out) {
    if (w.startedTs !== undefined && w.endedTs !== undefined && w.endedTs >= w.startedTs) {
      w.durationSec = Math.round((w.endedTs - w.startedTs) / 1000);
    }
    if (w.status === "done" || w.status === "failed" || w.status === "cancelled") {
      w.acceptance = deliveryAcceptanceFor({
        mode: w.mode,
        terminalResolved: true,
        terminalStatus: w.status,
        ...(w.resultEventId !== undefined
          ? {
              lastResult: {
                artifacts: {
                  ...(w.filesChanged !== undefined ? { files_changed: w.filesChanged } : {}),
                  ...(w.verified !== undefined ? { verified: w.verified } : {}),
                },
              },
            }
          : {}),
      });
    }
  }
  return out;
}

export { changedFileCount } from "../changed-files";

/** 检查器「改动」Tab 的数据面（P3-2）：全轮写工具改动的跨轮去重——同一文件取**最新**轮次与快照
 *  （撤销要撤到最近一次覆盖前的原件）；顺序 = 首现序（与 changedFileCount 的 Set 序同口径）。 */
export function changedFilesOf(events: readonly AgentEvent[]): Array<{
  path: string;
  change: "created" | "modified" | "unknown";
  snapshotId?: string;
  round: number;
}> {
  const byPath = new Map<string, { path: string; change: "created" | "modified" | "unknown"; snapshotId?: string; round: number }>();
  const order: string[] = [];
  for (const t of turnChanges(events)) {
    for (const f of t.files) {
      if (!byPath.has(f.path)) order.push(f.path);
      byPath.set(f.path, { path: f.path, change: f.change, round: t.round, ...(f.snapshotId !== undefined ? { snapshotId: f.snapshotId } : {}) });
    }
  }
  return order.map((p) => byPath.get(p)!);
}

/** 行级评注集合（行键 `<path>|<side>:<line>`，第 922 页；旧键 `<path>|<line>` 仍认）→ 一次性提交的
 *  消息（蓝本 §3.6：多处评论 ⌘Enter 一次性提交）。格式稳定（判卷钉）：按文件分组、行号升序；
 *  删除侧（`old`）必须写明「删除前」——否则 agent 会按新文件的行号去找一行已经不在的内容。
 *  键形状不合解析的**原样保留**为兜底条目——不吞任何评论。 */
type ReviewItem = { line: number; text: string; side?: "old" | "new"; raw?: string };
export function composeReviewMessage(comments: ReadonlyMap<string, string>): string {
  const byPath = new Map<string, ReviewItem[]>();
  for (const [key, text] of comments) {
    const at = key.lastIndexOf("|");
    const tail = at < 0 ? "" : key.slice(at + 1);
    const path = at < 0 ? key : key.slice(0, at);
    const sided = /^(old|new):(\d+)$/u.exec(tail);
    const bare = /^\d+$/u.test(tail) ? Number(tail) : NaN;
    const arr = byPath.get(path) ?? [];
    if (sided !== null && path !== "") arr.push({ line: Number(sided[2]), text, side: sided[1] as "old" | "new" });
    else if (Number.isFinite(bare) && path !== "") arr.push({ line: bare, text });
    else arr.push({ line: 0, text, raw: key });
    byPath.set(path, arr);
  }
  const parts: string[] = ["针对以下文件改动的**行级评论**（inline review），请按评论修正并重跑验证："];
  for (const [path, items] of byPath) {
    items.sort((a, b) => a.line - b.line);
    parts.push("");
    parts.push(`**${path}**`);
    for (const it of items) {
      const where = `第 ${String(it.line)} 行${it.side === "old" ? "（删除前）" : ""}`;
      parts.push(it.raw !== undefined ? `- ${it.text}（原键：${it.raw}）` : `- ${where}：${it.text}`);
    }
  }
  return parts.join("\n");
}


/** 键盘换位（2026-10-18）：窗格头焦点上按 ⌥↑ / ⌥↓ 的目标下标；到头返回 null（不环绕）。
 *  与拖拽共用 movePane——换位语义只许一处。 */
export function reorderTarget(index: number, key: "ArrowUp" | "ArrowDown", count: number): number | null {
  const to = index + (key === "ArrowUp" ? -1 : 1);
  return to < 0 || to >= count ? null : to;
}


/** 浏览器窗格的站点授权判定（蓝本 §3.5）：本地（localhost/回环/*.local）免问；
 *  已记住的域放行；其余要问（Allow once / 记住该域 / 拒绝）。解析失败按"要问"（宁可多问）。
 *  注意：这只决定"问不问"，不决定"能不能"——外站的写操作在 browse 后端侧另有安全面。 */
export function sitePermissionFor(url: string, allowed: ReadonlySet<string>): "local" | "granted" | "ask" {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return "ask";
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0") return "local";
  if (host.endsWith(".local")) return "local";
  return allowed.has(host) ? "granted" : "ask";
}

export const workerStatusWord = (s: WorkerPaneItem["status"]): string =>
    s === "running" ? "运行中"
    : s === "waiting_approval" ? "等待审批"
    : s === "waiting_input" ? "等待输入"
    : s === "done" ? "执行完成"
    : s === "failed" ? "执行失败"
    : "已取消";
