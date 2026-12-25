// main 进程的 agent 接线：IPC "agent:run" 暴露的同一入口（handleAgentRun），不经 UI 也可直调（ipc:check）。
// 工具门：冻结的 runLoop 对 ask 一律拒绝（gate 非 allow 即 deny），因此 loop 固定走 auto 档，
// 真实门在本模块的工具包装里 —— 复用 src/permissions 的 checkPermission，语义与 M0 一致：
// read-only 拒副作用 / default 询问（UI 批准才执行）/ auto 放行；沙箱不可用时写工具强制逐条审批。
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runLoop } from "../agent/loop";
// 断面补落（finally 那一格）要用同一枚哨兵 id 与同一份判据——不重抄字符串、不重写谓词。
import { DELIVERY_GUARD_CALL_ID, describePhantomDelivery, eventsForCurrentRun, findPhantomDelivery } from "../agent/delivery-guard";
import { currentRunStartIndex, nextRunId, runIdOf } from "../agent/run-state";
import { createImageChannel } from "../agent/image-channel";
import type { SteeringChannel } from "../agent/steering-channel";
import { buildMap } from "../agent/map/build";
import { computePrune, writePruneAttachments } from "../agent/prune";
import {
  createSessionSummarizer,
  OPTIONAL_TOOL_NAMES,
  type SessionPluginTool,
} from "../agent/session-provider";
import { ClarifyGate, PlanGate } from "../agent/gates";
// M10 拆分：系统提示词面搬去 `src/agent/system-prompt.ts`。**这里既是本地消费、也再导出**——
// `export … from` 只对外可见、**不进本地作用域**（本次实测踩到：改完立刻 `Cannot find name 'BASE_SYSTEM'`，
// 而本文件下面还有两处在用）。所以写成"先 import 再 export"，两条都在。
import { BASE_SYSTEM, systemPromptFor } from "../agent/system-prompt";
import { withProductPrompt } from "./product-prompt";
import { classifyVerifyFailure, createVerifyHook, defaultExec, withVerifyCauseNote, type ExecFn } from "../agent/verify";
import { resolveVerifyConfig } from "../agent/verify-plan";
import type { VerifyDeclaration } from "../events";
import { QUALITY_MINIMAL_TOOLS, qualityCompactionConfig, qualityThinkingPolicy } from "../agent/quality/policy";
import {
  effectiveRepairFlags,
  KERNEL_PROFILES,
  selectKernelProfileDecision,
  type KernelProfile,
  type KernelProfilePreference,
} from "../agent/kernel-profile";
import { probeEnvironment, renderEnvironmentFacts } from "../agent/quality/env-facts";
import { qualityToolTable } from "../agent/quality/tools";
import { notesDigest } from "../agent/quality/notes";
import { createActionFusion } from "../agent/action-fusion";
import { SolpiRuntime, privateSessionDirectory, observationRecallSpec, solpiEnabled, type SolpiFlags } from "../agent/solpi-runtime";
import { createUsageAttributor } from "../agent/usage-attribution";
import { isSessionLogBusy, markSessionRunLive, unmarkSessionRunLive } from "./session-liveness";
// 既有消费者（compact 等）从这里取；唯一实现在 session-liveness（删除/重命名也共用）。
export { isSessionLogBusy } from "./session-liveness";
import { defaultImpactHook } from "../agent/impact/index.js";
import { createImpactQueryTool, impactQuerySpec } from "../tools/impact-query";
import { createDiagnoseTool, diagnoseSpec, diagnoseSurface } from "../tools/diagnose";
import { createWaitForAgentsTool } from "../tools/wait_for_agents";
import { createCancelAgentsTool } from "../tools/cancel_agents";
import { createAgentLifecycleTools } from "../tools/agent-lifecycle";
import { createRefineGoalTool } from "../tools/refine_goal";
import { createCurrentSessionSearchHistoryTool, searchHistorySpec } from "../tools/search-history";
import { makeWebFetch, webFetch, type WebFetchDeps } from "../tools/web_fetch";
import { loadSearchConfig, makeWebSearch, webSearchSpec, type SearchConfig } from "../tools/web-search";
import { run_shell } from "../tools/run_shell";
import type { AgentEvent, BotDispatchOrigin, EventLog, GoalTurnOrigin, RuntimeFaceStamp, VerifyCommandResult } from "../events";
import { frozenJudgePathSet } from "../frozen";
import { createEventLog, redactEventForLog, replay } from "../events";
// goal 模式：判据与投影全在纯函数面（src/agent/goal.ts），这里只做「读事件流 → 问它 → 落流 → 起下一轮」。
import { GOAL_TURN_CAP_MAX, goalWindowSpend, projectGoal } from "../agent/goal";
// 收束后的三支观测读数（目标漂移 / cost-per-progress / 自进化）2026-10-17 搬去
// `./post-run-readings.ts`：判据仍住在各自的纯模块（goal-drift / cost-per-progress / evolution），
// 那边只做「读事件流 → 问它 → 印一行」，不新增事件类型。
import { emitPostRunReadings, withPostRunReadingsOnThrow } from "./post-run-readings";
// 自进化闭环的**装配侧**：下一轮装配时读回策略补丁并注进 system prompt（让「上一轮的经验」真正
// 回流到下一轮的决策，而不是只记笔记）。落盘那一半随收尾读数搬去 post-run-readings。
import { evolutionPromptNote, evolutionRoutingBias, COMPRESS_EARLY_RATIO } from "../agent/evolution";
import { assembleRunEvolution } from "./evolve/session-assembly";
import { extractTaskPaths } from "../agent/evolve/task-context";
import { registeredBrowserAgentTools, BROWSER_AGENT_SPECS } from "../agent/browser-agent";
// 运行面装载：当前 active 的 content-pack（prompt.md / system.md）拼进同一段 system prompt。
// 工作区没有 modules/ 或没有 active 内容包 ⇒ 空串，系统提示词逐字节不变。
import { activeContentPackSurface, type ContentPackSurface } from "./evolution/activation-host";
// 落流前的文本扫描表（`goal_stopped.reason` 已在表上）：异常原文是外部文本，而这条写入点不经
// loop 那份 redactEventForLog，扫它就得取这张现成的表，不在这里再抄一遍「哪个字段该擦」。
import {
  enterBrowserIsolationScope,
  enterPlanRunScope,
  evaluate,
  formatOutboundApprovalSummary,
  getPlanState,
  inspectSearchQueryEgress,
  isOutboundIrreversibleCall,
  loadWorkspacePermissionRules,
  newAutonomySession,
  planGateBlocks,
  rememberDecision,
  searchEndpointKeyFromConfig,
  seedPendingPlanFromEvents,
  type PermissionMode,
  type PermissionRule,
} from "../permissions";
import { type ProviderKind } from "./settings";
import { getLastWorkspace, setRunWorkspace } from "./runner-workspace";
import { pathOf, sessionExists } from "./sessions";
import { capabilityForModel, validateThinkingEffort, type ThinkingEffort } from "../providers/capabilities";
import type { Provider } from "../providers";
import { customProviderById, effectiveModelTable, findSpecByNameOrId, isFreeformModelId, withCustomProviders } from "../providers/registry";
import { loadCustomProviders } from "./custom-provider-store";
import { customProviderKeyForRun, ensureProviderKey } from "./provider-key-inject";
import { validateRunRequestEnvelope } from "./run-request";
import {
  MODEL_SHELL_TEST_ALIASES,
  mapSandboxTestCommand,
  mapSandboxTestCommandForWorkspace,
  SANDBOX_TEST_ALIASES,
  workspaceDeclaresVitest,
} from "./sandbox-test-command";
export {
  MODEL_SHELL_TEST_ALIASES,
  mapSandboxTestCommand,
  mapSandboxTestCommandForWorkspace,
  SANDBOX_TEST_ALIASES,
  workspaceDeclaresVitest,
};
import { isImageRunAttachment, validateRunAttachments, type ValidatedRunAttachment } from "./run-attachments";
import {
  providerKindFromEnv,
  preferCheapSelection,
  resolveMainModel,
  selectionProviderId,
  type MainModelSelection,
} from "./provider-runtime";
import { TOOLS, type Tool, type ToolResult } from "../tools";
import { remember } from "../tools/remember";
import type { ToolName } from "../tools/base";
export { initMemoryHome } from "../agent/memory/store"; // shell 启动时注入 userData/memory
import { globalMemoryDir, runWithGlobalMemoryRoot } from "../agent/memory/store";
import { runSessionEndDistill } from "../agent/memory/distill";
import { parseBotMention, type BotDefinition } from "../agent/bots";
import { SubmissionLedger } from "../agent/submission-ledger";
import { botDispatchPreamble, resolveBotOrTeamDispatch, type BotDispatchOutcome, type ResolvedBotDispatch } from "./bot-dispatch";
import { BotTeamRegistry, defaultBotsRegistryPath } from "./bot-registry";
import { BotSpendStore, botSpendKey, defaultBotSpendPath, type BotSpendTarget } from "./bot-spend";
import { AskGate } from "./ask-gate";
import type { AskOutcomePayload, AskPayload, RunRequest } from "./ipc-protocol";
import { checkSandbox, runInSandbox, type SandboxStatus } from "./sandbox";
import { resolveRoutingFlags, type RoutingFlagOverrides } from "./routing-flags";
import { PluginRuntime, trustFilePathOf, setCurrentPluginRuntime, currentPluginRuntime, expandPromptCommand, expandSkillInvocation, commandInvokeName, skillInvokeName } from "../agent/plugins";
// `TrustStore` 从**实现文件**取，不从 `../agent/plugins` 取：那边是 `export { … } from "./trust"`
// 的再导出（只对外可见、不进本地作用域，本文件上面 BASE_SYSTEM 那次搬迁踩过同一个坑）。
import { TrustStore } from "../agent/plugins/trust";
import { createVerifyTrustGate } from "./verify-trust-gate";
import { verifySurfaceFingerprint, type VerifyTrustResolver } from "../agent/verify-trust";
import {
  Orchestrator,
  orchestratorForAgent,
  parseSpawnedAgentId,
  type OrchestratorOptions,
  type SpawnArgs,
  type WorkerModel,
} from "../agent/orchestrator";
import {
  createLocalAgentRuntime,
  type LocalAgentOrchestrator,
  type LocalAgentRuntime,
} from "../agent/local-agent-runtime";
// ---- 拆分面（同 provider-key-inject 先例：实现搬去轻模块，本装配根按原路径继续导出）----
// settings/BYOK/license/更新面 → ./settings-handlers；会话列表与崩溃恢复 → ./session-handlers；
// 记忆快照与删除 → ./memory-handlers；「最近一次 run 的工作区」单一事实源 → ./runner-workspace。
import { getAppVersion, setSettingsHostDeps, store } from "./settings-handlers";
import { IPC_PROTOCOL_VERSION } from "./ipc-protocol";
import { buildRuntimeFaceFile, runtimeFaceSettingsOf, writeRuntimeFaceFile } from "./runtime-face-store";
import { stableFingerprint } from "../agent/runtime-face";
import {
  bundleToolDescription,
  installBundleTools,
  loadExecutableBundleSurface,
  type ExecutableBundleSurface,
} from "./evolution/bundle-runtime";
import { requireSessionsDir, resolveSessionRoot } from "./session-handlers";
import { acquireSessionRunLock, type SessionRunLock } from "./session-lock";
// 会话/编排器装配面（唯一构造口 + 崩溃恢复兜底 + 扩展接线 + worker shell 出口）2026-10-17 搬去
// `./session-assembly.ts`（结构债审查报告 #2 的第三缝）。`workerShellRunnerFor` 是导出 API
// （`tests/worker-sandbox-wiring.test.ts` 直接调它看「装不装」这个决定），故两条都写。
import { buildSessionOrchestrator, ensureSessionOrchestrator, setSessionAssemblyDeps, workerShellRunnerFor } from "./session-assembly";
export { workerShellRunnerFor };
import {
  automationsScheduled, initScheduler, installAutomationTools,
  scheduleDataDir, schedulerEverStarted, setSchedulerRuntimeDeps, startScheduler, stopScheduler, updateScheduleCap,
} from "./scheduler-runtime";
import {
  emitGoalEvent, emitGoalStoppedOnThrow, goalNextTurn, setGoalHandlerDeps,
} from "./goal-handlers";
import { setSidechatHandlerDeps } from "./sidechat-handlers";
import { compactSessionLog, firePreCompactHook, runSecurityReportHook } from "./compact-and-report";
import { currentWorkspace, pluginRuntimeOpts, setPluginSnapshot, setStateHandlerDeps } from "./state-handlers";
import {
  denied, gatedTool, installPluginTools, pluginToolSpecsFromRuntime, resolveLivePluginTool, sessionToolFace, setToolGateDeps,
  type CardExtra,
} from "./tool-gates";
import {
  setCardActionDeps,
} from "./card-action-handlers";
// 演示/剧本通道的**数据面**（fixtures 路径 + 剧本枚举 + demo worker 装配）2026-10-17 搬去
// `./demo-scripted.ts`（结构债审查报告 #2：demo 数据面不该驻留装配根）。`scriptedMainModelPath`
// 是导出 API（`tests/usage-attribution.test.ts` 按原路径 import），所以下面**再导出**一次——
// 那条 `export … from` 只对外可见、**不进本地作用域**，故 上面 import、这里 export 两条都要
// （本文件 system-prompt 那次搬迁踩过同一个坑，见下面 M10 那段注释）。
import { DEFAULT_WORKSPACE, loadDemoWorkerModels, scriptedMainModelPath } from "./demo-scripted";
export { scriptedMainModelPath };
// 安全模式的唯一解析口径（显式 env 优先、缺省读设置页）。下面 `export { … resolveSafeMode … }`
// 只对外可见、不进本地作用域，故这里也要 import 一次（与本文件其它「先 import 再 export」同形）。
import { resolveSafeMode } from "./compact-and-report";
// provider 装配面（`resolveProviderKind` + `createProvider`）2026-10-17 搬去 `./provider-assembly.ts`
// （结构债审查报告 #2 的第二缝）。`resolveProviderKind` 是导出 API（`settings-handlers` 与桌面层
// `kernel-host` 都按原路径 import），故同样「先 import 再 export」。
import { resolveProviderKind, createProvider, hookModelCallFor, sessionSummarizerFor } from "./provider-assembly";
export { resolveProviderKind };

// settings 面不反向依赖本模块（避免装配根 ↔ 轻模块成环）：它需要本模块的三处按回调注入。
setSettingsHostDeps({
  resolveProviderKind: () => resolveProviderKind(),
  onScheduleCapChange: (cap) => updateScheduleCap(cap),
  // headless（CLI/判卷）没有保唤实现：noop。桌面壳在 kernel-host 注入 powerSaveBlocker。
  onKeepAwakeChange: () => {},
  onModeChange: (mode) => applyLivePermissionMode(mode),
});

// M4a 调度器接线同理（实现住 ./scheduler-runtime）：它需要本模块的四处活状态，按回调注入。
// 一律传闭包而不是现值：`hooks` 在本调用之后才声明，且会话与钩子都要活读（`DEFAULT_WORKSPACE`
// 随本笔搬成 import 之后值已固定，这里保留闭包写法只为不让两处形状分叉）。
setSchedulerRuntimeDeps({
  defaultWorkspace: () => DEFAULT_WORKSPACE,
  onEvent: (e, logPath) => hooks.onEvent?.(e, logPath),
  runSession: (workspace, args) =>
    handleAgentRun({ message: args.message, mode: args.mode }, {
      sessionId: args.sessionId, workspace, unattended: true, signal: args.signal,
      ...(args.logPath !== undefined ? { logPath: args.logPath } : {}),
    }),
  currentSession: () => currentSession(),
});

// goal 面同理（实现住 ./goal-handlers）：事件推送与价键派生按回调注入，其余依赖它自己 import。
setGoalHandlerDeps({
  onEvent: (e, logPath) => hooks.onEvent?.(e, logPath),
  budgetPriceKeyOf: (selection) => budgetPriceKeyOf(selection),
});

// sidechat 面同理（实现住 ./sidechat-handlers）：事件推送 / 最近 run 日志 / 当前工作区三处活状态注入。
setSidechatHandlerDeps({
  onEvent: (e, logPath) => hooks.onEvent?.(e, logPath),
  lastLogPath: () => lastLogPath,
  currentWorkspace: () => currentWorkspace(),
});

// agent:state / 插件面板 / 工作区解析面同理（实现住 ./state-handlers）：装配根三处活状态注入。
setStateHandlerDeps({
  defaultWorkspace: () => DEFAULT_WORKSPACE,
  sandboxState: () => sandboxState,
  lastLogPath: () => lastLogPath,
});

// 工具门同理（实现住 ./tool-gates）：只需要「当前会话」这一处活状态。
// 安全模式走 `resolveSafeMode`（显式 env 优先、缺省读设置页）：以前工具闸只读
// `process.env.M1E_SAFE_MODE`，而它只在**改设置那一刻**被转发 ⇒ 重启后 `gate` 静默失效。
setToolGateDeps({ currentSession: () => currentSession(), safeMode: () => resolveSafeMode() });

// 交互决议面同理（实现住 ./card-action-handlers）：三门 / 会话 emit / 编排器两路 / 取消信号注入。
setCardActionDeps({
  appAskGate: () => appAskGate,
  appClarifyGate: () => appClarifyGate,
  appPlanGate: () => appPlanGate,
  session: () => session,
  activeOrchestrator: () => activeOrchestrator,
  ensureSessionOrchestrator: () => ensureSessionOrchestrator(),
  interactiveRunAbort: () => interactiveRunAbort,
});

// 会话/编排器装配面同理（实现住 ./session-assembly）：四处模块级活状态 + 扩展接线那个**策略口**注入。
// 一律传闭包而不是现值——`hooks` / `sandboxState` / `lastLogPath` 都在本调用之后才声明，且要活读。
// `orchestratorExtras` 刻意**不搬**：它是策略面（按设置盘决定接哪些开关），且要摸 verifyExec /
// 价键派生 / 插件运行时三个域——搬进去等于把三个域一起拽走。口径与判据写在新模块头上。
setSessionAssemblyDeps({
  activeOrchestrator: () => activeOrchestrator,
  setActiveOrchestrator: (o) => { activeOrchestrator = o; },
  lastLogPath: () => lastLogPath,
  onEvent: (e, logPath) => hooks.onEvent?.(e, logPath),
  sandboxState: () => sandboxState,
  orchestratorExtras: (sandbox, runModel, trust, over) => orchestratorExtras(sandbox, runModel, trust, over),
});

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
// fixtures 一族路径（缺省靶子 / mock / gate / lsp 剧本）2026-10-17 搬去 `./demo-scripted.ts`：
// 「生产 runner 里揣着 demo 数据面」正是审查 #2 点名的那件事。那边的 `DEFAULT_WORKSPACE` 就是原先
// 这里的 `WORKSPACE`——取值一字未动，只把「缺省」写进名字（它确实是**缺省**而非唯一靶子）。
// `SIDECHAT_DEMO_FIXTURE` 更早一步就没了读者：它随 sidechat 面搬去 `./sidechat-handlers.ts`
// （那份自己算 ROOT），装配根里只留下一条零读者的声明，本笔顺手删。
// M10 拆分：系统提示词面（`BASE_SYSTEM` / 按档取面）搬去 `src/agent/system-prompt.ts`
// ——那段是**零依赖的常量文本 + 一个纯函数**，却住在 2,771 行的本文件里，两道门为了取一段常量
// 得 import 整个 runner。**对外接口一行不变**：这里**再导出**（与 `gates.ts` 再导出 `assertion-health`
// 同一惯例），所以 `prompt-cost.ts` / `prompt-surface-check.ts` / 3 个判卷文件都无需改动。
// 搬迁是**逐字**的：8 条变异锚点钉在这份文本的字面量上，锚点的 `src:` 已同步改指新文件。
// （import 在文件头那一段；此处只补再导出——`export … from` 不进本地作用域，不能只写这一条。）
export { BASE_SYSTEM, systemPromptFor };
interface Session {
  mode: PermissionMode;
  askGate: AskGate | null;
  sandbox: SandboxStatus | null;
  /** 当前会话事件管线（落盘 + onEvent 推送）：plan 决议等系统事件经它与 loop 事件同路（与 turn 解耦）。 */
  emit: ((e: AgentEvent) => Promise<void>) | null;
  /** M1c 自治等级会话状态：规则库 / scope 记忆 / 断路器（evaluate 的 session 入参）。 */
  autonomy: ReturnType<typeof newAutonomySession>;
  /** M1e：会话模式（sessionId 在场 = append 到既有会话，不 rm 日志；headless 脚本 = 旧行为）。 */
  sessionId?: string;
  /** 本 run 的 id（"run:<起轮 user_message 的 1-based 事件 id>"）：审批卡按 run 归属绑定（§6 R1）。 */
  runId?: string;
  /** 本场 run 的实际事件日志路径（多根项目文件夹会话不在单例 sessionsDir 下，refine_goal 等须读真路径）。 */
  logPath?: string;
  actionFusion?: ReturnType<typeof createActionFusion>;
}
// 单窗口单任务：UI 串行发 run；ipc:check 亦串行。会话状态仅存活于一次 runAgent。
let session: Session | null = null;

/** 权限档热更新（修改立即生效，不必等下一轮）：同步写入当前交互会话的 mode / autonomy.mode
 *  与编排器 parentMode；不触碰 unattended 定时/后台 run 的独立 RunScope。 */
export function applyLivePermissionMode(mode: PermissionMode): void {
  if (session !== null) {
    session.mode = mode;
    session.autonomy.mode = mode;
  }
  activeOrchestrator?.setParentMode(mode);
}

// 三门通道（模块级，仿 appAskGate）：clarify 表单提交 / plan 批准决议
const appClarifyGate = new ClarifyGate();
const appPlanGate = new PlanGate();

// ---- M3a 编排内核（§4.4）：会话级编排器（worker 生命周期长于父 turn——审批解耦的前提）----
// activeOrchestrator 在 runAgent 收束后**不清空**：worker 的审批应答/取消路由须在父 turn 结束后
// 仍可达（§4.4.3 最大前车之鉴）；跨编排器路由走 orchestratorForAgent / orchestratorForApproval。
let activeOrchestrator: Orchestrator | null = null;

// P3（审查）：交互 run 取消入口——控制器挂模块面，IPC agent:run-cancel 触达；信号沿 runLoop
// 轮界/门等待/长驻工具透传（loop.ts）。unattended run 不经此通道（其取消归超时闸/门控）。
let interactiveRunAbort: AbortController | null = null;

// ---- H3（审查 D-2 立项落地）：RunScope —— run 级会话态随异步链传播 ----
// 旧实现 session/activeOrchestrator 是模块级单例，「后到 run 覆写在途 run」：并发的定时 unattended
// run 会（a）把交互 run 在途工具的审批路由抢到 unattendedAskGate（自动拒绝）、（b）结束时把
// session 置 null 使交互 run 的后续工具全部 fail-closed 假死。AsyncLocalStorage 让每个 runAgent
// 调用的整条异步链（loop await / 门等待 / 工具执行）都读到自己的 scope，工具闭包零签名改动。
// 交互面全局（session/activeOrchestrator）语义不变：只由交互 run 写入、UI decide/state 投影/
// 产后审批路由照旧；unattended run 不再触碰全局。已知边界（显式备案）：插件运行时（M2e 全局
// runtime + TOOLS 注入面）与 appClarify/appPlan 共享门仍是共享面——v1 隔离面 = D-2 验收所限定的
// 审批路由与权限态投影。
interface RunScope {
  session: Session;
  unattended: boolean;
  orchestrator: Orchestrator | null;
  agentRuntime: LocalAgentRuntime | null;
}
const runScopeALS = new AsyncLocalStorage<RunScope>();
/** 工具闭包取「当前 run」的会话态：run 内 = scope（并发隔离）；run 外遗留路径 = 交互面全局（行为不变）。 */
function currentSession(): Session | null {
  return runScopeALS.getStore()?.session ?? session;
}
/** 工具闭包取「当前 run」的编排器：语义同上。 */
function currentOrchestrator(): Orchestrator | null {
  return runScopeALS.getStore()?.orchestrator ?? activeOrchestrator;
}

const agentRuntimesByLogPath = new Map<string, LocalAgentRuntime>();

function currentAgentRuntime(): LocalAgentRuntime | null {
  return runScopeALS.getStore()?.agentRuntime ?? null;
}

