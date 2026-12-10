// 会话型 provider：保持既有日志重组/compaction 逻辑，transport 可由统一 registry 路由到 GLM/OpenAI/Anthropic/Gemini/DeepSeek。
// 2026-10-16 改名 glm-session.ts → session-provider.ts：这个文件早就不是 GLM 专属（transport 可路由到
// 四家、83 个文件引用它、主会话与 worker/sidechat/沉淀轮共用同一装配入口），名字却在谎报职责。
// 代价如实记：40 条变异锚点的 `src:` + PROGRESS.md 台账 5 条裸行号引用（docs-check D-10 的 legacy 名单）
// 跟着走。同批把本文件的四个导出名也改了：
//   createGlmSessionProvider → createSessionProvider（24 个消费方，主会话装配入口）
//   createGlmSummarizer       → createSessionSummarizer
//   buildGlmHistory           → buildSessionHistory
//   GlmSessionCompaction      → SessionCompaction
// 这四个名字在 mutate-verify 里 0 条锚点、在门里 0 处字符串判据、冻结表 0 条——改之前逐项量过。
// 而 `GlmMessage` / `GlmToolSpec` / `GlmOptions` **不动**：它们的真身是 `src/providers/glm.ts`
// （那个模块确实是智谱专属，名字是对的），本文件只是 import 来用。真正冻结它们的消费方
// （scripts/provider-check.ts / tests/glm.test.ts）也是从 providers/glm 导入，与本文件无关。
// 职责：从事件日志重建中立对话历史（含 tool_calls / tool 角色），把工具结果反馈回模型，
// 使真实 GLM 能多轮调用 clarify / propose_plan / write_file / verify。
import { createEventLog, readSessionView, replayIncremental, type AgentEvent, type CompactionEvent, type CompactionUsage, type SessionView } from "../events";
import { realpath } from "node:fs/promises";
import { projectSessionContext, projectViewContext } from "./session-view-context";
import { isWriteCall, type McpGrade, type PermissionMode } from "../permissions";
import { streamGlm, type GlmMessage, type GlmOptions, type GlmToolSpec } from "../providers/glm";
import type { ThinkingEffort } from "../providers/capabilities";
import { effectiveModelTable, findSpecByNameOrId } from "../providers/registry";
import type { ModelOutput, Provider, ProviderCall } from "../providers";
import { projectContext, type ContextMessage } from "./context";
import { buildMemoryInjectionSafe, type MemoryInjection } from "./memory/inject";
import { AUTOMATION_TOOL_NAMES } from "./automation-surface";
import {
  anonymousMemoryPrincipal,
  MemoryIdentityError,
  normalizeMemoryPrincipalForSource,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "./memory/principal";
import { computePrune, persistedPruneIds, writePruneAttachments } from "./prune";
import { basename, dirname, join } from "node:path";
import { createMapBuilder, mapInjectText, mapUnavailableText, type MapBuilder } from "./map/build";
import { MAP_TOKENS_DEFAULT } from "./map/render";
import { strandsWorkersOnSpawn } from "./tool-surface";
import type { HookModelCallFn } from "./plugins/hooks";
import { makeMentionedRe, makePathishRe } from "./context-signals";
import {
  DEFAULT_COMPACTION_CONFIG,
  CompactionCoordinator,
  assemblyChars,
  calibrateFactor,
  estimateContextTokens,
  runPreCompactHook,
  scaledOutputReserve,
  shouldCompact,
  withModelBudget,
  type AssemblyOverhead,
  type CompactionConfig,
  type Summarizer,
  type SummarizerInput,
  type SummarizerOutput,
} from "./compaction";
import { imageCountOfMessages, imageTokensOfMessages, withoutImagePayloads, withoutReasoningBodies } from "./image-budget";
import type { ImageChannel } from "./image-channel";
import type { SolpiRuntime } from "./solpi-runtime";
import type { RequestMeter } from "./metering";
import { deriveProgressBoundaries } from "./economics";
import { planSurfaceBudget, surfaceLimitCharsForWindow, surfaceSpecChars } from "./model-surface";
import { serializeLayer } from "./prefix-churn";
import { amortizedCompactionConfig, measureHeadSurvival, type HeadSurvivalReading } from "./compaction-cost";
import { freshSavings, hasWarmMainPrefix, shouldApplyPrune } from "./prune-batching";
import {
  DEFAULT_PREDICTION_MAX_AGE_MS,
  compactionPrefixDigest,
  shouldStartCompactionPrediction,
  validatePrediction,
  type PredictiveCompactionCandidate,
} from "./compaction-prediction";

type RawMessage = Record<string, unknown>;

// ── 工具规格表已迁 `./tool-specs.ts`（2026-11-19 审计：装配器不该同时是规格表）──────────
// 老地址再导出：28 个消费方与判卷的导入面逐字不变；所有权钉在 tests/tool-specs-home.test.ts。
export { gateToolSpecs, isCoreSurfaceTool } from "./tool-specs";
// 内部消费（sessionToolSpecs 调 gateToolSpecs）：export…from 不进本地作用域，两条都写（loop.ts 同款）。
import { CORE_SURFACE_TOOL_NAMES, gateToolSpecs } from "./tool-specs";
/** 能力没开时可以摘掉的可选工具（2026-09-30 实测读数，`pnpm prompt-cost`）。
 *  为什么要有这张表：固定开销 2286 tok/轮，而它是**每一轮**重送的静态段；
 *  其中 354 tok 属于「这个能力这一轮根本没开、挂着说明书只有成本没有能力」：
 *   · refine_goal  85 tok —— 没武装长任务目标时该工具**恒 fail-closed**
 *     （refine_goal.ts：view === null 即返回「这个会话没有已武装的长任务目标」）；
 *   · remember    269 tok —— `autoMemory` 关掉后没有自动消费者。
 *  摘除必须**规格面与执行面同时**（`installAppTools` 的同名开关）：
 *  只摘一头就是本仓点名的两种失败形状（模型看得见却调不到 / 调得到却看不见）。 */
export const OPTIONAL_TOOL_NAMES = {
  goalTools: ["refine_goal"],
  memoryTools: ["remember"],
  /** 子代理工具族：**固定开销里最大的一块**，且它是每一轮重送的静态段。
   *  缺省挂（能力 4 的正面）；`settings.subagentTools: false` 时整族从模型面摘掉。
   *  关掉它不是为了省钱省到抠——是给「这一轮根本不派 worker」的任务一个诚实的开关：
   *  看不见的工具不会被尝试，模型也就不会把一轮花在派一个派不出来的 worker 上。 */
  subagentTools: [
    "spawn_agent", "wait_for_agents", "cancel_agents",
    "send_agent", "list_agents", "resume_agent", "close_agent",
  ],
  /** `.agent/lsp.json` 没配（或显式 `{"lsp": false}`）时 lsp 工具**必然抛**
   *  「未启用——工作区 .agent/lsp.json 缺少 lsp 配置」（lsp.ts:602）⇒ 挂着它只有成本没有能力。 */
  lspTools: ["lsp"],
} as const;

/** 按需面（progressive disclosure）里**不进常驻工具表**的工具：执行面仍然装着，模型用
 *  `tool_search` 拿到 schema 后可以直接调用（loop 查的是 TOOLS 全表，不是这张可见面）。
 *  选取判据是真实语料的调用分布（`outputs/kernel-probe-2026-11-30/tool-usage.mjs`）：
 *  这 17 把合计约 9.3k 字符/轮，大多数 run 一次都不用；常驻的 20 把覆盖了 15/15 的实际调用。
 *  **不是权限边界**：隐藏不等于禁用；sidechat/worker 的硬白名单是另一层（allowedTools）。 */
export const DEFERRED_TOOL_NAMES: readonly string[] = [
  ...OPTIONAL_TOOL_NAMES.subagentTools,
  ...AUTOMATION_TOOL_NAMES,
  "fs_ops", "git_read", "calc", "web_doc", "read_doc",
];

/** 按需面随 run 只发一次的系统说明：不解释的话，模型会把「看不见」读成「不存在」。
 *  放在稳定段（历史之前）：它为整个 run 不变，不破坏前缀缓存。 */
export const TOOL_DISCLOSURE_NOTE =
  "[工具面] 本会话的常驻工具表是工作集，不是全部能力：子代理、定时任务、文件生命周期（fs_ops）、" +
  "git 只读、计算、文档读取按需提供。需要这些能力时先调 tool_search（query 一句话，detail=schema 取完整参数），" +
  "拿到 schema 后直接发同名工具的 tool call；不要用文字描述“已选定 X”。执行面已授权。缺什么先 tool_search 查。";
/** 附件引用块（`opts.attachmentContext`）的字符上限。生产产物来自
 *  `formatAttachmentContext()`（`src/main/run-attachments.ts`），入口限路径总字符 16,384、
 *  每附件一行包装，产物约 17.4k ⇒ 这里留约 1.9 倍余量，只为拦住**绕过入口**的无界输入。 */
export const ATTACHMENT_CONTEXT_CHAR_LIMIT = 32_768;

/** 运行时注入的工具（插件 skill / MCP server 工具）的模型可见规格。
 *  MCP 侧 parameters 直接是 server 的 inputSchema 原文——不翻译、不裁剪，避免两套 schema 漂移。 */
export interface SessionPluginTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** MCP server 自带注解（§11.7.2 分级输入）。非 MCP 注入项不传 = 按静态写向表判。 */
  grade?: McpGrade;
}

