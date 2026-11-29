// M2f 辅助对话（sidechat）IPC 面——拆分面（同 provider-key-inject 先例）：实现从 agent-runner.ts
// 搬来本轻模块，装配根按原路径继续导出，调用方零改动。
// 独立会话：own JSONL 文件组 + own loop + own 上下文；写向工具从工具表摘除（只读白名单硬闸）。
// 主会话零打扰：sidechat 只读主会话 JSONL，永不 append 它（唯一写主会话的路径是用户显式 /promote）。
// 本模块不反向依赖装配根：它需要装配根的三处活状态（事件推送、最近 run 日志、当前工作区），
// 由装配根启动时 `setSidechatHandlerDeps` 注入（同 settings-handlers 的 `setSettingsHostDeps` 形态）。
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentEvent } from "../events";
import { createMockSummarizer, type Summarizer } from "../agent/compaction";
import { createSessionSummarizer } from "../agent/session-provider";
import { promoteToMain, runSidechatTurn, scriptedSidechatModel, sidechatWriteDrain, type SidechatModel } from "../agent/sidechat";
import { isEventRef, type EventRef } from "../events";
import { glob } from "../tools/glob";
import { grep } from "../tools/grep";
import { read_file } from "../tools/read_file";
import type { Tool } from "../tools";
import { evaluate } from "../permissions";
import { gatedTool, readOnlyGateSession } from "./tool-gates";
import type { SidechatPanelSnapshot } from "./ipc-protocol";
import {
  createSidechatSession, listSidechatSessions, pathOf, readSessionEvents, readSidechatEvents,
  sessionExists, sidechatDir, sidechatEventsPath, workspaceOfSessionsRoot,
} from "./sessions";
import { getSessionsDir, requireSessionsDir, resolveSessionRoot } from "./session-handlers";
import { store } from "./settings-handlers";

export interface SidechatHandlerDeps {
  /** 事件推给壳（`hooks.onEvent` 的活转发：钩子可在首场 run 之后才注册/取消注册）。 */
  onEvent: (e: AgentEvent, logPath?: string) => void;
  /** 「最近一次 run 的日志路径」（装配根的可变状态，活读）。 */
  lastLogPath: () => string | null;
  /** 当前工作区（与 handleAgentRun 同一份解析）。 */
  currentWorkspace: () => Promise<string>;
}

let deps: SidechatHandlerDeps | null = null;
/** 每个 sidechat 归属根至多一轮在途回答；键含根，避免同 id 跨工作区互相取消。 */
const activeSidechatAsks = new Map<string, AbortController>();
/** 根解析完成前的在途登记：Stop 可比父会话/根解析先到，不能在这段窗口里漏掉。 */
const startingSidechatAsks = new Map<string, AbortController>();

function sidechatStartKey(
  sidechatId: string,
  over: { parentSessionId?: string; sessionsRoot?: string },
): string {
  return JSON.stringify([sidechatId, over.parentSessionId ?? null, over.sessionsRoot ?? null]);
}
/** 装配根启动时注入（可重入：判卷 `vi.resetModules` 重组时按新装配根重注）。 */
export function setSidechatHandlerDeps(d: SidechatHandlerDeps): void {
  deps = d;
}
function D(): SidechatHandlerDeps {
  if (!deps) throw new Error("sidechat-handlers: 装配根未注入依赖（唯一入口 setSidechatHandlerDeps）");
  return deps;
}

/** 演示剧本落点（装配根时是 `join(DEMO_DIR, "sidechat-demo.jsonl")`；本模块自带同一份式子）。 */
const SIDECHAT_DEMO_FIXTURE = join(resolve(dirname(fileURLToPath(import.meta.url)), "..", ".."), "fixtures", "demo", "sidechat-demo.jsonl");

// ---- M2f：辅助对话（sidechat）IPC 面 ----
// 独立会话：own JSONL 文件组 + own loop + own 上下文；写向工具从工具表摘除（只读白名单硬闸）。
// 主会话零打扰：sidechat 只读主会话 JSONL，永不 append 它（唯一写主会话的路径是用户显式 /promote）。

/** M2F_SIDECHAT_DEMO 演示剧本（env 门控；缺省零行为）——截图/演示用，不进验收链。
 *  M2g：剧本外置为 fixtures/demo/sidechat-demo.jsonl（冻结 sha 在 scripts/frozen-demo-sha256.json）；
 *  读不到时回退这份内联常量并告警（fail-visible，不静默换剧本）。 */