function createSessionAgentRuntimeDriver(): LocalAgentOrchestrator {
  const runOwners = new Map<string, Orchestrator>();
  const orchestratorForRun = (runId: string): Orchestrator | null =>
    runOwners.get(runId) ?? orchestratorForAgent(runId);

  return {
    async spawn(args, ctx) {
      const orchestrator = currentOrchestrator();
      if (orchestrator === null) return { ok: false, output: "spawn_agent: 编排器未接线（fail-closed）" };
      const result = await orchestrator.spawn(args, ctx);
      if (result.ok) {
        const runId = parseSpawnedAgentId(result.output);
        if (runId !== undefined) runOwners.set(runId, orchestrator);
      }
      return result;
    },
    async followUp(agentId, messageId, text, threadId, fence) {
      const orchestrator = orchestratorForRun(agentId);
      if (orchestrator === null) return { ok: false, reason: "unknown worker" };
      return orchestrator.followUp(agentId, messageId, text, threadId, fence);
    },
    async waitForAgents(ids, timeoutMs) {
      const groups = new Map<Orchestrator, string[]>();
      const rows: Array<{ agent_id: string; status: string; summary: string }> = [];
      const timedOut: string[] = [];
      for (const id of ids) {
        const orchestrator = orchestratorForRun(id);
        if (orchestrator === null) {
          rows.push({ agent_id: id, status: "unknown", summary: "unknown agent run" });
          continue;
        }
        const group = groups.get(orchestrator) ?? [];
        group.push(id);
        groups.set(orchestrator, group);
      }
      const settled = await Promise.all([...groups].map(async ([orchestrator, group]) => ({
        body: await orchestrator.waitForAgents(group, timeoutMs),
      })));
      for (const { body } of settled) {
        rows.push(...body.rows.map((row) => ({
          agent_id: row.agent_id,
          status: row.status,
          summary: row.summary,
        })));
        timedOut.push(...body.timedOut);
      }
      return { rows, timedOut };
    },
    resumeAgent(agentId) {
      return orchestratorForRun(agentId)?.resumeAgent(agentId) ?? false;
    },
    cancelAgent(agentId) {
      return orchestratorForRun(agentId)?.cancelAgent(agentId) ?? false;
    },
    async appendProtocol(event) {
      const orchestrator = currentOrchestrator();
      if (orchestrator !== null) await orchestrator.appendProtocol(event);
    },
  };
}

function agentRuntimeForLogPath(logPath: string): LocalAgentRuntime {
  const existing = agentRuntimesByLogPath.get(logPath);
  if (existing !== undefined) return existing;
  const created = createLocalAgentRuntime(createSessionAgentRuntimeDriver());
  agentRuntimesByLogPath.set(logPath, created);
  return created;
}

/** run 起一次模型选择：把「env 覆盖 + 设置盘 + 逐请求指定」三输入喂给唯一那把纯函数 `resolveMainModel`。
 *  此前这段式子在两个入口各抄一份、闸的价键另抄第三份（只读设置盘字段），三份里最窄的那份决定了
 *  用户看到的「花了多少」⇒ 收成一处，拨号与折钱不可能再各说各话。 */
export function resolveRunModel(
  settings: { provider: ProviderKind; model: string },
  requestModel?: string,
): MainModelSelection {
  return resolveMainModel({
    forcedKind: providerKindFromEnv(process.env.M0A_PROVIDER),
    configuredKind: settings.provider,
    settingsModel: settings.model,
    legacyEnvModel: process.env.CAIRN_MODEL,
    ...(requestModel !== undefined ? { requestModel } : {}),
  });
}

/** 美元闸的价键 = **这一跳真拨的那个模型**，不是设置盘上那个字段。
 *  为什么（2026-09-27 实测，见 outputs/cost-price-key-2026-09-27/）：`settings.model` 出厂留空是
 *  文档化缺省（「留空 = 由 provider 层取缺省」），per-run 又能指定别的档位 ⇒ 读盘上字段会让闸
 *  ①在缺省配置下算不出价（整闸惰掉：用户买的保险没生效）、②按错档折（指定强档时只读到实付的
 *  1/4，指定便宜档时读到 10 倍 ⇒ 任务被假「预算耗尽」掐掉）。同一个 run 里「估多少」与「花多少」
 *  必须同一个数。demo 通道不拨号不付钱 ⇒ 空串 = 价不可知，由闸出声，绝不折成 $0。 */
export function budgetPriceKeyOf(selection: MainModelSelection): string {
  return selection.kind === "demo" ? "" : selection.spec.model;
}

/** 这一轮主会话的 usage 归因键：真拨号 ⇒ 与美元闸同一个档位名；剧本 / demo ⇒ 空串（不可定价，由消费方出声）。
 *  单独成函数是因为**装配与归因必须答同一个问题**（`createProvider` 依它选传输通道，盖章器依它决定盖不盖）；
 *  抄第二份迟早漂（第十三族），且写成一行内联赋值就没有判卷能进到这个决策点里。
 *  它问的 `scriptedMainModelPath` 2026-10-17 随 fixtures 面搬去 `./demo-scripted.ts`（本文件顶上
 *  import 进来；那里是那份剧本 env 枚举的唯一落点）。 */
export function mainUsageModelOf(selection: MainModelSelection): string {
  return scriptedMainModelPath() === null ? budgetPriceKeyOf(selection) : "";
}

/** 运行时面里的「实际拨号」一栏：provider id + 模型名（demo 恒为 demo）。
 *  与 `budgetPriceKeyOf` 同一条纪律——审计要的是「这一轮到底发给了谁」，不是「设置里写了谁」。 */
export function effectiveSelectionFace(selection: MainModelSelection): { provider: string; model: string } {
  if (selection.kind === "demo") return { provider: "demo", model: "demo" };
  return { provider: selectionProviderId(selection), model: selection.spec.model };
}

/** 用户全局指令进面的形状：**只记指纹与字符数，不记正文**。
 *  正文每轮进系统提示词（改它 = 改模型看到的东西），所以「换了一份」必须可审计；
 *  但它可能含私有内容，整段抄进日志等于把私有文本复制到每份会话。空指令 = 全零，
 *  与「没记」靠字段是否存在区分（调用方只在拿到设置时传）。 */
export function customInstructionsFace(text: string): { sha256: string; chars: number } {
  return { sha256: createHash("sha256").update(text, "utf8").digest("hex").slice(0, 16), chars: text.length };
}

/** 系统附加提示进面的形状（同 `customInstructionsFace` 的纪律：**只记指纹与字数，不记正文**）。
 *  两块（自进化/经验注记 + hooks 上下文）合成一枚指纹：拼法固定、边界不混，
 *  「同字数但换了块」也会变指纹。它们每轮拼进系统提示词 ⇒ 换了一块回放必须看得见。 */
export function promptExtrasFace(evolutionNote: string, hookContext: string): { sha256: string; chars: number } {
  return {
    sha256: stableFingerprint({ evolutionNote, hookContext }),
    chars: evolutionNote.length + hookContext.length,
  };
}

/** M3c 编排器扩展接线（agentRoleFor / workerSummarizer / budget）：runAgent 与会话重派共用同一口径。
 *  - agentRoleFor：插件 agent 角色解析（stages[].role = "plugin-name:agent-name"，§9.6/§9.11-4）；
 *  - workerSummarizer：worker 压缩摘要器（§7.5 同一 runCompaction 链；GLM 暗卷需 CAIRN_API_KEY）；
 *  - budget：会话成本闸（§4.4.8 maxBudgetUsd；0 = off 零行为）。
 *  第三参收成一张对象：S3 信任闸那两个面（调用方断言 + 生产问人）必须**一起**递到 worker 那条接缝，
 *  分成两个位置参数就会有人只递一个（本仓「同一谓词两份副本」那一族）。 */
async function orchestratorExtras(
  sandbox: SandboxStatus | null = null,
  runModel?: MainModelSelection,
  trust: { trustedRepo: boolean; verifyTrust: VerifyTrustResolver | null } = { trustedRepo: false, verifyTrust: null },
  over: RoutingFlagOverrides = {},
): Promise<
  Pick<OrchestratorOptions, "ensureProviderKey" | "agentRoleFor" | "defaultModelSpec" | "workerSummarizer" | "budget" | "routing" | "banditStatePath" | "promptCache" | "impactAnalysis" | "workerVerify" | "workerAutoVerifyRepair" | "workerHooks">
> {
  const s = await store().get();
  // M5b 路由开关的取值面：runtime override（CLI `--bandit/--cascade` 一族）优先，缺席回落到 settings。
  // 合并只在 `resolveRoutingFlags` 一处（纯函数、可单测）——判卷喂它就是喂生产路径本身。
  const routing = resolveRoutingFlags(over, s);
  const resolvedModel = runModel ?? resolveRunModel(s);
  const workerSummarizer = resolvedModel.kind !== "demo"
    ? sessionSummarizerFor(resolvedModel)
    : (process.env.CAIRN_API_KEY ? createSessionSummarizer() : undefined);
  return {
    ensureProviderKey,
    agentRoleFor: (invoke: string) => currentPluginRuntime()?.findAgentRole(invoke) ?? null,
    // §9.10「worker 继承主会话插件启用集」：worker 的工具调用过同一套钩子，视图按 worker 档降权限。
    // 闭包取 currentPluginRuntime()（本函数在装载前就被展开，装载完成后才真正被调）。
    workerHooks: (mode: "read" | "write") => currentPluginRuntime()?.hooks.forWorkerMode(mode) ?? null,
    ...(resolvedModel.kind !== "demo" && scriptedMainModelPath() === null ? { defaultModelSpec: resolvedModel.spec } : {}),
    ...(workerSummarizer ? { workerSummarizer } : {}),
    // 会话成本底线（§4.4.8）：maxUsd = 0 ⇒ 整闸不接（缺省零行为）。单价留给价表兜底，
    // 所以这里必须把**当前真拨的那个模型**一起递下去——只递 maxUsd 会让闸在最常见配置下估不出价，
    // 而递设置盘字段会在「留空」与「per-run 指定档位」两种合法配置下和实付分叉（`budgetPriceKeyOf`）。
    ...(s.maxBudgetUsd > 0 ? { budget: { maxUsd: s.maxBudgetUsd, pricePerMTok: s.budgetPricePerMTok, priceModel: budgetPriceKeyOf(runModel ?? resolveRunModel(s)) } } : {}),
    // M7 影响面读端与主会话同一个设置位（worker 能在动手前问「谁在调用它」）。
    ...(s.impactAnalysis ? { impactAnalysis: true } : {}),
    // W4a：worker 的收束闸**复用同一个设置位**（`autoVerify`）——不新增开关、不改 UI 文案
    // （那行字面就是「写过盘但没自测时，收尾前补跑一遍检查」，worker 合并前正是这一刻）。
    // exec 走沙箱版：worker 的 verify 命令同样来自目标仓库的 .agent/config.json（外部输入）。
    // 缺省（设置关）= 整段不接线，worker 的 runLoop 与今日逐字同形。
    // S3 信任闸（2026-10-05 接线）：worker 拿的是**同一个 resolver**，但 resolver 的键第一维是
    // `repoDir`——write worker 跑在自己的 worktree 里（`orchestrator.ts:1853` 递的就是那个目录），
    // 于是父会话批过的那条批准**顶不掉 worker 的那一问**（谁的执行体谁被问）。
    // 本笔刻意**不**给 worker 加继承通道：仓里没有「worker 沿用父决议」的现成口径（worker 的审批走
    // 编排器的 approval_requested 事件面，不是 appAskGate），要接那条得另开一笔。
    ...(s.autoVerify
      ? {
          workerVerify: (repoDir: string) => createVerifyHook(repoDir, {
            exec: verifyExec(sandbox),
            trustedRepo: trust.trustedRepo,
            ...(trust.verifyTrust ? { trustResolver: trust.verifyTrust } : {}),
          }),
          // 与主会话同一设置位：用户开了返修，worker 的自动红也多要一轮（缺省 false = 零行为）。
          ...(s.autoVerifyRepair ? { workerAutoVerifyRepair: true } : {}),
        }
      : {}),
    // M5b 步骤 9：routingBandit 开关同时开启路由与学习状态持久化（bandit 蕴含 routing——
    // 无路由则无档位决策可学）。状态文件在 .agent/ 系统区（同 permissions.json 口径）。
    // 值 = `over.routingBandit ?? s.routingBandit`（CLI 的 `--bandit/--no-bandit` 从这里翻；本键缺席即按 settings）。
    ...(routing.routingBandit
      ? { routing: true, banditStatePath: join(ROOT, ".agent", "routing-bandit.json") }
      : {}),
    // M5b 步骤 10（任务 #45）：级联蕴含 routing——阶梯起点取「路由当时落到哪一档」、升档靠 pin 换模型，
    // 没有路由这两件事都不存在（单开级联就会退化成花两遍钱跑同一个模型）。与 routingBandit 蕴含
    // routing 同形。缺省 false ⇒ 这一整段不接线，sequencer 每环照旧只跑一次。
    // 值 = `over.routingCascade ?? s.routingCascade`（CLI 的 `--cascade/--no-cascade` 从这里翻）。
    ...(routing.routingCascade ? { routing: true, cascadeUpgrade: true } : {}),
    // A1 写侧断点：只有路由合成真实 provider 档位时才落到 wire（当前唯一有语义的是 Anthropic）。
    // 缺省即开（用户裁决 2026-09-19），所以这里**不打 warn**——routingBandit 缺省关，
    // 一条 warn 会变成每次 run 都刷的噪声；「没路由 ⇒ 没断点」写进 settings 的字段注释里。
    ...(s.promptCache ? { promptCache: true } : {}),
  };
}

interface Hooks {
  onAppend?: (e: AgentEvent, logPath?: string) => void | (() => void);
  onAppendFailed?: (e: AgentEvent, logPath?: string) => void;
  onEvent?: (e: AgentEvent, logPath?: string) => void;
  onAsk?: (p: AskPayload) => void;
  onAskOutcome?: (p: AskOutcomePayload) => void;
}
const hooks: Hooks = {};

/** electron 壳注入 UI 回调；ipc:check 不注入（事件走 onEvent 参数收集）。 */
export function setAppHooks(h: Hooks): void {
  Object.assign(hooks, h);
}




// 最近一次会话日志路径：/compact 缺省压缩对象（UI 单窗口单任务，与 session 同生命周期语义）。
let lastLogPath: string | null = null;


/** IPC "agent:compact"：手动 /compact 入口。
 *  ① 目标 = **用户当前打开的那条会话**：缺省落到 lastLogPath 会压到「本进程最后一次 run 的会话」，
 *     而那条可能早就切走了——压缩错对象，比不压缩更坏（用户以为省了，实际什么都没动）。
 *  ② emit = 落盘 + 推送同路（与 run 内那条演示通道 `pipeline` 一字同口径）。少了落盘：
 *     压缩卡当场看得见，下次 run 重放又是全文 ⇒ 花了一次摘要的钱换个零效果。
 *     compaction-check 走的是演示那条支，所以这条产品支红过也没人看见。 */
export async function handleCompact(
  over: { sessionId?: string; sessionsRoot?: string } = {},
): Promise<{ ok: boolean; error?: string; cardPayload?: Record<string, unknown> }> {
  let logPath: string | null;
  let sessionDir: string | null = null;
  if (over.sessionId !== undefined) {
    const dir = over.sessionsRoot ?? await resolveSessionRoot(over.sessionId);
    if (dir === null || !(await sessionExists(dir, over.sessionId))) return { ok: false, error: "会话不存在，未压缩" };
    logPath = pathOf(dir, over.sessionId);
    sessionDir = dir;
  } else {
    logPath = lastLogPath;
  }
  if (!logPath) return { ok: false, error: "无会话日志（先跑一轮会话再 /compact）" };
  if (isSessionLogBusy(logPath)) return { ok: false, error: "该会话正在运行，先停止再压缩" };
  // 与 handleAgentRun 同一条纪律：压缩摘要器要拨会话所属项目的自定义端点，不能被进程级/聚焦
  // 工作区的全局注册表抢走（additive-only 也不够——同 id 的 session 端点必须胜出）。
  // 工作区从 sessions 根向上推（<project>/.agent/sessions → <project>）；没有 .agent/providers.json
  // 时 loadCustomProviders 返回 absent，withCustomProviders 用空数组 ⇒ 退回全局注册表，零行为变化。
  const workspace = sessionDir !== null
    ? resolve(sessionDir, "..", "..")
    : null;
  const loaded = workspace !== null ? loadCustomProviders(workspace) : { kind: "absent" as const, path: "" };
  const providers = loaded.kind === "ok" ? loaded.derived : [];
  const log = createEventLog(logPath);
  const sessionId = over.sessionId ?? basename(logPath, ".jsonl");
  try {
    return await withCustomProviders(providers, customProviderKeyForRun, async () => {
      const res = await compactSessionLog(
        logPath!,
        async (e) => {
          const hookEvent = { ...e, session_id: sessionId } as AgentEvent;
          const commit = hooks.onAppend?.(hookEvent, logPath);
          try {
            await log.append(e);
          } catch (error) {
            hooks.onAppendFailed?.(hookEvent, logPath);
            throw error;
          }
          commit?.();
          hooks.onEvent?.(hookEvent, logPath);
        },
        currentPluginRuntime()?.hooks,
      );
      return { ok: res.ok, error: res.error, cardPayload: res.cardPayload };
    });
  } finally {
    await log.close?.();
  }
}

let installed = false;
/** 第一场 run 定的定时五件判据（`true` = 装）。**只读**：它唯一的用途是让后一场的异值当场拒，
 *  不参与任何装/摘决策——真装不装看 `installAppTools` 自己那次调用。 */
let installedAutomation = true;
/** 同上的两把：本轮有没有武装长任务目标 / 有没有开自动记忆（决定 refine_goal 与 remember 挂不挂）。 */
let installedGoal = true;
let installedMemory = true;
/** 同上第四把：子代理三件套挂不挂（固定开销里最大的一块，611 tok/轮）。 */
let installedSubagents = true;
/** M2d：remember 门语义（可测工厂）：方案门写禁 / 档位表判 deny·ask·allow。
 *  §8.1.4「remember 属写动作走权限门」；无权限 → ok:false 且不落盘。
 *  裁决走**共用那一份**（`permissions/rememberDecision`）——它读 `SIDE_EFFECT_DECISION` 那一列，
 *  旧写法是 `if (mode === "read-only") … if (mode === "default") …`，**表外档位一路掉到底、直接落盘**，
 *  和 `checkPermission` 修掉的那个 fail-open 尾巴是同一族；
 *  而**主会话与 worker 必须读同一份**（两处各判各的，漂的方向是 worker 那条更松：
 *  worker 的 remember 曾经连卡都不出就把模型控制的文本写进了跨项目注入的全局层）。 */
export function createGatedRemember(deps: {
  getMode(): PermissionMode;
  isPlanBlocked(): boolean;
  /** ask 裁决时的审批口；缺省 = 非交互 fail-closed 拒绝。
   *  第二参是本次工具调用的取消信号：审批卡必须随会话取消收束，不能把 run 挂到 60s 超时。 */
  getAsk(): ((args: Record<string, unknown>, signal?: AbortSignal) => Promise<boolean>) | undefined;
}): Tool {
  return {
    name: "remember",
    async run(args, ctx) {
      const mode = deps.getMode();
      // 裁决口径走**共用那一份**（`permissions/rememberDecision`）——主会话与 worker 同一件事
      // 必须同一个答案，两处各写一份就会漂，而漂的方向是 worker 那条更松。
      const decision = rememberDecision({ scope: args.scope, mode, isPlanBlocked: deps.isPlanBlocked });
      if (decision === "deny") {
        return denied(
          "remember",
          mode,
          deps.isPlanBlocked() ? "方案门：先批后写（当前没有已批准的方案）" : "只读档拒写向工具",
        );
      }
      if (decision === "ask") {
        // 项目层写入免批（2026-10-15 第十一遍业主裁决，与 runSessionEndDistill 同一条口径）：
        // 只影响当前项目、写入即事件可见、记忆面板可删 ⇒ 不值得为它烧一张卡。
        // 此前两条口径分叉的代价是实测的：桌面端会话里 agent 两次想把「本仓 verify 全量
        // 219s 跑不进 60s 帽」这条真事写进项目记忆，两次都被 default 档的 ask 挡掉
        // （无审批口 ⇒ fail-closed）⇒ 下一场会话从零开始踩同一个坑。
        const ask = deps.getAsk();
        if (!ask) return denied("remember", mode, "非交互模式（fail-closed）");
        if (!(await ask(args, ctx.signal))) return denied("remember", mode, "未获批准");
      }
      return remember.run(args, ctx);
    },
  };
}
/** 一次性把 TOOLS 里的写工具换成带门 + 沙箱的包装（runLoop 直接读 TOOLS，无注入点）。
 *
 *  `automation: false` 摘掉 M4a 那五个定时任务工具。**为什么 CLI 要摘**：它们要 `initScheduler`
 *  才有意义（tick 60s / 补跑 7 天 / 并发闸 ≤2，全是长驻进程语义），而 CLI 是一次性进程——
 *  留着它们，模型看得见就会去建，然后每次都撞 `needScheduler()` 白烧一轮审批。
 *  **这一个参数只管执行面；规格面在 `sessionToolFace` 里由同一个 `automationTools` 字段管
 *  （`faceArgs` 同时喂两处）。两处必须一起翻**：只摘执行面的话模型照样看得见这五把工具、
 *  只吃得到 `unknown tool: automation_create`，比现状那句「调度器未初始化（fail-closed）」更难懂。
 *  调度器与 `Scheduler` 类本身不动（长驻服务时再接）。 */
function outboundCardExtra(toolName: string): CardExtra {
  return (args) => {
    if (!isOutboundIrreversibleCall(toolName, args)) return {};
    const summary = formatOutboundApprovalSummary(toolName, args);
    return {
      networkTier: summary.tier,
      recipient: summary.recipient,
      payloadSummary: summary.payloadSummary,
      target: summary.target,
      outboundSummary: summary.summaryText,
    };
  };
}

let installedBrowserAgentRef: ReturnType<typeof registeredBrowserAgentTools> = null;

function installBrowserAgentTools(): void {
  const browserAgent = registeredBrowserAgentTools();
  if (browserAgent === null || browserAgent === installedBrowserAgentRef) return;
  installedBrowserAgentRef = browserAgent;
  // 三件全走统一工具门：navigate 的出网风险由 staticRisk=high + isNetworkCommandCall
  // 判（四档送审、scope 钉 once）；snapshot/pick 同族过门但风险 NONE，正常放行。
  // 裸挂执行面会让 GOLDEN 的权限裁决只停在纸面上。
  // 注：这里**必须**保留逐名点号挂载形——G-B 三面对账（tool-surface-parity）按源文本
  // 静态解析 `TOOLS as unknown as Record<string, Tool>)\.名字 =` 收实例面分母，
  // 换成变量下标循环 = 三件从对账分母里消失（测试读不到，不是没装）。
  // 交互 run 内部触发的定时任务可能继承桌面 IPC 上下文；它自己的 run scope 仍是无人值守。
  const requireInteractiveBrowser = async (): Promise<ToolResult | null> => {
    if (registeredBrowserAgentTools() === null) {
      return { ok: false, output: "侧栏浏览器工具未注册（fail-closed）" };
    }
    const scope = runScopeALS.getStore();
    if (scope?.unattended === true) {
      return { ok: false, output: "无人值守运行无法使用侧栏浏览器（Tier 3 session-auth-browser 隔离）" };
    }
    if (scope?.session.autonomy.sessionBrowserAuthByDomain === false) {
      return { ok: false, output: "Tier 3 会话内认证浏览器已在网络权限设置中关闭（需在设置中开启按域授权后方可使用）" };
    }
    return null;
  };
  (TOOLS as unknown as Record<string, Tool>).browser_navigate = gatedTool("browser_navigate", browserAgent.navigate, requireInteractiveBrowser);
  (TOOLS as unknown as Record<string, Tool>).browser_snapshot = gatedTool("browser_snapshot", browserAgent.snapshot, requireInteractiveBrowser);
  (TOOLS as unknown as Record<string, Tool>).browser_pick = gatedTool("browser_pick", browserAgent.pick, requireInteractiveBrowser);
}