/** 主会话模型可见工具面：与可执行面同源的唯一组装入口。
 *  基础规格来自 gateToolSpecs（按 mode 摘除写向工具），再叠加运行时注入的插件/MCP 工具规格
 *  （注入项也过同一份 mode 判定：只读档只放行带 readOnlyHint 的 MCP 工具，用的是门里那个 isWriteCall）。
 *  同名冲突 = 跳过注入项并计入 skipped（fail-visible 返回给调用方，不静默覆盖基础工具）。
 *  §9.3 的 `disallowed-tools` 走**同一份**判定来源（调用方给 loop 活闸用的那个谓词）：worker 侧是
 *  「规格面 + 实例面 + loop 硬闸」三重（filterWorkerSpecs / filterWorkerTable 同口径），主会话此前
 *  只有后两重 ⇒ 被摘的工具仍占着模型可见清单，模型白叫一次再吃一句"不可用"。 */
export function sessionToolSpecs(
  opts: {
    mode?: PermissionMode;
    pluginTools?: readonly SessionPluginTool[];
    /** 返回摘除者（skill / command 的调用名）= 该工具本 turn 不可用；null / undefined = 保留。 */
    skillDenial?: (name: string) => string | null;
    /** 本 run 没开的能力对应的工具名（见 OPTIONAL_TOOL_NAMES）：从模型可见面摘掉，
     *  与执行面 `installAppTools` 的同名开关必须同进同退。 */
    omitTools?: readonly string[];
    /** `core` = 按需面（默认由 runAgent 传）：`DEFERRED_TOOL_NAMES` 不进常驻表。
     *  `full` = 逐字旧行为（所有静态工具都可见）。判卷与特种面显式传 `full`。 */
    disclosure?: "full" | "core";
    /** 本 run 已通过 `tool_search` 激活的按需静态工具名：core 面据此把它们加回常驻表。
     *  缺省空 = 核心面；`full` 面忽略它。 */
    activeTools?: readonly string[];
  } = {},
): { specs: GlmToolSpec[]; skipped: string[]; removed: { name: string; by: string }[]; note: string } {
  const omit = new Set(opts.omitTools ?? []);
  const deferred = opts.disclosure === "core" ? new Set(DEFERRED_TOOL_NAMES) : null;
  const active = new Set(opts.activeTools ?? []);
  const specs = gateToolSpecs(opts.mode).filter((s) =>
    !omit.has(s.function.name) && (deferred === null || !deferred.has(s.function.name) || active.has(s.function.name)),
  );
  const seen = new Set(specs.map((s) => s.function.name));
  const skipped: string[] = [];
  for (const tool of opts.pluginTools ?? []) {
    if (tool.name === "" || seen.has(tool.name)) {
      skipped.push(tool.name);
      continue;
    }
    // 只读档的写向摘除同样覆盖注入项，且用的是权限门那一份谓词（isWriteCall）：门必拒的 MCP 工具
    // 还挂在模型清单上 = 白叫一轮再吃一句拒绝（任务 #39 同名形状）。基础工具那半在 gateToolSpecs。
    if (opts.mode === "read-only" && isWriteCall(tool.name, tool.grade)) continue;
    seen.add(tool.name);
    specs.push({
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    });
  }
  if (!opts.skillDenial) return { specs, skipped, removed: [], note: "" };
  const kept: GlmToolSpec[] = [];
  const removed: { name: string; by: string }[] = [];
  for (const s of specs) {
    const by = opts.skillDenial(s.function.name);
    if (by) removed.push({ name: s.function.name, by });
    else kept.push(s);
  }
  // 摘除也要说得出口：可见清单静默少几把工具，等于让模型自己猜哪把没了（下一跳才吃一句"不可用"）。
  // 09-27 实测更正：这句原先写「`remember`/`spawn_agent` 这类根本不可申报（装载即出声）」——#19 之后**不成立**，
  // 申报域＝静态表∪注入面（三把编排原语都能被 skill 摘掉，实测见 outputs/cancel-asymmetry-2026-09-27/measure.mts）。
  // 于是多出一格必须说出口的可达态：只摘撤活、留着派活 ⇒ 这一轮的钱花出去就收不回（`strandsWorkersOnSpawn`）。
  const stranded = strandsWorkersOnSpawn(removed.map((r) => r.name), kept.map((s) => s.function.name));
  const note = removed.length === 0 ? "" :
    "[skill 工具面] 本 turn 已按 disallowed-tools 从可见工具表摘除：" +
    removed.map((r) => r.name + "（由 " + r.by + "）").join("、") +
    (stranded
      ? "。另有一格后果要提前说：`spawn_agent` 还在面内而 `cancel_agents` 已被摘 ⇒ **这一轮派出去的 worker 撤不回来**" +
        "（只能等它自己收敛，或由人在面板上撤）。派活前请把它当成不可撤销的开销。"
      : "");
  return { specs: kept, skipped, removed, note };
}

/** 事件日志 → OpenAI 兼容消息序列。
 *  M1d：改走组装器投影 projectContext——compaction 感知（跳过被压 id、offset 注入摘要、fresh start），
 *  assistant_delta 合并与 tool 角色映射逻辑与旧版逐字同构。
 *  指针分叉：从日志对应的受信 session 根建立来源视图（父前缀 + 本地），模型历史由视图投影；
 *  `replay()` / raw 游标仍只认各自文件（本函数不改变 raw 语义）。 */
export async function buildSessionHistory(logPath: string): Promise<RawMessage[]> {
  const root = dirname(logPath);
  const agent = dirname(root);
  const bare = basename(agent) === ".agent" ? dirname(agent) : root;
  const workspace = await realpath(bare);
  const sessionId = basename(logPath).replace(/\.jsonl$/u, "");
  const view = await readSessionView({ workspace, sessionId }, root);
  return projectViewContext(view) as unknown as RawMessage[];
}

export type SessionTransport = (
  messages: GlmMessage[],
  options: GlmOptions | undefined,
  tools: GlmToolSpec[] | undefined,
  call?: ProviderCall,
) => AsyncIterable<ModelOutput>;

/** Session summarizer over the selected transport. Legacy default remains GLM. */
export function createSessionSummarizer(
  model?: string,
  meter?: RequestMeter,
  transport: SessionTransport = streamGlm,
  label = "GLM",
): Summarizer {
  return async (input: SummarizerInput): Promise<SummarizerOutput> => {
    const modelName = model && model !== "" ? model : (process.env.CAIRN_MODEL ?? "glm-5.2");
    const msgs: GlmMessage[] = [
      { role: "system", content: input.system },
      {
        role: "user",
        content:
          (input.priorSummary ? "[上一份摘要（滚动合并输入）]\n" + input.priorSummary + "\n\n" : "") +
          "[压缩范围内的会话记录]\n" +
          input.conversation,
      },
    ];
    let text = "";
    let usage: CompactionUsage | undefined;
    let truncated: string | undefined;
    for await (const e of transport(msgs, { stream: false, model: modelName, ...(meter ? { metering: { meter, category: "summary" as const } } : {}) }, undefined, { signal: input.signal })) {
      if (e.type === "assistant_delta") text += e.text;
      else if (e.type === "usage") usage = { inputTokens: e.inputTokens, outputTokens: e.outputTokens };
      // 非流式分支同样会报「没写完」（providers/openai.ts 读 finish_reason）。收下但不声张就等于
      // 没收——半份摘要会被当成完整结论落进记录，而它替掉的旧事件已经不会再回来了。
      else if (e.type === "turn_truncated") truncated = e.stop_reason;
    }
    if (!text.trim()) throw new Error(`${label} 摘要器返回空摘要`);
    return { text, usage, model: modelName, ...(truncated !== undefined ? { truncated } : {}) };
  };
}

/** §9.6 prompt 档钩子的模型面：与摘要器**同一条 transport 接缝**、同一套事件折法
 *  （`assistant_delta` 累加 / `usage` / `turn_truncated`），只是不带压缩那段包装语——
 *  钩子发给模型的 user 内容就是 hook payload 原文，压缩话术会把判定语境带歪。
 *  「空回文」在这里是**失败**而不是成功：摘要器宁可是错，钩子也不能拿一句空话当"模型判过了"。 */