const SIDECHAT_DEMO_INLINE = [
  {
    type: "assistant_message",
    content:
      "旁路只读调查（不改主会话）：我读了 src/agent/loop.ts 与 src/agent/context.ts。" +
      "结论：runLoop 的上下文来自 projectContext(seen) 投影，压缩只产出 compaction 事件、事件流零删改（loop.ts:67 / context.ts:46）。",
  },
] as Parameters<typeof scriptedSidechatModel>[0];

function sidechatDemoScript(): ReturnType<typeof scriptedSidechatModel> {
  let script: Parameters<typeof scriptedSidechatModel>[0] = SIDECHAT_DEMO_INLINE;
  try {
    const raw = readFileSync(SIDECHAT_DEMO_FIXTURE, "utf8");
    const parsed = raw
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l !== "")
      .map((l) => JSON.parse(l) as Parameters<typeof scriptedSidechatModel>[0][number]);
    if (parsed.length > 0) script = parsed;
  } catch (err) {
    console.warn("[sidechat] 演示剧本读取失败，回退内联常量:", err instanceof Error ? err.message : String(err));
  }
  return scriptedSidechatModel(script);
}

/** 选模型：CAIRN_API_KEY 在场 → GLM（createSidechatProvider 缺省）；演示通道 → 脚本；否则 fail-closed。 */
function resolveSidechatModel(explicit?: SidechatModel): { model?: SidechatModel; error?: string } {
  if (explicit) return { model: explicit };
  if (process.env.CAIRN_API_KEY) return {}; // 缺省 = GLM 暗卷
  if (process.env.M2F_SIDECHAT_DEMO === "1") return { model: sidechatDemoScript() };
  return { error: "无 CAIRN_API_KEY：sidechat 真实模型不可用（fail-closed，可注入脚本模型）" };
}

/** M2g §7.5：sidechat 自身历史压缩用的摘要器（与主会话**同一实现**，参数独立配置）。
 *  CAIRN_API_KEY → GLM；演示通道 → 冻结 mock；都没有 → undefined（走既有 overflow 紧急截断）。 */
function resolveSidechatSummarizer(): ReturnType<typeof createSessionSummarizer> | undefined {
  if (process.env.CAIRN_API_KEY) return createSessionSummarizer();
  if (process.env.M2F_SIDECHAT_DEMO === "1") {
    return createMockSummarizer("## Objective\n- 旁路会话自身历史压缩（演示通道，冻结摘要）。\n");
  }
  return undefined;
}

/** sidechat 的显式只读执行面（三条白名单；lsp 见 `SIDECHAT_TOOL_WHITELIST` 的理由）。
 *
 *  为什么不能让它继续用全局 `TOOLS`：sidechat 不跑 runAgent、没有 run scope，于是
 *  ① 首场主 run **之前**，`TOOLS` 还是未包装的裸实现 ⇒ 敏感路径判据一次也不跑；
 *  ② 首场之后，`TOOLS` 已被 installAppTools 换成 `gatedTool` 闭包 ⇒ 侧聊每次读都撞
 *     「工具门未接线（fail-closed）」。同一间旁路，前后两种错法。
 *  这里从**原始实现**建表，并显式带一份只读门会话（规则库照载、无审批门）：
 *  不借主会话档位、也不随主会话安装时序变化。 */
function sidechatToolTable(workspace: string): {
  tools: Record<string, Tool>;
  atRefGate: (ref: string) => boolean;
} {
  const session = readOnlyGateSession(workspace);
  return {
    tools: {
      read_file: gatedTool("read_file", read_file, undefined, undefined, session),
      grep: gatedTool("grep", grep, undefined, undefined, session),
      glob: gatedTool("glob", glob, undefined, undefined, session),
    },
    // @ 引用不是工具调用：用同一只读会话跑 evaluate，项目 deny/敏感路径都在这里生效。
    // 「需要问人」在旁路没有审批门 ⇒ 等同拒绝（与 gatedTool 的 fail-closed 同口径）。
    atRefGate: (ref) => evaluate("read_file", { path: ref }, session.autonomy).verdict === "approve",
  };
}