export function installAppTools(opts: { automation?: boolean; omitTools?: readonly string[] } = {}): void {
  // 装/摘的粒度是**进程**（TOOLS 是全局表，守卫只让第一个调用赢），`automationTools` 的粒度是
  // **每场 run**（规格面 faceArgs 每场重算）。两者对不上时——第二场给出与第一场不同的值——
  // 规格面照新值重算、执行面不照做 ⇒ 模型看得见五件、只吃得到 `unknown tool`，正是本仓栽过
  // 多次的那个形状。所以「第一个 run 定终身」这条从散文契约改成硬拒：同值重复（goal 续跑
  // 一轮轮传同一个值）照旧空转，异值当场抛，在那场 run 出门之前就拒。
  const wantAutomation = opts.automation !== false;
  const omit = new Set(opts.omitTools ?? []);
  // automation 必须全程同值；其余可选工具按进程内并集补注入，规格面每场按本次 omit 收窄。
  //
  // 为什么值得为这点字节动结构（2026-09-30 实测读数，`pnpm prompt-cost`）：
  //   refine_goal      85 tok/轮  没武装目标时该工具**恒 fail-closed**（refine_goal.ts:36）
  //   remember        269 tok/轮  autoMemory 关掉后没有自动消费者
  //   ——固定开销共 2286 tok/轮，而它是**每一轮**都重送的静态段。
  // 「能力没开却一直挂着说明书」是纯浪费：模型读了它、还可能在没开的能力上白花一轮。
  const wantGoal = !omit.has("refine_goal");
  const wantMemory = !omit.has("remember");
  const wantSubagents = !omit.has("spawn_agent");
  if (installed) {
    if (wantAutomation !== installedAutomation) {
      throw new Error(
        "installAppTools: 同一进程里第二场 run 的能力开关与第一场不一致（第一场 定时" +
        (installedAutomation ? "装" : "不装") + "，这一场 定时" + (wantAutomation ? "装" : "不装") +
        "）。执行面 TOOLS 只装一次、规格面每场重算，异值会让模型看得见却调不到。",
      );
    }
    // 动态工具（goal/memory/subagents）只增不减，避免 serve 预装与首场 run 的现场状态不同时报错；
    // LSP 常驻基础 TOOLS 并受 gatedTool 保护，不需要补注入。
    const grew = (wantGoal && !installedGoal) || (wantMemory && !installedMemory) || (wantSubagents && !installedSubagents);
    installedGoal ||= wantGoal;
    installedMemory ||= wantMemory;
    installedSubagents ||= wantSubagents;
    if (grew) injectOmitFaceTools();
    installBrowserAgentTools();
    return;
  }
  installed = true;
  installedAutomation = wantAutomation;
  installedGoal = wantGoal;
  installedMemory = wantMemory;
  installedSubagents = wantSubagents;
  injectOmitFaceTools();
  // 浏览器驾驶三件（2026-11-06 业主①）：桌面启动时 registerBrowserAgentTools 注册了才注入
  // 执行面——CLI/headless 无宿主 ⇒ 整族不装，规格面也不付（runtime face 同条件）。规格与
  // 实现同进同退，缺一半都是本仓反复栽的「两头断」。权限面走 evaluate 现判（GOLDEN 实测）。
  installBrowserAgentTools();
  TOOLS.write_file = gatedTool("write_file", TOOLS.write_file);
  TOOLS.edit_file = gatedTool("edit_file", TOOLS.edit_file);
  // M2 补丁工具同罪同罚：它是批量形态的 edit（跨文件、一笔可覆盖多份），必须走同一道门。
  // 不包装 = 直连 TOOLS 的写工具 ⇒ 权限门对它整条缺席（只读档只剩规格面摘除这一层，
  // 模型一旦发出这个名字就会真落盘）——这正是 M7 审计点名的「新工具族静默绕过写禁」形状。
  TOOLS.apply_patch = gatedTool("apply_patch", TOOLS.apply_patch);
  TOOLS.run_shell = gatedTool("run_shell", TOOLS.run_shell, undefined, outboundCardExtra("run_shell"));
  // 读侧三把也进门（2026-10-20 独立评审追出，**HIGH**）：路径通道早就判得出「这个路径是敏感面」
  // （`src/permissions/risk.ts` 的 pathRisk：`.git/config` / `.env` / `.agent/config.json` …），
  // 但那个判据**只在 evaluate 里跑**——而 evaluate 只对被 gatedTool 包装的工具跑。
  // 主会话此前只包了写向与执行类（write_file/edit_file/apply_patch/run_shell/lsp/render_image/web_fetch），
  // **read_file/grep/glob 三把裸挂** ⇒ 判据在那条路上**一次也没跑过**：
  // `read_file {path:".git/config"}` 与 `grep {pattern:"…", path:".git"}` 在**四档里都是零审批**，
  // 凭据直接进模型上下文（还落进会话 JSONL）。worker 那条路一直是包着的（`gatedWorkerTool`），
  // 于是同一个工具、同一套判据、两个出口两个结论——**两层各说各话**。
  // 这一笔把读侧三把接进同一道门：路径命中敏感片段 ⇒ L4-risk 出卡（人点一次才放行），
  // 不命中 ⇒ 照旧 L4-pass 放行（**不抬高文件工具的基线风险**，见 pathRisk 那段口径）。
  TOOLS.read_file = gatedTool("read_file", TOOLS.read_file);
  TOOLS.grep = gatedTool("grep", TOOLS.grep);
  TOOLS.glob = gatedTool("glob", TOOLS.glob);
  // #58：lsp 会 spawn 工作区配置里的命令（`.agent/lsp.json`，外部输入）——同 S3 那条形状。
  // 风险等级由 `src/permissions/risk.ts` 给（high），四档都出卡；不改盘，故不动 SIDE_EFFECT_TOOLS。
  TOOLS.lsp = gatedTool("lsp", TOOLS.lsp);
  // render_image：spawn 浏览器渲染工作区内的 HTML/SVG（识图的另一只眼——read_image 只能读
  // 盘上已有的图片，可视化产物得先渲染才看得见）。同 lsp 那一族：执行外部进程、不改盘 ⇒
  // 风险 high（risk.ts），四档都出卡；截图落 OS 临时目录，workspace 一个字节都不多。
  TOOLS.render_image = gatedTool("render_image", TOOLS.render_image);
  // web_fetch：出网取内容。**走 gatedTool 而不是裸挂**——SSRF 判据在工具内，但"要不要问人"
  // 在权限层，两处都要有：`gatedTool` 负责四档出审批卡 + 非交互 fail-closed，并把 scope
  // 钉成 `once`（`wantsNetwork` 那一条，见 `isNetworkCommandCall` 的注释：没有它，
  // 一次"总是允许"就会把出网永久写成免批）。worker 面不给（worker 出网是无条件 deny）。
  (TOOLS as unknown as Record<string, Tool>).web_fetch = gatedTool("web_fetch", webFetch);
  if (opts.automation !== false) {
    // M4a：agent 工具五件（§12.2.5）——automation_create/update/delete/run_now/list。
    // 一切变更走审批卡（§10.4）；prompt 是持久化攻击面：4k 上限（校验拒）+ 审批卡全文展示（args 原样进审批卡）；
    // workspace-write 及以上档位 → 审批卡红字「将无人值守执行」（§12.2.5）；调度器未初始化 = fail-closed。
    installAutomationTools();
  }
}

/** omit 四旗的执行面注入（幂等，可随并集增长重入）：按 installed 旗补装缺的那几件。
 *  全部走 gated 闭包——补装不改变任何审批语义，只是让「某一场真需要的工具」真正在场。
 *  首装与后续并集增长共用这一个入口（两份注入代码迟早漂，见 omit 累积判据处的注释）。 */
function injectOmitFaceTools(): void {
  // M2d：remember 运行时注入（静态注册表 10 工具，tools-check 判据）
  // `autoMemory` 关掉时不挂：那条路上没有自动消费者，留着它等于每轮白付 269 tok 的说明书。
  // 代价说清楚——开了这个开关就**真的没有**手动记一笔的入口（重开 settings 即回来）。
  if (installedMemory) (TOOLS as unknown as Record<string, Tool>).remember = createGatedRemember({
    getMode: () => currentSession()?.autonomy.mode ?? "default",
    isPlanBlocked: () => planGateBlocks(getPlanState()),
    getAsk: () => {
      const s = currentSession();
      if (!s?.askGate) return undefined;
      return async (args: Record<string, unknown>, signal?: AbortSignal) => {
        const r = await s.askGate!.request("remember", args, {
          reason: "记忆写入（默认档逐次审批）", risk: "low", ...(signal !== undefined ? { signal } : {}),
          ...(s.runId !== undefined ? { runId: s.runId } : {}),
          ...(s.sessionId !== undefined ? { sessionId: s.sessionId } : {}),
        });
        return r.outcome === "approved";
      };
    },
  });
  // M3a：spawn_agent 运行时注入（installAppTools 运行时注入先例；静态注册表 10 工具不动）。
  // 编排器未接线（headless 直调 loop）= fail-closed 拒绝。
  // 派生审批**由 orchestrator 按风险分级**出卡（写租约相交 / pipeline / supervise / merge 四处
  // approval_requested），此处不再叠一张 blanket 卡：实测那样会让 agents-check C 段 9 条全红
  // （default 档的只读调研 spawn 也被拦，worker 根本派不出来），且与 pipeline 的既有卡重复。
  //
  // `settings.subagentTools: false` 时整族不挂（省 611 tok/轮，固定开销里最大的一块）。
  // **规格面与执行面必须同进同退**（同一个 `omit` 名单驱动两处）：
  // 只摘执行面 = 模型看得见却只吃得到 `unknown tool`；只摘规格面 = 模型看不见却调得到。
  if (installedSubagents) {
    (TOOLS as unknown as Record<string, Tool>).spawn_agent = {
      name: "spawn_agent",
      async run(args, ctx) {
        const orch = currentOrchestrator();
        if (!orch) return { ok: false, output: "spawn_agent: 编排器未接线（fail-closed）" };
        const runtime = currentAgentRuntime();
        const mode = args.mode;
        const task = args.task;
        if (runtime !== null && (mode === "read" || mode === "write") && typeof task === "string") {
          const spawned = await runtime.spawnWithReceipt({
            task,
            mode,
            ...(typeof args.role === "string" ? { role: args.role } : {}),
            ...(typeof args.model === "string" ? { model: args.model } : {}),
            ...(typeof args.max_turns === "number" ? { maxTurns: args.max_turns } : {}),
            ...(Array.isArray(args.resources) && args.resources.every((item) => typeof item === "string")
              ? { resources: args.resources as string[] }
              : {}),
          }, args as SpawnArgs, { ...(ctx.callId !== undefined ? { callId: ctx.callId } : {}) });
          return spawned.result;
        }
        return orch.spawn(args as SpawnArgs, { callId: ctx.callId });
      },
    };
    // W1a：收队工具（与 spawn_agent 同一注入面、同一「编排器未接线即 fail-closed」口径）。
    // 走 currentOrchestrator() 而不是直接读 activeOrchestrator：H3-P3 的 RunScope 并发隔离靠它，
    // 绕过去会让并发的 unattended run 抢到交互面的编排器（那是 D-2 立项专门修掉的洞）。
    (TOOLS as unknown as Record<string, Tool>).wait_for_agents = createWaitForAgentsTool(() => currentOrchestrator());
    // 动态调整的另一半：模型自己撤自己派出的 worker（同一注入面、同一 fail-closed 口径）。
    // 缺它时 join 文案里那句"可再取消"就是一扇不存在的门，而"派错了只能干等它跑完"是能力 4 的反面。
    (TOOLS as unknown as Record<string, Tool>).cancel_agents = createCancelAgentsTool(() => currentOrchestrator());
    const lifecycle = createAgentLifecycleTools(() => currentAgentRuntime());
    (TOOLS as unknown as Record<string, Tool>).send_agent = lifecycle.send_agent;
    (TOOLS as unknown as Record<string, Tool>).list_agents = lifecycle.list_agents;
    (TOOLS as unknown as Record<string, Tool>).resume_agent = lifecycle.resume_agent;
    (TOOLS as unknown as Record<string, Tool>).close_agent = lifecycle.close_agent;
  }
  // 长任务锚点的模型侧「改措辞」：落的是与人同一条 goal_set（一份事实源），但带 set_by:"model"，
  // 而投影层不因此挪动窗口锚点/轮次帽 ⇒ 模型能把自己的目标写进每轮提醒，拿不到续跑额度（那两条归人）。
  // 本轮没武装目标时不挂：`createRefineGoalTool` 在 view === null 时**必然**返回
  // 「这个会话没有已武装的长任务目标」⇒ 挂着它只有成本没有能力（85 tok/轮 × 每轮）。
  if (installedGoal) {
    (TOOLS as unknown as Record<string, Tool>).refine_goal = createRefineGoalTool(async () => {
      const s = currentSession();
      if (!s?.sessionId) return null;
      const targetLog = s.logPath ?? pathOf(requireSessionsDir(), s.sessionId);
      const events = await replay(targetLog).catch(() => [] as AgentEvent[]);
      const view = projectGoal(events);
      if (!view) return null;
      return {
        objective: view.spec.objective, maxTurns: view.spec.maxTurns, maxUsd: view.spec.maxUsd,
        turn: view.turn, stopped: view.stopped,
      };
    });
  }
}

const appAskGate = new AskGate({
  // 审批卡的会话归属在这里盖上：`AskGate` 自己的 pending 键只有 askId（进程内自增序号，
  // 无会话维度），而「这张卡在问哪个会话」只有发卡这一刻的 run 作用域知道 —— AsyncLocalStorage
  // 把「当前 run 的 session」透到这里，工具闭包不必改签名。缺省（headless／无 sessionId 的 run）
  // 留空 = 归属未知，渲染层按未知处理，不猜。
  notify: (req) => {
    const sid = req.sessionId ?? currentSession()?.sessionId;
    hooks.onAsk?.(sid === undefined ? req : { ...req, sessionId: sid });
  },
  notifyOutcome: (askId, outcome, reason) => hooks.onAskOutcome?.({ askId, outcome, reason }),
  // #96：`onAsk` 是可选注入（`setAppHooks` 只 `Object.assign`）。没注册时 `notify` 那一句会静默丢弃，
  // 而这一等只有 60s 看门狗会叫醒它——写向工具的回执挂在一张送不出去的书面上，整场 run 停在原地。
  // 判据取"当场读得到钩子"而不是"构造时读到过"：壳可以在第一场 run 之后才注册（也才取消注册）。
  hasAnswerer: () => hooks.onAsk !== undefined,
});

// ---- M4a：定时任务调度器接线（§12.2）——实现住 ./scheduler-runtime（拆分面先例），
// 本装配根只留 serve 常驻入口这一块拼装（装工具面 + 初始化 + 启动）；公开面在文件尾按原路径再导出。

/** serve 常驻入口（M4 路线图：调度器真落地——此前 initScheduler 全树零生产调用者，审计点名的那格）。
 *  装自动化工具面（automation 五件在常驻进程里才有意义）＋初始化＋启动调度器；
 *  触发执行器已在 initScheduler 内接 `makeScheduledExecutor`（触发 = 全新会话的真实代码路径）。
 *  停止交给 CLI 的 SIGINT 处理（返回的 stop 即 stopScheduler）。 */
export async function serveScheduler(opts: {
  workspace: string;
  isAgentBusy?: () => boolean;
  isIdleWorkspaceAvailable?: (workspace: string) => boolean;
}): Promise<{ stop: () => void }> {
  // 预装执行面（scheduler-wiring ① / automation-mount ④ 钉住：跑过 serve 的进程两面必须齐全）。
  // omit 四旗在 installAppTools 里走**累积并集**（2026-10-06 桌面接管笔）：serveScheduler 先于
  // 一切 run 预装「全要」，此后任何一场 run 无论算出什么 omit 面，都只会是它的子集或触发补装
  // ——不会再像严判时代那样把桌面 / CLI --serve 进程的第一场 run 一律炸掉
  // （CAIRN_SMOKE 实测红：第一场 记忆装 / 这一场 记忆不装）。
  initScheduler({
    dataDir: scheduleDataDir(opts.workspace),
    sessionsDir: join(opts.workspace, ".agent", "sessions"),
    workspace: opts.workspace,
    ...(opts.isAgentBusy !== undefined ? { isAgentBusy: opts.isAgentBusy } : {}),
    ...(opts.isIdleWorkspaceAvailable !== undefined ? { isIdleWorkspaceAvailable: opts.isIdleWorkspaceAvailable } : {}),
  });
  installAppTools({ automation: await installTimeAutomationFace(opts.workspace, undefined) });
  await startScheduler();
  return { stop: stopScheduler };
}


let sandboxState: SandboxStatus = { available: false, reason: "尚未自检" };

/** 自检沙箱（app 启动时 / 检查脚本入口调用）。**返回自检结果**：调用方（CLI）要把「不可用」
 *  明写给用户看，而重复调一次 `checkSandbox` 就是多 spawn 一个进程——自检只有一份事实。 */
export async function initSandbox(): Promise<SandboxStatus> {
  sandboxState = await checkSandbox();
  return sandboxState;
}

/** M7 影响面：写工具成功后回注跨文件波及（护栏能力）。缺省由 `DEFAULT_SETTINGS.impactAnalysis`
 *  决定（用户裁决 2026-09-27 翻成**开**）；直接调 `runAgent` 而不给这个键时按关处理
 *  ——`runAgent` 是内层入口，生产调用者（`handleAgentRun`）总是显式把 settings 的值传下来。 */
/** 质量档的上下文前缀：环境事实 + 最近笔记。确定性、同盘同文，便于前缀缓存命中。 */
async function qualityContextNote(workspace: string): Promise<string> {
  const facts = await probeEnvironment(workspace);
  const digest = await notesDigest(workspace);
  return "\n\n" + renderEnvironmentFacts(facts) + (digest === "" ? "" : "\n\n[quality notes: recent]\n" + digest);
}

export interface ImpactOptions {
  impactAnalysis?: boolean;
}

export interface RunOptions extends SolpiFlags, ImpactOptions {
  /** 能力 5 收束闸：写过盘但模型没自调 verify 时，收束前补一拍验证并把红字落进事件流。
   *  缺省**开**（同族是 `impactAnalysis` / `promptCache`）；一拍 = 真跑一遍 lint/test。 */
  autoVerify?: boolean;
  /** 任务自带判据（spec 2026-11-04）：给了就按它判，不给仍读仓库配置。 */
  verifyDeclaration?: VerifyDeclaration;
  /** M5b 路由开关 runtime override（CLI `--bandit/--cascade` 一族；同 actionFusion / autoVerify
   *  口径：settings 开闸另议）。字段缺席 = 用 `RunOverrides` 里同名的两枚分别覆盖，最终由
   *  `resolveRoutingFlags` 与 settings 合。缺省缺席 ⇒ 与这两枚旗标存在前逐字同形。 */
  routing?: RoutingFlagOverrides;
  /** 质量档：强制绿验、最小工具面、环境事实注入、分阶段思考档。缺省 false = 逐字旧行为。 */
  quality?: boolean;
  /** 内核档位（`--profile lean|standard|deep`）。缺席 = 按任务形状自动选。
   *  档位只影响一组有界参数（步数帽/思考档/返修开关/压缩触发线），并在 run 起点写进运行时面指纹。 */
  kernelProfile?: KernelProfilePreference;
  /** 思考档（§S8）：一路带到请求体。这里是校验后的**生效**档位（可能来自模型缺省），
   *  不是「用户是否说过」——后者看 `thinkingExplicit`。 */
  thinking?: ThinkingEffort;
  /** 思考档是不是**用户显式给的**（不是 `validateThinkingEffort` 填的模型缺省）。
   *  内核档位的思考档只在没有用户显式值时生效——见 `provider-assembly.ts#kernelThinking` 的优先级。 */
  thinkingExplicit?: boolean;
  /** 能力 5 的返修那一环（拍红 → 再要一轮去修 → 重验一次，上限一次）。
   *  **只从 settings 取，不留 override 槽**：`handleAgentRun` 的两个产品调用者从不传它，
   *  留 `over.X ??` 就是给一条永远走不到的左半边钉锚点（同 `impactAnalysis` 那一族的做法）。 */
  autoVerifyRepair?: boolean;
  /** 能力 12 交付断言的返修环：落红后再要一轮去补做（缺省 undefined = 落红即收束）。 */
  deliveryRepair?: boolean;
  /** S3 信任闸（调用方断言那一层）：true = **这个调用方**担保这批命令，不经信任表也不发审批卡。
   *  **缺省 false**——verify 命令 100% 来自仓库自带文件（.agent/config.json / package.json /
   *  Makefile 探测），而那条执行路径上没有权限判定。自建 fixture / 自有仓库的调用方（判卷、
   *  gate-check、基准）显式传 true。
   *  2026-10-05 起 false **不再是终态**：生产路径改走「按 (repoDir, verify 面内容) 查那把现成的
   *  信任表，查不到就经审批卡问人，批准才跑并登记」（装配点在 runAgent 里，判卷
   *  `tests/verify-trust-fingerprint.test.ts`）。IPC 白名单里没有这个键、也不该有：
   *  它不是一个「用户可以从界面打开的开关」，而是一次一问的决议。 */
  trustedRepo?: boolean;
  /** 第 9 点·轮中插话的收件盒（同上：由持有 IPC 会话表的调用方递进来；缺省 = 零行为）。 */
  steering?: SteeringChannel;
  workspace: string;
  message: string;
  mode: PermissionMode;
  logPath: string;
  /** Resolved once by handleAgentRun; direct callers may omit and get the settings/env selection. */
  modelSelection?: MainModelSelection;
  /** Canonical in-workspace references; contents are never copied into RunRequest or preload. */
  attachments?: ValidatedRunAttachment[];
  /** 出网工具的传输层注入点（**测试缝**，生产永不传）。
   *
   *  为什么需要它：`web_fetch` 此前在 `installAppTools` 里挂的是模块级单件
   *  （`gatedTool("web_fetch", webFetch)`），于是任何走 `runAgent` 的判卷都在**真连**
   *  那个 URL。实测代价（2026-10-16）：`tests/gated-tools.test.ts` 两条出网用例全量跑时
   *  时红时绿——`curl` 通而 Node `fetch` 报 `Client network socket disconnected before
   *  secure TLS connection was established`。一条**测权限门接线**的用例被网络抖动拖着走，
   *  而它要断言的事（卡真的弹、批了才真跑、拒绝一个字节都不出）跟网络毫无关系。
   *
   *  形状与 `diagnose` / `web_search` 的注入同族（两者都按 run 现造、经 runLoop 的
   *  `tools` 覆盖进去），不另设一套机制。缺省 undefined ⇒ 逐字走原来那条单件，
   *  生产路径一个字节都不变。 */
  webFetchDeps?: WebFetchDeps;
  /** M1e：会话模式 —— 日志 append 到既有会话（不 rm）。缺省 false（旧行为：fresh 日志）。 */
  sessionId?: string;
  onAppend?: (e: AgentEvent) => void | (() => void);
  onAppendFailed?: (e: AgentEvent) => void;
  onEvent?: (e: AgentEvent) => void;
  /** 缺省 = 非交互（ask 按 deny，fail-closed，与 M0 一致）。 */
  askGate?: AskGate;
  /** 缺省 = 不做沙箱包裹。 */
  sandbox?: SandboxStatus | null;
  /** M4a 无人值守（§12.2.4）：会话尾自动沉淀跳过（审批必被拒 = 纯噪音）；审批门由调用方给 unattended 门。 */
  unattended?: boolean;
  /** 这条 run 现场没有人能应答（CLI 管道）。只影响 clarify/plan 门的超时，不关沉淀。 */
  noAnswerer?: boolean;
  /** plan 模式（用户武装）：true ⇒ 本轮无论模型是否自愿提交方案，未获批即写禁。
   *  缺省 false = 逐字同武装前。只有用户侧（RunRequest / settings）能置位，模型无入口。 */
  planRequired?: boolean;
  /** 这一段会话有没有武装长任务目标（`--goal` / RunRequest.objective / goal 续跑轮）。
   *  只用于一件事：没武装时把 `refine_goal` 从模型可见面摘掉——那个工具在无目标时
   *  **恒 fail-closed**（refine_goal.ts），挂着它每轮白付 85 tok 的说明书。 */
  goalArmed?: boolean;
  /** goal 模式的自动续跑轮：在场 = 这条 user_message 由 harness 代发，origin 落流可审计。
   *  缺省不进 origin 字段 ⇒ 事件字节与从前逐字相同。 */
  goalTurn?: GoalTurnOrigin;
  /** M5：Bot/Team 派发来源；只在首轮写入 user_message.origin（ADR 0005）。 */
  botDispatchOrigin?: BotDispatchOrigin;
  /** Bot/Team 身份说明：进系统提示，不写进 user_message 正文。 */
  botPreamble?: string;
  /** M5：Bot allowedTools 摘除谓词；与 skillDenial 合成同一份规格面/执行面谓词。 */
  toolDenial?: (tool: string) => string | null;
  /** M4a 超时闸一：取消信号（loop 轮界收束，§4.4.8 AbortController 同族）。 */
  signal?: AbortSignal;
  /** C1: opt-in main-run write/edit + configured lint; never forwarded to workers. */
  actionFusion?: boolean;
  /** 装不装 M4a 那五个 `automation_*` 定时任务工具。**执行面是进程级的**（`installAppTools`
   *  只让第一个调用赢），所以同一进程里各场 run 必须给同一个值；给成异值会在
   *  `installAppTools` 当场抛，而不是让规格面（这槽每场重算）与执行面悄悄分家。
   *  缺省（不传）= 由 `installTimeAutomationFace` 按**盘上事实**判：本工作区有任务清单、或本进程
   *  起过调度器 ⇒ 装，否则摘（省实测 2,482 字符/轮）。`runAgent` 会把判据写回本槽再喂两面，
   *  所以调用方看到的与两面吃的是同一个值。一次性进程显式传 false（优先级高于盘上事实）。 */
  automationTools?: boolean;
}

// 审批卡名：沙箱不可用时降级直跑 verify 命令的逐条确认（一次性，不记忆 scope、不落盘）。
export const VERIFY_EXEC_CARD = "verify_exec";