export function createHookModelCall(
  transport: SessionTransport,
  meter?: RequestMeter,
  label = "provider",
): HookModelCallFn {
  return async (system, user, timeoutMs) => {
    const msgs: GlmMessage[] = [{ role: "system", content: system }, { role: "user", content: user }];
    let text = "";
    let truncated: string | undefined;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort("prompt 钩子超时"), Math.max(1, timeoutMs));
    try {
      for await (const ev of transport(
        msgs,
        // 不带 model：这一跳拨哪一档由注入方（`sessionModelTransport`）绑死，旁路不重猜。
        { stream: false, ...(meter ? { metering: { meter, category: "summary" as const } } : {}) },
        undefined,
        { signal: controller.signal },
      )) {
        if (ev.type === "assistant_delta") text += ev.text;
        else if (ev.type === "turn_truncated") truncated = ev.stop_reason;
      }
    } catch (err) {
      return { ok: false, text, error: label + " prompt 钩子调用失败：" + (err instanceof Error ? err.message : String(err)) };
    } finally {
      clearTimeout(timer);
    }
    if (controller.signal.aborted) return { ok: false, text, error: label + " prompt 钩子超时（" + String(timeoutMs) + "ms）" };
    if (!text.trim()) return { ok: false, text, error: label + " 返回空判断（按失败处理，不当「模型没意见」用）" };
    return { ok: true, text, ...(truncated !== undefined ? { truncated } : {}) };
  };
}

export interface SessionCompaction {
  config?: Partial<CompactionConfig>;
  /** Minimum output reserve for the transport's effective reasoning mode. */
  outputReserve?: (effort: ThinkingEffort | undefined) => number;
  /** 缺省 = 显式 transport，或 legacy CAIRN_API_KEY + GLM。 */
  summarizer?: Summarizer;
  /** system prompt / 工具 schema / 记忆注入开销字符数（触发估算全量计入，§7.3(a)）。 */
  overhead?: AssemblyOverhead;
  /** §9.5：自动压缩档的 PreCompact 生产者（trigger 恒为 "auto"——手动压缩走 agent-runner 那条）。
   *  缺省 undefined = 零行为（无插件会话与既有事件流字节不变）。 */
  onPreCompact?: (trigger: "manual" | "auto") => Promise<void>;
  /** 压缩重写代价摊销（`compaction-cost.ts`）：上一次压缩把整段可缓存头部都打断了，
   *  这一次就多压一点（「一次付账，拿满折扣」）。**缺省关**——关时逐字节零回归，
   *  因为它只动 tail 预算（`tailRatio`/`tailMaxTokens`），而这两个旋钮不在触发判定与硬闸里。 */
  amortizeRewriteCost?: boolean;
  /** Opt-in speculative summary below the normal trigger. */
  prediction?: {
    enabled?: boolean;
    /** Start when estimated tokens cross this fraction of the normal threshold. */
    startRatio?: number;
    maxAgeMs?: number;
  };
}

/** 会话型 provider：每次 stream 从日志重建历史，直接转发网络增量；轮次结束由 loop 控制。
 *  M1d：每次组装前做双条件触发检查——命中即压缩（compaction 事件落盘）再重组装（fresh start）。
 *  M2b：组装投影叠加 prune 类型化裁剪（§7.4，本地零 LLM）+ 符号地图注入（§6.4，指纹缓存；
 *  两者任一异常静默降级为无裁剪/无地图，绝不阻断 loop）。 */
/** M2d：单轮消息组装（纯函数）——稳定段（system / 稳定记忆 / skills / 符号地图 / 降配说明）→
 *  历史投影 → 易变段（RECALL / 附件引用）→ 临时 user 消息。
 *
 *  **为什么只有易变段排在历史之后**（缓存对齐，2026-11-30）：OpenAI 兼容端点的自动前缀缓存吃的是
 *  「整个请求的最长公共前缀」。M7 的 RECALL 段随**本轮问话**变 ⇒ 它若排在历史之前，每次新用户发言
 *  都会在它那里分叉，把后面的整段历史一起重写。稳定记忆（ARCH/DECISIONS/索引/教训）跨轮基本不变，
 *  留在历史之前，才能跟着历史一起命中。
 *  实测真实会话：仅把易变段后置，缓存命中从「只剩固定面（约 6.8k）」变成「覆盖全部历史」。
 *  Anthropic / Gemini 适配器把 system 块整体上提为 systemInstruction（`toAnthropicBody` /
 *  `toGeminiBody`），位置变化对它们只是 system 文本顺序变化，不改变可见性；显式 cache_control
 *  断点本就只落在首条 system 与末个 tool 上，不因这一移动而移动。 */
export function composeTurnMessages(opts: {
  system?: string;
  mapText?: string | null;
  /** 稳定段 + 易变段：`project`/`global` 进前缀，`recallBlock` 进尾部（见文件头口径）。 */
  memory?: Pick<MemoryInjection, "project" | "global"> & { recallBlock?: string | null };
  /** 本次记忆**什么都没注入**时的如实说明（`memoryUnavailableText` 出品）。缺省零行为。
   *  与 `mapText` 那一支同形：缺了它，模型读到的"没有 LESSONS"与"这个工作区没写过教训"就同形（第 315 页）。 */
  memoryNote?: string;
  history: ContextMessage[];
  /** M2e：插件注入面（skill 路由清单 + SessionStart/重挂上下文），缺省零行为。 */
  skills?: string;
  /** 模型面预算降配的如实说明（`model-surface` 出品）。缺省零行为。
   *  刻意排在最后一个 system 块：这一句本来就只在「池子满了」那几轮出现，放前头会把
   *  可缓存前缀自己抖掉——而它要省的就是这份缓存。 */
  surfaceNote?: string;
  /** 按需工具面的说明（`TOOL_DISCLOSURE_NOTE`）：只在 core 面出现，逐 run 不变。
   *  必须落在稳定段（历史之前）——它是一句会话级事实，不该跟易变段一起每轮重写。 */
  toolNote?: string;
  /** Validated local attachment paths. Never contains file contents. */
  attachmentContext?: string;
  /** 本请求末尾额外追加的一条 user 消息，**不进事件日志**（2026-09-30 P2）。
   *
   *  为什么需要这条通道：真 session provider 以事件日志为唯一事实源（`stream(_messages,_tools)`
   *  明确忽略入参），所以「只在内存 messages 里塞一条指令」是发不出去的——
   *  会话末沉淀轮就踩在这个洞上：指令一个字都没到模型，模型把那一轮读成「用户又发了一遍原任务」。
   *  而把指令写进日志也不行：下一轮 context 投影会把它当成用户的真实发言重放。
   *  两者都不是，所以单开一条「只在本次请求里存在」的通道。
   *
   *  位置在**末尾**：前缀缓存按前缀匹配，追加在尾部不动前面任何一段，
   *  所以这一条不会把主会话已经攒下的缓存打掉（沉淀轮能拿到 98.8% 命中就是靠这个）。 */
  ephemeralUserTurn?: string;
  /** 本次请求要附上的图片内容块，**不进事件日志**（与 `ephemeralUserTurn` 同一条理由）。
   *
   *  为什么图片不能走事件流：事件日志是可重放的 JSONL，而一张 2048×2048 的 PNG base64 后
   *  约 3MB —— 写进日志等于让每场会话文件大一个量级，重放与 replay 契约都要为它买单。
   *  而图片又必须真的进请求体（否则识图这件事在协议层就不成立）。所以它只活在这一次请求里。
   *
   *  由 loop 在 `read_image` 返回时投递：投递窗口是**下一轮**（本轮已经把 tool_result 发出去了），
   *  所以它排在 `ephemeralUserTurn` 之后、作为最后一条 user 消息发出。 */
  ephemeralImages?: readonly { type: "image"; dataUrl: string }[];
}): GlmMessage[] {
  const msgs: GlmMessage[] = [];
  // ── 稳定段：整轮不变或只在声明的变异源下变（记忆/skills/地图/降配）───────────────
  if (opts.system) msgs.push({ role: "system", content: opts.system });
  if (opts.memory?.project) msgs.push({ role: "system", content: opts.memory.project });
  if (opts.memory?.global) msgs.push({ role: "system", content: opts.memory.global });
  // 两段都没有、但有那句说明 ⇒ 出声一次（顺序紧跟记忆该出现的位置）。
  if (opts.memoryNote) msgs.push({ role: "system", content: opts.memoryNote });
  if (opts.skills) msgs.push({ role: "system", content: opts.skills });
  if (opts.mapText) {
    msgs.push({
      role: "system",
      content: "[符号地图] 仓库符号索引（def/ref 排名，预算内渲染；用于先看仓库结构再探索）：\n" + opts.mapText,
    });
  }
  if (opts.surfaceNote) msgs.push({ role: "system", content: opts.surfaceNote });
  if (opts.toolNote) msgs.push({ role: "system", content: opts.toolNote });
  for (const m of opts.history) msgs.push(m);
  // ── 易变段：每次用户发言都会变 ⇒ 排在历史之后，只让它们自己失去缓存 ────────────────
  if (opts.memory?.recallBlock) msgs.push({ role: "system", content: opts.memory.recallBlock });
  if (opts.attachmentContext) msgs.push({ role: "system", content: opts.attachmentContext });
  // 末尾那条临时 user 消息：位置在最后，前面一段逐字不动（前缀缓存靠这个才不被打掉）。
  if (opts.ephemeralUserTurn !== undefined && opts.ephemeralUserTurn !== "") {
    msgs.push({ role: "user", content: opts.ephemeralUserTurn });
  }
  // 识图块：接在临时 user 消息之后（图片是「最新给模型看的东西」，放最后最自然）。
  // 与临时消息同一条纪律——只在本次请求里存在，不落事件日志。
  if (opts.ephemeralImages !== undefined && opts.ephemeralImages.length > 0) {
    msgs.push({
      role: "user",
      content: "[read_image] 以下是你要的图片内容：",
      contentParts: opts.ephemeralImages.map((p) => ({ type: "image" as const, dataUrl: p.dataUrl })),
    });
  }
  return msgs;
}