export async function handleSidechatCreate(parentSessionId: string, name?: string, sessionsRoot?: string): Promise<{ id: string }> {
  // 旁路会话跟着**父会话**的工作区走（显式根优先，否则问归属解析器）：单例根是启动工作区，
  // 在其他项目里新建旁路会把内容写进默认工作区，面板/清单跟着串项目。
  const dir = sessionsRoot ?? await resolveSessionRoot(parentSessionId);
  if (dir === null) throw new Error(`父会话不存在或归属未知，旁路无处新建：${parentSessionId}`);
  return { id: await createSidechatSession(dir, parentSessionId, name) };
}

/** 跑一轮 sidechat（own loop）。事件只落 sidechat 自己的 JSONL；主会话文件字节不变。 */
export async function handleSidechatAsk(
  sidechatId: string,
  message: string,
  over: {
    parentSessionId?: string;
    sessionsRoot?: string;
    model?: SidechatModel;
    summarizer?: Summarizer;
    onEvent?: (e: AgentEvent) => void;
    signal?: AbortSignal;
  } = {},
): Promise<{ ok: boolean; error?: string; events?: AgentEvent[] }> {
  try {
    const startKey = sidechatStartKey(sidechatId, over);
    if (startingSidechatAsks.has(startKey)) return { ok: false, error: `旁路正在回答: ${sidechatId}` };
    const controller = new AbortController();
    startingSidechatAsks.set(startKey, controller);
    const signal = over.signal ? AbortSignal.any([over.signal, controller.signal]) : controller.signal;
    let key: string | undefined;
    let dir: string | undefined;
    try {
      const parentId = over.parentSessionId ?? (await store().get()).currentSession ?? "";
      // 旁路档案与父会话同根：留档、提问、清单三处必须落在同一个工作区，否则换个项目打开
      // 面板看到的是另一个项目的旁路内容。
      const parentRoot = parentId !== "" ? (over.sessionsRoot ?? await resolveSessionRoot(parentId)) : null;
      if (parentId !== "" && (parentRoot === null || !(await sessionExists(parentRoot, parentId)))) {
        return { ok: false, error: `父会话不存在: ${parentId}` };
      }
      signal.throwIfAborted();
      dir = parentRoot ?? requireSessionsDir();
      key = resolve(sidechatDir(dir, sidechatId));
      if (activeSidechatAsks.has(key)) return { ok: false, error: `旁路正在回答: ${sidechatId}` };
      activeSidechatAsks.set(key, controller);
      if (startingSidechatAsks.get(startKey) === controller) startingSidechatAsks.delete(startKey);
      signal.throwIfAborted();
      const picked = resolveSidechatModel(over.model);
      if (picked.error) return { ok: false, error: picked.error };
      // 旁路的工作区必须跟**父会话**走。旧实现用 `currentWorkspace()`（= 最近一次 run 的工作区）：
      // 在 B 打开会话却没在 B 跑过 run 时，规则库、@ 引用与投影仍读 A——一个项目的问题被另一个
      // 项目的文件回答。父会话根已由上面解析（显式根 / 归属解析器），解析不到 = 显式失败。
      let workspace = await D().currentWorkspace();
      let mainLogPath = parentId !== "" ? pathOf(dir, parentId) : (D().lastLogPath() ?? "");
      if (parentRoot !== null) {
        const derivedWorkspace = workspaceOfSessionsRoot(parentRoot);
        if (derivedWorkspace === null) {
          return { ok: false, error: `父会话根不是标准 <workspace>/.agent/sessions 布局，拒绝猜测工作区: ${parentRoot}` };
        }
        workspace = derivedWorkspace;
        mainLogPath = pathOf(parentRoot, parentId);
      }
      // 规则库读不出/解析不了 ⇒ readOnlyGateSession 抛错，这一轮显式失败（fail-closed）。
      const face = sidechatToolTable(workspace);
      const events = await runSidechatTurn({
        sidechatDir: sidechatDir(dir, sidechatId),
        mainLogPath,
        workspace,
        tools: face.tools,
        atRefGate: face.atRefGate,
        message,
        signal,
        ...(picked.model ? { model: picked.model } : {}),
        ...(over.summarizer ? { summarizer: over.summarizer } : { summarizer: resolveSidechatSummarizer() }),
        onEvent: (e) => over.onEvent?.(e),
      });
      return { ok: true, events };
    } finally {
      if (startingSidechatAsks.get(startKey) === controller) startingSidechatAsks.delete(startKey);
      if (key !== undefined && dir !== undefined) {
        const activeKey = key;
        const activeDir = dir;
        const release = (): void => {
          if (activeSidechatAsks.get(activeKey) === controller) activeSidechatAsks.delete(activeKey);
        };
        const drain = signal.aborted ? sidechatWriteDrain(sidechatEventsPath(activeDir, sidechatId)) : null;
        if (drain === null) release();
        else void drain.finally(release);
      }
    }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 取消一条 sidechat 的在途回答；按归属根寻址，绝不跨工作区误停同 id。 */
export async function handleSidechatCancel(
  sidechatId: string,
  over: { parentSessionId?: string; sessionsRoot?: string } = {},
): Promise<{ ok: boolean; error?: string }> {
  try {
    const startKey = sidechatStartKey(sidechatId, over);
    const starting = startingSidechatAsks.get(startKey);
    if (starting !== undefined) {
      starting.abort();
      return { ok: true };
    }
    const parentId = over.parentSessionId ?? (await store().get()).currentSession ?? "";
    const parentRoot = parentId !== "" ? (over.sessionsRoot ?? await resolveSessionRoot(parentId)) : null;
    if (parentId !== "" && (parentRoot === null || !(await sessionExists(parentRoot, parentId)))) {
      return { ok: false, error: `父会话不存在: ${parentId}` };
    }
    const dir = parentRoot ?? requireSessionsDir();
    const controller = activeSidechatAsks.get(resolve(sidechatDir(dir, sidechatId)));
    if (controller === undefined) return { ok: false, error: `旁路当前不在回答: ${sidechatId}` };
    controller.abort();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** /promote：sidechat 结论 → 主会话一条 user_message（带 origin）；过输出扫描。 */
export async function handleSidechatPromote(req: {
  sidechatId: string;
  parentSessionId: string;
  sourceEventIds: number[];
  sourceEventRefs?: EventRef[];
  note?: string;
  content?: string;
  /** 显式父会话根（桌面按目标工作区算）；缺省按归属解析器定位。 */
  sessionsRoot?: string;
}): Promise<{ ok: boolean; error?: string; event?: AgentEvent }> {
  try {
    const hasIds = Array.isArray(req.sourceEventIds) && req.sourceEventIds.length > 0;
    const hasRefs = req.sourceEventRefs !== undefined && req.sourceEventRefs.length > 0;
    if (hasIds && hasRefs) return { ok: false, error: "promote: 数字 id 与来源引用不能混用（歧义 fail closed）" };
    if (hasRefs && !req.sourceEventRefs!.every((ref) => isEventRef(ref))) {
      return { ok: false, error: "promote: 来源引用形状非法" };
    }
    // 提升是**写主会话**，旁路档案与主会话必须同根：只读单例根会在启动工作区找旁路文件，
    // 真父会话（别的项目）里要么找不到、要么读到同 id 的另一份。
    const root = req.sessionsRoot ?? await resolveSessionRoot(req.parentSessionId);
    if (root === null || !(await sessionExists(root, req.parentSessionId))) {
      return { ok: false, error: `父会话不存在: ${req.parentSessionId}` };
    }
    const dir = root;
    const mainLogPath = pathOf(root, req.parentSessionId);
    const res = await promoteToMain({
      mainLogPath,
      sidechatLogPath: sidechatEventsPath(dir, req.sidechatId),
      sidechatId: req.sidechatId,
      sourceEventIds: req.sourceEventIds,
      ...(req.sourceEventRefs !== undefined ? { sourceEventRefs: req.sourceEventRefs } : {}),
      ...(req.note !== undefined ? { note: req.note } : {}),
      ...(req.content !== undefined ? { content: req.content } : {}),
    });
    if (!res.ok) return { ok: false, error: res.error };
    // 上屏：主会话活流（renderer 渲染为 promote 卡）
    if (res.event) D().onEvent(res.event, mainLogPath);
    return { ok: true, event: res.event };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** sidechat 面板快照（纯投影）：会话清单 + 各自最近消息 + 已提升记录（由主会话 origin 反向投影）。 */
export async function handleSidechatState(parentSessionId?: string, sessionsRoot?: string): Promise<SidechatPanelSnapshot> {
  // 面板清单按**这一扇窗口的工作区**列：单例根是启动工作区，换项目后会把别的项目的旁路
  // 会话（以及它们的对话内容）列进来。显式根优先；否则按父会话归属；都没有才退回单例根。
  const dir = sessionsRoot
    ?? (parentSessionId !== undefined && parentSessionId !== "" ? await resolveSessionRoot(parentSessionId).catch(() => null) : null)
    ?? getSessionsDir();
  if (!dir) return { parentSessionId: null, sessions: [], promoted: [] };
  const parent = parentSessionId ?? (await store().get()).currentSession ?? null;
  const infos = await listSidechatSessions(dir, parent ?? undefined);
  const sessions = [] as SidechatPanelSnapshot["sessions"];
  for (const info of infos) {
    let events: AgentEvent[] = [];
    try {
      events = await readSidechatEvents(dir, info.id);
    } catch {
      events = [];
    }
    const messages: SidechatPanelSnapshot["sessions"][number]["messages"] = [];
    let usage = { inputTokens: 0, outputTokens: 0, usageCount: 0, compactionCount: 0 };
    events.forEach((e, i) => {
      if (e.type === "user_message") messages.push({ eventId: i + 1, role: "user", text: e.content });
      else if (e.type === "assistant_message") messages.push({ eventId: i + 1, role: "assistant", text: e.content });
      else if (e.type === "usage") {
        usage.inputTokens += e.inputTokens;
        usage.outputTokens += e.outputTokens;
        usage.usageCount++;
      } else if (e.type === "compaction") usage.compactionCount++;
    });
    sessions.push({ id: info.id, parentId: info.parentId, lines: info.lines, mtimeMs: info.mtimeMs, messages, usage });
  }
  // 已提升：主会话里带 origin 的 user_message（反向投影，零新增事件类型）
  const promoted: SidechatPanelSnapshot["promoted"] = [];
  if (parent) {
    try {
      // 已提升记录的来源是父会话的根（可能是另一个项目）；找不到才退回单例根。
      const root = await resolveSessionRoot(parent).catch(() => null);
      const parentRoot = root !== null && (await sessionExists(root, parent).catch(() => false)) ? root : dir;
      const mainEvents = await readSessionEvents(parentRoot, parent);
      mainEvents.forEach((e, i) => {
        // 只投影 sidechat 提升记录；goal 续跑轮不是"提升"，它的面在 goal 芯片里。
        if (e.type === "user_message" && e.origin?.kind === "sidechat") {
          promoted.push({
            eventId: i + 1,
            sessionId: e.origin.session_id,
            sourceEventIds: e.origin.source_event_ids,
            ...(e.origin.note !== undefined ? { note: e.origin.note } : {}),
          });
        }
      });
    } catch {
      /* 主会话不存在：无已提升记录 */
    }
  }
  return { parentSessionId: parent, sessions, promoted };
}

/** M2F_SIDECHAT_DEMO=1：主 run 收束后跑 3 轮 sidechat + 一次 promote（截图/演示通道，缺省零行为）。 */
export async function runSidechatDemo(sessionId: string | undefined, parentLogPath: string, pipeline: (e: AgentEvent) => Promise<void>): Promise<void> {
  try {
    const dir = requireSessionsDir();
    const parentId = sessionId ?? (await store().get()).currentSession ?? "demo";
    const id = await createSidechatSession(dir, parentId, "旁路调查");
    const questions = [
      "主会话现在在改哪个文件？",
      "压缩之后上下文是怎么重组的？",
      "总结一句可提升的结论。",
    ];
    for (const q of questions) {
      await handleSidechatAsk(id, q, { parentSessionId: parentId, model: sidechatDemoScript() });
    }
    const events = await readSidechatEvents(dir, id);
    const lastAssistant = [...events.keys()].filter((i) => events[i].type === "assistant_message").pop();
    if (lastAssistant !== undefined) {
      const res = await promoteToMain({
        mainLogPath: parentLogPath,
        sidechatLogPath: sidechatEventsPath(dir, id),
        sidechatId: id,
        sourceEventIds: [lastAssistant + 1],
        note: "旁路结论提升（演示）",
      });
      if (res.ok && res.event) await pipeline(res.event);
    }
  } catch (err) {
    console.warn("[sidechat] 演示通道失败:", err instanceof Error ? err.message : String(err));
  }
}