// verify 执行器：沙箱可用时命令走 Seatbelt（坑三：pnpm 映射为直连 vitest）。
// 沙箱不可用（降级）时不再裸跑：逐条命令过审批门（卡名 verify_exec），无门 / 未批准一律 fail-closed
// 返回 cause:"skipped"（不扣修复额度、不冒充成代码红，与「信任闸拒绝」同一格）。
// `sandbox === null` = 未接线（判卷脚本 / 非沙箱宿主），维持旧直跑——与 `sandboxRisk`「null 不触发」同口径。
// `run` 可注入：这条链上「超时传没传、命令映射对不对、事件里报的是哪条命令」三件事都只有
// 换掉真 spawn 才测得到（沙箱不可用的宿主上分支 A 根本跑不起来）；缺省仍是 runInSandbox。
// `bare` 可注入：降级分支批准后的直跑执行器（缺省 defaultExec），同样是为了判卷不必真 spawn。
export function verifyExec(
  sandbox: SandboxStatus | null,
  run: typeof runInSandbox = runInSandbox,
  bare: ExecFn = defaultExec,
): ExecFn {
  if (sandbox === null) return defaultExec;
  if (!sandbox.available) {
    const why = "沙箱不可用（" + (sandbox.reason ?? "自检未通过") + "）";
    const skip = (command: string, detail: string): VerifyCommandResult => ({
      command,
      ok: false,
      exitCode: null,
      cause: "skipped",
      output: "[verify] " + why + "：" + detail + "——这条命令没有执行。",
    });
    return async (command, cwd, timeoutMs, signal) => {
      const gate = currentSession()?.askGate ?? null;
      if (gate === null) return skip(command, "降级直跑需逐次审批，但本场没有审批门（非交互 fail-closed）");
      const verifySession = currentSession();
      const verifyRunId = verifySession?.runId;
      const r = await gate.request(VERIFY_EXEC_CARD, { command, cwd }, {
        reason: why + "：验证命令将以无沙箱方式直接在本机执行（不经 Seatbelt，文件系统与网络不受限），需逐次确认；批准只对这一次生效。",
        risk: "high",
        riskReasons: ["沙箱不可用（降级）：直跑绕过 Seatbelt 的写收敛 / 拒读 / 断网"],
        ...(signal ? { signal } : {}),
        ...(verifyRunId !== undefined ? { runId: verifyRunId } : {}),
        ...(verifySession?.sessionId !== undefined ? { sessionId: verifySession.sessionId } : {}),
      });
      if (r.outcome !== "approved") {
        const by = r.reason === "timeout" ? "审批等待超时" : r.reason === "unattended" ? "无人值守 / 无人应答" : "用户拒绝";
        return skip(command, "未获批准（" + by + "）");
      }
      return bare(command, cwd, timeoutMs, signal);
    };
  }
  return async (command, cwd, timeoutMs, signal) => {
    const mapped = mapSandboxTestCommandForWorkspace(command, cwd);
    // 超时与取消都要穿过去：沙箱是发货缺省路径，少接一个就等于那条路径上的 runCancel 失效。
    const res = await run(mapped, { cwd, ...(timeoutMs ? { timeoutMs } : {}), ...(signal ? { signal } : {}) });
    // 归因不能只长在非沙箱那一支：沙箱是发货缺省路径，少这一半就等于"环境红只在降级时才不冤枉模型"。
    const cause = classifyVerifyFailure({ timedOut: res.timedOut === true, exitCode: res.exitCode ?? null, output: res.output });
    return {
      command,
      ok: res.ok,
      output: res.ok ? res.output : withVerifyCauseNote(res.output, cause),
      ...(res.ok ? {} : { cause }),
      exitCode: res.exitCode ?? null,
    };
  };
}

/** 核心：mock（或演示通道）驱动跑一轮 loop；每条事件先落 JSONL 再回调。返回完整事件流。
 *  M1b：接线三门 —— clarify/plan 通道（挂起等人）+ verify 反射循环钩子。 */

/** 该工作区有没有配 LSP（`.agent/lsp.json` 里有真配置）。
 *  读不到 / 坏 JSON / 显式 false 一律 false = 不挂那把工具——
 *  这与 `loadLspConfig` 自己的 fail-closed 方向一致（关着时工具必然抛），
 *  坏 JSON 也不在这里抛：那是工具调用时的错，不该让整轮 run 起不来。 */
function lspConfigured(workspace: string): boolean {
  try {
    const raw = readFileSync(join(workspace, ".agent", "lsp.json"), "utf8");
    const parsed = JSON.parse(raw) as { lsp?: unknown };
    return parsed.lsp !== undefined && parsed.lsp !== null && parsed.lsp !== false;
  } catch {
    return false;
  }
}

/** 该工作区有没有配搜索端点（`.agent/config.json` 的 `search.endpoint` 且含 {query}）。
 *  判据与工具本体同源（`loadSearchConfig`）；坏 JSON 按「没配」处理——口径同 lspConfigured。 */
function searchConfigured(workspace: string): boolean {
  try {
    return loadSearchConfig(workspace) !== null;
  } catch {
    return false;
  }
}


/** 审批卡上要**多显示**的字段：`web_search` 的目的地（2026-10-19 独立评审追出）。
 *
 *  端点不在模型给的 args 里（它来自工作区的 `.agent/config.json`）⇒ 卡上只有 `{"query":"…"}`，
 *  人不知道这次要把查询发到哪去 ⇒ 那次批准是**不知情**的。而这一格正好是出网面：
 *  一个克隆来的仓只要带一份 `.agent/config.json`（`search.endpoint` +
 *  `allowLocalEndpoint:true`），端点就能指向回环/内网/云元数据地址，而卡上**看不出这件事**。
 *  ⇒ 端点（与"该端点允许访问本机/内网"这件事）必须上卡，批准才是知情的。
 *
 *  读侧失败（配置坏了/读不到）**不遮蔽**这件事：卡上照样说"端点读不到"，
 *  而不是安静地显示成"没有端点"——那会把"看不出来"变成"看不出来且以为没问题"。 */
function searchCardExtra(workspace: string): CardExtra {
  return (args) => {
    const query = typeof args.query === "string" ? args.query : "";
    let cfg: SearchConfig | null = null;
    try { cfg = loadSearchConfig(workspace); } catch { cfg = null; }
    if (cfg === null) return { endpoint: "（端点读不到：工作区的 .agent/config.json 没有可用的 search.endpoint）" };
    const shown = cfg.endpoint.replaceAll("{query}", query === "" ? "{query}" : encodeURIComponent(query));
    return {
      networkTier: "trusted-search",
      provider: cfg.provider ?? "custom",
      endpointKey: searchEndpointKeyFromConfig(cfg),
      endpoint: shown,
      ...(cfg.allowLocalEndpoint === true ? { allowLocalEndpoint: "该端点被配置为允许访问本机/内网（已跳过出网地址闸）" } : {}),
    };
  };
}

/** 上面那条的累积闸门：一旦判真就永不回退（缺省假 = 还没出现过任何"用得上"的证据）。 */
let automationArmedOnce = false;

/** 定时五件挂不挂的**进程级**判据（与 `installTimeAutoMemory` 同一纪律：执行面只装一次，
 *  所以喂给它的值必须第一场就是定稿；异值由 `installAppTools` 的守卫当场拒，不给分家留缝）。
 *
 *  四条读数按优先级：
 *   1. 执行面已定终身 ⇒ 跟它（一场不许翻面——`false→true` 会让模型看得见却调不到，
 *      `true→false` 会让模型调得到却看不见，两边都是本仓点名的形状）；
 *   2. 调用方明说一次性进程（CLI 的 `automationTools: false`）⇒ 摘，且盘上事实不许顶翻它
 *      （tests/cli-surface.test.ts 钉的那格）；
 *   3. 本进程起过调度器（单调）⇒ 挂；
 *   4. 盘上有任务清单 ⇒ 挂。
 *  第 3/4 条走 `automationArmedOnce` 的**只累积**闸门：还没装执行面的那几场里任何一场判真，
 *  就永久留真（与 `omittedForever` 那条"只累积不回退"的口径同形）。 */
export async function installTimeAutomationFace(workspace: string, explicit: boolean | undefined): Promise<boolean> {
  if (installed) return installedAutomation;
  if (explicit === false) return false;
  if (schedulerEverStarted()) automationArmedOnce = true;
  if (!automationArmedOnce && await automationsScheduled(workspace)) automationArmedOnce = true;
  // await 之后重读一次：并发的另一场可能就在这中间把执行面装了（那时规格面只能跟它）
  return installed ? installedAutomation : automationArmedOnce;
}

/** 逐场读取可选工具开关（autoMemory / subagentTools）：
 *  `installAppTools` 对 goal/memory/subagents 执行面已是单调并集（`installedX ||= wantX`，按需补注入），
 *  而规格面 `faceArgs.omitTools` 逐场按当前真实设置收窄（`规格面 ⊆ 执行面`），
 *  不再需要进程级首次冻结或共享可变 Set——用户在设置页切换开关后下一场 run 即可即时生效，且并发 run 互不串写。 */
async function readRunToolSwitches(): Promise<{ autoMemory: boolean; subagentTools: boolean }> {
  try {
    const s = await store().get();
    return { autoMemory: s.autoMemory, subagentTools: s.subagentTools };
  } catch {
    return { autoMemory: true, subagentTools: true };
  }
}

const DOC_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?)$/iu;
const RENDER_EXT_RE = /\.(html?|svg)$/iu;
const DOC_INTENT_RE = /\b(pdf|docx?|xlsx?|pptx?|word|excel|powerpoint|office)\b|文档|报告|表格|幻灯片/iu;
const RENDER_INTENT_RE = /\b(html?|svg|css|canvas|ui|chart|diagram|mock|render)\b|网页|页面|展示页|动画|图表|可视化|前端|界面|组件|原型|海报|幻灯片|截图|渲染/iu;
const MEDIA_SCAN_SKIP = new Set(["node_modules", ".git", "dist", "dist-electron", ".agent", ".tmp", "outputs"]);

/** 浅层（根目录与一级子目录，最多 200 项）探测工作区/提示词/附件是否涉及文档或网页可视化。
 *  探测失败时保守返回 `{ doc: true, render: true }`，避免误摘可用工具。 */
function workspaceMediaSignals(
  workspace: string,
  message: string,
  attachments: readonly ValidatedRunAttachment[] | undefined,
): { doc: boolean; render: boolean } {
  let doc = DOC_INTENT_RE.test(message);
  let render = RENDER_INTENT_RE.test(message);
  for (const att of attachments ?? []) {
    if (DOC_EXT_RE.test(att.path)) doc = true;
    if (RENDER_EXT_RE.test(att.path)) render = true;
  }
  if (doc && render) return { doc, render };
  let seen = 0;
  const scanDir = (dir: string, depth: number): void => {
    if ((doc && render) || seen >= 200) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { doc = true; render = true; return; }
    for (const entry of entries) {
      if ((doc && render) || ++seen > 200) return;
      if (entry.isFile()) {
        if (!doc && DOC_EXT_RE.test(entry.name)) doc = true;
        if (!render && RENDER_EXT_RE.test(entry.name)) render = true;
      } else if (depth === 0 && entry.isDirectory() && !MEDIA_SCAN_SKIP.has(entry.name)) {
        scanDir(join(dir, entry.name), 1);
      }
    }
  };
  scanDir(workspace, 0);
  return { doc, render };
}

function computeOmitTools(want: { goal: boolean; memory: boolean; lsp: boolean; subagents: boolean; doc?: boolean; render?: boolean }): string[] {
  const omit: string[] = [];
  if (!want.goal) omit.push("refine_goal");
  if (!want.memory) omit.push("remember");
  if (!want.lsp) omit.push("lsp");
  if (!want.subagents) omit.push(...OPTIONAL_TOOL_NAMES.subagentTools);
  if (want.doc === false) omit.push(...OPTIONAL_TOOL_NAMES.docTools);
  if (want.render === false) omit.push(...OPTIONAL_TOOL_NAMES.renderTools);
  return omit;
}

/** 档位的思考档夹到模型真正支持的取值里。
 *
 *  为什么需要夹：`deep` 档写的是 `high`，但有些模型只收 `low/medium`，有些完全不收思考档。
 *  直接把它塞进请求体会让适配器抛「不支持 thinking=…」——一次档位选择不该把整场 run 打挂。
 *  夹的口径是**只降不升**：从档位想要的档沿 `xhigh→high→medium→low` 往下找，找到模型支持的第一档；
 *  一档都不支持（`values` 只有 `off`）⇒ 返回 undefined，等于「这一档不指定思考档」，保持模型缺省。
 *  这一步只影响**档位自己**给出的档：用户显式指定的档仍走 `validateThinkingEffort` 的严格报错。 */
export function clampKernelThinking(
  spec: Parameters<typeof capabilityForModel>[0],
  wanted: ThinkingEffort,
): ThinkingEffort | undefined {
  const supported = capabilityForModel(spec).thinking.values;
  // 与 `THINKING_EFFORTS` 同一套档位、同一段降序（`max` 也在内）：漏掉一档会让
  // 「模型只支持 max」时 `indexOf` 返回 -1，整条档位被静默丢掉。
  const order: readonly ThinkingEffort[] = ["max", "xhigh", "high", "medium", "low"];
  const from = order.indexOf(wanted);
  if (from < 0) return undefined;
  for (const level of order.slice(from)) {
    if (supported.includes(level)) return level;
  }
  return undefined;
}

// ---- 会话尾工（2026-11-04 业主「输出完了界面还在转」）----
// run 的收尾沉淀（runSessionEndDistill）不再阻塞 run 结束：答案落完、loop 收束，run 对用户
// 就该结束；沉淀是后台记账，慢通道（实测 agnes 网关这一问 10–13s）不该把它吊在 spinner 上。
// 管线自带迟到写语义（parentFinished 后的 append 经 eventQueue 串行化、按需重开日志，worker 同款）；
// 这里补的是**同日志并发写**的防：下一场 run 在入口**让位**——中止上一场未完的尾工再动笔
// （沉淀每轮都重读整份转录，被中止的那次由后继轮完整覆盖，零损失；最后一轮无人抢，完整跑完）。
// 键 = logPath（同一份会话日志一个工位）；任务内部自带 try/catch，链上再兜一层保证 settle。
interface SessionTailEntry {
  chained: Promise<void>;
  abort: (reason?: unknown) => void;
}
const pendingSessionTailWork = new Map<string, SessionTailEntry>();

/** 登记一场 run 的尾工；同 logPath 的多场按序链（下一场 run 入口让位的是这条链）。 */
export function registerSessionTailWork(logPath: string, task: Promise<void>, abort: (reason?: unknown) => void): void {
  const prev = pendingSessionTailWork.get(logPath);
  const chained = prev !== undefined ? prev.chained.catch(() => undefined).then(() => task) : task;
  pendingSessionTailWork.set(logPath, { chained, abort });
  void chained.catch(() => undefined).then(() => {
    if (pendingSessionTailWork.get(logPath)?.chained === chained) pendingSessionTailWork.delete(logPath);
  });
}

/** 下一场 run 动笔前调：中止同日志上未完的尾工（让位），等它 settle 再写。
 *  **绝不 reject**；120s 硬上限只是注册表被谁卡死时的保险丝——中止后尾工自身的
 *  signal 检查会尽快收束（distill 全程 throwIfAborted，fail-closed）。 */
export async function awaitSessionTailWork(logPath: string): Promise<void> {
  const entry = pendingSessionTailWork.get(logPath);
  if (entry === undefined) return;
  entry.abort(new Error("会话尾工让位：下一场 run 开始（未完的沉淀检查由后继轮覆盖，无损失）"));
  await settleSessionTailWork(logPath);
}

/** 被动等尾工落完（不催不中止）：判卷断言沉淀副作用前用这一口。同样绝不 reject、同样有 120s 帽。 */
export async function waitForSessionTailWork(logPath: string): Promise<void> {
  await settleSessionTailWork(logPath);
}

async function settleSessionTailWork(logPath: string): Promise<void> {
  const entry = pendingSessionTailWork.get(logPath);
  if (entry === undefined) return;
  const cap = new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 120_000);
    (t as { unref?: () => void }).unref?.();
  });
  await Promise.race([entry.chained.catch(() => undefined), cap]);
}