export function createSessionProvider(
  logPath: string,
  opts: {
    system?: string;
    tools?: GlmToolSpec[];
    /** 逐请求重算的工具面。给了它就以它为准：§9.3 的 skill 可能在 run 中途才被点起来，
     *  构造时冻结的清单会把「摘掉」推迟到下一轮，而下一轮明明还能拒得更早（白叫一次 + 说明过期）。
     *  返回值同时带摘除说明，所以规格与解释永远同源同刻。 */
    requestFace?: () => { tools?: GlmToolSpec[]; note?: string };
    transport?: SessionTransport;
    /** Persist and publish system events through the owning session pipeline. */
    emit?: (event: AgentEvent) => Promise<void>;
    compaction?: SessionCompaction;
    /** M2b：符号地图构建器（缺省 = 自建一个；workspace 从 M2B_WORKSPACE env 或 process.cwd()）。 */
    mapBuilder?: MapBuilder;
    /** M2b：地图工作区（缺省 M2B_WORKSPACE env 或 process.cwd()）。 */
    workspace?: string;
    /** 可信宿主解析的记忆主体；缺席 = anonymous session，只读 project/team。 */
    memoryPrincipal?: MemoryPrincipal;
    /** 成员现状复核与生命周期锁；成员主体缺席时 fail closed。 */
    memoryAuthority?: MemoryAuthority;
    /** M2b：地图开关（缺省开；单测/暗卷可关）。 */
    map?: boolean;
    /** 分批裁剪可按最近同模型请求的缓存读数决定是否推迟。缺省逐轮裁剪。 */
    pruneBatching?: boolean | { minSavedTokens?: number; requireCacheHit?: boolean };
    /** M2e：插件注入面（skill 路由清单 / SessionStart 上下文 / 压缩后重挂投影）。缺省零行为。
     *  本 turn 的 disallowed-tools 摘除说明**不在这里**——它随工具面逐请求走 `requestFace`，
     *  两份都给就等于给"清单与解释不同步"留门。 */
    plugins?: {
      skillsRouting?: string;
      hookContext?: string;
      deriveRemount?: (events: AgentEvent[]) => string | null;
    };
    /** 真实通道模型名（缺省 = provider 层读 CAIRN_MODEL env；settings.model 在场时优先）。 */
    model?: string;
    /** Explicit effort reaches transport; native off differs from an unspecified upstream default. */
    thinking?: ThinkingEffort;
    /** 逐请求的思考档策略（质量档）：按当前 run 的事件与轮次决定这一拍用哪档。
     *  返回 undefined 时回落到 `thinking`；缺省不传 = 逐字旧行为（每拍同一档）。
     *  为什么放在 provider 而不在 loop：档位是 wire 参数，只有真正发请求的这一刻
     *  才知道「当前是规划、执行还是返修」；在 loop 里定档会退化成整轮一个值。 */
    thinkingPolicy?: (ctx: { round: number; events: readonly AgentEvent[] }) => ThinkingEffort | undefined;
    /** 调用方**已经解析好**的模型窗口（如 `--model` 自由档位合成 spec 上的那个）。
     *  `opts.model` 那条查表的路只认得表内模型；自由档位的名字按定义不在表里，查表恒为 undefined ⇒
     *  窗口得由调用方递进来，否则这一路的预算只能吃 `DEFAULT_COMPACTION_CONFIG` 的硬编码。 */
    ctxWindow?: number;
    /** Path-only context for validated in-workspace RunRequest attachments. */
    attachmentContext?: string;
    /** 按需工具面的说明（见 `composeTurnMessages` 的 `toolNote`）；缺省零行为。 */
    toolNote?: string;
    /** Provider label used in summarizer failures when transport is not GLM. */
    transportLabel?: string;
    /** 本 provider 每次请求末尾追加的临时 user 消息（不进日志）。见 `composeTurnMessages` 上那条注释：
     *  会话末沉淀轮用它把指令送进请求——既不落日志（否则下一轮会被当用户发言重放），
     *  又能真正到达模型。缺省 undefined = 零行为。 */
    ephemeralUserTurn?: string;
    /** Optional host-owned experimental instruction, assembled before the final context budget check. */
    requestIntervention?: (events: readonly AgentEvent[]) => string | undefined;
    /** 识图通道（`read_image` → 下一轮请求）：provider 每轮组装时从这里取待发的图片。
     *  与 `ephemeralImages` 的区别是**时机**：那个是「这一轮就附上」的一次性块（调用方自己算好），
     *  这个是「loop 什么时候读到图，下一轮就附上」的活盒子。两者都缺省 = 零行为。
     *  形状取 `ImageChannel` 的 peek/take 两面：预算用量 `peek`（不消费），
     *  清空放在最终硬闸之后（`take`）——见 image-channel.ts 里那条实测记录。 */
    imageChannel?: Pick<ImageChannel, "peek" | "take">;
    /** 本次请求附带的图片内容块（不进日志）。见 `composeTurnMessages` 的同名参数。 */
    ephemeralImages?: readonly { type: "image"; dataUrl: string }[];
    solpi?: SolpiRuntime;
  } = {},
): Provider {
  const memoryPrincipal = normalizeMemoryPrincipalForSource(opts.memoryPrincipal ?? anonymousMemoryPrincipal("session"), "session");
  const memoryAuthority = opts.memoryAuthority;
  if (memoryPrincipal.kind === "member" && memoryAuthority === undefined) {
    throw new MemoryIdentityError("invalid_principal");
  }
  const assertMemoryCurrent = async (): Promise<void> => {
    if (memoryAuthority !== undefined) await memoryAuthority.assertCurrent(memoryPrincipal);
  };
  const transport = opts.transport ?? streamGlm;
  const guardedTransport: SessionTransport = async function* (messages, options, tools, call) {
    await assertMemoryCurrent();
    yield* transport(messages, options, tools, call);
  };
  let round = 0; // 注入轮次（地图每 N 轮重算用）
  // 压缩重写代价的实测状态：跨请求才量得出「头部还剩多少可缓存」，故放 provider 级
  // 附件引用块的长度闸（fail-closed，越界直接抛，不静默截断）。
  // 为什么 provider 层要再闸一道：入口 `validateRunAttachments` 限的是**路径总字符**（16,384，
  // `src/main/run-attachments.ts`），渲染后的块还要加每行的「- kind: path=」包装与头尾两行
  // ⇒ 实测产物约 17.4k 字符。那道闸管的是**用户输入**，管不到**直接构造 provider 的调用方**
  // （worker / gym / 脚本 / 单测都是这条路）。少了这道闸，一个超长字符串会一路走到最终硬闸
  // 才炸，报出来的是 `[context_budget_exceeded] final estimated input N`——把一个「参数写错了」
  // 报成「上下文装不下」，是最难查的一类假象。
  // 选 fail-closed 而非截断：截断出来的附件清单是**残缺的**，模型会以为工作区里就那几个附件
  // （与「工作区真的没有别的附件」同形）；抛错至少让调用方知道自己写错了。
  if (opts.attachmentContext !== undefined && opts.attachmentContext.length > ATTACHMENT_CONTEXT_CHAR_LIMIT) {
    throw new Error(
      `[attachment_context_too_large] ${String(opts.attachmentContext.length)} 字符 > 帽 ${String(ATTACHMENT_CONTEXT_CHAR_LIMIT)}` +
      "（入口的 validateRunAttachments 限路径总字符 16384，正常产物约 17.4k；这顶帽是给绕过入口的调用方兜底的）",
    );
  }
  // （turnGenerator 每次 stream() 都是新的生成器，函数内局部变量留不住）。
  let prevRequestLayer = "";
  let headSurvival: HeadSurvivalReading | null = null;
  let predictionCandidate: PredictiveCompactionCandidate | null = null;
  let predictionTask: Promise<void> | null = null;
  let predictionController: AbortController | null = null;
  let predictionGeneration = 0;
  const predictionModelKey = opts.model ?? "default";
  /** 本次请求的**有效模型窗口**（唯一取料口）。
   *  显式窗口优先于查表：自由档位的模型名不在表里，查表那条对它恒为 undefined（M-1）。
   *  走**有效**档位表：自定义家有自述的 contextWindow 时要用它，否则会按内置缺省算窗口
   *  （低估只是提前压缩，高估会撞远端 400 —— 用户在自己配置里写的那个值才是真值）。
   *  压缩预算与工具面帽**共用这一只**（2026-11-30）：两处各算一份窗口 = 同一事实两份真相。
   *  窗口不可得时返回 undefined：两侧各自回落到自己的缺省（压缩按 128k、工具面按绝对帽）。 */
  const activeCtxWindow = (): number | undefined =>
    opts.ctxWindow ?? findSpecByNameOrId(effectiveModelTable(), opts.model)?.ctxWindow;
  // The trigger, cut and final guard all use the active request's budget.
  const budgetConfig = (effort = opts.thinking): CompactionConfig => {
    const window = activeCtxWindow();
    const merged: CompactionConfig = { ...withModelBudget(DEFAULT_COMPACTION_CONFIG, window), ...opts.compaction?.config };
    const inputLimit = typeof window === "number" ? Math.min(merged.inputLimit, window) : merged.inputLimit;
    const reserve = opts.compaction?.outputReserve?.(effort);
    return { ...merged, inputLimit, maxOutputReserve: reserve === undefined ? merged.maxOutputReserve
      : Math.max(merged.maxOutputReserve, scaledOutputReserve(inputLimit, reserve)) };
  };
  const defaultSummarizer = opts.transport || process.env.CAIRN_API_KEY
    ? createSessionSummarizer(opts.model, opts.solpi?.meter, guardedTransport, opts.transportLabel)
    : undefined;
  const selectedSummarizer = opts.compaction?.summarizer ?? defaultSummarizer;
  const summarizer: Summarizer | undefined = selectedSummarizer === undefined ? undefined : async (input) => {
    await assertMemoryCurrent();
    return selectedSummarizer(input);
  };
  const coordinator = opts.compaction
    ? new CompactionCoordinator({
        config: budgetConfig(),
        ...(summarizer !== undefined ? { summarizer } : {}),
        ...(opts.compaction.onPreCompact ? { onPreCompact: opts.compaction.onPreCompact } : {}),
      })
    : null;
  const mapBuilder = opts.map === false ? null : opts.mapBuilder ?? createMapBuilder();
  const workspace = opts.workspace ?? process.env.M2B_WORKSPACE ?? process.cwd();
  const pluginContext = (events: AgentEvent[], liveNote?: string): string | undefined => {
    if (!opts.plugins) return undefined;
    const parts = [opts.plugins.skillsRouting, opts.plugins.hookContext, liveNote].filter((part): part is string => Boolean(part));
    try {
      const remount = opts.plugins.deriveRemount?.(events);
      if (remount) parts.push(remount);
    } catch (err) {
      console.debug("[plugins] 重挂投影失败，跳过:", err instanceof Error ? err.message : String(err));
    }
    return parts.length ? parts.join("\n\n") : undefined;
  };
  // prune 附件（§7.4 存盘回取）：目录与事件日志同级 ⇒ 与日志同生命周期，删会话目录即一起清掉；
  // sessionId 取日志文件名，同一目录里并存的多个会话各有各的附件命名空间。
  const pruneAttachmentsDir = join(dirname(logPath), "prune-attachments");
  const pruneSessionId = basename(logPath).replace(/\.jsonl$/u, "");
  // 本轮前缀是否已被压缩打断（见 `prune-batching.ts` 的 freeRide 注释）：
  // 在压缩后的那次 fresh-start 重组装**之前**置位，由 assemble() 取用并清零。
  let pruneFreeRide = false;
  const assemble = async (): Promise<{
    events: AgentEvent[];
    history: ContextMessage[];
    view?: SessionView;
    replacements?: Map<number, string>;
  }> => {
    // A5（审查根因 5）：增量重放——每轮只解析追加段（旧实现全量读盘+全量投影，整会话 O(n²)）
    const events = await replayIncremental(logPath);
    // M2b prune：本地计算裁剪投影（异常静默 → 无裁剪）
    let replacements: Map<number, string> | undefined;
    /** defer 判定时算过的投影：defer 命中时最终 history 与它同源，直接复用（见 return 处）。 */
    let deferredProjection: { messages: ContextMessage[]; replacements: Map<number, string> | undefined } | undefined;
    try {
      // §7.4「存盘回取」的生产入口：附件目录放在事件日志旁边（同生命周期、同一清理面），
      // sessionId 用日志文件名（同一目录里每个会话一份命名空间）。缺了这一步，打桩里那行
      // 「原文已存附件 …」就是指向空气的路径 —— 本仓点名的「两头断」。
      const freeRideNow = pruneFreeRide;
      pruneFreeRide = false;
      const outcome = computePrune({ events, attachmentsDir: pruneAttachmentsDir, sessionId: pruneSessionId });
      if (outcome.why === "saved" && outcome.replacements.size > 0) {
        const batching = opts.pruneBatching !== undefined && opts.pruneBatching !== false;
        const batchOptions = typeof opts.pruneBatching === "object" ? opts.pruneBatching : undefined;
        const stored = batching ? await persistedPruneIds(events, outcome, pruneAttachmentsDir, pruneSessionId) : undefined;
        const retained = stored === undefined ? undefined : new Map([...outcome.replacements].filter(([id]) => stored.has(id)));
        const savedTokens = stored === undefined ? 0 : freshSavings(outcome.savedByIdTokens, stored);
        let defer = false;
        if (stored !== undefined && stored.size < outcome.replacements.size &&
            (!batchOptions?.requireCacheHit || hasWarmMainPrefix(events, opts.model, savedTokens))) {
          const config = budgetConfig();
          // 这份投影本来只服务估计；defer 命中时最终 history（下面 projectSessionContext）与它
          // 入参逐字相同，留住复用可省一次全量投影（61k 事件实测 21.2ms/请求，defer 命中约 47ms）。
          const estimatedProjection = projectContext(events, retained);
          const batch = shouldApplyPrune({
            enabled: true,
            minSavedTokens: batchOptions?.minSavedTokens,
            savedTokens,
            estimatedTokens: estimateContextTokens(estimatedProjection, {}, calibrateFactor(events)),
            availableTokens: config.inputLimit - config.maxOutputReserve,
            freeRide: freeRideNow,
          });
          defer = !batch.apply;
          if (defer) {
            deferredProjection = { messages: estimatedProjection, replacements: retained };
            console.debug("[prune] 分批推迟:", batch.why);
          }
        }
        if (defer || stored?.size === outcome.replacements.size) {
          replacements = retained;
        } else {
          const persisted = await writePruneAttachments(events, outcome, pruneAttachmentsDir, pruneSessionId, stored);
          replacements = new Map([...outcome.replacements].filter(([id]) => persisted.has(id)));
        }
      }
    } catch (err) {
      console.debug("[prune] 计算失败，本轮跳过裁剪:", err instanceof Error ? err.message : String(err));
    }
    if (opts.solpi?.ledger) replacements = await opts.solpi.project(events, replacements);
    // 指针分叉：本地 raw 事件仍是 `events`（游标/回滚/审计只认它）；模型历史从来源视图生成，
    // 父前缀按各自文件的行号解释。没分叉的会话走原路径，逐字不变。
    const head = events[0];
    let view: SessionView | undefined;
    if (head !== undefined && head.type === "session_meta" && head.fork !== undefined) {
      const root = dirname(logPath);
      const bare = basename(dirname(root)) === ".agent" ? dirname(dirname(root)) : root;
      const workspace = await realpath(bare);
      view = await readSessionView({ workspace, sessionId: pruneSessionId }, root);
    }
    // 复用条件必须三条同时成立：① defer 那段真的投影过；② 没有来源视图（有视图要走 projectViewContext）；
    // ③ replacements 仍是 defer 时那个 Map（solpi 会换新 Map，不能被复用骗过去）。
    const history = deferredProjection !== undefined && view === undefined && replacements === deferredProjection.replacements
      ? deferredProjection.messages
      : projectSessionContext(events, { view, replacements });
    return { events, history, view, replacements };
  };
  // M2b 地图：上下文文件 = 最近 2 个 user_message 里提到的 workspace 相对路径 + 最近 read/edit 的文件
  const contextFilesFromEvents = (events: AgentEvent[]): string[] => {
    const out = new Set<string>();
    for (let i = events.length - 1; i >= 0 && out.size < 8; i--) {
      const e = events[i];
      if (e.type === "tool_call" && (e.name === "read_file" || e.name === "edit_file" || e.name === "write_file")) {
        const p = e.args.path;
        if (typeof p === "string") out.add(p);
        // 一次多份（第 477 页）：批量读进来的那些同样是"最近碰过的文件"，不接线的话
        // 地图的上下文文件面会对这一步**完全瞎**（模型刚读了 20 份，地图却当它没读）。
        // 上限跟着上面那个 8 一起收：一个事件最多填到 8 为止（宁可少进，不许把帽撑破）。
        const many = e.args.paths;
        if (Array.isArray(many)) {
          for (const q of many) {
            if (out.size >= 8) break;
            if (typeof q === "string" && q !== "") out.add(q);
          }
        }
      } else if (e.type === "user_message") {
        for (const m of e.content.match(makePathishRe()) ?? []) out.add(m);
      }
    }
    return [...out];
  };
  /** 最近一条 user_message 原文。问句的两个消费者共用这一个取料点：切片进 `mentionedIdents`、
   *  整句进 `queryText`（各找各的就是「同一件事两份副本」那一族，副本会漂）。 */
  const lastUserContent = (events: AgentEvent[]): string => {
    // 反向 for 而不是 [...events].reverse()：后者每次调用复制整份事件数组（61k 事件实测 1.5ms/次，
    // 每请求 2–3 次）。末条 user_message 靠近尾部时反向扫是 O(1)，拷贝却是 O(n)。
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i];
      if (e.type === "user_message") return e.content;
    }
    return "";
  };
  const mentionedFromEvents = (events: AgentEvent[]): string[] => {
    const idents = new Set<string>();
    for (const m of lastUserContent(events).match(makeMentionedRe()) ?? []) idents.add(m);
    return [...idents];
  };
  // stream(messages, tools)：一次调用 = 一轮模型输出。messages/tools 由 loop 传入，但本会话型
  // provider 以事件日志为唯一事实源（compaction/prune/符号地图组装都在日志投影上，loop 拿不到），
  // 故忽略入参沿用构造时的 opts（gate-check 暗卷路径冻结依赖此契约）。
  let successfulRequests = 0, requestsAtBoundary = 0, lastBoundaryCount = 0;
  const boundarySamples: number[] = [];
  /** P0 装配账：本 provider 实例内的**请求序号**。与 `successfulRequests` 分开是硬要求——后者
   *  只在请求成功 yield 之后才 ++，拿它当序号会让每个失败请求都重复出现同一个号，而「本 run 首
   *  请求」这个采样条件也会跟着错位。 */
  let attemptSeq = 0;
  /** 上一次**记录过**的工具面签名（精确：名字按数组序拼接）。用精确签名而不是「长度+首尾」：
   *  中途换掉/摘掉一把工具时长度可能不变，而那正是本事件要看见的形状（评审 A1/R6）。 */
  let lastFaceSignature: string | null = null;

  /** P0 装配账落流：**观测 only + fail-open**。
   *  写盘失败绝不打断模型请求——本事件每 run 首轮必过，而压缩事件是偶发的；把一个没有
   *  try/catch 的写盘接在这里，等于给每个 run 新加一个单点故障（评审 C4）。
   *  与压缩那支的另一处差别：这里**不 close** 句柄，交给 `createEventLog` 的有界缓存
   *  （`LOG_HANDLE_MAX=32`）持有——照抄 `finally close()` 会让每次 append 变成
   *  open+stat+读尾，把观测变成热路径开销（评审 C5）。 */
  const recordSurfaceAccount = async (
    attempt: number,
    declared: readonly GlmToolSpec[],
    surface: ReturnType<typeof planSurfaceBudget>,
    volatile: { memoryChars: number; skillsBlockChars: number; mapChars: number; attachmentContextChars: number },
  ): Promise<void> => {
    try {
      const signature = declared.map((s) => s.function.name).join("|");
      const faceChanged = lastFaceSignature !== null && lastFaceSignature !== signature;
      lastFaceSignature = signature;
      // 采样（评审 G4）：首请求 ∪ 面变了 ∪ 任何降配。面在 run 中途通常不变，全量落流会让日志
      // 线性膨胀却零增益；而「面变小」（run 中途摘 skill）恰恰只在面变化这一支里才看得见——
      // 旧版把这一问委托给 PC1–PC4，但那些判据只跑在 `prefix-churn-check` 的合成驱动器上，
      // 全仓没有一条读真实会话的逐轮面变化。
      if (attempt !== 1 && !faceChanged && !(surface.account.overChars > 0)) return;
      // 易变侧四项一律照实记，缺项记 0 —— **不因为「可能不准」就省掉不记**：
      // 省掉的话「降配梯看不见的那一半」就彻底没有观测面，而这正是本字段存在的理由。
      // 口径（压缩前快照、非上界、skills 块压缩后可能变大）写在 `events/types.ts` 的字段注释里。
      const volatileChars =
        volatile.memoryChars + volatile.skillsBlockChars + volatile.mapChars + volatile.attachmentContextChars;
      await appendSurfaceAccount({
        type: "surface_account",
        attemptSeq: attempt,
        declaredToolCount: declared.length,
        declaredToolSpecChars: surface.account.toolSpecChars,
        sentToolCount: surface.specs.length,
        sentToolSpecChars: surfaceSpecChars(surface.specs),
        baseSystemChars: opts.system?.length ?? 0,
        volatileChars,
        memoryChars: volatile.memoryChars,
        skillsBlockChars: volatile.skillsBlockChars,
        mapChars: volatile.mapChars,
        attachmentContextChars: volatile.attachmentContextChars,
        limitChars: surface.account.limitChars,
        overChars: surface.account.overChars,
        shortened: [...surface.shortened],
        dropped: [...surface.dropped],
        unresolvable: surface.unresolvable,
        prefixStableChars: surface.prefixStableChars,
        faceChanged,
      });
    } catch (error) {
      // fail-visible：观测面的失败要出得来，但只出到 stderr，不升级成模型请求的失败。
      console.warn("[surface_account] 装配账落流失败（本轮请求继续）:", error);
    }
  };
  const appendInternalEvent = async (event: AgentEvent): Promise<void> => {
    if (opts.emit) return opts.emit(event);
    await createEventLog(logPath).append(event);
  };
  const appendSurfaceAccount = async (event: AgentEvent): Promise<void> => {
    await appendInternalEvent(event);
  };
  const supersedePrediction = (): void => {
    predictionGeneration += 1;
    predictionCandidate = null;
    const controller = predictionController;
    predictionController = null;
    predictionTask = null;
    controller?.abort();
  };
  const startPrediction = (
    snapshot: AgentEvent[],
    estimate: number,
    context: { overhead: AssemblyOverhead; view?: SessionView; replacements?: Map<number, string>;
      config: CompactionConfig; signal?: AbortSignal },
  ): void => {
    const prediction = opts.compaction?.prediction;
    if (!coordinator || !opts.compaction || prediction?.enabled !== true || coordinator.summarizerDisabled) return;
    if (predictionTask !== null || predictionCandidate !== null) return;
    const { config, signal } = context;
    if (signal?.aborted) return;
    if (!shouldStartCompactionPrediction({
      estimateTokens: estimate,
      config,
      ...(prediction.startRatio !== undefined ? { warmRatio: prediction.startRatio } : {}),
    })) return;
    const digest = compactionPrefixDigest(snapshot);
    const baseEventCount = snapshot.length;
    const startedAt = Date.now();
    const generation = ++predictionGeneration;
    const controller = new AbortController();
    predictionController = controller;
    const predictionSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    predictionTask = (async () => {
      const isCurrent = () => generation === predictionGeneration;
      let usageRecorded = false;
      const recordUsage = async (outcome: Awaited<ReturnType<CompactionCoordinator["predict"]>>): Promise<void> => {
        if (usageRecorded || !outcome?.ok || !outcome.event.usage) return;
        usageRecorded = true;
        await appendInternalEvent({
          type: "usage",
          inputTokens: outcome.event.usage.inputTokens,
          outputTokens: outcome.event.usage.outputTokens,
          source: "compaction_prediction",
          model: outcome.event.model ?? predictionModelKey,
        });
      };
      const recordSupersededUsage = async (
        outcome: Awaited<ReturnType<CompactionCoordinator["predict"]>>,
      ): Promise<void> => {
        if (!isCurrent() && controller.signal.aborted && signal?.aborted !== true) await recordUsage(outcome);
      };
      const retireIfSuperseded = async (
        outcome: Awaited<ReturnType<CompactionCoordinator["predict"]>>,
      ): Promise<boolean> => {
        if (isCurrent()) return false;
        // 阈值压缩取代等待中的预测不等于丢弃一次已完成的模型调用：成功返回的 usage 仍要落账。
        // 父 run 已取消时仍按取消语义不落预测 usage。
        await recordSupersededUsage(outcome);
        return true;
      };
      // 两道 abort 复查：任务启动前可能已被取消；predict 等上游摘要返回期间也可能被取消。
      // 取消后不把这条预测的 usage 落进事件流，更不把过期候选交给下一轮采纳。
      predictionSignal.throwIfAborted();
      const outcome = await coordinator.predict([...snapshot], { ...context, signal: predictionSignal });
      if (await retireIfSuperseded(outcome)) return;
      predictionSignal.throwIfAborted();
      try {
        await assertMemoryCurrent();
      } catch (error) {
        // 复核自己报错也不能把已经成功的预测调用变成静默免费；仅限内部 supersede，不覆盖父取消。
        await recordSupersededUsage(outcome);
        throw error;
      }
      if (await retireIfSuperseded(outcome)) return;
      predictionSignal.throwIfAborted();
      if (!outcome?.ok) return;
      const event = outcome.event;
      await recordUsage(outcome);
      if (await retireIfSuperseded(outcome)) return;
      predictionSignal.throwIfAborted();
      const adopted = { ...event } as CompactionEvent;
      delete adopted.usage;
      predictionCandidate = {
        event: adopted,
        baseEventCount,
        prefixDigest: digest,
        modelKey: predictionModelKey,
        createdAt: startedAt,
      };
    })().catch((error) => {
      // run 取消或被同步压缩取代都不是预测失败：不要把预期的 AbortError 当异常告警刷屏。
      if (signal?.aborted || controller.signal.aborted || error instanceof MemoryIdentityError) return;
      console.warn("[compaction] predictive summary failed; synchronous fallback remains available:", error);
    }).finally(() => {
      if (generation === predictionGeneration) {
        predictionTask = null;
        predictionController = null;
      }
    });
  };
  return {
    // H1（第 1330 页）：会话型 provider 自持历史（stream 的 messages 对它是死投影）。声明后
    // loop 不再为它每步算 projectContext(seen)——长会话每步省一次全量投影（判卷 loop-projection-skip）。
    sessionOwnedHistory: true,
    stream(_messages, _tools, call): AsyncIterable<ModelOutput> {
      return turnGenerator(call);
    },
  };
  async function* turnGenerator(call?: ProviderCall): AsyncGenerator<ModelOutput> {
      call?.signal?.throwIfAborted();
      await assertMemoryCurrent();
      const attempt = ++attemptSeq;
      let { events, history, view, replacements } = await assemble();
      // 逐请求工具面：给了 requestFace 就每轮现算（run 中途激活的 skill 下一轮就不再出现在清单里），
      // 否则沿用构造时那份。整轮只用这一个 `tools`——散落着读 opts.tools 会出现同轮两种口径。
      let compactedThisRound = false;
      const face = opts.requestFace?.();
      const declaredTools = face ? face.tools : opts.tools;
      const liveNote = face?.note;

      // ── 易变侧四块（记忆 / skills 块 / 符号地图 / 附件引用）────────────────────────────────
      // **为什么必须排在降配计划之前**：P0 装配账要把它们记进去（`surface_account` 的
      // `volatileChars` 及四个分项），而降配按构造排在压缩之前 ⇒ 事件必须在压缩前落流。
      // 这四块与降配**互不依赖**（谁都不读谁的结果），所以整段上移是纯重排，不改任何判定。
      // 口径钉死在事件定义里（`events/types.ts` 的 `volatileChars`）：记的是这一刻的快照，
      // 压缩那一轮它们会被重建（skills 块甚至可能因为新增重挂资格而变大）⇒ 既不是上界也不是实发值。

      // M2d 固定回注（§8.1.5/§8.1.9）：每轮组装重读两层记忆并重注（压缩后自然重注）。
      // 出口在 `buildMemoryInjectionSafe` 那一道（第 315 页）：这里从前是自己的 catch ＋ `console.debug`
      // ⇒ 一次异常把整段 LESSONS/索引变成**无痕**丢失，而模型读到的"没有记忆"与"这仓库没写过记忆"同形。
      // M7：带上本轮问话做词面检索（RECALL 段）——问句取料与符号地图共用 `lastUserContent` 这一支。
      // 同一可信主体贯穿请求复核与记忆读取；agentId 只作归因，不参与授权。
      const mem = await buildMemoryInjectionSafe({
        workspace,
        queryText: lastUserContent(events),
        principal: memoryPrincipal,
        ...(memoryAuthority !== undefined ? { authority: memoryAuthority } : {}),
      });
      const memory = mem.injection;
      const memoryNote = mem.unavailable;
      const memoryChars = (memory.project?.length ?? 0) + (memory.global?.length ?? 0) + (memory.recallBlock?.length ?? 0);
      let skillsBlock = pluginContext(events, liveNote);
      // M2b 符号地图：仅首轮（历史尚短）注入；异常静默跳过（§6.4 失败降级）。
      // A-4：地图文本先于压缩判定构建——它是**本请求真实要发出去的内容**，
      // 不计进 overhead 的硬预算判定会偏低（与 §7.3(a)「全量计入」同源）。
      const buildMapText = async (historyForMap: ContextMessage[]): Promise<string | null> => {
        if (!mapBuilder || historyForMap.length > 2) return null;
        try {
          const built = await mapBuilder.build({
            workspace,
            mentionedIdents: mentionedFromEvents(events),
            contextFiles: contextFilesFromEvents(events),
            // 整句问话进地图：词面检索吃的是自然语言，`mentionedIdents` 那份标识符切片接不上中文。
            queryText: lastUserContent(events),
            maxInputTokens: 128_000,
            // **预算显式写死，不靠缺省**：`clampBudget(undefined, …)` 返回的是
            // `MAP_TOKENS_DEFAULT`（1024），而 `MAP_TOKENS_MAX`（4096）是**上限**不是缺省——
            // 只读常量表很容易把 4096 当成生产实际值（2026-10-03 实测复核：`clampBudget(undefined, 128_000) === 1024`）。
            // 这里点明缺省是什么，是为了「将来调预算」必须动这一行，而不是被一个没人注意的默认值悄悄改掉。
            budgetTokens: MAP_TOKENS_DEFAULT,
            nowRound: round++,
          });
          return mapInjectText(built);
        } catch (err) {
          // 构建器**抛出来**的那一支（不是它内部 ok:false 的降级）从前只走 console.debug 就返回 null
          // ⇒ 模型读到"这轮没有地图"，与"这仓库没结构"同形。同一句说明，两个出口共用一个措辞。
          const why = err instanceof Error ? err.message : String(err);
          console.debug("[map] 注入失败:", why);
          return mapUnavailableText(why);
        }
      };
      let mapText = await buildMapText(history);
      const attachmentContextChars = opts.attachmentContext?.length ?? 0;

      // 模型面总预算（每请求固定成本）。落这一层而不是工具表面那一层，理由有二：
      // ① 这里同时握有 system 文本与**最终**工具表——预算要按真实要发出去的字节判；
      // ② 每一条装配路径都过这里（主会话 / worker / 靶场 / 探针 / 暗卷都从本 provider 走），
      //   接在 `sessionToolSpecs` 上则会漏掉直接传 `tools:` 的调用方。
      // ⚠️ **不传 `volatileChars` 是有意的**：传了会让降配梯开始为「易变侧太大」而丢工具，而它丢工具
      // 解决不了记忆/skills 块的问题（那是渐进披露的地盘），只会误伤工具面。
      // 另有一个解不开的循环：压缩那侧的开销估算要消费**降配后**的 tools ⇒ 降配必须排在压缩前，
      // 而压缩会重建易变侧 ⇒ 真值要到降配之后才知道。所以易变侧只进**观测**（本事件），不进**判定**。
      // 窗口感知的帽（2026-11-30）：绝对帽不认模型窗口 ⇒ 小窗口模型**第一轮就装不下**
      // （实测窗口 32k ⇒ 可用输入 24k < 缺省固定面 25,565 字符），而压缩对这块结构性无效</
      // （`compaction.ts` 原文：「占大头的是工具面，不是历史」）。窗口不可得时恒用绝对帽。
      const surface = declaredTools && declaredTools.length > 0
        ? planSurfaceBudget({
            specs: declaredTools,
            systemChars: opts.system?.length ?? 0,
            coreNames: CORE_SURFACE_TOOL_NAMES,
            limitChars: surfaceLimitCharsForWindow(activeCtxWindow()),
          })
        : null;
      const tools = surface ? surface.specs : declaredTools;
      // 降配说明单独成块，不搭 `liveNote` 那条便车：`liveNote` 经 `pluginContext` 进 skills 块，
      // 而没有插件/技能的会话根本没有那一块——接在那儿就是「生产者在、消费者不在」。
      const surfaceNoteText = surface?.note ?? "";
      // P0 装配账：**在模型请求发出前**落流（所以序号叫 attempt，不是 request）。
      // 落点 = 最终硬闸**之后**（2026-11-19 归位，ADR 式裁定见下）：硬闸拦下的那一轮「这轮没发生」，
      // fail-closed 的语义是盘上不许多一个字节——观测账不许改写「没发生」这件事。
      // 落点约束：必须在压缩块之后落（压缩块自身的 compaction 事件仍由 coordinator 落流，
      // `compaction.test.ts:481` 的「最后一条」断言不受影响：surface_account 现在排在它的后面）。
      // 详见 tests/surface-account.test.ts「硬闸拦下」一条的新契约（两判据不再互斥）。
      // （本事件**曾**排在硬闸之前，与 `tests/final-budget.test.ts:20` 的「拦下=盘上零字节」
      //   在「有工具面+被拦下」组合上互斥；靠用例形状不撞——2026-11-19 按注释自认的修法归位。）
      // 识图：图片只活在进程内存里（不进事件日志，见 image-channel.ts），所以预算的**两边**
      // 都得在这里显式把它们算上。⚠️ 用 `peek` 不用 `take`：硬闸拦下的那一轮什么都没发出去，
      // 不该顺手把图吞掉（2026-11-03 实测：两张 900×1200 的帧被 intake 后请求被拒，重试时模型
      // 看不到图，历史里的 tool_result 却还写着「已作为图片内容块附上」）。
      const pendingImages = opts.imageChannel?.peek() ?? [];
      const ephemeralImages = [...pendingImages, ...(opts.ephemeralImages ?? [])];
      const ephemeralUserTurn = [opts.ephemeralUserTurn, opts.requestIntervention?.(events)]
        .filter((text): text is string => text !== undefined && text !== "").join("\n\n");
      const compose = (projectedHistory = history) => composeTurnMessages({
        system: opts.system,
        mapText,
        memory,
        history: projectedHistory,
        ...(memoryNote ? { memoryNote } : {}),
        ...(skillsBlock ? { skills: skillsBlock } : {}),
        ...(surfaceNoteText ? { surfaceNote: surfaceNoteText } : {}),
        ...(opts.toolNote ? { toolNote: opts.toolNote } : {}),
        ...(opts.attachmentContext ? { attachmentContext: opts.attachmentContext } : {}),
        ephemeralUserTurn,
        ephemeralImages,
      });
      const factor = calibrateFactor(events);
      // 估算**剔除历史 reasoning 正文**（2026-12-10 实测校准，59 个真实截面 / 13 个会话）：
      // 同一位置 usage.inputTokens 与剔除后的估算比值中位 0.81-0.97，而计入 reasoning 时
      // 1.88-2.46（放大 2.4 倍）。实测代价：会话 #4 在 tokens_before=142,336 触发压缩，
      // 真实用量 44,029 ⇒ 多付一次 15,603 全价重发 + 丢掉 6 万 token 的历史。
      //
      // **触发与硬闸必须同一把尺**（我第一版把它们拆成两把，当场炸了）：触发线用剔除口径、
      // 硬闸用含 reasoning 口径时，reasoning 占比高的会话会在压缩之后**直接撞硬闸报错**
      // （实测 fixture：final estimated input 6,979 > available 4,974），因为压缩救不了这块——
      // 而 reasoning 是回放，不是本轮新增。同一把尺 = 触发先响、硬闸后兜。
      const measure = (messages: GlmMessage[]) => {
        const text = withoutReasoningBodies(withoutImagePayloads(messages));
        const chars = JSON.stringify({ messages: text, tools: tools ?? [] }).length;
        const images = imageTokensOfMessages(messages);
        return { chars, images, tokens: Math.ceil(chars / factor) + images };
      };
      const effort = opts.thinkingPolicy?.({ round, events }) ?? opts.thinking;
      const config = budgetConfig(effort);
      let msgs = compose();
      let size = measure(msgs);
      if (coordinator && opts.compaction) {
        // The cut estimates its own history projection. Supply the remainder of
        // the measured text, including the tool schema and transient messages.
        const historyChars = assemblyChars(history);
        const overhead: AssemblyOverhead = {
          ...opts.compaction.overhead,
          systemChars: Math.max(size.chars - historyChars, opts.compaction.overhead?.systemChars ?? 0),
          imageTokens: size.images,
        };
        const estimate = opts.compaction.overhead
          ? Math.max(size.tokens, estimateContextTokens(history, overhead, factor))
          : size.tokens;
        const decision = shouldCompact(estimate, config);
        // 摊销只可能收紧 tail 预算；overflow 那支由纯函数自己挡掉（已装不下 ⇒ 少压会立刻再撞硬闸）
        const amortize = amortizedCompactionConfig({
          enabled: opts.compaction.amortizeRewriteCost === true,
          headSurvival,
          config,
          ...(decision ? { trigger: decision.trigger } : {}),
        });
        const predictionConfig: CompactionConfig = { ...config, ...(amortize ?? {}) };
        if (decision === null) {
          startPrediction(events, estimate, { overhead, view, replacements, config: predictionConfig, signal: call?.signal });
        }
        if (decision?.trigger === "auto" && predictionTask !== null && predictionCandidate === null) {
          supersedePrediction();
        }
        let adoptedOutcome: Awaited<ReturnType<CompactionCoordinator["maybeCompact"]>> = null;
        if (decision?.trigger === "auto" && predictionCandidate !== null) {
          const candidate = predictionCandidate;
          predictionCandidate = null;
          const verdict = validatePrediction(candidate, {
            events,
            modelKey: predictionModelKey,
            now: Date.now(),
            maxAgeMs: opts.compaction.prediction?.maxAgeMs ?? DEFAULT_PREDICTION_MAX_AGE_MS,
          });
          if (verdict.ok) {
            const projected = projectSessionContext(events, { view, replacements, compaction: candidate.event });
            const after = measure(compose(projected)).tokens;
            if (shouldCompact(after, config) === null) {
              if (opts.compaction.onPreCompact) await runPreCompactHook(opts.compaction.onPreCompact, "auto");
              adoptedOutcome = { ok: true, event: { ...candidate.event, tokens_before: size.tokens, tokens_after: after } };
            } else {
              console.debug("[compaction] discarded predictive candidate: current tail still needs compaction");
            }
          } else {
            console.debug("[compaction] discarded predictive candidate:", verdict.reason);
          }
        }
        const boundaries = opts.solpi?.flags.economicCompaction ? deriveProgressBoundaries(events) : [];
        const outcome = adoptedOutcome ?? await coordinator.maybeCompact(events, decision, { overhead, replacements, signal: call?.signal,
          ...(view !== undefined ? { view } : {}),
          config: predictionConfig,
          ...(opts.solpi?.flags.economicCompaction ? { economics: {
            state: opts.solpi.economics(events), requestsPerBoundary: boundarySamples,
            // Plans specify files, not a trusted count of remaining completion boundaries.
            // Never invent horizon or cache pricing from assistant prose/default ratios.
            remainingBoundaries: null, avgIncrementTokens: null, cacheWriteReadRatio: null,
          } } : {}) });
        await assertMemoryCurrent();
        if (boundaries.length > lastBoundaryCount) {
          if (lastBoundaryCount > 0) boundarySamples.push(successfulRequests - requestsAtBoundary);
          requestsAtBoundary = successfulRequests;
          lastBoundaryCount = boundaries.length;
        }
        call?.signal?.throwIfAborted();
        if (outcome?.ok) {
          if (opts.emit) await opts.emit(outcome.event);
          else {
            const log = createEventLog(logPath);
            try { await log.append(outcome.event); }
            finally { await log.close?.(); }
          }
          compactedThisRound = true;
          pruneFreeRide = true; // 头已经断了：紧接着的那次重组装顺手把该剪的一刀剪掉
          ({ events, history } = await assemble()); // fresh start：重组装（摘要 + tail）
          skillsBlock = pluginContext(events, liveNote);
          mapText = await buildMapText(history);
          msgs = compose();
          size = measure(msgs);
        } else if (outcome && outcome.kind === "failed" && coordinator.summarizerDisabled) {
          console.warn("[compaction] 连续摘要失败已达上限，本会话停用摘要（仅 overflow 紧急截断可用）");
        }
      }
      const available = config.inputLimit - config.maxOutputReserve;
      if (!Number.isFinite(available) || size.tokens > available) {
        const imageNote = size.images > 0 ? `; images ${imageCountOfMessages(msgs)} ≈ ${size.images} token` : "";
        throw new Error(`[context_budget_exceeded] final estimated input ${size.tokens}; available ${available}${imageNote}; request not sent`);
      }
      // P0 装配账（2026-11-19 归位）：硬闸**通过**才落——「这轮真的要发出去了」这一刻才有账，
      // 被拦下的那一轮盘上零字节（与 final-budget 的零字节契约全组合一致）。
      if (surface) await recordSurfaceAccount(attempt, declaredTools ?? [], surface, {
        memoryChars,
        skillsBlockChars: skillsBlock?.length ?? 0,
        mapChars: mapText?.length ?? 0,
        attachmentContextChars,
      });
      await assertMemoryCurrent();
      // 硬闸过了才清空识图盒：被拦下的那一轮图已经随 `msgs` 组装好却一个字节都没发出去，
      // 先把它们留在盒里，用户点「重试」时同一批帧还能再送一次（take 语义见 image-channel.ts）。
      opts.imageChannel?.take();
      call?.signal?.throwIfAborted();
      yield* guardedTransport(msgs, { ...(opts.model ? { model: opts.model } : {}),
        ...(effort !== undefined ? { reasoningEffort: effort } : {}),
        ...(opts.solpi?.meter ? { metering: { meter: opts.solpi.meter, category: "main" as const } } : {}) }, tools, call);
      if (opts.compaction?.amortizeRewriteCost === true) {
        const requestLayer = serializeLayer(msgs);
        if (compactedThisRound && prevRequestLayer !== "") {
          headSurvival = measureHeadSurvival(prevRequestLayer, requestLayer);
        }
        prevRequestLayer = requestLayer;
      }
      successfulRequests++;
      opts.solpi?.sent(msgs, events);
  }
}