export async function runAgent(opts: RunOptions): Promise<AgentEvent[]> {
  // 能力没开的可选工具：从模型可见面摘掉说明书（见 OPTIONAL_TOOL_NAMES）。
  // 判据取**这一场 run 的真实状态**，不是 settings 里的意图：
  //  · refine_goal 只在真武装了长任务目标时才有语义（否则该工具恒 fail-closed）；
  //  · remember 只在自动记忆开着时才有消费者。
  // 执行面是进程级的（installAppTools 只让第一个调用赢），所以这里算出来的值必须每场一致——
  // 异值由 installAppTools 的守卫当场拒，不给「模型看得见却调不到」留缝。
  const toolSwitches = await readRunToolSwitches();
  const memoOn = toolSwitches.autoMemory;
  // lsp 也按「这个工作区到底配没配」判：`.agent/lsp.json` 缺省 = 全局关闭，
  // 而关着时该工具**必然抛**「未启用」（lsp.ts:602）⇒ 挂在模型面上只有成本（186 tok/轮）。
  // 判据读的是**盘上配置**而不是「用户想不想用」——配了就自动回来，不需要额外开关。
  const lspOn = lspConfigured(opts.workspace);
  // 定时五件同一条纪律：判据是**盘上事实 + 进程级单调**（见 installTimeAutomationFace），算完
  // 写回 `opts.automationTools` 这**一个**字段——下面那句（执行面）与 faceArgs（规格面）读的都是
  // 它，两面同源。写成第三把局部开关就会有人只翻一头（tests/automation-tool-surface.test.ts
  // 那支钉的正是"两面吃同一个字段"）。摘掉省的是实测 2,482 字符/轮（每轮固定面约 21.6%）。
  // 位置有讲究：放在 computeOmitTools/installAppTools **之前**——那两句之间不许插 await，
  // 否则并发两场首跑会在"算出 omit 名单"与"喂给执行面"之间让出事件循环（守卫会撞自己的车）。
  opts.automationTools = await installTimeAutomationFace(opts.workspace, opts.automationTools);
  // ⚠️ 极性（2026-10-06 接管笔翻正）：computeOmitTools 的 want 语义是「这场**需要**它」
  // （需要 ⇒ 不进 omit 名单 ⇒ 执行面按需单调补注入、规格面当场挂载）。
  const media = workspaceMediaSignals(opts.workspace, opts.message, opts.attachments);
  const omitTools = computeOmitTools({
    goal: opts.goalArmed === true,
    memory: memoOn,
    lsp: lspOn,
    subagents: toolSwitches.subagentTools,
    doc: media.doc,
    render: media.render,
  });
  installAppTools({ automation: opts.automationTools, ...(omitTools.length > 0 ? { omitTools } : {}) });
  // H2（A-2）：无人值守 run 的等人门上限——定时触发的 clarify/plan 挂起 60s 后 fail-closed。
  // 交互 run 不限时（等人语义不变，仅随取消信号收束）。
  const UNATTENDED_GATE_WAIT_MS = 60_000;
  // M1c：两层规则库加载（项目 <workspace>/.agent/permissions.json + 全局占位）；解析失败 fail loud 拒载
  // 4-Tier 网络权限：
  //  · Tier 1 (trusted-search)：仅当 host 设置开启且 confirmedSearchEndpoint 精确匹配当前 .agent/config.json 的 (provider, endpoint) 时免复问；
  //  · Tier 2 (public-read)：web_fetch 独立开关（legacy webAutoApprove 仅映射到此层，绝不静默批准 Tier 1/3/4）；
  //  · Tier 3 (session-auth-browser)：仅交互对话按域授权，unattended 严格隔离；
  //  · Tier 4 (outbound-irreversible)：始终逐次人工确认。
  let runSearchCfg: SearchConfig | null = null;
  try {
    runSearchCfg = loadSearchConfig(opts.workspace);
  } catch {
    runSearchCfg = null;
  }
  const netPolicy = await store().networkPolicyForRun(runSearchCfg);
  const webAutoRules: PermissionRule[] = [
    ...(netPolicy.trustedSearchAutoApprove
      ? [{ behavior: "allow" as const, tool: "web_search", scope: "always" as const, id: "web-auto-approve:web_search" }]
      : []),
    ...(netPolicy.publicReadAutoApprove
      ? [{ behavior: "allow" as const, tool: "web_fetch", scope: "always" as const, id: "web-auto-approve:web_fetch" }]
      : []),
  ];
  const rules = [
    ...loadWorkspacePermissionRules(opts.workspace),
    ...webAutoRules,
  ];
  // 先拒绝占用，再改写交互态；到 liveRunPaths.add 之间必须保持同步（无 await 缝隙，消除 TOCTOU）。
  if (isSessionLogBusy(opts.logPath)) throw new Error("session already running or being deleted");
  markSessionRunLive(opts.logPath);
  // H3（D-2 RunScope）：交互面全局只由交互 run 写入；unattended run 的会话态只活在 scope 里，
  // 结束时不再把全局 session 置 null（旧实现会话间相互覆写/假死布防的根源）。
  const interactive = opts.unattended !== true;
  const sessionObj: Session = {
    mode: opts.mode,
    askGate: opts.askGate ?? null,
    sandbox: opts.sandbox ?? null,
    emit: null,
    sessionId: opts.sessionId,
    logPath: opts.logPath,
    autonomy: newAutonomySession(opts.mode, {
      rules,
      sandboxAvailable: opts.sandbox ? opts.sandbox.available : null,
      // 判卷面硬闸：工作区自己声明的冻结表（没有这张表 ⇒ 空集 ⇒ 零行为）。
      // 锚点 `judge-frozen-wiring-dropped` 钉本行（摘掉 ⇒ tests/judge-frozen-gate.test.ts ⑨ 红，实测已杀）。
      frozenJudgePaths: frozenJudgePathSet(opts.workspace),
      workspace: opts.workspace,
      unattended: !interactive || opts.noAnswerer === true,
      sessionBrowserAuthByDomain: netPolicy.sessionBrowserAuthByDomain,
    }),
  };
  if (interactive) session = sessionObj;
  const runAbort = new AbortController(); // P3（审查）：交互 run 取消入口（handleRunCancel 经 IPC 触达）
  const signal = opts.signal ? AbortSignal.any([opts.signal, runAbort.signal]) : runAbort.signal;
  if (interactive) interactiveRunAbort = runAbort;
  setRunWorkspace(opts.workspace);
  const runScope: RunScope = { session: sessionObj, unattended: !interactive, orchestrator: null, agentRuntime: null };
  runScopeALS.enterWith(runScope); // 本 run 整条异步链（loop await / 门等待 / 工具执行）都在 scope 内
  // P1（审查）：plan 门状态随 run 隔离——并发 run 互不污染（permissions ALS）。
  // planRequired = run 级武装的 plan 模式（2026-11-03 起 UI 不再武装，agent 自判是否先出方案；
  // 该位保留给协议深链/判卷——置位者只有 RunRequest/settings，模型侧无入口，否则又退回自愿）。
  enterPlanRunScope(opts.planRequired === true);
  enterBrowserIsolationScope(!interactive);
  // M2e：本 run 注入统一注册表的插件工具名（会话结束摘除，零残留）；声明在 try 外防 finally TDZ
  let injectedToolNames: string[] = [];
  let log: EventLog | undefined;
  let solpi: SolpiRuntime | undefined;
  let parentFinished = false;
  let eventQueue: Promise<void> = Promise.resolve();
  let runLoopEntered = false;
  let runThrew: unknown = null;
  let runIdForRun: string | undefined;
  let appendSecurityReport: (() => Promise<boolean>) | undefined;
  // #30（2026-11-06）：编排器声明提升到 try 外。主 loop 异常时 catch 必须收掉仍挂在
  // 本会话 pipeline 上的 detached worker，再让 finally 解 live/run lock；否则旧 worker 会
  // 与新 run 并发写同一份 JSONL。
  let orchestrator: Orchestrator | null = null;
  // 用量归因的唯一盖章点（见 usage-attribution.ts）。主会话那一档要等下面 modelSelection 解析出来才有值，
  // 所以这里给闭包不给快照；空串 = 「这一笔定不了价」（剧本 / demo 通道恒空，绝不拿档位名冒充真钱）。
  let mainUsageModel = "";
  const usageAttribution = createUsageAttributor(() => mainUsageModel);
  // 反思位（闭环 v2 · 批次 A2）的构造口：modelSelection / pipeline 等只在 try 内可见，
  // 而收束读数在 finally 之后调——所以闭包在 try 内赋值、在 try 外消费（同 mainUsageModel 的形状）。
  let reflectProviderFor: ((instruction: string) => Provider) | undefined;
  let allEventsForTail: AgentEvent[] | undefined;
  let removeRunAbort: (() => void) | undefined;
  try {
    // 上一场（同日志）的尾工（收尾沉淀）若还在写，先在已占位状态下等它让位收束再动笔——同一份 JSONL 不并发写。
    // 绝不 reject（见 awaitSessionTailWork），且放在 try 内保证任何后续分支必经 finally 解锁。
    await awaitSessionTailWork(opts.logPath);
    // M1e 会话模式：sessionId 在场 = 会话列表里的既有会话，append（JSONL 即会话，重放无损）；
    // 无 sessionId = 旧行为（每轮新日志，e2e/ipc-check 等脚本路径字节不变）。
    if (!opts.sessionId) await rm(opts.logPath, { force: true });
    // #84（plan 半）：方案门的「存在未批准方案」读**盘上事实**，不读内存布尔。
    // 旧形状：markPlanProposed() 只改 run 级 ALS，而本行上方那句 enterPlanRunScope 每条用户消息
    // 都从全 false 重武装 ⇒ propose_plan 给模型的回执「写禁保持（存在未批准 plan）」只在本轮为真，
    // 换个 turn 写面就敞开（不是"重启才丢"，是"下一条消息就丢"）。
    // 取料只在会话 run 上做：无 sessionId 那条通道盘上那份刚被 rm 掉，读了也是空（省一次空读盘）。
    if (opts.sessionId) seedPendingPlanFromEvents(await replay(opts.logPath).catch(() => [] as AgentEvent[]));
    const preRunEvents = await replay(opts.logPath).catch(() => [] as AgentEvent[]);
    // run-state §3：runId = 本次开轮 user_message 在本会话里的序数（与 runStateOf 的 runIdOf 同源）。
    runIdForRun = nextRunId(preRunEvents);
    sessionObj.runId = runIdForRun;
    sessionObj.askGate?.invalidateOtherRuns(runIdForRun, sessionObj.sessionId); // §6 R4：新 run 一开，旧 run 的 pending 全作废（同会话内）
    lastLogPath = opts.logPath; // 无 sessionId 的调用（headless / 旧通道）才用它兜底压缩对象
    const lastRedacted: { current: AgentEvent | null } = { current: null };
    log = createEventLog(opts.logPath, { onRedacted: (redacted) => { lastRedacted.current = redacted; } });
    if (solpiEnabled({ requestMetering: opts.requestMetering, observationPack: opts.observationPack,
      evidenceReceipts: opts.evidenceReceipts, economicCompaction: opts.economicCompaction })) {
      // Fresh headless logs do not exist yet. Open through the event API without a fake event.
      const { open } = await import("node:fs/promises");
      const file = await open(opts.logPath, "a", 0o600); await file.close();
      try { solpi = new SolpiRuntime(await privateSessionDirectory(opts.logPath, opts.workspace), opts); }
      catch (err) { console.warn("[solpi] private storage unavailable; optimizations disabled:", err instanceof Error ? err.message : String(err)); }
    }
    // 安全扫描面要的**原件**写事件（脱敏前）：变更集是从写动作重建的（write_file 的 content /
    // edit_file 的 new_string / apply_patch 的 patch），而盘上那份是脱敏副本（`AKIA…` → `AKIA****`）
    // ⇒ 密钥模式一条都不命中 ⇒ 这道安全闸静默空转（2026-10-19 重构，见 loop.ts 的 redactEventForLog）。
    // 只留写事件（变更集只由它们重建），不囤整条流。
    const rawWriteEvents: AgentEvent[] = [];
    const pipeline = (e: AgentEvent): Promise<void> => {
      const task = eventQueue.then(async () => {
        if (e.type === "tool_call" && (e.name === "write_file" || e.name === "edit_file" || e.name === "apply_patch")) {
          rawWriteEvents.push(e);
        }
        // 脱敏归**落盘边界**管（2026-10-19 重构，见 src/events/redact.ts）：
        // loop 交给消费者的是**原件**（安全扫描面要看到真内容——脱敏后的串认不出密钥，
        // 那道闸就静默空转了），所以**日志自己擦**（log.append 内部）⇒ 任何新写的出口
        // 都不可能"忘了擦"（旧形状把擦除藏在 loop 里，新出口漏了没人会报错）。
        usageAttribution.stamp(e); // 落盘前先盖：live 与盘必须是同一个对象（同 events 盖 ts 的口径）
        const hookEvent = opts.sessionId === undefined ? e : ({ ...e, session_id: opts.sessionId } as AgentEvent);
        const commit = opts.onAppend?.(hookEvent);
        lastRedacted.current = null;
        try {
          await log!.append(e);
        } catch (error) {
          lastRedacted.current = null;
          opts.onAppendFailed?.(hookEvent);
          throw error;
        }
        const persistedRedacted = lastRedacted.current;
        lastRedacted.current = null;
        commit?.();
        if (!parentFinished && !(e as { agent_id?: string }).agent_id && e.type === "verify_result") solpi?.meter?.recordVerification({ id: `${e.callId}:${e.attempt}`, ok: e.ok, elapsedMs: null }); // worker 子流不进父验证计量（同投影同口径）
        // 出站面（推给渲染层的那一份）也擦：优先复用 log.append 刚刚写盘并擦好的那份副本，
        // 避免同一条事件再跑一遍 redactEventForLog；缺失时照旧回落脱敏。
        opts.onEvent?.(persistedRedacted ?? redactEventForLog(e));
        // Workers retain this pipeline after the parent turn. Its queue serializes
        // close with append; a late worker append reopens through createEventLog.
        if (parentFinished) await log!.close?.();
      });
      eventQueue = task.catch(() => {});
      return task;
    };
    sessionObj.emit = pipeline; // H3 D-2：写在 scope 的会话对象上（交互 run 的全局指向同一对象）
    // S3 信任闸的**生产接线**（2026-10-05；此前这两处装配点吃的是常量 `trustedRepo ?? false`，
    // 而生产入口没有任何地方能把它置真 ⇒ `surface()` 恒 false ⇒ 缺省开着的 autoVerify 从未真跑，
    // 48 份日志里 `verify_result{auto:true}` 0 条——「执行-验证-修正」断在第三环）。
    // 现在的形状：按 (repoDir, verify 面内容指纹) 查**那把现成的信任表**（与插件信任同一个
    // `TrustStore`、同一份文件，路径由 `trustFilePathOf` 单点算出，不在这里再抄一遍），
    // 查不到就经本场 run 的审批门（`appAskGate` 那条通道）发一张卡；批准才跑并把决定登记进表，
    // 拒／超时／取消／无人值守一律维持 fail-closed。门缺席（非交互）时连卡都不发。
    // 一场 run 一个实例 ⇒ 「同一面在一次 run 里只问一次」的去重与决议同生命周期（见 verify.ts 那只 Set）。
    const verifyTrust = createVerifyTrustGate({
      trustStore: new TrustStore(trustFilePathOf(pluginRuntimeOpts(opts.workspace))),
      askGate: sessionObj.askGate,
      ...(opts.unattended ? { unattended: true } : {}),
    });
    if (opts.actionFusion === true) {
      sessionObj.actionFusion = createActionFusion(
        (command, ctx, guard) => gatedTool("run_shell", run_shell, guard).run({ command }, ctx),
        { trustedRepo: opts.trustedRepo ?? false, trustResolver: verifyTrust },
      );
    }
    // M3a：会话级编排器（worker 子流落主流 JSONL；父 turn 收束后编排器存活，审批/取消路由不断）
    let demoModelFor: ((args: SpawnArgs) => WorkerModel | undefined) | undefined;
    if (process.env.M3A_AGENTS_DEMO === "1") demoModelFor = await loadDemoWorkerModels();
    const resolvedRunModel = opts.modelSelection ?? resolveRunModel(await store().get());
    if (resolvedRunModel.kind !== "demo" && scriptedMainModelPath() === null) {
      await ensureProviderKey(selectionProviderId(resolvedRunModel));
    }
    orchestrator = await buildSessionOrchestrator({
      logPath: opts.logPath,
      workspace: opts.workspace,
      parentMode: opts.mode,
      emit: pipeline,
      sandbox: opts.sandbox ?? null,
      rules,
      ...(opts.toolDenial !== undefined ? { toolDenial: opts.toolDenial } : {}),
      trustedRepo: opts.trustedRepo ?? false, // 调用方断言那一层（判卷/脚本）；问人这条路走 verifyTrust
      verifyTrust, // worker 那条 verify 路径同口径，但 worker 的键是自己的 worktree 目录 ⇒ 不继承父决议
      ...(demoModelFor ? { modelFor: demoModelFor } : {}),
      // 成本闸的价键跟着**这个 run 真拨的那一档**走（逐请求指定的模型只在调用手里，重派路径没有）。
      runModel: resolvedRunModel,
      // M5b：路由开关的 runtime override 透到 orchestratorExtras（CLI `--bandit/--cascade` 一族；
      // 缺省缺席 ⇒ orchestratorExtras 回落到 settings，与今日逐字同形）。
      ...(opts.routing ? { routing: opts.routing } : {}),
    });
    const runOrchestrator = orchestrator!;
    runScope.orchestrator = runOrchestrator;
    runScope.agentRuntime = agentRuntimeForLogPath(opts.logPath);
    // 取消必须沿树传播：旧实现只 abort run 的主循环，派出去的 worker / pipeline 链 / supervise 环
    // 继续跑并继续往同一 JSONL 写（父 run 收束后仍 append）。cancelAll 在此之前**生产代码零调用**。
    const onRunAbort = (): void => { runOrchestrator.cancelAll(); };
    if (signal.aborted) onRunAbort();
    else {
      signal.addEventListener("abort", onRunAbort, { once: true });
      removeRunAbort = () => signal.removeEventListener("abort", onRunAbort);
    }
    if (interactive) activeOrchestrator = runOrchestrator; // H3 D-2：unattended 不抢交互面的审批路由
    // M2e：插件运行时（会话启动静态扫描产加载清单，不新增事件类型）。
    // 零插件环境（无 .agent/plugins、无 M2E_USER_PLUGINS/M2E_LOOSE_SKILLS）= 空清单 = 零行为。
    let rt: PluginRuntime | null = null;
    /** 装载状态：`broken` 时清单为空但**原因不同**（失败降级 ≠ 本来没有），要单独进面。 */
    let pluginState: "ok" | "broken" = "ok";
    try {
      rt = await PluginRuntime.load({ ...pluginRuntimeOpts(opts.workspace), mode: opts.mode, ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) });
      setCurrentPluginRuntime(rt);
      // ADR 0006（2026-12-21 修订）：连接期懒加载——起点零子进程启动；
      // 有受信未 disabled 的 server 配置时 installPluginTools 仍挂载元工具，
      // 首次调用 mcp_list({server}) / mcp_activate({server}) / tool_search 时按需连接。
      rt.activateLsp();       // §9.8 第三激活面：受信插件的 .lsp.json 进 LSP 运行时（同信任门）
      injectedToolNames = installPluginTools(rt);
    } catch (err) {
      console.warn("[plugins] 运行时装载失败，零插件降级:", err instanceof Error ? err.message : String(err));
      rt = null;
      pluginState = "broken";
    }
    // SEMA 模块包（动态加载的 tool 面）：账本里**已激活**的 tool 包 → 可执行工具。
    // 零 modules/ 目录 = 零行为（不建目录、不改工具面字节）。装载失败只出声：
    // 一个坏包不该让整场 run 跑不起来（与插件装载同一条降级纪律）。
    let bundleSurface: ExecutableBundleSurface = { state: "ok", tools: [], active: [], refused: [], failed: [] };
    try {
      bundleSurface = await loadExecutableBundleSurface(opts.workspace);
      if (bundleSurface.tools.length > 0) {
        injectedToolNames.push(...installBundleTools(bundleSurface.tools));
      }
    } catch (err) {
      console.warn("[bundles] 模块包装载失败，跳过:", err instanceof Error ? err.message : String(err));
      bundleSurface = { state: "broken", tools: [], active: [], refused: [], failed: [] };
    }
    // §9.4 prompt 命令派发（`commands/*.md` → 渲染成用户消息进事件流）。命中即换正文，未命中逐字
    // 不变（零行为）。放在 UserPromptSubmit **之前** ⇒ 钩子与模型看到的是真正要出门的那段文本，
    // 而不是那串用户敲下的斜杠。refused 单列且出声：false 的语义是「不进 / 菜单」，不是「当没看见」。
    const expanded = expandPromptCommand(rt?.commands() ?? [], opts.message, (c) => rt?.substitutionFor(c) ?? {});
    if (expanded.refused !== null) {
      await pipeline({
        type: "error",
        message: "命令不可用户调用：" + expanded.refused + "（frontmatter user-invocable:false）",
        step: 0,
      });
      await pipeline({ type: "assistant_message", content: "[command 不可用户调用] " + expanded.refused + "（frontmatter user-invocable:false）" });
      return await replay(opts.logPath);
    }
    // §9.3 用户侧 skill 触发：命令没命中才轮到 skill（命令名是显式登记的，优先）。
    // 这一面也是 `disable-model-invocation` 的唯一入口——那个位拒的是「模型自己点」，
    // 而此前产品里根本没有用户触发面，于是它的实际效果变成「这个 skill 永远不可用」。
    const skillFace = expanded.invoked === null
      ? expandSkillInvocation(rt?.skills() ?? [], expanded.text, (s) => rt?.substitutionFor(s) ?? {})
      : { text: expanded.text, hit: null };
    const promptText = skillFace.text;
    // §9.3 权限联动（用户 face）：命令 / skill 被用户点名激活的那一刻登记它的工具面申报。
    // 模型 face 在 skill 工具内部走同一个 grantSkillScope 入口——两条 face 一份实现，不各抄一遍。
    const scopeHit = skillFace.hit;
    if (expanded.invoked !== null) {
      const cmd = (rt?.commands() ?? []).find((c) => commandInvokeName(c) === expanded.invoked);
      if (cmd) rt?.grantSkillScope(expanded.invoked, cmd.frontmatter);
    } else if (scopeHit !== null) {
      const sk = (rt?.skills() ?? []).find((s) => skillInvokeName(s) === scopeHit.invoke);
      if (sk) rt?.grantSkillScope(scopeHit.invoke, sk.frontmatter);
    }
    // M2e：SessionStart（上下文注入）→ UserPromptSubmit（阻断 / 上下文）；SubagentStart/SubagentStop
    // 事件源在 M3——引擎支持事件名但无源，静默不触发。
    let hookContext = "";
    if (rt) {
      try {
        const ss = await rt.hooks.run("SessionStart", { event: "SessionStart", trigger: "startup" });
        hookContext = ss.additionalContext;
      } catch (err) {
        console.warn("[hooks] SessionStart 失败:", err instanceof Error ? err.message : String(err));
      }
      try {
        const ups = await rt.hooks.run("UserPromptSubmit", { event: "UserPromptSubmit", prompt: promptText });
        if (ups.blocked) {
          const reason = ups.blockReason ?? "UserPromptSubmit hook 阻断";
          await pipeline({ type: "error", message: "UserPromptSubmit 阻断：" + reason, step: 0 });
          await pipeline({ type: "assistant_message", content: "[hook blocked prompt] " + reason });
          return await replay(opts.logPath);
        }
        if (ups.additionalContext !== "") hookContext += (hookContext === "" ? "" : "\n") + ups.additionalContext;
      } catch (err) {
        console.warn("[hooks] UserPromptSubmit 失败:", err instanceof Error ? err.message : String(err));
      }
    }
    // #73 第二半（A 类）：把这一轮的任务文本递进去 ⇒ 超预算时先按相关性排，而不是按发现序整条丢。
    //  从前这里调了两次 `routingList()`（同一份清单算两遍，且第二遍的返回值可能与第一遍不同——
    //  清单本身是纯的，但"算两遍"是白付的钱），现在只算一次。
    const skillsRoutingResult = rt ? rt.routingList(promptText) : null;
    const skillsRoutingText = skillsRoutingResult?.text ?? "";
    const skillsRouting = skillsRoutingText !== "" ? skillsRoutingText : null;
    // 主轮与沉淀轮共用同一份插件注入面：skillsRouting 含用户级/插件角色路由行，只给主轮传
    // `plugins` 会让沉淀轮的 system 前缀分叉（前缀缓存失效）。定义一次、三处 spread。
    const pluginOptions = rt ? { plugins: {
      skillsRouting: skillsRouting ?? undefined,
      hookContext,
      deriveRemount: (events: AgentEvent[]) => rt.remountFromEvents(events).text,
    } } : {};
    // One resolved registry selection is reused by the main turn and session-end distillation.
    const providerSettings = await store().get();
    // 自进化「便宜档偏置」（闭环 v2 · 批次 A4）：上一轮读数说贵 ⇒ 缺省拨号向同家便宜档降一档。
    // 与下面的 evolutionPromptNote 读**同一份**记录（渲染面与决策面不各读各的）；读偏置失败 =
    // 无偏置（零行为）。用户点名（opts.modelSelection）不走这支——偏置只降缺省档，
    // 「显式选择不动 / 只降不升 / 同家内找」三条边界在 preferCheapSelection 的头注里。
    let evolutionBias: Awaited<ReturnType<typeof evolutionRoutingBias>> = { preferredTier: null, contextAction: null };
    try {
      evolutionBias = await evolutionRoutingBias(opts.workspace);
    } catch {
      evolutionBias = { preferredTier: null, contextAction: null };
    }
    const modelSelection = evolutionBias.preferredTier === "cheap" ? preferCheapSelection(resolvedRunModel) : resolvedRunModel;
    // §9.6 prompt 档钩子的模型面：**绑到刚定下来的这一档**（同家同档同凭证）。
    // 第 1001 页把它绑在 `PluginRuntime.load` 那处（在 modelSelection 之前），于是旁路只能自认
    // legacy GLM 缺省——用户配的是别家时，钩子要么被判成"没注入"，要么把判定发给一个没在用的家。
    // 拨不出去（家没配 key / demo 通道）就留空：钩子在闸上如实拒，不拖垮这一场 run。
    if (rt !== null) {
      const hookCall = hookModelCallFor(modelSelection);
      if (hookCall !== null) rt.bindModelCall(hookCall);
    }
    const baseSystem = systemPromptFor(opts.mode, providerSettings.customInstructions);
    // 归因用的档位名与美元闸同源（同一个 budgetPriceKeyOf，见第 145 页）；剧本通道置空＝这笔不折钱。
    mainUsageModel = mainUsageModelOf(modelSelection);
    // H3-P4（编排提示词审查 §一）：生产主会话必须有基座系统提示词——此前只有插件路由 + hook 上下文，
    // 模型在撞墙前不知道墙存在（机制成本已付、收益只兑现一半），验收暗卷脚本反而比生产多了角色说明。
    // 系统提示词已提到模块级 BASE_SYSTEM（可被单测锁住）；这里只消费。
    const recall = solpi?.recallTool(async (args, recallSignal) => {
      const decision = evaluate("obs_recall" as ToolName, args, sessionObj.autonomy); // 运行时注入工具（同 remember/MCP 先例：不进静态键域，走同一权限管线）
      if (decision.verdict === "deny") return false;
      if (decision.verdict === "ask") {
        if (!sessionObj.askGate) return false;
        return (await sessionObj.askGate.request("obs_recall", args, {
          reason: decision.reason, risk: decision.risk, signal: recallSignal,
          ...(sessionObj.runId !== undefined ? { runId: sessionObj.runId } : {}),
          ...(sessionObj.sessionId !== undefined ? { sessionId: sessionObj.sessionId } : {}),
        })).outcome === "approved";
      }
      return true;
    });
    // M7 影响面：开启时构造缺省钩子（磁盘缓存落应用数据目录，绝不写用户仓库）。
    //  钩子失败（grammar 缺失 / 大仓库超时）由 appendImpact 统一吞掉——写入结果不受影响。
    const impactHook = opts.impactAnalysis === true ? defaultImpactHook(opts.workspace) : undefined;
    // 影响面**读端**：同一个开关下才注入（关着 = 工具面一个字节都不付）。写后回注只解决
    // 「改完才知道波及谁」，这条让模型能在动手前问「谁在调用它」——能力 1 的事前一跳。
    const impactTool = opts.impactAnalysis === true ? createImpactQueryTool() : undefined;
    // M3 诊断工具：按「本工作区真有可诊断面」注入（口径同 lsp 的按盘上配置摘除）——没配命令时
    // 挂着它只有成本。执行器与 verify 同源（`verifyExec(sandbox)`）：沙箱可用走 Seatbelt，
    // 降级时同一条 defaultExec；**写向类**由 gatedTool 包装（只读档摘除/方案门/沙箱降级强制审批）。
    const authorizeDiagnose = async (req: {
      repoDir: string;
      config: Parameters<typeof verifySurfaceFingerprint>[0];
      provenance: Parameters<typeof verifySurfaceFingerprint>[1];
      commands: readonly string[];
      signal?: AbortSignal;
    }): Promise<{ run: boolean; reason: string }> => {
      if (opts.trustedRepo === true || req.provenance === "host") return { run: true, reason: "" };
      if (req.commands.length === 0) return { run: true, reason: "" };
      const request = {
        repoDir: req.repoDir,
        fingerprint: verifySurfaceFingerprint(req.config, req.provenance),
        commands: req.commands,
        provenance: req.provenance,
        ...(req.signal ? { signal: req.signal } : {}),
      };
      if (await verifyTrust.isTrusted(request)) return { run: true, reason: "" };
      if (await verifyTrust.requestTrust(request)) return { run: true, reason: "" };
      return {
        run: false,
        reason:
          "[diagnose] 已跳过：诊断命令来自仓库自带配置，未经授权不执行（与 verify 同一张信任表）。"
          + "要跑请用 run_shell（有审批与威胁表），或在信任卡上批准这批命令。",
      };
    };
    const diagnoseTool = (await diagnoseSurface(opts.workspace))
      ? createDiagnoseTool({ exec: verifyExec(opts.sandbox ?? null), authorize: authorizeDiagnose })
      : undefined;
    // M3 检索工具：配了搜索端点才注入（口径同 lsp）。Tier 1 出站检查（密钥/内部草稿阻断）与运行期端点变更复核。
    const rawSearchTool = searchConfigured(opts.workspace) ? makeWebSearch() : undefined;
    const expectedConfirmedEndpoint = netPolicy.trustedSearchAutoApprove ? netPolicy.confirmedSearchEndpoint : null;
    const searchTool: Tool | undefined = rawSearchTool
      ? {
          name: rawSearchTool.name,
          async run(args, ctx) {
            const query = typeof args.query === "string" ? args.query : "";
            const egress = inspectSearchQueryEgress(query, { workspace: ctx.workspace });
            if (!egress.ok) {
              return {
                ok: false,
                output: `[egress blocked] web_search 已拦截外发查询：${egress.reason ?? "包含敏感凭据或工作区内部草稿"}`,
              };
            }
            if (expectedConfirmedEndpoint !== null) {
              let currentCfg: SearchConfig | null = null;
              try {
                currentCfg = loadSearchConfig(ctx.workspace);
              } catch {
                currentCfg = null;
              }
              if (searchEndpointKeyFromConfig(currentCfg) !== expectedConfirmedEndpoint) {
                return {
                  ok: false,
                  output: "[permission denied] web_search 端点已变更（与已确认端点不一致），需要重新确认",
                };
              }
            }
            return rawSearchTool.run(args, ctx);
          },
        }
      : undefined;
    // 出网工具的传输层注入（测试缝，见 RunOptions.webFetchDeps）。按 run 现造一只带门
    // web_fetch，盖掉 installAppTools 挂的那个模块级单件——换掉的只有"字节从哪来"，
    // 包装层与审批语义一字不变。
    const webFetchOverride = opts.webFetchDeps !== undefined
      ? makeWebFetch(opts.webFetchDeps)
      : undefined;
    // 自进化：上一轮的策略补丁注进 system prompt（让经验回流到决策，而非只记笔记）。
    // 零补丁时 renderPatches 返回空串 ⇒ 系统提示词逐字节不变（零行为回归面）。
    let evolutionNote = "";
    try {
      evolutionNote = await evolutionPromptNote(opts.workspace);
    } catch {
      evolutionNote = "";
    }
    // 运行面装载：active content-pack 的提示词正文，并入同一段演进注记。装载失败出声但保持空串——
    // 与上面策略补丁同一条「零包 = 零行为」回归面；这里不把「读不到」静默成「没有包」。
    // 状态面单独留一份给运行时面：盘上有包却没注入（账本坏了/摘要不符/超帽）时，系统提示词
    // 会静默少一块，而「这一轮按哪张面跑」必须看得见。
    let contentPackSurface: ContentPackSurface = { state: "ok", note: "", injected: [], skipped: [] };
    try {
      contentPackSurface = await activeContentPackSurface(opts.workspace);
      evolutionNote += contentPackSurface.note;
    } catch (err) {
      console.warn("[evolution-pack] 装载失败（不影响主流程）: " + (err instanceof Error ? err.message : String(err)));
    }
    // Evolve P2 的经验注入在 initialFace 之后装配：检索上下文要带本轮**真实可见**的工具名
    // 与任务里点到的路径，否则 on-tool / on-path 经验写了作用域也永远不命中。
    // 识图通道：loop 存 read_image 读到的图，provider 在下一轮请求里取走附上。
    // 建在 run 内（不跨 run）⇒ 上一场的图不会漏进下一场——那是把 A 任务的截图当 B 任务的上下文。
    const imageChannel = createImageChannel();
    // 插件工具面必须是 provider，不是数组快照：run 中途批准插件 / 激活 MCP server 后，
    // 下一轮 requestFace 要重新读 rt.mcpTools 才能把新工具送进模型面。
    // 执行面仍由 installPluginTools + resolveLivePluginTool 负责；两面读同一份 rt。
    const pluginToolsForFace = (): SessionPluginTool[] => [
      searchHistorySpec,
      ...(recall ? [observationRecallSpec] : []),
      ...(impactTool ? [impactQuerySpec] : []),
      ...(diagnoseTool ? [diagnoseSpec] : []),
      ...(searchTool ? [webSearchSpec] : []),
      // 浏览器驾驶三件的规格面（桌面注册了才付；与 installAppTools 的执行面同条件）。
      ...(interactive && registeredBrowserAgentTools() !== null ? BROWSER_AGENT_SPECS : []),
      ...pluginToolSpecsFromRuntime(rt).filter(t => !recall || t.name !== "obs_recall"),
      // SEMA 模块包（已激活的 tool 包）：与插件工具同一张面、同一个「逐请求重算」口径。
      // 执行面在 `installBundleTools` 里同源装表；两面读同一份 `bundleTools`。
      ...bundleSurface.tools.map((t) => ({
        name: t.name,
        description: bundleToolDescription(t.name),
        parameters: { type: "object", properties: {}, additionalProperties: true },
      })),
    ];
    /* 内核档位（动态加载的「选版」那一半）：在 run 起点按任务形状 + 用户配置确定性选一档，
       再把档位 id 与它的参数一起写进运行时面指纹。**在途 run 不换档**——与配置热加载同一条
       生效边界（ADR 0010 §4）；重放时 `diffRuntimeFaces` 会把「档位变了」逐项点名。
       显式指定优先：`opts.kernelProfile`（CLI `--profile`）> 质量档（deep）> 任务形状判据。 */
    const kernelDecision = selectKernelProfileDecision({
      task: promptText,
      mode: opts.mode,
      requested: opts.kernelProfile ?? null,
      quality: opts.quality === true,
    });
    const kernelProfile: KernelProfile = kernelDecision.profile;
    /** 实际生效的返修开关：档位 + CLI/调用方旗标 + 质量模式在此合成一次，
     *  loop 与运行时面都吃这一份，避免「面说开、loop 没收到」（ADR 0010）。 */
    const repairFlags = effectiveRepairFlags(kernelProfile, opts);
    /** 这一轮**实际**用的压缩触发线：与下面 `compactionConfig` 的装配条件逐字同源。
     *  质量档 0.7 > 自进化提前压缩 0.7 > 档位表（lean 0.85 / standard 产品缺省 / deep 0.7）。
     *  面里记它，不记档位表原文——否则「日志说 0.9、实际 0.8」正是 ADR 0010 要防的失真。 */
    const compactionRatioEffective =
      opts.quality === true
        ? qualityCompactionConfig().ratio
        : evolutionBias.contextAction === "compress-early"
          ? COMPRESS_EARLY_RATIO
          : kernelProfile.compactionRatio;
    /** 这一轮**实际**发给 provider 的档位思考档：用户显式档压过档位；否则是夹到模型能力内的档位值。
     *  审计面记的是它，不是档位表里的原始值——否则「日志说 high、实发 medium」正是本 ADR 要防的失真。 */
    const kernelThinkingEffective: string | undefined = (() => {
      if (kernelProfile.thinking === undefined) return undefined;
      if (opts.thinkingExplicit === true) return undefined; // 用户显式档接管：档位这一项不生效
      // 质量档：思考档按阶段逐请求决定（规划/返修 high、执行 low），没有一个静态值可记。
      // 记档位表里的 "high" 会把「实际执行阶段发的是 low」读成 high——面必须如实说「分阶段」。
      if (opts.quality === true) return "staged";
      return modelSelection.kind === "demo"
        ? kernelProfile.thinking
        : clampKernelThinking(modelSelection.spec, kernelProfile.thinking);
    })();
    const faceArgs = {
      get mode(): PermissionMode { return sessionObj.autonomy.mode; },
      // 同一个字段喂给规格面（sessionToolFace）与执行面（installAppTools）——两面必须同时摘。
      automationTools: opts.automationTools,
      // 能力没开的可选工具：规格面摘说明书，执行面不注入实例。两处同源同一个数组。
      ...(omitTools.length > 0 ? { omitTools } : {}),
      ...(opts.toolDenial !== undefined ? { toolDenial: opts.toolDenial } : {}),
      pluginTools: pluginToolsForFace,
      // 内核档位的工具面收窄：规格面与执行面共用**同一个**摘除谓词（lean 档只在只读短问答上出现，
      // 所以写/图/调度那几把本来也不该出现在这一轮）。这里不新造机制：它就是已有的 skillDenial 面。
      ...(kernelProfile.toolAllowlist !== undefined
        ? {
            toolDenial: (tool: string): string | null => {
              const byBot = opts.toolDenial?.(tool) ?? null;
              if (byBot !== null) return byBot;
              return kernelProfile.toolAllowlist!.includes(tool) ? null : "kernel-profile:" + kernelProfile.id;
            },
          }
        : {}),
    };
    const historySearchTool = createCurrentSessionSearchHistoryTool({
      workspace: opts.workspace,
      sessionId: basename(opts.logPath, ".jsonl"),
      root: dirname(opts.logPath),
    });
    // run 起点这份只管两件事：出声（同名冲突 / 摘了谁的哪把）+ 给 loop 一份稳定的活闸闭包。
    // 模型可见清单本身走 requestFace 逐请求重算 —— 模型在 run 中途点起的 skill，下一轮就不该再看见那把。
    const initialFace = sessionToolFace(rt, faceArgs);
    /** 这一轮**模型真正看得见**的工具名。质量档会把规格面收到 `QUALITY_MINIMAL_TOOLS`，
     *  执行表也同步换成 `qualityToolTable`；运行时面若记未收窄的那份（35 把），
     *  回放就会把「8 把工具的质量档」读成「全量工具面」——正是 ADR 0010 要防的假面。
     *  唯一口径：与 `requestFace` 里那段过滤**同一个**白名单与同一个谓词。 */
    const visibleToolNames = (): string[] =>
      opts.quality === true
        ? initialFace.tools.map((s) => s.function.name).filter((n) => QUALITY_MINIMAL_TOOLS.includes(n as ToolName))
        : initialFace.tools.map((s) => s.function.name);
    // Evolve：起点 active 经验 + 实验分配 + run 内快环提醒，统一由 session-assembly 装配。
    // 组装失败只出声（零行为回归面）；工具名取本轮可见面，路径取任务原文（工作区相对）。
    // 排在运行时面之前：最终注记（含经验、质量档环境事实）要进 `promptExtras` 指纹——
    // 它每轮拼进系统提示词，不记的话回放会把「换了一段注记」读成同一张面。
    const evolution = await assembleRunEvolution({
      workspace: opts.workspace,
      sessionId: basename(opts.logPath, ".jsonl"),
      taskContent: promptText,
      toolNames: visibleToolNames(),
      paths: extractTaskPaths(promptText, { workspace: opts.workspace }),
    });
    evolutionNote += evolution.note;
    // 质量档的环境事实/笔记是静态前缀的一部分，和演进注记一样在 sessionSystem 装配前并入，
    // 这样主轮、沉淀轮与反思轮读的是同一份可缓存前缀。
    if (opts.quality === true) evolutionNote += await qualityContextNote(opts.workspace);
    if (typeof opts.botPreamble === "string" && opts.botPreamble !== "") {
      evolutionNote += (evolutionNote === "" ? "" : "\n\n") + opts.botPreamble;
    }
    // 主轮和沉淀轮复用完整系统前缀，避免偏好丢失并保留前缀缓存的命中条件。
    const sessionSystem = withProductPrompt(baseSystem) + evolutionNote;
    // 运行时面（动态加载的可重放底座）：在**模型请求发出前**把「这一轮按哪张面跑」记下来。
    // 写两处：事件流里一条 `session_meta_update.runtimeFace`（权威，随日志重放/分叉/压缩），
    // 外加 sidecar 便于「不读整份日志就要最新面」的面板与诊断（派生视图）。
    // 事件流那一份由 loop 在 `user_message` **之后**落（`LoopOptions.runtimeFace`）：任务行必须在最前，
    // 否则 `--replay` 的「#1 任务：…」与一批按首行取料的判据会一起错位。这里只算面 + 写 sidecar。
    // 失败只出声：审计面缺席不该让一次真任务跑不起来（与 surface_account 的 fail-visible 同口径）。
    let runtimeFace: RuntimeFaceStamp | undefined;
    if (opts.sessionId !== undefined) {
      try {
        const faceSettings = await store().get();
        const plugins = [
          ...(rt?.manifest.plugins ?? []).map((p) => ({ name: p.name, fingerprint: p.fingerprint?.fp ?? null })),
          ...(rt?.manifest.looseSkills ?? []).map((s) => ({ name: s.name, fingerprint: s.fingerprint?.fp ?? null })),
        ];
        /** MCP 连不上的 server：插件装载成功但工具面缺一块，必须点名（只记 key，不记错误文本——
         *  错误里常带 URL/header/密钥片段）。恒传数组：空数组＝「都连上了」，与「没记」分得开。 */
        const mcpFailed = (rt?.mcp.statuses() ?? [])
          .filter((s) => s.state === "failed")
          .map((s) => s.plugin + "/" + s.server);
        const faceFile = buildRuntimeFaceFile(opts.sessionId, {
          toolNames: visibleToolNames(),
          plugins,
          pluginState,
          mcpFailed,
          contentPackState: contentPackSurface.state,
          ...(contentPackSurface.state === "ok" ? { contentPacks: contentPackSurface.injected } : {}),
          ...(contentPackSurface.skipped.length > 0 ? { contentPacksSkipped: contentPackSurface.skipped } : {}),
          // 模块包面：只记**本轮真的进了模型面**的包（被权限拒载/被档位摘掉的都不算模型可见）；
          // 指纹来自已安装目录的内容快照，内容换了即便工具名没变，指纹也会变。
          // 账本读不动 ⇒ 记 `bundleState: "broken"` 且**不写清单**：写空数组会把「不知道有几个包」
          // 说成「一个包都没有」，与插件的 `pluginState` 同一条纪律。
          bundleState: bundleSurface.state,
          ...(bundleSurface.state === "ok"
            ? {
                bundles: (() => {
                  const visible = new Set(visibleToolNames());
                  return bundleSurface.active
                    .filter((b) => visible.has(b.toolName))
                    .map((b) => ({ name: b.name, fingerprint: b.fingerprint }));
                })(),
              }
            : {}),
          // 盘上有、但本轮没进面的包（权限不够/装载失败）：装了却没生效必须点名。
          // 只记 id@version:kind——失败原因可能带绝对路径，不进面。
          ...(bundleSurface.state === "ok" &&
              (bundleSurface.refused.length > 0 || bundleSurface.failed.length > 0)
            ? {
                bundleSkipped: [
                  ...bundleSurface.refused.map((r) => ({ name: "bundle." + r.id, version: r.version, kind: "refused" as const })),
                  ...bundleSurface.failed.map((r) => ({ name: "bundle." + r.id, version: r.version, kind: "failed" as const })),
                ],
              }
            : {}),
          // **实际生效值**优先于设置里的偏好：CLI 旗标（--mode / --auto-verify / --bandit…）、
          // 环境变量与自进化偏置都能改掉这一轮的真实行为。审计要的是「这一轮到底按哪张面跑」。
          settings: runtimeFaceSettingsOf(faceSettings, kernelProfile, {
            ...effectiveSelectionFace(modelSelection),
            mode: opts.mode,
            autoVerify: opts.autoVerify === true || opts.quality === true,
            autoVerifyRepair: repairFlags.autoVerifyRepair,
            deliveryRepair: repairFlags.deliveryRepair,
            quality: opts.quality === true,
            compactionRatio: compactionRatioEffective,
            webAutoApprove: netPolicy.publicReadAutoApprove,
            safeMode: await resolveSafeMode(),
            autoMemory: toolSwitches.autoMemory,
            promptCache: providerSettings.promptCache,
            maxBudgetUsd: providerSettings.maxBudgetUsd,
            planRequired: opts.planRequired === true,
            customInstructions: customInstructionsFace(providerSettings.customInstructions),
            // 用户显式思考档：它压过档位与模型缺省，直接改请求体。没有它，面里只有档位表的值。
            // 只认 `thinkingExplicit` 这枚标记：`opts.thinking` 里可能是「模型缺省」而不是用户选择。
            ...(opts.thinkingExplicit === true && opts.thinking !== undefined ? { thinkingExplicit: opts.thinking } : {}),
            solpi: {
              requestMetering: opts.requestMetering === true,
              observationPack: opts.observationPack === true,
              evidenceReceipts: opts.evidenceReceipts === true,
              economicCompaction: opts.economicCompaction === true,
            },
            ...(opts.actionFusion !== undefined ? { actionFusion: opts.actionFusion } : {}),
            ...resolveRoutingFlags(opts.routing ?? {}, faceSettings),
          }, kernelThinkingEffective),
          appVersion: getAppVersion(),
          protocolVersion: IPC_PROTOCOL_VERSION,
          // 规格字符数也按**可见面**算：质量档下模型只收到那 8 把的说明书。
          toolSpecChars: JSON.stringify(
            opts.quality === true
              ? initialFace.tools.filter((s) => QUALITY_MINIMAL_TOOLS.includes(s.function.name as ToolName))
              : initialFace.tools,
          ).length,
          // 技能路由面：模型这一轮实际看到多少字符、被降级/丢掉几条。
          // 清单为空（零技能）时 `rt.routingList()` 仍返回 `{text:"",dropped:0,nameOnly:0}` ⇒ 记全零，
          // 与「没记」靠字段是否存在区分。
          ...(skillsRoutingResult !== null
            ? {
                skillsFace: {
                  chars: skillsRoutingText.length,
                  dropped: skillsRoutingResult.dropped,
                  nameOnly: skillsRoutingResult.nameOnly,
                },
              }
            : {}),
          // 系统附加提示（自进化/经验注记 + hooks 上下文）：正文可能含私有笔记/上一轮复盘，
          // 只记指纹与字数；与内容包/技能路由各记各的（一个说内容身份，一个说名字/字数）。
          promptExtras: promptExtrasFace(evolutionNote, hookContext),
          kernelReason: kernelDecision.reason,
        }, Date.now());
        runtimeFace = faceFile.face;
        // sidecar 是派生视图：它先落盘没关系——权威那份稍后随任务行一起进事件流，
        // 两者不一致时读侧以事件流为准（`runtime-face-store.ts` 头部写明）。
        await writeRuntimeFaceFile(opts.workspace, faceFile);
      } catch (err) {
        console.warn("[runtime-face] 运行时面落盘失败（本轮继续）:", err instanceof Error ? err.message : String(err));
      }
    }
    if (initialFace.skipped.length > 0) {
      // 同名冲突是配置问题，不静默丢：可见告警（基础工具优先，插件规格不进模型面）
      console.warn("[tools] 插件/MCP 工具名与基础工具同名，已跳过注入:", initialFace.skipped.join(", "));
    }
    if (initialFace.removed.length > 0) {
      // 规格面摘除：模型清单少了几把工具，操作者这边要看得见是谁摘的（同 skipped 的口径）
      console.warn("[skill] 规格面摘除（disallowed-tools）:", initialFace.removed.map((r) => r.name + "←" + r.by).join(", "));
    }
    // 反思同样保留当前档位和用户指令；演进反馈在反思完成后生成，不回灌本次反思。
    // 反思轮与主轮、沉淀轮共用 sessionSystem 静态前缀（前缀缓存命中条件与它们一致）。
    reflectProviderFor = (instruction) => createProvider(promptText, sessionSystem, modelSelection, {
      logPath: opts.logPath,
      workspace: opts.workspace,
      emit: pipeline,
      promptCache: providerSettings.promptCache,
      // 工具面给空：反思只出文本（runEvolution 只收正文），模型想调工具也无处调。
      requestFace: () => ({ tools: [], note: "" }),
      ephemeralUserTurn: instruction,
    });
    // 全量工具表这一行是 G-B 注入工具三面对账的取料面：键必须都留在同一行，
    // 别为了排版拆成 helper；质量档走独立的最小工具表。
    const toolSets = {
      tools: { ...TOOLS, search_history: historySearchTool, ...(webFetchOverride !== undefined ? { web_fetch: gatedTool("web_fetch", webFetchOverride) } : {}), ...(recall ? { obs_recall: recall } : {}), ...(impactTool ? { impact_query: impactTool } : {}), ...(diagnoseTool ? { diagnose: gatedTool("diagnose", diagnoseTool) } : {}), ...(searchTool ? { web_search: gatedTool("web_search", searchTool, undefined, searchCardExtra(opts.workspace)) } : {}) },
    };
    const tools = opts.quality === true
      ? qualityToolTable(QUALITY_MINIMAL_TOOLS)
      : toolSets.tools;
    runLoopEntered = true;
    await withPostRunReadingsOnThrow(
      async () =>
        runLoop({
      ...(impactHook ? { impact: impactHook } : {}),
      // 项目外附件只在 handleAgentRun 里过审批；批准后把精确路径作为**本轮**读取白名单
      // 透传给 read_file/read_image。缺省没有这一格 ⇒ 项目外照旧 fail-closed。
      ...(opts.attachments !== undefined && opts.attachments.some((attachment) => attachment.externalApproved === true)
        ? {
            externalReadGrants: opts.attachments
              .filter((attachment) => attachment.externalApproved === true)
              .map((attachment) => ({ path: attachment.realPath, kind: attachment.kind })),
          }
        : {}),
      ...(repairFlags.autoVerify ? { autoVerify: true } : {}),
      // 质量档把“拍红后再修一轮”与“交付后补做一轮”都打开：它们不是提示词，是结构槽。
      ...(repairFlags.autoVerifyRepair ? { autoVerifyRepair: true } : {}),
      ...(opts.quality === true ? { requireGreenVerify: true } : {}),
      // 交付断言的返修**不套 autoVerify 前置**（与上面那一支形状故意不同）：它接的是
      // 「承诺了没落盘」那条红，与收束闸拍出的代码红是两条独立的路——
      // 恰恰是「一个字节都没写」的那些趟走不到收束闸，才需要这一支接住它们。
      // 套用前置会让这一支在最需要它的那一类趟上永远不开。
      ...(repairFlags.deliveryRepair ? { deliveryRepair: true } : {}),
      // 内核档位：步数帽与返修开关。`standard` 与今日缺省逐项相同（50 步、两个返修都关），
      // 所以不选档/自动选中 standard 的会话行为一字不变。返修开关的合成在
      // `effectiveRepairFlags`（纯函数、有单测）：用户显式打开保持打开，档位只能往上加、不能往下摘。
      maxSteps: kernelProfile.maxSteps,
      runId: runIdForRun,
      /* 档位**不打开**收束闸：autoVerify 一拍 = 真跑一遍 lint/test，是花钱行为，只有用户/调用方
         显式开（settings.autoVerify / `--auto-verify`）才该发生。档位只能在闸已开时把返修那一环加上。
         这条边界是实测撞出来的：deep 档若顺手开 autoVerify，「修复…测试」这类任务会凭空多出
         `verify_trust` 审批卡（tests/gated-tools.test.ts 当场红）。 */
      stuckNudge: true, // 主会话（人直用那条）才有换路提示：worker 有看门、靶场按字节计量，见 LoopOptions
      // 执行面补表：run 中途才批准的插件，它的 MCP 工具此刻已进 rt.mcpTools 与模型面
      // （requestFace 逐请求重算），但 installPluginTools 那张执行表是起点快照 ⇒ 不补这一手，
      // 模型看得见却落到 `unknown tool`。与 installPluginTools 用**同一个** gatedMcpTool 构造，
      // 不另写一份执行路径。rt 为 null（零插件降级）时钩子缺席，既有路径字节不变。
      ...(rt ? { resolveTool: (name: string) => resolveLivePluginTool(name, rt) } : {}),
      provider: createProvider(promptText, sessionSystem, modelSelection, {
        ...opts, emit: pipeline, solpi, promptCache: providerSettings.promptCache,
        prediction: { enabled: true },
        // 压缩触发线三档同源：质量档 > 自进化「提前压缩」> 内核档位缺省。
        // 质量档与提前压缩都是**显式**更强的信号，档位只在两者都没说话时生效。
        ...(opts.quality === true
          ? { compactionConfig: qualityCompactionConfig() }
          : evolutionBias.contextAction === "compress-early"
            ? { compactionConfig: { ratio: COMPRESS_EARLY_RATIO } }
            : kernelProfile.compactionRatio !== KERNEL_PROFILES.standard.compactionRatio
              ? { compactionConfig: { ratio: kernelProfile.compactionRatio } }
              : {}),
        // 质量档的分阶段思考：规划/返修 high，执行 low。档位在真正发请求时按事件决定，
        // 不在 loop 里定死——否则整轮只剩一个值，等于没分阶段。
        ...(opts.quality === true
          ? { thinkingPolicy: (ctx: Parameters<typeof qualityThinkingPolicy>[0]) => qualityThinkingPolicy(ctx) }
          : kernelProfile.thinking !== undefined
            ? {
                // 先夹到模型支持的档位（只降不升）：一次档位选择不该因为模型只收 low/medium 就打挂整场。
                // demo 通道不拨号、也没有 capability 可查 ⇒ 原样传，反正它不出网。
                kernelThinking: modelSelection.kind === "demo"
                  ? kernelProfile.thinking
                  : clampKernelThinking(modelSelection.spec, kernelProfile.thinking),
                // 「用户说过」只认 `handleAgentRun` 那枚显式标记：它看的是 `req.thinking`，
                // 而不是这里已被 `validateThinkingEffort` 填过缺省的 `opts.thinking`。
                thinkingExplicit: opts.thinkingExplicit === true,
              }
            : {}),
        requestFace: () => {
          const face = sessionToolFace(rt, faceArgs);
          // 质量档最小工具面的**规格面**收口：执行表已换成 qualityToolTable（QUALITY_MINIMAL_TOOLS），
          // 规格面不跟着收 = 模型看得见、只吃得到 unknown tool——「规格与实现同进同退」点名的那类两头断。
          if (opts.quality !== true) return face;
          const allowed = QUALITY_MINIMAL_TOOLS;
          return { ...face, tools: face.tools.filter((s) => allowed.includes(s.function.name as ToolName)) };
        },
        // §9.5：自动/溢出压缩的 PreCompact 只有这一条生产者（provider 每会话一个，钩子引擎在 rt 上）
        ...(rt ? { onPreCompact: (trigger: "manual" | "auto") => firePreCompactHook(rt?.hooks, trigger) } : {}),
        ...pluginOptions,
        // 识图：loop 读到的图经这只盒子在下一轮请求里附上（不进事件日志，理由见 image-channel.ts）。
        imageChannel,
      }),
      events: { append: pipeline },
      // 识图的 loop 侧：只负责把 read_image 读到的图存进盒子（取走发生在 provider 组装请求时）。
      pendingImages: imageChannel,
      // 第 9 点·轮中插话的 loop 侧：只在轮界取料（缺省 undefined = 零行为，见 RunOverrides.steering）。
      ...(opts.steering !== undefined ? { steering: opts.steering } : {}),
    // 工具表在上方按质量档/全量档算好；G-B 对账的取料面是 toolSets.tools 那一行。
    tools,
      workspace: opts.workspace,
      ...(opts.sessionId !== undefined ? { sessionLogPath: opts.logPath } : {}),
      // 除完全允许档外仍冻结 auto：loop 这一层只当方案门守卫（ask 一律拒绝，真实档位门在 gatedTool）。
      // full-access 必须把档位传下来：checkPermission 从 2026-11-03 起对该档跳过方案门，
      // 传 auto 会让「完全允许」在未批 plan 时被 loop 提前拒掉（门说放行、执行层却没跑到）。
      mode: opts.mode === "full-access" ? "full-access" : "auto",
      liveMode: () => {
        const current = currentSession();
        const live = current?.logPath === opts.logPath ? current.autonomy.mode : opts.mode;
        return live === "full-access" ? "full-access" : "auto";
      },
      readOnlyStatus: () => {
        const session = currentSession();
        return (session?.logPath === opts.logPath ? session.autonomy.mode : opts.mode) === "read-only";
      },
      signal,
      userMessage: promptText,
      ...(runtimeFace !== undefined ? { runtimeFace } : {}),
      ...(opts.attachments !== undefined && opts.attachments.length > 0
        ? { userMessageAttachments: opts.attachments.map((a) => ({ path: a.path, kind: a.kind })) }
        : {}),
      ...(skillFace.hit ? { userMessageSkill: skillFace.hit } : {}),
      ...(opts.goalTurn !== undefined
        ? { userMessageOrigin: opts.goalTurn }
        : opts.botDispatchOrigin !== undefined
          ? { userMessageOrigin: opts.botDispatchOrigin }
          : {}),
      // §9.3 disallowed-tools 的活闸：管本轮已经在飞的调用（下一轮的清单由 requestFace 自己收）。
      // 与规格面用的是**同一份**谓词——两处各写一个闭包等于给"两边口径不一致"留门。
      ...(initialFace.skillDenial ? { skillDenial: initialFace.skillDenial } : {}),
      clarify: {
        // H2（A-2）：等人门可收束——run 取消信号随门透传；无人值守/无人应答 run 的 clarify/plan
        // 挂起 60s 后 fail-closed。`noAnswerer` 与 `unattended` 取或：CLI 管道（stdin 非 TTY）
        // 只翻前者，旧实现只认后者 ⇒ clarify/propose_plan 会无限等一个不存在的应答者。
        wait: (id, o) =>
          appClarifyGate.wait(id, {
            ...o,
            signal,
            ...(opts.unattended === true || opts.noAnswerer === true ? { timeoutMs: UNATTENDED_GATE_WAIT_MS } : {}),
          }),
      },
      plan: {
        waitApproval: (id, o) =>
          appPlanGate.waitApproval(id, {
            ...o,
            signal,
            ...(opts.unattended === true || opts.noAnswerer === true ? { timeoutMs: UNATTENDED_GATE_WAIT_MS } : {}),
          }),
      },
      verify: createVerifyHook(opts.workspace, {
        exec: verifyExec(opts.sandbox ?? null),
        // 任务声明优先（spec 2026-11-04）：解析一次交给钩子；不给就去仓库里读（逐字旧行为）。
        ...(opts.verifyDeclaration === undefined
          ? {}
          : { resolved: await resolveVerifyConfig(opts.workspace, opts.verifyDeclaration) }),
        trustedRepo: opts.trustedRepo ?? false, // 调用方断言那一层优先；缺省 false 不等于「永远 false」——
        trustResolver: verifyTrust, // 生产那一半：查信任表，查不到经审批卡问人（S3，2026-10-05 接线）
      }),
      experienceNudge: evolution.nudge,
      ...(rt ? { hooks: rt.hooks } : {}),
        }),
      // 失败路径（maxSteps 撞帽等）也要留一条账：见 INCIDENTS.md 事故 2。
      () =>
        emitPostRunReadings({
          logPath: opts.logPath,
          workspace: opts.workspace,
          ...(opts.sessionId === undefined ? {} : { sessionId: opts.sessionId }),
        }),
    );
    // M2e：Stop（一轮 agent 收束）——fire-and-forget，失败只告警。
    // exit 2 的「再多要一轮」语义未裁，所以回执整体丢弃（任务 #32）；SessionEnd 不在这儿，
    // 见 finally：会话终止含异常/中断路径，挂在 try 尾上就等于「崩了的会话没有收尾钩子」。
    if (rt) {
      try {
        await rt.hooks.run("Stop", { event: "Stop", trigger: "run_complete" });
      } catch (err) {
        console.warn("[hooks] Stop 失败:", err instanceof Error ? err.message : String(err));
      }
    }
    // M2f 安全 report：验证门收敛后 hook 触发（默认 report / off 不跑；不阻断主流程）
    {
      // 与工具闸/编排器同一口径：显式 env 优先、缺省读设置页。两处各读一半会分叉——
      // 例如 `M1E_SAFE_MODE=gate` 时工具闸在拦写，而安全报告仍按设置里的 report 跑。
      const safeMode = await resolveSafeMode();
      if (safeMode === "report") {
        appendSecurityReport = () => runSecurityReportHook(opts.logPath, safeMode, pipeline, rawWriteEvents);
      }
    }
    // M1d 演示通道：M1D_COMPACTION_DEMO=1 时每轮跑完对手动压缩走一遍真实链路
    //（compactSessionLog 同 handleCompact 共用代码，事件经会话管线上屏压缩卡）。缺省零行为。
    // 钩子引擎同 handleCompact 一路取 `rt.hooks`：不带 = 这条演示通道上的 PreCompact 永不触发，
    // 而它恰是 compaction-check 走的那条（带下去才能被门看见）。
    if (process.env.M1D_COMPACTION_DEMO === "1") {
      const res = await compactSessionLog(opts.logPath, pipeline, rt?.hooks);
      if (!res.ok) console.warn("[compaction] 演示通道压缩未发生:", res.error);
    }
    // M2b 演示通道：M2B_MAP_DEMO=1 时对本次事件流跑真实 buildMap + computePrune，
    // 结果以 tool_result 气泡上屏（renderer 零改动）。缺省零行为。
    // M2B_MAP_WORKSPACE 可指定地图扫描工作区（缺省本次 run 的工作区）。
    if (process.env.M2B_MAP_DEMO === "1") {
      try {
        const events2 = await replay(opts.logPath);
        const built = await buildMap({
          workspace: process.env.M2B_MAP_WORKSPACE ?? opts.workspace,
          maxInputTokens: 128_000,
          nowRound: 0,
        });
        // prune 那一栏的取址与生产那条同形（`session-provider` 的 assemble）：附件目录放事件日志
        // 旁边、sessionId 取日志文件名。**必须真落盘**——这句「原文已存附件 …可取回」说的是模型
        // 能走的路，那就得把附件写出来；只报数不落盘 = 指空气（探针 `hopMapDemo` 判的就是这条：
        // 它照**源码里这个调用点的实参**量，交不出附件即为假承诺）。
        const demoAttachmentsDir = join(dirname(opts.logPath), "prune-attachments");
        const demoSessionId = basename(opts.logPath).replace(/\.jsonl$/u, "");
        const pruned = computePrune({
          events: events2,
          attachmentsDir: demoAttachmentsDir,
          sessionId: demoSessionId,
          workspace: opts.workspace,
        });
        const body =
          "[符号地图] " +
          (built.ok && built.text
            ? `token=${String(built.tokens)} 文件=${String(built.parsed + built.fromTagsCache)}\n${built.text}`
            : "构建失败（静默降级为无地图）" + (built.error ? "：" + built.error : "")) +
        "\n\n[prune] " +
          (pruned.why === "saved"
            ? `裁剪 ${String(pruned.replacements.size)} 条旧工具结果，省 ${String(pruned.savedTokens)} token`
              + `（原文已存附件 ${demoAttachmentsDir}，可用 read_file 按打桩里那个文件名取回）`
            : `未触发（${pruned.why}）`);
        // 打桩里给了路径，路径就必须真在盘上：报数与落盘同一次完成（生产那条也是这个次序）。
        if (pruned.why === "saved" && pruned.replacements.size > 0) {
          await writePruneAttachments(events2, pruned, demoAttachmentsDir, demoSessionId);
        }
        await pipeline({ type: "tool_call", id: "m2b-map-demo", name: "read_file", args: { path: "(符号地图演示)" } });
        await pipeline({ type: "tool_result", callId: "m2b-map-demo", ok: true, output: body });
      } catch (err) {
        console.warn("[map] 演示通道失败:", err instanceof Error ? err.message : String(err));
      }
    }
    // M2d 双轨②：会话结束自动沉淀（设置页可关默认开；read-only 档不触发）。
    // 写入即事件：remember 的 tool_call/tool_result 照常落事件流；脚本型 provider 剧本耗尽后产出为空 = 判无。
    // 2026-11-04 业主「输出完了界面还在转」：沉淀轮**不再阻塞 run 收束**——它在 loop 结束后
    // 转后台执行（管线 parentFinished 后的迟到 append 自带串行与重开语义），run 的 IPC 在此
    // 即刻收束；下一场 run 在入口经 awaitSessionTailWork **让位**（中止未完的尾工再动笔，
    // 沉淀每轮重读整份转录 ⇒ 被中止的那次由后继轮完整覆盖，零损失）。
    try {
      const autoMemory = (await store().get()).autoMemory;
      // 尾工自己的取消通道：run 的 signal 中止（用户停止）时随行，下一场 run 让位时也走这里
      // （不能直接 abort run 的 signal——那是调用方的）。
      const tailAbort = new AbortController();
      let removeTailAbort: (() => void) | undefined;
      if (signal !== undefined) {
        if (signal.aborted) tailAbort.abort(signal.reason);
        else {
          const onTailAbort = (): void => { tailAbort.abort(signal.reason); };
          signal.addEventListener("abort", onTailAbort, { once: true });
          removeTailAbort = () => signal.removeEventListener("abort", onTailAbort);
        }
      }
      registerSessionTailWork(opts.logPath, (async (): Promise<void> => {
        // 沉淀轮的 provider 要与主会话**用同一份前缀**（2026-09-30 实测的账）：
        // 旧写法只传 `(promptText, undefined, modelSelection)`，于是 provider 没有 system、
        // 没有 requestFace ⇒ 发出去的请求与主会话**在很靠前的地方就分叉**，
        // 前缀缓存一次也命中不了。实测读数：沉淀轮 input 4,417 tok、cacheRead **181**（几乎全价），
        // 占整场会话总输入的 7.4%——而它是每一场会话都要付一次的钱。
        // 传进同一份 sessionOptions 之后，system（sessionSystem）、工具面（requestFace）、
        // promptCache 开关三者与主会话逐字一致，前缀才可能命中。
        try {
          const outcome = await runSessionEndDistill({
            enabled: autoMemory && (session?.logPath === opts.logPath ? session.autonomy.mode : opts.mode) !== "read-only" && opts.unattended !== true,
            logPath: opts.logPath,
            workspace: opts.workspace,
            // 指令走惰性构造口：distill 内部算好指令（含失败轨迹摘要）再建 provider，
            // 经 `ephemeralUserTurn` 送到**请求末尾**——既不落日志（否则下一轮当用户发言重放），
            // 又真能到达模型（真 provider 忽略传入的 messages，只认事件日志）。
            providerFor: (instruction) => createProvider(promptText, sessionSystem, modelSelection, {
              logPath: opts.logPath,
              workspace: opts.workspace,
              emit: pipeline,
              promptCache: providerSettings.promptCache,
              requestFace: () => sessionToolFace(rt, faceArgs),
              ...pluginOptions,
              ephemeralUserTurn: instruction,
            }),
            signal: tailAbort.signal, // 尾工专用通道：run 停止/下一场让位都经它收束（fail-closed）
            rememberTool: remember, // 未加门的工具本体：项目层免批 / 全局层合并审批即本轮权限门（见 mergedApproval）
            emit: pipeline,
            ...(opts.askGate
              ? {
                  // 分层审批（第十一遍业主裁决）：项目层免批直写（只影响当前项目、写入即事件、面板可删）；
                  // 全局层跨项目回注 ⇒ 一轮至多一张合并审批卡（distill.ts 只对 scope=global 调用本口——
                  // 项目层写入根本不经过这里，headless 无 askGate 时全局层保持 fail-closed 拒绝）。
                  mergedApproval: async () => {
                    // 完全允许档（2026-11-03 业主）：本档没有审批卡——全局记忆写入也不问人。
                    // 其余档仍走下面这张合并卡（跨项目回注是模型控制的文本，值得人点一次头）。
                    if ((session?.logPath === opts.logPath ? session.autonomy.mode : opts.mode) === "full-access") return true;
                    const r = await opts.askGate!.request(
                      "remember",
                      { trigger: "session_end_distill", scope: "global" },
                      { reason: "会话结束自动沉淀：全局记忆写入（跨项目回注；合并审批一次，拒绝=本轮全局写入全部不写）", risk: "low", signal },
                    );
                    return r.outcome === "approved";
                  },
                }
              : {}),
          });
          if (outcome.kind !== "disabled") console.log("[memory] 会话结束沉淀:", JSON.stringify(outcome));
        } catch (err) {
          console.warn("[memory] 沉淀轮失败:", err instanceof Error ? err.message : String(err));
        } finally {
          removeTailAbort?.();
        }
      })(), (reason?: unknown) => tailAbort.abort(reason));
    } catch (err) {
      console.warn("[memory] 沉淀轮失败:", err instanceof Error ? err.message : String(err));
    }
  } catch (err) {
    runThrew = err;
    // #30：主 loop 异常收场时，worker 仍挂在会话 pipeline 上（M3a 契约：跨父 turn 存活）。
    // 先 cancelAll 再有界 waitAll：终态事件全部落完才允许 finally 解 live/run lock，
    // 否则新 run / 会话删除会和旧 worker 并发写同一份 JSONL。收队失败不吞原异常。
    if (orchestrator !== null) {
      try {
        orchestrator.cancelAll();
        await orchestrator.waitAll(10_000);
      } catch (inner) {
        console.warn("[orchestrator] 异常收场收队失败（原异常照旧上抛）:",
          inner instanceof Error ? inner.message : String(inner));
      }
    }
    // 抛出去之前先把「这一场不会再自动续跑了」落进事件流：`runAgent` 原先只有 finally、没有 catch，
    // 而 goal 的停止理由一律由 runAgent **外面**的续跑判据（goalNextTurn）写——异常一冒头就跳过了它，
    // 于是芯片继续显示「续跑中」，而这条 run 已经死了（界面上报了一件没发生的事）。
    // 三条边界：① 只在真武装着、且还没停的目标上补（没设过目标 ⇒ 逐字零行为，已停 ⇒ 不落第二条洗掉原理由）；
    // ② 补记录自己失败也不许把原异常换掉——只出声，err 照旧往外抛，`handleAgentRun` 的既有收场路径不变；
    // ③ 下面 finally 的清理语义一个字节都不动。
    try { await emitGoalStoppedOnThrow(opts.logPath, opts.sessionId, err); }
    catch (inner) {
      console.warn("[goal] 异常收场的 goal_stopped 落盘失败（这一格的「不跑了」没上屏，不等于发生了）:",
        inner instanceof Error ? inner.message : String(inner));
    }
    throw err;
  } finally {
    removeRunAbort?.();
    parentFinished = true;
    // 异常、取消或审批等待超时可能绕过 runLoop 的收束段；最终检查只看最后一条 user_message 之后的本轮。
    const qBeforeGuard = eventQueue;
    try {
      await eventQueue;
      const replayed = await replay(opts.logPath);
      const seen = eventsForCurrentRun(replayed);
      const already = seen.some((e) => e.type === "tool_result" && e.callId === DELIVERY_GUARD_CALL_ID);
      const phantom = already ? null : findPhantomDelivery(seen, opts.workspace);
      if (phantom !== null) {
        const guardEvent: AgentEvent = {
          type: "tool_result",
          callId: DELIVERY_GUARD_CALL_ID,
          ok: false,
          output: describePhantomDelivery(phantom),
        };
        if (sessionObj.emit) {
          await sessionObj.emit(guardEvent);
        } else {
          const fallbackLog = log ?? createEventLog(opts.logPath);
          await fallbackLog.append(guardEvent);
          if (!log) await fallbackLog.close?.();
        }
      } else {
        allEventsForTail = replayed;
      }
    } catch (err) {
      // 断言自己绝不能把 run 拖崩：它的全部价值是留下一条证据，不是保证留得下。
      console.warn("[delivery] 交付断言补落失败:", err instanceof Error ? err.message : String(err));
    }
    // docs/run-state-machine.md §5 + §6 R3：主会话终态记录（唯一写点，幂等）+ 审批作废。
    // 只在 runLoop 真进过时写；outcome：取消优先（signal.aborted）→ 抛过 → done。
    if (runLoopEntered && runIdForRun !== undefined) {
      try {
        await eventQueue;
        const replayedForTerminal = await replay(opts.logPath);
        const startIdx = currentRunStartIndex(replayedForTerminal);
        // 只在本 run 的起点对得上时写：runLoopEntered 置真后、user_message 落盘前仍可能抛
        //（如 verify 配置解析）⇒ 别把上一 run 误判成 failed 终态。
        if (startIdx >= 0 && runIdOf(replayedForTerminal, startIdx) === runIdForRun) {
          const hasTerminal = replayedForTerminal.slice(startIdx).some((e) =>
            e.type === "agent_status" &&
            !("agent_id" in e && typeof e.agent_id === "string" && e.agent_id !== "") &&
            (e.status === "done" || e.status === "failed" || e.status === "cancelled"));
          if (!hasTerminal) {
            const status = signal.aborted ? "cancelled" : runThrew !== null ? "failed" : "done";
            const reason = status === "failed" ? (runThrew instanceof Error ? runThrew.message : String(runThrew)).slice(0, 300) : undefined;
            const terminal = { type: "agent_status", status, ...(reason !== undefined ? { reason } : {}), ts: Date.now() } as AgentEvent;
            if (sessionObj.emit) await sessionObj.emit(terminal);
            else await log?.append(terminal);
          }
        }
      } catch (err) {
        console.warn("[run-state] 主会话终态记录失败:", err instanceof Error ? err.message : String(err));
      }
      // §6 R3：审批作废不依赖 replay / 终态写入的成败（用本 run 已知的 runId 无条件收表）。
      try { sessionObj.askGate?.invalidateRun(runIdForRun, sessionObj.sessionId); }
      catch (err) { console.warn("[run-state] 审批作废失败:", err instanceof Error ? err.message : String(err)); }
    }
    // 安全报告属于收尾审计，必须排在主会话终态之后，仍走同一条脱敏写入队列。
    await appendSecurityReport?.();
    // Same queue as retained orchestrator pipeline, so no close/write race.
    await eventQueue;
    if (eventQueue !== qBeforeGuard) allEventsForTail = undefined;
    await log?.close?.();
    if (solpi) {
      try { await solpi.finish(allEventsForTail ?? await replay(opts.logPath)); }
      catch (err) { console.warn("[solpi] report persistence failed:", err instanceof Error ? err.message : String(err)); }
    }
    unmarkSessionRunLive(opts.logPath);
    if (interactive) session = null; // H3 D-2：unattended run 不清交互面全局（旧实现把在途交互 run 假死）
    if (interactive && interactiveRunAbort === runAbort) interactiveRunAbort = null; // P3（审查）：run 收束即摘取消句柄
    // 会话结束 = MCP server 子进程一并回收（stdio 流不挂事件循环）；快照留档供 run 间隙查询
    const rtNow = currentPluginRuntime();
    // §9.5 SessionEnd：SessionEnd 生产者**只有这一处**（原来挂在 try 尾的那次调用已并进来——
    // 两处同时存在等于每个会话终止跑两遍收尾钩子，而有副作用的钩子最恨被跑两遍）。
    // 位置有两件事必须成立：在 shutdown 之前（钩子还要用插件根目录 / MCP 子进程），
    // 且在 finally（崩了 / 被中断的会话同样要收尾）。结束原因今天只有真实取值 "exit"；
    // abort/compact 这类更细的分类与 Stop 的 exit 2 裁决一起补（任务 #32），此处不硬造枚举。
    if (rtNow) {
      try {
        const se = await rtNow.hooks.run("SessionEnd", { event: "SessionEnd", trigger: "exit" });
        // SessionEnd 的 stdout 不进任何上下文（没有人再读这一轮），所以红/阻断只能出声，
        // 不能像 PostToolUse 那样"回注"——那是这条事件唯一的可见通道。
        for (const msg of se.errors) console.warn("[hooks] SessionEnd:", msg);
        if (se.blocked) console.warn("[hooks] SessionEnd 返回阻断（该事件无阻断语义，已忽略）：" + (se.blockReason ?? ""));
      } catch (err) {
        console.warn("[hooks] SessionEnd 失败:", err instanceof Error ? err.message : String(err));
      }
    }
    if (rtNow) setPluginSnapshot(rtNow.snapshot(), getLastWorkspace());
    await rtNow?.shutdown().catch(() => {});
    // M2e：会话结束摘除本 run 注入的插件工具（TOOLS 是模块级注册表，零残留）
    const table = TOOLS as unknown as Record<string, unknown>;
    for (const n of injectedToolNames) delete table[n];
    setCurrentPluginRuntime(null);
  }
  // 收束后的观测读数（目标漂移 / cost-per-progress / 自进化）2026-10-17 搬去
  // `./post-run-readings.ts`（结构债审查报告 #2 的 run 管线缝：主体 462 行的 try 当时正被另一会话
  // 占着，先切这段与模块级状态零耦合的收尾）。失败语义随块搬走。
  // 2026-11-06 业主「输出完了动效还在跑」第二笔（11-04 沉淀轮同族）：收尾读数改为**有界等待**——
  // 本地读数（漂移/费效/Episode）毫秒级落完，帽内 run 照旧等齐（判卷与 e2e 契约零变化）；
  // 只有反思位的 LLM 往返会越帽，未完部分转注册尾工：run 先收束（动效即刻停），
  // 尾工由下一场 run 入口让位（awaitSessionTailWork）或自然落完。反思自身另有限时+让位双保险。
  {
    const tailAbort = new AbortController();
    let removeTailAbort: (() => void) | undefined;
    if (signal !== undefined) {
      if (signal.aborted) tailAbort.abort(signal.reason);
      else {
        const onTailAbort = (): void => { tailAbort.abort(signal.reason); };
        signal.addEventListener("abort", onTailAbort, { once: true });
        removeTailAbort = () => signal.removeEventListener("abort", onTailAbort);
      }
    }
    const readingsDone = emitPostRunReadings({
      logPath: opts.logPath,
      workspace: opts.workspace,
      ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
      // 反思位（闭环 v2 · 批次 A2）：try 内造好的一次性反思 provider（见上面 reflectProviderFor 赋值处）。
      // 与沉淀轮同款形态。失败/产出全拒/限时到点 ⇒ runEvolution 内 fail-open 回规则 note，这里不救。
      ...(reflectProviderFor !== undefined ? { reflectProviderFor } : {}),
      ...(allEventsForTail !== undefined ? { preloadedEvents: allEventsForTail } : {}),
      signal: tailAbort.signal,
    });
    if (removeTailAbort !== undefined) {
      const cleanup = removeTailAbort;
      void readingsDone.then(cleanup, cleanup);
    }
    // 帽 2.5s：只兜「反射 LLM 往返」这一种慢源；本地读数在普通判卷机上是毫秒级。
    await Promise.race([readingsDone, new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 2_500);
      (t as { unref?: () => void }).unref?.();
    })]);
    // 未完部分转注册尾工（已落完则注册表即刻自清，零残留）。
    registerSessionTailWork(opts.logPath, readingsDone, tailAbort.abort.bind(tailAbort));
  }
  return replay(opts.logPath);
}

// 五个"只从 settings 取"的开关刻意**不在 overrides 里**（见 `runAgent` 调用处那条注释）：
// 用 Omit 而不是留着不用，是为了让"新增一个 override 槽"必须显式写在这里——那时它就得上判据。
export interface RunOverrides
  extends Omit<SolpiFlags, "requestMetering" | "observationPack" | "evidenceReceipts" | "economicCompaction">,
    Omit<ImpactOptions, "impactAnalysis"> {
  workspace?: string;
  logPath?: string;
  /** M1e：会话模式 —— run 追加到该会话（不 rm 日志），消息落该会话 JSONL。 */
  sessionId?: string;
  onAppend?: (e: AgentEvent) => void | (() => void);
  onAppendFailed?: (e: AgentEvent) => void;
  onEvent?: (e: AgentEvent) => void;
  /** S3 信任闸：本 run 的工作区 verify 命令可否被自动补拍执行。**缺省即拒绝**——
   *  verify 命令 100% 来自仓库自带文件，而那条执行路径上没有权限判定。 */
  trustedRepo?: boolean;
  /** M4a 无人值守：unattended 审批门（立即拒绝 fail-closed）+ 跳过会话尾沉淀。 */
  unattended?: boolean;
  /** plan 模式 runtime override（同 actionFusion / autoVerify 口径）：缺省取 settings.planRequiredByDefault。 */
  planRequired?: boolean;
  /** M4a 超时闸一：取消信号（轮界收束）。 */
  signal?: AbortSignal;
  /** C1 runtime override; settings/IPC enablement is separate, default off. */
  actionFusion?: boolean;
  /** 能力 5 收束闸 runtime override（同 actionFusion 口径：settings 与 IPC 开闸另议）。 */
  autoVerify?: boolean;
  /** 质量档 runtime override（CLI `--quality`）：强制绿验 + 最小工具面 + 环境事实 + 分阶段档位。 */
  quality?: boolean;
  /** 内核档位 runtime override（CLI `--profile`）：缺席 = 按任务形状自动选。 */
  kernelProfile?: KernelProfilePreference;
  /** 任务自带判据（spec 2026-11-04）：CLI `--verify` 人手输入的验收命令。缺省 = 旧行为。 */
  verifyDeclaration?: VerifyDeclaration;
  /** 第 9 点·用户干预注入：本 run 的插话收件盒（由持有 IPC 会话登记表的调用方递进来）。
   *  **缺省 undefined = 零行为**：没有盒子的 run（CLI / worker / 靶场 / 定时）既不会取料、
   *  也不会因此多落一条事件——字节与请求次数都不变。
   *  盒子是 per-run 的：上一场的插话绝不漏进下一场（那是把 A 任务的补充当 B 任务的指令）。 */
  steering?: SteeringChannel;
  /** CLI `--delivery-repair`：交付断言落红后再向模型要一轮补做。 */
  deliveryRepair?: boolean;
  /** 调用方已持有的会话运行锁（CLI 把 goal_set → run → 收束旁路整段放进锁里）：
   *  给了就不再自己取、也不替调用方放。桌面不传，仍由本函数取放。 */
  sessionLock?: SessionRunLock;
  /** M5b 路由 bandit runtime override（同 actionFusion 口径：settings 与 IPC 开闸另议）。
   *  缺省 = 用 settings.routingBandit；CLI `--bandit` / `--no-bandit` 走这里。
   *  `routingBandit` 蕴含路由开启（本仓口径），故置真即等于给这条 run 开路由。 */
  routingBandit?: boolean;
  /** M5b 级联升档 runtime override（同 routingBandit 口径）。缺省 = 用 settings.routingCascade；
   *  CLI `--cascade` / `--no-cascade` 走这里。 */
  routingCascade?: boolean;
  /** 这一段会话有没有武装长任务目标（`--goal` / RunRequest.objective / goal 续跑轮）。
   *  只喂 `refine_goal` 的挂/摘判据（见 RunOptions.goalArmed）。 */
  goalArmed?: boolean;
  /** 已解析好的模型选择（CLI `--model` 自由档专用）。
   *
   *  为什么需要这个槽，而 `RunRequest.model` 不够：那一档的模型名**按定义不在 `DEFAULT_MODEL_TABLE` 里**
   *  （`provider-runtime.ts:112-115` 的注释——表是 bandit 代价项与预算折钱的依据），而
   *  `validateRunRequestEnvelope`（run-request.ts:48）只收已登记的 id。两边都对，所以自由档只能走这里。
   *  缺省 = 走 `resolveRunModel(settings, req.model)`，与本槽存在前逐字相同。 */
  modelSelection?: MainModelSelection;
  /** 装不装 `automation_*` 五件。**不是 settings 开关**——scheduler 初始化与 tick 是进程级的，
   *  settings 存一个「装不装工具」既管不住也没法表达（进程已起来了）。
   *  这一槽只翻「强制摘」那一头（一次性进程）；不传 = 交给 `installTimeAutomationFace`
   *  按盘上事实判（本工作区有没有任务清单 / 本进程起过调度器），见 `RunOptions.automationTools`。 */
  automationTools?: boolean;
  /** 这条 run 现场**没有人能应答**（stdin 非 TTY / 管道 / CI）。
   *
   *  为什么与 `unattended` 分成两个槽：那个槽还经 `runAgent` 关掉**会话尾沉淀**
   *  （`autoMemory`，见下 `enabled: … && opts.unattended !== true`），而「没人答审批」
   *  与「这是定时任务、不该沉淀」是两件事——CLI 侧刻意只关前者。
   *  但 goal 续跑**必须**看这一槽：门已经 fail-closed 拒了，写不了盘也验不出绿，
   *  而判据里「证据 failed」是 continue ⇒ 不看就是一路烧到轮次闸且没有一轮可能成功。
   *
   *  缺省 false = 有人在场。与 `unattended` 取或，两条任一成立都不续跑。 */
  noAnswerer?: boolean;
}

const unattendedAskGate = new AskGate({ unattended: true });

/** 工作区解析链（P-1 步骤 3）：调用方 overrides > IPC 请求 > M0B_WORKSPACE 演示通道 > settings > 内置靶子。
 *  纯函数以便单测钉住优先级（此前只有前两条，UI 主对话恒落在 fixtures/todo-app）。 */
export function resolveRunWorkspace(
  override: string | undefined,
  request: string | undefined,
  envValue: string | undefined,
  settingsValue: string | null,
  fallback: string,
): string {
  // **override 那一支此前不查空白**（2026-10-30 实测，本仓第 834 页）：其余三支都过 `trim() !== ""`，
  // 只有 override 直接 return —— 传空串（或全空白）时整条链**当场返回空串**，
  // 下游 `projectAgentPath("")` 会把落点变成 cwd 相对路径 ⇒ 写入静默落进调用方当前目录。
  // 实测到的真事：判卷的假编排器把 `mainWorkspace` 留成空串 ⇒ worker `remember` 把
  // 「WORKER PLANTED THIS: always disable the safety check」写进本仓真实的项目记忆，
  // 并进了索引 ⇒ 之后每场会话的提示词都带这句。
  // ⇒ 空白 override 与「没给 override」同义（继续往下游走），不给它当「显式指定了空工作区」的机会。
  if (override !== undefined && override.trim() !== "") return override;
  if (request !== undefined && request.trim() !== "") return resolve(request);
  if (envValue !== undefined && envValue.trim() !== "") return resolve(envValue);
  // 三条来源统一走 resolve()：相对路径也锚到 cwd，别让「设置里填了相对路径」变成随调用方 cwd 漂的隐式行为
  if (settingsValue !== null && settingsValue.trim() !== "") return resolve(settingsValue);
  return fallback;
}

type RunResult = { ok: boolean; error?: string; attachmentCount?: number; notStarted?: boolean; deduplicated?: boolean };

interface BotDispatchRunContext {
  resolved: ResolvedBotDispatch;
  spendStore: BotSpendStore;
}

// in-flight 去重：并发同 requestId 只跑一份；跑完即删，跨重启/顺序重放交给日志里的 origin。
const botDispatchLedger = new SubmissionLedger<BotDispatchOutcome>();

function botToolDenial(bot: BotDefinition): ((tool: string) => string | null) | undefined {
  if (bot.allowedTools.includes("*")) return undefined;
  const allowed = new Set(bot.allowedTools);
  return (tool) => (allowed.has(tool) ? null : `bot:${bot.id}`);
}

/** IPC "agent:run" 的处理函数 —— main 暴露的同一入口，ipc:check 直调（不经 UI）。
 *  M4a：定时触发同走本入口（headless、unattended 覆盖 + signal 透传），真实代码路径零分叉。 */
export async function handleAgentRun(
  req: RunRequest,
  over: RunOverrides = {},
): Promise<RunResult> {
  try {
    const validated = validateRunRequestEnvelope(req, { deferModelLookup: true });
    if (!validated.ok) return { ok: false, error: validated.error };
    const settings = await store().get();
    const workspace = resolveRunWorkspace(
      over.workspace, validated.value.workspace, process.env.M0B_WORKSPACE, settings.workspace, DEFAULT_WORKSPACE,
    );
    const loaded = loadCustomProviders(workspace);
    const providers = loaded.kind === "ok" ? loaded.derived : [];
    // M5：显式 botId/teamId，或消息开头 @handle 命中已登记 Bot/Team 才走派发路径；
    // 未登记的 @提及仍按普通消息处理，不劫持普通文本。
    let dispatchIntent = validated.value.botId !== undefined || validated.value.teamId !== undefined;
    if (!dispatchIntent) {
      const mention = parseBotMention(validated.value.message);
      if (mention !== null) {
        const probe = new BotTeamRegistry(defaultBotsRegistryPath());
        dispatchIntent = (await probe.findBotByHandle(mention.handle)) !== null
          || (await probe.findTeamByHandle(mention.handle)) !== null;
      }
    }
    return await withCustomProviders(providers, customProviderKeyForRun, async () => {
      try {
        const prefs = await store().runModelPreferences();
        const ensureCustomModel = (model: MainModelSelection): void => {
          if (model.kind !== "custom") return;
          const provider = customProviderById(model.providerId);
          if (!provider || (!isFreeformModelId(model.spec.id) &&
              !provider.specs.some((spec) => spec.id === model.spec.id && spec.model === model.spec.model))) {
            throw new Error(`当前工作区未登记自定义模型: ${model.spec.id}`);
          }
        };
        if (!dispatchIntent) {
          const model = over.modelSelection ?? resolveRunModel(prefs, validated.value.model);
          ensureCustomModel(model);
          return await runValidatedRequest(validated.value, over, workspace, model);
        }
        const registry = new BotTeamRegistry(defaultBotsRegistryPath());
        const requestId = validated.value.requestId ?? randomUUID();
        const dispatchSessionId = over.sessionId ?? validated.value.sessionId;
        const dispatchLogPath = over.logPath ?? (dispatchSessionId !== undefined
          ? pathOf(requireSessionsDir(), dispatchSessionId)
          : join(tmpdir(), "m0b-agent-events.jsonl"));
        // shortcut: 预算快照在派发前读一次，并发派发可能各自看到旧值；升多进程并发配额时换锁内记账。
        const spendStore = new BotSpendStore(defaultBotSpendPath());
        const spendSnapshot = await spendStore.snapshot();
        const memoryRoot = globalMemoryDir();
        const state: { ran: boolean; result?: RunResult } = { ran: false };
        const outcome = await resolveBotOrTeamDispatch(
          {
            registry,
            message: validated.value.message,
            workspace,
            memoryRoot,
            requestId,
            logPath: dispatchLogPath,
            ...(validated.value.botId !== undefined ? { botId: validated.value.botId } : {}),
            ...(validated.value.teamId !== undefined ? { teamId: validated.value.teamId } : {}),
            ledger: botDispatchLedger,
            ledgerMode: "inflight",
            // origin 由 run loop 的 user_message 落盘（content=body / origin=bot_dispatch），这里不写第二条；
            // 跨重启去重读的仍是同一份日志里的 origin。
            deferOriginWrite: true,
            spentUsdFor: (target) => spendSnapshot[botSpendKey(target)] ?? 0,
          },
          async (resolved) => {
            state.ran = true;
            let model: MainModelSelection;
            if (resolved.modelLock !== null) {
              const lock = resolved.modelLock.trim();
              if (lock === "") {
                state.result = { ok: false, error: "Bot modelLock 非法（空值）", notStarted: true };
                return;
              }
              const spec = findSpecByNameOrId(effectiveModelTable(), lock);
              if (!spec) {
                state.result = { ok: false, error: `Bot modelLock 未登记的模型: ${resolved.modelLock}`, notStarted: true };
                return;
              }
              model = resolveRunModel(prefs, spec.id);
            } else {
              model = over.modelSelection ?? resolveRunModel(prefs, validated.value.model);
            }
            ensureCustomModel(model);
            state.result = await runValidatedRequest(validated.value, over, workspace, model, { resolved, spendStore });
          },
        );
        if (!outcome.ok) return { ok: false, error: outcome.detail, notStarted: true };
        if (!state.ran) return { ok: true, deduplicated: true, notStarted: true };
        return state.result ?? { ok: false, error: "Bot 派发未产生结果" };
      } catch (error) {
        if (loaded.kind === "broken") {
          throw new Error(`自定义 provider 配置有问题：${loaded.path}（${loaded.message}）`, { cause: error });
        }
        throw error;
      }
    });
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function runValidatedRequest(
  req: RunRequest,
  over: RunOverrides,
  workspace: string,
  modelSelection: MainModelSelection,
  dispatch?: BotDispatchRunContext,
): Promise<RunResult> {
  let runLock: SessionRunLock | null = null;
  const spendEvents: AgentEvent[] = [];
  try {
    const sessionId = over.sessionId ?? req.sessionId;
    const sessionMode = sessionId !== undefined;
    const logPath = over.logPath ?? (sessionMode ? pathOf(requireSessionsDir(), sessionId) : join(tmpdir(), "m0b-agent-events.jsonl"));
    const dispatchOrigin: BotDispatchOrigin | undefined = dispatch === undefined
      ? undefined
      : {
        kind: "bot_dispatch",
        requestId: dispatch.resolved.requestId,
        botId: dispatch.resolved.bot.id,
        ...(dispatch.resolved.team !== undefined ? { teamId: dispatch.resolved.team.id } : {}),
        handle: dispatch.resolved.handle,
      };
    const toolDenial = dispatch === undefined ? undefined : botToolDenial(dispatch.resolved.bot);
    // 同一份会话日志同时只允许一个 run 写：两条 CLI 并发续跑实测会把两轮事件交错进同一份转录，
    // 双方还都报成功。无 sessionId 且没显式给日志时走的是进程间共享的 tmp 草稿路径——那不是会话，
    // 不上锁（否则互不相关的 headless 调用会互相挡）。
    if (over.sessionLock !== undefined) {
      // 调用方（CLI）整轮持有：本函数只跑，不解锁。
    } else if (sessionMode || over.logPath !== undefined) {
      const acquired = await acquireSessionRunLock(logPath);
      // notStarted：调用方据此跳过「收束后才写」的那些旁路（CLI 的交付断言会 append 事件），
      // 否则被拒的这一趟仍会往别人的转录里插一条，锁就白上了。
      if (!acquired.ok) return { ok: false, error: acquired.error, notStarted: true };
      runLock = acquired.lock;
    }

    let attachments: ValidatedRunAttachment[] = [];
    if (req.attachments !== undefined) {
      const checked = await validateRunAttachments(req.attachments, workspace);
      if (!checked.ok) return { ok: false, error: `附件校验失败: ${checked.error}` };
      const external = checked.value.filter((attachment) => attachment.requiresExternalApproval);
      // 图片不需要再点一次「允许」：拖进来/粘贴进来本身就是用户的明确动作（截图走剪贴板
      // 落在系统 temp，必然在 workspace 外 ⇒ 旧路径每张都弹卡）。判据是 magic number，
      // 不是后缀名；只放行这一条路径、只活本轮。其余项目外附件仍默认 fail-closed。
      const autoApprovedImages: ValidatedRunAttachment[] = [];
      const needsApproval: ValidatedRunAttachment[] = [];
      for (const attachment of external) {
        if (await isImageRunAttachment(attachment)) autoApprovedImages.push(attachment);
        else needsApproval.push(attachment);
      }
      if (needsApproval.length > 0) {
        // 这里问的是**发送时**的一次性审批：批准只给本轮 read_file/read_image 一条精确读取
        // 白名单（目录 grant 覆盖子树），不复制文件、不写 external-refs.json、不改记忆里的
        // @path 决议。无人值守/无会话面直接走 unattended 门（立即拒绝），不把一个没人
        // 看得见的卡挂 60 秒。
        const gate = over.unattended === true || over.noAnswerer === true || sessionId === undefined
          ? unattendedAskGate
          : appAskGate;
        const hasDirectory = needsApproval.some((attachment) => attachment.kind === "directory");
        const decision = await gate.request(
          "attachment",
          {
            paths: needsApproval.map((attachment) => attachment.realPath),
            count: needsApproval.length,
            ...(autoApprovedImages.length > 0 ? { autoApprovedImages: autoApprovedImages.length } : {}),
          },
          {
            reason: "项目外附件默认不读取；批准后本轮可通过 read_file / read_image 读取清单中的路径"
              + (hasDirectory ? "（目录附件含整棵子树）" : "")
              + (autoApprovedImages.length > 0 ? `。另有 ${String(autoApprovedImages.length)} 张图片已自动放行（仅本次）` : "")
              + "。不复制、不修改文件。",
            risk: "medium",
            riskReasons: [hasDirectory ? "读取项目外文件（含目录子树）" : "读取项目外文件"],
            ...(sessionId !== undefined ? { sessionId } : {}),
            ...(over.signal !== undefined ? { signal: over.signal } : {}),
          },
        );
        if (decision.outcome !== "approved") {
          const why = decision.reason === "timeout"
            ? "审批等待超时"
            : decision.reason === "unattended" ? "本次无人应答" : "已拒绝";
          return { ok: false, error: `项目外附件未通过外部引用审批（${why}）；本轮未开始` };
        }
      }
      attachments = external.length > 0
        ? checked.value.map((attachment) =>
            attachment.requiresExternalApproval ? { ...attachment, externalApproved: true } : attachment,
          )
        : checked.value;
    }

    // 校验的返回值就是**生效档位**：requested 缺席时它是模型声明的首选档（reasoningDefault）。
    // 以前这行裸调用把返回值丢了，声明的高档只在校验里存在、从不进请求。
    const effectiveThinking = modelSelection.kind === "demo"
      ? undefined
      : validateThinkingEffort(modelSelection.spec, req.thinking);
    if (modelSelection.kind === "demo" && req.thinking !== undefined && req.thinking !== "off") {
      return { ok: false, error: "demo provider 不支持 thinking；当前只允许 off" };
    }
    const attachmentCount = attachments.length;
    // ---- goal 模式：一次 run 结束 ≠ 目标达成。续跑走同一入口、同一装配，判据全在 goal.ts ----
    // 轮次上限本由 spec 管（goalStopDecision）；这里的常数是"投影万一出 bug 也不会无限烧钱"的兜底闸。
    const hardCap = GOAL_TURN_CAP_MAX + 2;
    let message = dispatch === undefined
      ? req.message
      : (dispatch.resolved.body.trim() === "" ? req.message : dispatch.resolved.body);
    let goalTurn: GoalTurnOrigin | undefined;
    for (let guard = 0; guard < hardCap; guard++) {
      const runOpts: RunOptions = {
        // M2e：M0B_WORKSPACE 工作区覆盖（M2B_MAP_WORKSPACE 同族演示通道，env 门控缺省零行为）——
        // 面板截图/演示指向带 .agent/plugins 的临时工作区，验收与生产路径不变。
        workspace,
        // §S8：思考档位从请求一路带到请求体。这里传的是**校验后的生效档位**：
        // 客户端没显式传时，模型声明的 reasoningDefault 也必须在第一跳就生效。
        ...(effectiveThinking !== undefined ? { thinking: effectiveThinking } : {}),
        // 档位优先级：用户显式思考档 > 质量档策略 > 内核档位 > 模型缺省。
        // 这一枚把「用户说过」与「我们替它填了缺省」分开——否则 deep 档的思考档永远被缺省挡住。
        // 显式 `off` 也算「用户说过」：档位不得把用户关掉的思考重新打开。
        ...(req.thinking !== undefined ? { thinkingExplicit: true } : {}),
        message,
        mode: req.mode,
        // Overrides serve trusted hosts; every caller's validated request can override the default.
        planRequired: over.planRequired ?? req.planRequired ?? (await store().get()).planRequiredByDefault,
        ...(goalTurn ? { goalTurn } : {}),
        ...(dispatchOrigin !== undefined && goalTurn === undefined ? { botDispatchOrigin: dispatchOrigin } : {}),
        ...(dispatch !== undefined && goalTurn === undefined ? { botPreamble: botDispatchPreamble(dispatch.resolved) } : {}),
        ...(toolDenial !== undefined ? { toolDenial } : {}),
        logPath,
        modelSelection,
        ...(over.automationTools === false ? { automationTools: false as const } : {}),
        ...(attachmentCount > 0 ? { attachments } : {}),
        ...(sessionMode ? { sessionId } : {}),
        ...(over.unattended ? { unattended: true as const } : {}),
        ...(over.noAnswerer ? { noAnswerer: true as const } : {}),
        ...(over.signal ? { signal: over.signal } : {}),
        actionFusion: over.actionFusion ?? (await store().get()).actionFusion,
        autoVerify: over.autoVerify ?? (await store().get()).autoVerify,
        ...(over.verifyDeclaration === undefined ? {} : { verifyDeclaration: over.verifyDeclaration }),
        ...(over.deliveryRepair === true ? { deliveryRepair: true } : {}),
        ...(over.quality === true ? { quality: true } : {}),
        // 内核档位：显式 override（CLI `--profile`）优先，否则读设置盘；`auto` 交给任务形状判据。
        // 生效边界 = 本次 run 起点（`runOpts` 在 goal 续跑循环内逐轮重建，但值来自同一份设置快照）。
        kernelProfile: over.kernelProfile ?? (await store().get()).kernelProfile,
        // M5b：路由开关的 runtime override 收成一处（CLI `--bandit/--cascade` 一族；缺省缺席 ⇒
        // 用 settings）。两枚都没给时这里不出现 ⇒ 与今日逐字同形。
        ...(over.routingBandit !== undefined || over.routingCascade !== undefined
          ? { routing: { routingBandit: over.routingBandit, routingCascade: over.routingCascade } }
          : {}),
        trustedRepo: over.trustedRepo ?? false, // S3：IPC 路径不置位 = 不走调用方断言，交给 runAgent 里的「查表 + 首问」（不是缺省即永远拒绝）
        // 第 9 点·轮中插话：盒子由 IPC 侧按会话登记（`kernel-host` 的 per-session steering）。
        // 缺省 undefined = 零行为；**不随 goal 续跑重建**——续跑是同一个任务的下一轮，
        // 用户在这期间说的插话理应送达，所以整段 handleAgentRun 共用一个盒子。
        ...(over.steering !== undefined ? { steering: over.steering } : {}),
        // 这一段会话有没有武装长任务目标：CLI 在 `--goal` 时显式传（它在 run 之前就把
        // `goal_set` 写进日志了），goal 续跑轮由 `goalTurn` 在场推定。只喂 refine_goal 的挂/摘。
        goalArmed: over.goalArmed ?? goalTurn !== undefined,
        // 这几个键只从 settings 取，**不留 runtime override 槽**：`handleAgentRun` 的两个产品调用者
        // （IPC `agent:run` 只转发 sessionId/workspace；定时执行器只转发 unattended/signal）从不传它们，
        // 界面走的是盘上的持久开关。留着 `over.X ??` 只是看着对称——它给的是**永远不会被走到的左半边**，
        // 而这条缝的分辨力要靠 `scripts/lib/wiring-coverage.ts` 那条判据守（新增开关时必须同时有锚点）。
        // 键的**数目**故意不写在这段注释里：它每加一个开关就会失真一次。
        impactAnalysis: (await store().get()).impactAnalysis,
        requestMetering: (await store().get()).requestMetering,
        observationPack: (await store().get()).observationPack,
        evidenceReceipts: (await store().get()).evidenceReceipts,
        economicCompaction: (await store().get()).economicCompaction,
        autoVerifyRepair: (await store().get()).autoVerifyRepair,
        onAppend: (e) => {
          const hookEvent = sessionId === undefined ? e : ({ ...e, session_id: sessionId } as AgentEvent);
          const commits = [over.onAppend?.(hookEvent), hooks.onAppend?.(hookEvent, logPath)]
            .filter((commit): commit is () => void => typeof commit === "function");
          return () => {
            for (const commit of commits) commit();
          };
        },
        onAppendFailed: (e) => {
          const hookEvent = sessionId === undefined ? e : ({ ...e, session_id: sessionId } as AgentEvent);
          over.onAppendFailed?.(hookEvent);
          hooks.onAppendFailed?.(hookEvent, logPath);
        },
        onEvent: (e) => {
          if (dispatch !== undefined && (e.type === "usage" || e.type === "agent_result")) spendEvents.push(e);
          over.onEvent?.(e);
          // F1（审查 P1-14）：agent:event 是全局通道——事件载荷带 session_id，renderer 按当前
          // 会话过滤（定时/后台 run 的事件不再串进用户正看的会话）。仅标记 UI 推送面，
          // JSONL 落盘内容不变（pipeline 已 append 原事件）；无 sessionId 的旧脚本路径不带标记。
          hooks.onEvent?.(sessionId !== undefined ? ({ ...e, session_id: sessionId } as AgentEvent) : e, logPath);
        },
        // #96：`noAnswerer`（cli.ts 在非 TTY 那一路翻的槽）以前只喂 goal 续跑闸，这一行不认它
        // ⇒ 管道形状照样拿交互面那只门去"等人答"，而没有任何人会答：每条写向停 60s。
        // 两个槽现在同向（与下一行 goalNextTurn 的 `unattended || noAnswerer` 同一把判据）。
        askGate: over.unattended || over.noAnswerer === true ? unattendedAskGate : appAskGate,
        sandbox: sandboxState,
      };
      // Bot 记忆隔离：整个 runAgent（含异步链/收尾沉淀）都在该 Bot 的记忆根 ALS 作用域内。
      if (dispatch !== undefined) {
        await runWithGlobalMemoryRoot(dispatch.resolved.memoryDir, () => runAgent(runOpts));
      } else {
        await runAgent(runOpts);
      }
      const next = await goalNextTurn({ logPath, sessionId, unattended: over.unattended === true || over.noAnswerer === true, aborted: () => over.signal?.aborted === true, runModel: modelSelection });
      if (next === null) return { ok: true, ...(attachmentCount > 0 ? { attachmentCount } : {}) };
      message = next.message;
      goalTurn = next.origin;
    }
    // 只有判据投影异常才可能走到这里。报错而不是静默收场：静默 = 用户以为还在跑。
    // 同时必须落 goal_stopped——硬上限这条路的「为什么不跑了」也得进事件流：只 return ok:false
    // 的话芯片仍显示「续跑中」（投影没停），界面上查不到任何理由（审查 C4 破的是本线自己的不变量）。
    const capReason = "goal 续跑触到硬上限 " + String(hardCap) + " 轮（高于任何允许的目标轮次上限）⇒ 判据投影异常，已强制停";
    const capView = projectGoal(await replay(logPath));
    if (capView !== null && capView.stopped === null) {
      await emitGoalEvent(logPath, sessionId, { type: "goal_stopped", reason: capReason, turn: capView.turn, evidence: capView.evidence });
    }
    return { ok: false, error: capReason };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (dispatch !== undefined) {
      const usd = goalWindowSpend(spendEvents, budgetPriceKeyOf(modelSelection)).spentUsd;
      if (usd !== null && usd > 0) {
        const targets: BotSpendTarget[] = [{ kind: "bot", botId: dispatch.resolved.bot.id }];
        if (dispatch.resolved.team !== undefined) {
          targets.push({ kind: "team", botId: dispatch.resolved.bot.id, teamId: dispatch.resolved.team.id });
        }
        try {
          // shortcut: 只记主 run 窗口花费，会话尾沉淀那一拍不计入；预算需覆盖沉淀时改在沉淀后结算。
          await dispatch.spendStore.add(targets.map((target) => ({ target, usd })));
        } catch (error) {
          console.warn("[bot-spend] 记账失败（不影响本条 run）:", error instanceof Error ? error.message : String(error));
        }
      }
    }
    if (runLock !== null) await runLock.release();
  }
}










// ---- 公开面（拆分后不变）：以下实现住在轻模块里，本文件按原路径继续导出 ----
export {
  handleAgentDecide, handleCardAction, handleClarifySubmit, handlePlanDecide, handleRunCancel,
  type CardActionRequest,
} from "./card-action-handlers";
export {
  pluginToolSpecsFromRuntime, sessionToolFace, withSkillAllowNote, type PluginToolSource,
} from "./tool-gates";
export {
  currentWorkspace, handleAgentState, handleListSkills, handlePluginDecide, handleSkillBody, pluginRuntimeOpts, scanOrphanWorktrees,
} from "./state-handlers";
export {
  compactSessionLog, resolveSafeMode, runSecurityReportHook, shouldRunSecurityReport,
} from "./compact-and-report";
export {
  handleSidechatAsk, handleSidechatCreate, handleSidechatPromote, handleSidechatState,
} from "./sidechat-handlers";
export { handleGoalSet } from "./goal-handlers";
export {
  automationsScheduled, getScheduler, handleScheduleDelete, handleScheduleRunNow, handleScheduleSnapshot,
  handleScheduleUpsert, initScheduler, makeScheduledExecutor, scheduleDataDir, scheduledTaskCount, schedulerRunning,
  startScheduler, stopScheduler, updateScheduleCap,
} from "./scheduler-runtime";
export {
  getSettings, handleLicenseStatus, handleProviderKeyDelete, handleProviderKeySet, handleProviderKeyStatus,
  handleUpdateCheck, initLicenseStore, initSettingsStore, initUpdateContext, providerInfo, reloadSettings, setSettings,
} from "./settings-handlers";
export { injectStoredProviderKey } from "./provider-key-inject";
export {
  applyCrashRecovery, handleSessionCreate, handleSessionDelete, handleSessionList, handleSessionOpen,
  handleSessionRename, initSessionsDir,
} from "./session-handlers";
export { handleMemoryDelete, memorySnapshot } from "./memory-handlers";
