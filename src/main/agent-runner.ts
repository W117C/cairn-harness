// main 进程的 agent 接线：IPC "agent:run" 暴露的同一入口（handleAgentRun），不经 UI 也可直调（ipc:check）。
// 工具门：冻结的 runLoop 对 ask 一律拒绝（gate 非 allow 即 deny），因此 loop 固定走 auto 档，
// 真实门在本模块的工具包装里 —— 复用 src/permissions 的 checkPermission，语义与 M0 一致：
// read-only 拒副作用 / default 询问（UI 批准才执行）/ auto 放行；沙箱不可用时写工具强制逐条审批。
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { AsyncLocalStorage } from "node:async_hooks";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runLoop } from "../agent/loop";
import { openSegmentAfterCompaction } from "./segments-auto";
import { createImageChannel } from "../agent/image-channel";
import { buildMap } from "../agent/map/build";
import { computePrune, writePruneAttachments } from "../agent/prune";
import { createSessionSummarizer, TOOL_DISCLOSURE_NOTE, type SessionPluginTool } from "../agent/session-provider";
import { ClarifyGate, PlanGate } from "../agent/gates";
// M10 拆分：系统提示词面搬去 `src/agent/system-prompt.ts`。**这里既是本地消费、也再导出**——
// `export … from` 只对外可见、**不进本地作用域**（本次实测踩到：改完立刻 `Cannot find name 'BASE_SYSTEM'`，
// 而本文件下面还有两处在用）。所以写成"先 import 再 export"，两条都在。
import { BASE_SYSTEM, systemPromptFor } from "../agent/system-prompt";
import { classifyVerifyFailure, createVerifyHook, defaultExec, withVerifyCauseNote, type ExecFn } from "../agent/verify";
import { resolveVerifyConfig } from "../agent/verify-plan";
import { QUALITY_MINIMAL_TOOLS, qualityCompactionConfig, qualityThinkingPolicy } from "../agent/quality/policy";
import { qualityToolTable } from "../agent/quality/tools";
import { createActionFusion } from "../agent/action-fusion";
import { SolpiRuntime, privateSessionDirectory, observationRecallSpec, solpiEnabled } from "../agent/solpi-runtime";
import { createUsageAttributor } from "../agent/usage-attribution";
import { bindSessionApprovals, isSessionLogBusy, markSessionRunLive, unmarkSessionRunLive } from "./session-liveness";
// 既有消费者（compact 等）从这里取；唯一实现在 session-liveness（删除/重命名也共用）。
export { isSessionLogBusy } from "./session-liveness";
import { defaultImpactHook } from "../agent/impact/index.js";
import { createImpactQueryTool, impactQuerySpec } from "../tools/impact-query";
import { createDiagnoseTool, diagnoseSpec, diagnoseSurface } from "../tools/diagnose";
import { createCurrentSessionSearchHistoryTool, searchHistorySpec } from "../tools/search-history";
import { makeWebFetch } from "../tools/web_fetch";
import { makeWebDoc } from "../tools/web_doc";
import { makeWebSearch, webSearchSpec } from "../tools/web-search";
import { run_shell } from "../tools/run_shell";
import type { AgentEvent, EventLog, GoalTurnOrigin } from "../events";
import { frozenJudgePathSet } from "../frozen";
import { createEventLog, readEventsStrict, redactEventForLog, replay, sessionMetaPatch } from "../events";
// goal 模式：判据与投影全在纯函数面（src/agent/goal.ts），这里只做「读事件流 → 问它 → 落流 → 起下一轮」。
import { GOAL_TURN_CAP_MAX, projectGoal } from "../agent/goal";
// 收束后的三支观测读数（目标漂移 / cost-per-progress / 自进化）2026-10-17 搬去
// `./post-run-readings.ts`：判据仍住在各自的纯模块（goal-drift / cost-per-progress / evolution），
// 那边只做「读事件流 → 问它 → 印一行」，不新增事件类型。
import { emitPostRunReadings, withPostRunReadingsOnThrow } from "./post-run-readings";
// 自进化闭环的**装配侧**：下一轮装配时读回策略补丁并注进 system prompt（让「上一轮的经验」真正
// 回流到下一轮的决策，而不是只记笔记）。落盘那一半随收尾读数搬去 post-run-readings。
import { evolutionPromptNote, evolutionRoutingBias, COMPRESS_EARLY_RATIO } from "../agent/evolution";
import { assembleRunEvolution } from "./evolve/session-assembly";

// 代理 fake-IP 兼容的**进程级**读值（2026-12-07）：installAppTools 进程内只装一次（installed 守卫），
// 而设置页随时可改——所以开关不进安装参数，每场 run 开头刷新这里；工具的 getter 每次调用现读。
// 设置是全局的（不是 per-run），并发 run 写同值，不会互相污染。
let allowProxyFakeIpCurrent = false;
import { extractTaskPaths } from "../agent/evolve/task-context";
import { registeredBrowserAgentTools, BROWSER_AGENT_SPECS } from "../agent/browser-agent";
// 运行面装载：当前 active 的 content-pack（prompt.md / system.md）拼进同一段 system prompt。
// 工作区没有 modules/ 或没有 active 内容包 ⇒ 空串，系统提示词逐字节不变。
import { activeContentPackNote } from "./evolution/activation-host";
// 落流前的文本扫描表（`goal_stopped.reason` 已在表上）：异常原文是外部文本，而这条写入点不经
// loop 那份 redactEventForLog，扫它就得取这张现成的表，不在这里再抄一遍「哪个字段该擦」。
import { enterPlanRunScope, seedPendingPlanFromEvents } from "../permissions";
import { evaluate, newAutonomySession } from "../permissions";
import { type ProviderKind } from "./settings";
import { getLastWorkspace, setRunWorkspace } from "./runner-workspace";
import { pathOf, sessionExists } from "./sessions";
import { validateThinkingEffort } from "../providers/capabilities";
import type { Provider } from "../providers";
import { withCustomProviders } from "../providers/registry";
import { loadCustomProviders } from "./custom-provider-store";
import { customProviderKeyForRun } from "./provider-key-inject";
import { validateRunRequestEnvelope } from "./run-request";
import { MODEL_SHELL_TEST_ALIASES, mapSandboxTestCommand, mapSandboxTestCommandForWorkspace, SANDBOX_TEST_ALIASES, workspaceDeclaresVitest } from "./sandbox-test-command";
export { MODEL_SHELL_TEST_ALIASES, mapSandboxTestCommand, mapSandboxTestCommandForWorkspace, SANDBOX_TEST_ALIASES, workspaceDeclaresVitest };
import { providerKindFromEnv, preferCheapSelection, resolveMainModel, type MainModelSelection } from "./provider-runtime";
import { TOOLS, type Tool, type ToolResult } from "../tools";
import type { ToolName } from "../tools/base";
export { initMemoryHome } from "../agent/memory/store"; // shell 启动时注入 userData/memory
import { anonymousMemoryPrincipal, MemoryIdentityError, normalizeMemoryPrincipalForSource, type MemoryAuthority } from "../agent/memory/principal";
import { AskGate } from "./ask-gate";
import type { RunFailure, RunRequest } from "./ipc-protocol";
import { checkSandbox, runInSandbox, type SandboxStatus } from "./sandbox";
import { resolveRoutingFlags, type RoutingFlagOverrides } from "./routing-flags";
import { PluginRuntime, trustFilePathOf, setCurrentPluginRuntime, currentPluginRuntime, expandPromptCommand, expandSkillInvocation, commandInvokeName, skillInvokeName } from "../agent/plugins";
import { TrustStore } from "../agent/plugins/trust";
import { createVerifyTrustGate } from "./verify-trust-gate";
import { verifySurfaceFingerprint, type VerifyTrustResolver } from "../agent/verify-trust";
import { Orchestrator, type OrchestratorOptions, type SpawnArgs, type WorkerModel } from "../agent/orchestrator";
import type { LocalAgentRuntime } from "../agent/local-agent-runtime";
import { setSettingsHostDeps, store } from "./settings-handlers";
import { requireSessionsDir, resolveSessionRoot } from "./session-handlers";
import { acquireSessionRunLock, type SessionRunLock } from "./session-lock";
import { buildSessionOrchestrator, ensureSessionOrchestrator, setSessionAssemblyDeps, workerShellRunnerFor } from "./session-assembly";
export { workerShellRunnerFor };
import { automationsScheduled, installAutomationTools, schedulerEverStarted, setSchedulerRuntimeDeps, updateScheduleCap } from "./scheduler-runtime";
import { emitGoalEvent, emitGoalStoppedOnThrow, goalNextTurn, setGoalHandlerDeps } from "./goal-handlers";
import { runSidechatDemo, setSidechatHandlerDeps } from "./sidechat-handlers";
import { compactSessionLog, firePreCompactHook, runSecurityReportHook } from "./compact-and-report";
import { currentWorkspace, pluginRuntimeOpts, setPluginSnapshot, setStateHandlerDeps } from "./state-handlers";
import { finalizeRunPluginRuntime, gatedTool, injectOmitFaceTools, installPluginTools, pluginToolSpecsFromRuntime, resolveLivePluginTool, sessionToolFace, setToolGateDeps } from "./tool-gates";
import type { Hooks, RunOptions, RunOverrides, RunScope, Session } from "./runner-types";
import { awaitSessionTailWork, bindTailAbort, registerSessionTailWork } from "./session-tail";
import {
  computeOmitTools, createSessionAgentRuntimeRegistry, effectiveSearchConfig, loadRunPermissionRules,
  lspConfigured, prepareRunAttachments, qualityContextNote, readRunToolSwitches,
  resolveRunWorkspace, runFailureOf, searchCardExtra, searchConfigured,
  startSchedulerService, validateCustomModelSelection,
} from "./runner-helpers";
import { cancelOrchestratorOnThrow, emitPhantomDeliveryGuard, scheduleSessionEndDistill } from "./runner-post-loop";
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
setToolGateDeps({
  currentSession: () => currentSession(),
  // 三元绑定与「发送时作废旧卡」需要 runId；活读 ALS（并发 run 各自一份 scope）。
  currentRunId: () => runScopeALS.getStore()?.runId,
});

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
  memoryAuthority: () => recoveryMemoryAuthority,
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
// 单窗口单任务：UI 串行发 run；ipc:check 亦串行。会话状态仅存活于一次 runAgent。
let session: Session | null = null;

// 三门通道（模块级，仿 appAskGate）：clarify 表单提交 / plan 批准决议
const appClarifyGate = new ClarifyGate();
const appPlanGate = new PlanGate();

// ---- M3a 编排内核（§4.4）：会话级编排器（worker 生命周期长于父 turn——审批解耦的前提）----
// activeOrchestrator 在 runAgent 收束后**不清空**：worker 的审批应答/取消路由须在父 turn 结束后
// 仍可达（§4.4.3 最大前车之鉴）；跨编排器路由走 orchestratorForAgent / orchestratorForApproval。
let activeOrchestrator: Orchestrator | null = null;

/** 宿主自有的恢复身份权威。只由桌面装配器注册；请求、模型与事件面均看不到它。 */
let recoveryMemoryAuthority: MemoryAuthority | null = null;
export function setRecoveryMemoryAuthority(authority: MemoryAuthority | null): void {
  recoveryMemoryAuthority = authority;
}

// P3（审查）：交互 run 取消入口——控制器挂模块面，IPC agent:run-cancel 触达；信号沿 runLoop
// 轮界/门等待/长驻工具透传（loop.ts）。unattended run 不经此通道（其取消归超时闸/门控）。
let interactiveRunAbort: AbortController | null = null;

// ---- H3（D-2）：RunScope —— run 级会话态随异步链传播（类型见 ./runner-types）----
const runScopeALS = new AsyncLocalStorage<RunScope>();
/** 工具闭包取「当前 run」的会话态：run 内 = scope（并发隔离）；run 外遗留路径 = 交互面全局（行为不变）。 */
function currentSession(): Session | null {
  return runScopeALS.getStore()?.session ?? session;
}
/** 工具闭包取「当前 run」的编排器：语义同上。 */
function currentOrchestrator(): Orchestrator | null {
  return runScopeALS.getStore()?.orchestrator ?? activeOrchestrator;
}

function currentAgentRuntime(): LocalAgentRuntime | null {
  return runScopeALS.getStore()?.agentRuntime ?? null;
}

const agentRuntimeForLogPath = createSessionAgentRuntimeRegistry(() => currentOrchestrator());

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
  Pick<OrchestratorOptions, "agentRoleFor" | "defaultModelSpec" | "workerSummarizer" | "budget" | "routing" | "banditStatePath" | "promptCache" | "impactAnalysis" | "workerVerify" | "workerAutoVerifyRepair" | "workerHooks">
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
        recoveryMemoryAuthority !== null ? { memoryAuthority: recoveryMemoryAuthority } : undefined,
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
export { createGatedRemember } from "./remember-gate";
/** 一次性把 TOOLS 里的写工具换成带门 + 沙箱的包装（runLoop 直接读 TOOLS，无注入点）。
 *
 *  `automation: false` 摘掉 M4a 那五个定时任务工具。**为什么 CLI 要摘**：它们要 `initScheduler`
 *  才有意义（tick 60s / 补跑 7 天 / 并发闸 ≤2，全是长驻进程语义），而 CLI 是一次性进程——
 *  留着它们，模型看得见就会去建，然后每次都撞 `needScheduler()` 白烧一轮审批。
 *  **这一个参数只管执行面；规格面在 `sessionToolFace` 里由同一个 `automationTools` 字段管
 *  （`faceArgs` 同时喂两处）。两处必须一起翻**：只摘执行面的话模型照样看得见这五把工具、
 *  只吃得到 `unknown tool: automation_create`，比现状那句「调度器未初始化（fail-closed）」更难懂。
 *  调度器与 `Scheduler` 类本身不动（长驻服务时再接）。 */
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
    if (grew) injectOmitFaceTools(
      { memory: installedMemory, subagents: installedSubagents, goal: installedGoal },
      { currentSession, currentOrchestrator, currentAgentRuntime, requireSessionsDir },
    );
    return;
  }
  installed = true;
  installedAutomation = wantAutomation;
  installedGoal = wantGoal;
  installedMemory = wantMemory;
  installedSubagents = wantSubagents;
  injectOmitFaceTools(
    { memory: installedMemory, subagents: installedSubagents, goal: installedGoal },
    { currentSession, currentOrchestrator, currentAgentRuntime, requireSessionsDir },
  );
  // 浏览器驾驶三件（2026-11-06 业主①）：桌面启动时 registerBrowserAgentTools 注册了才注入
  // 执行面——CLI/headless 无宿主 ⇒ 整族不装，规格面也不付（runtime face 同条件）。规格与
  // 实现同进同退，缺一半都是本仓反复栽的「两头断」。权限面走 evaluate 现判（GOLDEN 实测）。
  {
    const browserAgent = registeredBrowserAgentTools();
    if (browserAgent !== null) {
      // 三件全走统一工具门：navigate 的出网风险由 staticRisk=high + isNetworkCommandCall
      // 判（四档送审、scope 钉 once）；snapshot/pick 同族过门但风险 NONE，正常放行。
      // 裸挂执行面会让 GOLDEN 的权限裁决只停在纸面上。
      // 注：这里**必须**保留逐名点号挂载形——G-B 三面对账（tool-surface-parity）按源文本
      // 静态解析 `TOOLS as unknown as Record<string, Tool>)\.名字 =` 收实例面分母，
      // 换成变量下标循环 = 三件从对账分母里消失（测试读不到，不是没装）。
      // 交互 run 内部触发的定时任务可能继承桌面 IPC 上下文；它自己的 run scope 仍是无人值守。
      const requireInteractiveBrowser = async (): Promise<ToolResult | null> =>
        runScopeALS.getStore()?.unattended === true ? { ok: false, output: "无人值守运行无法使用侧栏浏览器" } : null;
      (TOOLS as unknown as Record<string, Tool>).browser_navigate = gatedTool("browser_navigate", browserAgent.navigate, requireInteractiveBrowser);
      (TOOLS as unknown as Record<string, Tool>).browser_snapshot = gatedTool("browser_snapshot", browserAgent.snapshot, requireInteractiveBrowser);
      (TOOLS as unknown as Record<string, Tool>).browser_pick = gatedTool("browser_pick", browserAgent.pick, requireInteractiveBrowser);
    }
  }
  TOOLS.write_file = gatedTool("write_file", TOOLS.write_file);
  TOOLS.edit_file = gatedTool("edit_file", TOOLS.edit_file);
  // M2 补丁工具同罪同罚：它是批量形态的 edit（跨文件、一笔可覆盖多份），必须走同一道门。
  // 不包装 = 直连 TOOLS 的写工具 ⇒ 权限门对它整条缺席（只读档只剩规格面摘除这一层，
  // 模型一旦发出这个名字就会真落盘）——这正是 M7 审计点名的「新工具族静默绕过写禁」形状。
  TOOLS.apply_patch = gatedTool("apply_patch", TOOLS.apply_patch);
  TOOLS.run_shell = gatedTool("run_shell", TOOLS.run_shell);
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
  // 代理 fake-IP 兼容（设置项）走**同步 getter**，而不是安装时的值：installAppTools 是进程级
  // 一次安装（installed 守卫），而开关在设置页随时可改——每场 run 开头刷新那个模块变量。
  (TOOLS as unknown as Record<string, Tool>).web_fetch = gatedTool("web_fetch", makeWebFetch({ allowProxyFakeIp: () => allowProxyFakeIpCurrent }));
  // web_doc（2026-11-10）：出网取文档，与 web_fetch 同族同门——SSRF 判据在工具内，
  // 「要不要问人」在这里；scope 钉 once（isNetworkCommandCall 的 web_doc 支）。
  // worker 面不给（worker 出网无条件 deny）。它已进 TOOL_NAMES ⇒ 直接属性挂载
  // （不走 `as unknown as` 注入形——那一形会被 G-B 当运行时注入对账，多一条要养的假红）。
  TOOLS.web_doc = gatedTool("web_doc", makeWebDoc({ allowProxyFakeIp: () => allowProxyFakeIpCurrent }));
  // fs_ops（2026-11-10）：文件生命周期写向工具——不包装 = 直连 TOOLS 的写工具 ⇒ 权限门整条
  // 缺席（apply_patch 那条注释的同族缺口）。delete 的 medium 风险与路径通道都在门里。
  TOOLS.fs_ops = gatedTool("fs_ops", TOOLS.fs_ops);
  if (opts.automation !== false) {
    // M4a：agent 工具五件（§12.2.5）——automation_create/update/delete/run_now/list。
    // 一切变更走审批卡（§10.4）；prompt 是持久化攻击面：4k 上限（校验拒）+ 审批卡全文展示（args 原样进审批卡）；
    // workspace-write 及以上档位 → 审批卡红字「将无人值守执行」（§12.2.5）；调度器未初始化 = fail-closed。
    installAutomationTools();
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

/** serve 常驻入口（实现住 ./runner-helpers + ./scheduler-runtime）。 */
export async function serveScheduler(opts: {
  workspace: string;
  isAgentBusy?: () => boolean;
  isIdleWorkspaceAvailable?: (workspace: string) => boolean;
}): Promise<{ stop: () => void }> {
  return startSchedulerService(opts, (ws) => installTimeAutomationFace(ws, undefined), installAppTools);
}

let sandboxState: SandboxStatus = { available: false, reason: "尚未自检" };

/** 自检沙箱（app 启动时 / 检查脚本入口调用）。**返回自检结果**：调用方（CLI）要把「不可用」
 *  明写给用户看，而重复调一次 `checkSandbox` 就是多 spawn 一个进程——自检只有一份事实。 */
export async function initSandbox(): Promise<SandboxStatus> {
  sandboxState = await checkSandbox();
  return sandboxState;
}

// verify 执行器：沙箱可用时命令走 Seatbelt（坑三：pnpm 映射为直连 vitest），否则直跑。
// `run` 可注入：这条链上「超时传没传、命令映射对不对、事件里报的是哪条命令」三件事都只有
// 换掉真 spawn 才测得到（沙箱不可用的宿主上分支 A 根本跑不起来）；缺省仍是 runInSandbox。
export function verifyExec(sandbox: SandboxStatus | null, run: typeof runInSandbox = runInSandbox): ExecFn {
  if (!sandbox?.available) return defaultExec;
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

export async function runAgent(opts: RunOptions): Promise<AgentEvent[]> {
  // 授权主体在任何 settings/provider/工具安装/日志改写之前定形并复核。
  // 严格读只把 ENOENT 当空历史；坏尾与合法 JSON 非事件都不能降级成 anonymous。
  let memoryPrincipal = normalizeMemoryPrincipalForSource(opts.memoryPrincipal ?? anonymousMemoryPrincipal("session"), "session");
  if (opts.memoryPrincipal === undefined && opts.sessionId !== undefined) {
    const events = await readEventsStrict(opts.logPath);
    if (sessionMetaPatch(events).member !== undefined) {
      if (opts.memoryAuthority === undefined) throw new MemoryIdentityError("invalid_principal");
      memoryPrincipal = normalizeMemoryPrincipalForSource(await opts.memoryAuthority.resolveSession(events), "session");
    }
  }
  if (memoryPrincipal.kind === "member" && opts.memoryAuthority === undefined) {
    throw new MemoryIdentityError("invalid_principal");
  }
  if (opts.memoryAuthority !== undefined) await opts.memoryAuthority.assertCurrent(memoryPrincipal);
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
  const omitTools = computeOmitTools({
    goal: opts.goalArmed === true,
    memory: memoOn,
    lsp: lspOn,
    subagents: toolSwitches.subagentTools,
  });
  // 每场 run 开头刷新代理 fake-IP 开关（上面的进程级读值）；失败按「关」处理（不默开放行）。
  //
  // 环境变量覆盖（2026-12-10 实测动因）：Clash/Surge 这类 fake-IP 代理下**每一次** web_fetch 都会
  // 被 SSRF 防护拦下（本机实测 api.github.com → 198.18.0.59、example.com → 198.18.0.167），
  // 而唯一出口是「设置 → 网络」那个 GUI 开关——agent 自己点不到。实测 2026-12-08/09 两个会话
  // 里模型拿到提示后仍连试 3 次、2 次全败，因为除了重试它没有别的动作可做。
  // 于是给自动化面一条与 `CAIRN_TOOL_DISCLOSURE` 同形的进程级出口：
  // `CAIRN_ALLOW_PROXY_FAKE_IP=1` 等价于把那个开关打开（仍**只**放行 198.18.0.0/15 这一段，
  // 其余保留段一律照旧拒——放行面没有被这个变量扩大）。
  const fakeIpEnv = process.env.CAIRN_ALLOW_PROXY_FAKE_IP;
  allowProxyFakeIpCurrent = fakeIpEnv === "1" || fakeIpEnv === "true"
    ? true
    : await store().get().then((s) => s.allowProxyFakeIp === true, () => false);
  installAppTools({ automation: opts.automationTools, ...(omitTools.length > 0 ? { omitTools } : {}) });
  // H2（A-2）：无人值守 run 的等人门上限——定时触发的 clarify/plan 挂起 60s 后 fail-closed。
  // 交互 run 不限时（等人语义不变，仅随取消信号收束）。
  const UNATTENDED_GATE_WAIT_MS = 60_000;
  const rules = await loadRunPermissionRules(opts.workspace);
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
    }),
  };
  if (interactive) session = sessionObj;
  const runAbort = new AbortController(); // P3（审查）：交互 run 取消入口（handleRunCancel 经 IPC 触达）
  const signal = opts.signal ? AbortSignal.any([opts.signal, runAbort.signal]) : runAbort.signal;
  if (interactive) interactiveRunAbort = runAbort;
  setRunWorkspace(opts.workspace);
  const runScope: RunScope = { session: sessionObj, unattended: !interactive, orchestrator: null, agentRuntime: null, ...(opts.runId !== undefined ? { runId: opts.runId } : {}) };
  runScopeALS.enterWith(runScope); // 本 run 整条异步链（loop await / 门等待 / 工具执行）都在 scope 内
  // P1（审查）：plan 门状态随 run 隔离——并发 run 互不污染（permissions ALS）。
  // planRequired = run 级武装的 plan 模式（2026-11-03 起 UI 不再武装，agent 自判是否先出方案；
  // 该位保留给协议深链/判卷——置位者只有 RunRequest/settings，模型侧无入口，否则又退回自愿）。
  enterPlanRunScope(opts.planRequired === true);
  // M2e：本 run 注入统一注册表的插件工具名（会话结束摘除，零残留）；声明在 try 外防 finally TDZ
  let injectedToolNames: string[] = [];
  let log: EventLog | undefined;
  let solpi: SolpiRuntime | undefined;
  /** 收尾阶段读到的**同一份**事件流（2026-12-10）。收尾路径上同一份日志此前被读 4 次：
   *  solpi.finish / 收尾读数 / 返回值（后两者已在上轮合并）。solpi 那一支在 `log.close()` 之后、
   *  读数块之前，两者同一个函数作用域 ⇒ 谁先读到就填进这个变量，后一个直接用。
   *  null = 还没读；`[]` 是合法的空日志，不能拿它当「没读到」。 */
  let tailEvents: AgentEvent[] | null = null;
  let parentFinished = false;
  let eventQueue: Promise<void> = Promise.resolve();
  // #30（2026-11-06）：编排器声明提升到 try 外。主 loop 异常时 catch 必须收掉仍挂在
  // 本会话 pipeline 上的 detached worker，再让 finally 解 live/run lock；否则旧 worker 会
  // 与新 run 并发写同一份 JSONL。
  let orchestrator: Orchestrator | null = null;
  // 用量归因的唯一盖章点（见 usage-attribution.ts）。主会话那一档要等下面 modelSelection 解析出来才有值，
  // 所以这里给闭包不给快照；空串 = 「这一笔定不了价」（剧本 / demo 通道恒空，绝不拿档位名冒充真钱）。
  let mainUsageModel = "";
  const usageAttribution = createUsageAttributor(() => mainUsageModel);
  let saveSessionApprovals: (() => void) | undefined;
  const approvalGate = interactive && opts.noAnswerer !== true && opts.sessionId !== undefined ? opts.askGate : undefined;
  // 反思位（闭环 v2 · 批次 A2）的构造口：modelSelection / pipeline 等只在 try 内可见，
  // 而收束读数在 finally 之后调——所以闭包在 try 内赋值、在 try 外消费（同 mainUsageModel 的形状）。
  let reflectProviderFor: ((instruction: string) => Provider) | undefined;
  try {
    // 上一场（同日志）的尾工（收尾沉淀）若还在写，先在已占位状态下等它让位收束再动笔——同一份 JSONL 不并发写。
    // 绝不 reject（见 awaitSessionTailWork），且放在 try 内保证任何后续分支必经 finally 解锁。
    await awaitSessionTailWork(opts.logPath);
    if (approvalGate) {
      saveSessionApprovals = await bindSessionApprovals(opts.logPath, opts.workspace, approvalGate, sessionObj.autonomy);
    }
    // M1e 会话模式：sessionId 在场 = 会话列表里的既有会话，append（JSONL 即会话，重放无损）；
    // 无 sessionId = 旧行为（每轮新日志，e2e/ipc-check 等脚本路径字节不变）。
    if (!opts.sessionId) await rm(opts.logPath, { force: true });
    // #84（plan 半）：方案门的「存在未批准方案」读**盘上事实**，不读内存布尔。
    // 旧形状：markPlanProposed() 只改 run 级 ALS，而本行上方那句 enterPlanRunScope 每条用户消息
    // 都从全 false 重武装 ⇒ propose_plan 给模型的回执「写禁保持（存在未批准 plan）」只在本轮为真，
    // 换个 turn 写面就敞开（不是"重启才丢"，是"下一条消息就丢"）。
    // 取料只在会话 run 上做：无 sessionId 那条通道盘上那份刚被 rm 掉，读了也是空（省一次空读盘）。
    if (opts.sessionId) seedPendingPlanFromEvents(await replay(opts.logPath).catch(() => [] as AgentEvent[]));
    lastLogPath = opts.logPath; // 无 sessionId 的调用（headless / 旧通道）才用它兜底压缩对象
    log = createEventLog(opts.logPath);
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
        try {
          await log!.append(e);
        } catch (error) {
          opts.onAppendFailed?.(hookEvent);
          throw error;
        }
        if (e.type === "user_message" && approvalGate && saveSessionApprovals === undefined) {
          // A new task's log may first exist after its opening message is appended.
          saveSessionApprovals = await bindSessionApprovals(opts.logPath, opts.workspace, approvalGate, sessionObj.autonomy);
        }
        commit?.();
        if (!parentFinished && !(e as { agent_id?: string }).agent_id && e.type === "verify_result") solpi?.meter?.recordVerification({ id: `${e.callId}:${e.attempt}`, ok: e.ok, elapsedMs: null }); // worker 子流不进父验证计量（同投影同口径）
        // 出站面（推给渲染层的那一份）也擦：日志自己擦的是"写进盘的那一份"，
        // 推出去的那一份是另一条出口，同样不能带明文。
        opts.onEvent?.(redactEventForLog(e));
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
    orchestrator = await buildSessionOrchestrator({
      logPath: opts.logPath,
      workspace: opts.workspace,
      parentMode: opts.mode,
      emit: pipeline,
      sandbox: opts.sandbox ?? null,
      rules,
      memoryPrincipal,
      ...(opts.memoryAuthority !== undefined ? { memoryAuthority: opts.memoryAuthority } : {}),
      trustedRepo: opts.trustedRepo ?? false, // 调用方断言那一层（判卷/脚本）；问人这条路走 verifyTrust
      verifyTrust, // worker 那条 verify 路径同口径，但 worker 的键是自己的 worktree 目录 ⇒ 不继承父决议
      ...(demoModelFor ? { modelFor: demoModelFor } : {}),
      // 成本闸的价键跟着**这个 run 真拨的那一档**走（逐请求指定的模型只在调用手里，重派路径没有）。
      ...(opts.modelSelection ? { runModel: opts.modelSelection } : {}),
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
    else signal.addEventListener("abort", onRunAbort, { once: true });
    if (interactive) activeOrchestrator = runOrchestrator; // H3 D-2：unattended 不抢交互面的审批路由
    // M2e：插件运行时（会话启动静态扫描产加载清单，不新增事件类型）。
    // 零插件环境（无 .agent/plugins、无 M2E_USER_PLUGINS/M2E_LOOSE_SKILLS）= 空清单 = 零行为。
    let rt: PluginRuntime | null = null;
    try {
      rt = await PluginRuntime.load({ ...pluginRuntimeOpts(opts.workspace), mode: opts.mode, ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) });
      setCurrentPluginRuntime(rt);
      await rt.connectMcp(); // 仅受信插件；pending/declined 不连接（§9.8 信任门）
      rt.activateLsp();       // §9.8 第三激活面：受信插件的 .lsp.json 进 LSP 运行时（同信任门）
      injectedToolNames = installPluginTools(rt);
    } catch (err) {
      console.warn("[plugins] 运行时装载失败，零插件降级:", err instanceof Error ? err.message : String(err));
      rt = null;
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
        if (err instanceof MemoryIdentityError) throw err;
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
        if (err instanceof MemoryIdentityError) throw err;
        console.warn("[hooks] UserPromptSubmit 失败:", err instanceof Error ? err.message : String(err));
      }
    }
    // #73 第二半（A 类）：把这一轮的任务文本递进去 ⇒ 超预算时先按相关性排，而不是按发现序整条丢。
    //  从前这里调了两次 `routingList()`（同一份清单算两遍，且第二遍的返回值可能与第一遍不同——
    //  清单本身是纯的，但"算两遍"是白付的钱），现在只算一次。
    const skillsRoutingText = rt ? rt.routingList(promptText).text : "";
    const skillsRouting = skillsRoutingText !== "" ? skillsRoutingText : null;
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
    const resolvedRunModel = opts.modelSelection ?? resolveRunModel(providerSettings);
    const modelSelection = evolutionBias.preferredTier === "cheap" ? preferCheapSelection(resolvedRunModel) : resolvedRunModel;
    // §9.6 prompt 档钩子的模型面：**绑到刚定下来的这一档**（同家同档同凭证）。
    // 第 1001 页把它绑在 `PluginRuntime.load` 那处（在 modelSelection 之前），于是旁路只能自认
    // legacy GLM 缺省——用户配的是别家时，钩子要么被判成"没注入"，要么把判定发给一个没在用的家。
    // 拨不出去（家没配 key / demo 通道）就留空：钩子在闸上如实拒，不拖垮这一场 run。
    if (rt !== null) {
      const hookCall = hookModelCallFor(modelSelection, undefined,
        opts.memoryAuthority !== undefined ? { principal: memoryPrincipal, memoryAuthority: opts.memoryAuthority } : undefined);
      if (hookCall !== null) rt.bindModelCall(hookCall);
    }
    const baseSystem = systemPromptFor(opts.mode, providerSettings.customInstructions);
    // 反思同样保留当前档位和用户指令；演进反馈在反思完成后生成，不回灌本次反思。
    reflectProviderFor = (instruction) => createProvider(promptText, baseSystem, modelSelection, {
      logPath: opts.logPath,
      workspace: opts.workspace,
      emit: pipeline,
      promptCache: providerSettings.promptCache,
      // 工具面给空：反思只出文本（runEvolution 只收正文），模型想调工具也无处调。
      requestFace: () => ({ tools: [], note: "" }),
      ephemeralUserTurn: instruction,
      memoryPrincipal,
      ...(opts.memoryAuthority !== undefined ? { memoryAuthority: opts.memoryAuthority } : {}),
    });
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
        return (await sessionObj.askGate.request("obs_recall", args, { reason: decision.reason, risk: decision.risk, signal: recallSignal })).outcome === "approved";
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
    // M3 检索工具：配了搜索端点才注入（口径同 lsp；全局优先，项目旧配置回退，见 effectiveSearchConfig）。
    // 网络类 ⇒ gatedTool 包装 + staticRisk=high（四档一律审批，除非设置里的「联网免批」开着）。
    // （四档一律审批）+ isNetworkCommandCall 钉 once（一次"总是允许"不会把出网永久免批）。
    const effectiveSearchCfg = await effectiveSearchConfig(opts.workspace);
    const searchTool = searchConfigured(effectiveSearchCfg) ? makeWebSearch({ config: effectiveSearchCfg!, allowProxyFakeIp: () => allowProxyFakeIpCurrent }) : undefined;
    // 出网工具的传输层注入（测试缝，见 RunOptions.webFetchDeps）。按 run 现造一只带门
    // web_fetch，盖掉 installAppTools 挂的那个模块级单件——换掉的只有"字节从哪来"，
    // 包装层与审批语义一字不变。
    const webFetchOverride = opts.webFetchDeps !== undefined
      ? makeWebFetch({ ...opts.webFetchDeps, allowProxyFakeIp: () => allowProxyFakeIpCurrent })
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
    try {
      evolutionNote += await activeContentPackNote(opts.workspace);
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
    ];
    // 按需工具面（progressive disclosure）：默认 core；`CAIRN_TOOL_DISCLOSURE=full` 回退到全量。
    // 判据是「rt 在不在」——tool_search 的执行面由 installPluginTools 装，rt 不在就没有发现入口，
    // 那种降级路径必须回 full，不能把工具藏起来又不给找。
    const toolDisclosure: "full" | "core" = process.env.CAIRN_TOOL_DISCLOSURE === "full" ? "full" : "core";
    const faceArgs = {
      mode: opts.mode,
      // 同一个字段喂给规格面（sessionToolFace）与执行面（installAppTools）——两面必须同时摘。
      automationTools: opts.automationTools,
      // 能力没开的可选工具：规格面摘说明书，执行面不注入实例。两处同源同一个数组。
      ...(omitTools.length > 0 ? { omitTools } : {}),
      disclosure: rt ? toolDisclosure : "full" as const,
      pluginTools: pluginToolsForFace,
    };
    const historySearchTool = createCurrentSessionSearchHistoryTool({
      workspace: opts.workspace,
      sessionId: basename(opts.logPath, ".jsonl"),
      root: dirname(opts.logPath),
    });
    // run 起点这份只管两件事：出声（同名冲突 / 摘了谁的哪把）+ 给 loop 一份稳定的活闸闭包。
    // 模型可见清单本身走 requestFace 逐请求重算 —— 模型在 run 中途点起的 skill，下一轮就不该再看见那把。
    const initialFace = sessionToolFace(rt, faceArgs);
    if (initialFace.skipped.length > 0) {
      // 同名冲突是配置问题，不静默丢：可见告警（基础工具优先，插件规格不进模型面）
      console.warn("[tools] 插件/MCP 工具名与基础工具同名，已跳过注入:", initialFace.skipped.join(", "));
    }
    if (initialFace.removed.length > 0) {
      // 规格面摘除：模型清单少了几把工具，操作者这边要看得见是谁摘的（同 skipped 的口径）
      console.warn("[skill] 规格面摘除（disallowed-tools）:", initialFace.removed.map((r) => r.name + "←" + r.by).join(", "));
    }
    // Evolve：起点 active 经验 + 实验分配 + run 内快环提醒，统一由 session-assembly 装配。
    // 组装失败只出声（零行为回归面）；工具名取本轮可见面，路径取任务原文（工作区相对）。
    const evolution = await assembleRunEvolution({
      workspace: opts.workspace,
      sessionId: basename(opts.logPath, ".jsonl"),
      taskContent: promptText,
      toolNames: initialFace.tools.map((spec) => spec.function.name),
      paths: extractTaskPaths(promptText, { workspace: opts.workspace }),
    });
    evolutionNote += evolution.note;
    // 质量档的环境事实/笔记是静态前缀的一部分，和演进注记一样在 sessionSystem 装配前并入，
    // 这样主轮、沉淀轮与反思轮读的是同一份可缓存前缀。
    if (opts.quality === true) evolutionNote += await qualityContextNote(opts.workspace);
    // 主轮和沉淀轮复用完整系统前缀，避免偏好丢失并保留前缀缓存的命中条件。
    const sessionSystem = baseSystem + evolutionNote;
    // 全量工具表这一行是 G-B 注入工具三面对账的取料面：键必须都留在同一行，
    // 别为了排版拆成 helper；质量档走独立的最小工具表。
    const toolSets = {
      tools: { ...TOOLS, search_history: historySearchTool, ...(webFetchOverride !== undefined ? { web_fetch: gatedTool("web_fetch", webFetchOverride) } : {}), ...(recall ? { obs_recall: recall } : {}), ...(impactTool ? { impact_query: impactTool } : {}), ...(diagnoseTool ? { diagnose: gatedTool("diagnose", diagnoseTool) } : {}), ...(searchTool ? { web_search: gatedTool("web_search", searchTool, undefined, searchCardExtra(effectiveSearchCfg)) } : {}) },
    };
    const tools = opts.quality === true
      ? qualityToolTable(QUALITY_MINIMAL_TOOLS)
      : toolSets.tools;
    // 段的自动触发（spec §2 的 compaction 理由）：日志停在一次压缩上 ⇒ 这一轮开新段。
    // 放在 runLoop 之前、「compaction 必须是最后一条」那条纪律之外；幂等由最后一条事件判定。
    await openSegmentAfterCompaction(opts.logPath).catch(() => null);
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
      ...(opts.autoVerify === true || opts.quality === true ? { autoVerify: true } : {}),
      // 质量档把“拍红后再修一轮”与“交付后补做一轮”都打开：它们不是提示词，是结构槽。
      ...((opts.autoVerify === true || opts.quality === true) && (opts.autoVerifyRepair === true || opts.quality === true) ? { autoVerifyRepair: true } : {}),
      ...(opts.quality === true ? { requireGreenVerify: true } : {}),
      // 交付断言的返修**不套 autoVerify 前置**（与上面那一支形状故意不同）：它接的是
      // 「承诺了没落盘」那条红，与收束闸拍出的代码红是两条独立的路——
      // 恰恰是「一个字节都没写」的那些趟走不到收束闸，才需要这一支接住它们。
      // 套用前置会让这一支在最需要它的那一类趟上永远不开。
      ...(opts.deliveryRepair === true || opts.quality === true ? { deliveryRepair: true } : {}),
      stuckNudge: true, // 主会话（人直用那条）才有换路提示：worker 有看门、靶场按字节计量，见 LoopOptions
      // 执行面补表：run 中途才批准的插件，它的 MCP 工具此刻已进 rt.mcpTools 与模型面
      // （requestFace 逐请求重算），但 installPluginTools 那张执行表是起点快照 ⇒ 不补这一手，
      // 模型看得见却落到 `unknown tool`。与 installPluginTools 用**同一个** gatedMcpTool 构造，
      // 不另写一份执行路径。rt 为 null（零插件降级）时钩子缺席，既有路径字节不变。
      ...(rt ? { resolveTool: (name: string) => resolveLivePluginTool(name, rt) } : {}),
      provider: createProvider(promptText, sessionSystem, modelSelection, {
        ...opts, emit: pipeline, solpi, promptCache: providerSettings.promptCache,
        memoryPrincipal,
        ...(opts.memoryAuthority !== undefined ? { memoryAuthority: opts.memoryAuthority } : {}),
        prediction: { enabled: true },
        // 自进化「提前压缩」（批次 A4）：上一轮读数说贵 ⇒ 自动压缩触发线从缺省 0.9 压到
        // COMPRESS_EARLY_RATIO（值唯一事实源在 evolution/advice.ts）。缺省不传 = 逐字旧行为。
        ...(evolutionBias.contextAction === "compress-early" ? { compactionConfig: { ratio: COMPRESS_EARLY_RATIO } } : opts.quality === true ? { compactionConfig: qualityCompactionConfig() } : {}),
        // 质量档的分阶段思考：规划/返修 high，执行 low。档位在真正发请求时按事件决定，
        // 不在 loop 里定死——否则整轮只剩一个值，等于没分阶段。
        ...(opts.quality === true ? { thinkingPolicy: (ctx: Parameters<typeof qualityThinkingPolicy>[0]) => qualityThinkingPolicy(ctx) } : {}),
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
        ...(rt ? { plugins: {
          skillsRouting: skillsRouting ?? undefined,
          hookContext,
          deriveRemount: (events: AgentEvent[]) => rt.remountFromEvents(events).text,
        } } : {}),
        // 识图：loop 读到的图经这只盒子在下一轮请求里附上（不进事件日志，理由见 image-channel.ts）。
        imageChannel,
        // 按需面说明只在这一面出现：它解释「清单之外的能力怎么找」，与 tool_search 成对。
        ...(rt && toolDisclosure === "core" ? { toolNote: TOOL_DISCLOSURE_NOTE } : {}),
      }),
      events: { append: pipeline },
      ...(opts.onTurnBoundary === undefined ? {} : { onTurnBoundary: opts.onTurnBoundary }),
      memoryPrincipal,
      ...(opts.memoryAuthority !== undefined ? { memoryAuthority: opts.memoryAuthority } : {}),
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
      signal,
      userMessage: promptText,
      ...(opts.attachments !== undefined && opts.attachments.length > 0
        ? { userMessageAttachments: opts.attachments.map((a) => ({ path: a.path, kind: a.kind })) }
        : {}),
      ...(skillFace.hit ? { userMessageSkill: skillFace.hit } : {}),
      ...(opts.goalTurn ? { userMessageOrigin: opts.goalTurn } : {}),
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
      const safeMode = (await store().get()).safeMode;
      await runSecurityReportHook(opts.logPath, safeMode, pipeline, rawWriteEvents);
    }
    // M2f sidechat 演示通道（env 门控，缺省零行为）：3 轮旁路问答 + 一次 /promote 上屏
    if (process.env.M2F_SIDECHAT_DEMO === "1") {
      await runSidechatDemo(opts.sessionId, opts.logPath, pipeline);
    }
    // M1d 演示通道：M1D_COMPACTION_DEMO=1 时每轮跑完对手动压缩走一遍真实链路
    //（compactSessionLog 同 handleCompact 共用代码，事件经会话管线上屏压缩卡）。缺省零行为。
    // 钩子引擎同 handleCompact 一路取 `rt.hooks`：不带 = 这条演示通道上的 PreCompact 永不触发，
    // 而它恰是 compaction-check 走的那条（带下去才能被门看见）。
    if (process.env.M1D_COMPACTION_DEMO === "1") {
      const res = await compactSessionLog(opts.logPath, pipeline, rt?.hooks, {
        principal: memoryPrincipal,
        ...(opts.memoryAuthority !== undefined ? { memoryAuthority: opts.memoryAuthority } : {}),
      });
      if (!res.ok) console.warn("[compaction] 演示通道压缩未发生:", res.error);
    }
    // M2b 演示通道：M2B_MAP_DEMO=1 时对本次事件流跑真实 buildMap + computePrune，
    // 结果以 tool_result 气泡上屏（renderer 零改动；M2A_LSP_DEMO 同族）。缺省零行为。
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
    await scheduleSessionEndDistill({
      logPath: opts.logPath,
      workspace: opts.workspace,
      mode: opts.mode,
      unattended: opts.unattended,
      askGate: opts.askGate,
      signal,
      memoryPrincipal,
      ...(opts.memoryAuthority !== undefined ? { memoryAuthority: opts.memoryAuthority } : {}),
      promptText,
      sessionSystem,
      modelSelection,
      pipeline,
      promptCache: providerSettings.promptCache,
      rt,
      faceArgs,
      includeToolNote: Boolean(rt && toolDisclosure === "core"),
    });
  } catch (err) {
    // #30：主 loop 异常收场时先取消孤儿 worker 并有界等待；再补落 goal_stopped 后照旧上抛。
    await cancelOrchestratorOnThrow(orchestrator);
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
    parentFinished = true;
    await emitPhantomDeliveryGuard({
      logPath: opts.logPath,
      workspace: opts.workspace,
      eventQueue,
      sessionEmit: sessionObj.emit,
      log,
    });
    // Same queue as retained orchestrator pipeline, so no close/write race.
    await eventQueue;
    await log?.close?.();
    if (solpi) {
      try {
        // 读一次就存进 tailEvents：下面收尾读数与返回值都吃这一份（见它的声明处）。
        tailEvents = await replay(opts.logPath);
        await solpi.finish(tailEvents);
      } catch (err) {
        // 读盘失败与 solpi 落盘失败要分开说：前者让后面那段自己重读（tailEvents 仍是 null），
        // 后者只是这一格没写成功，事件流本身是好的。
        console.warn("[solpi] report persistence failed:", err instanceof Error ? err.message : String(err));
      }
    }
    saveSessionApprovals?.();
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
    await finalizeRunPluginRuntime(rtNow, injectedToolNames, (snap) => setPluginSnapshot(snap, getLastWorkspace()));
    setCurrentPluginRuntime(null);
  }
  {
    // 收尾这段要两次同一份日志（读数 + 返回值），此前各读一遍盘：61,649 事件实测 57-65ms/次。
    // 先读一次，读数吃这份，返回值也吃这份 —— 读盘次数 2 → 1，且两边看的是**同一份快照**
    //（原来两次读之间若有并发写入，返回值与读数会来自不同时刻）。
    const finalEvents = tailEvents ?? await replay(opts.logPath).catch(() => null);
    const { tailAbort, detach } = bindTailAbort(signal);
    const readingsDone = emitPostRunReadings({
      logPath: opts.logPath,
      workspace: opts.workspace,
      ...(opts.sessionId !== undefined ? { sessionId: opts.sessionId } : {}),
      ...(reflectProviderFor !== undefined ? { reflectProviderFor } : {}),
      signal: tailAbort.signal,
      ...(finalEvents !== null ? { preloadedEvents: finalEvents } : {}),
    }).finally(detach);
    // 帽 2.5s：只兜「反射 LLM 往返」这一种慢源；本地读数在普通判卷机上是毫秒级。
    await Promise.race([readingsDone, new Promise<void>((resolve) => {
      const t = setTimeout(resolve, 2_500);
      (t as { unref?: () => void }).unref?.();
    })]);
    // 未完部分转注册尾工（已落完则注册表即刻自清，零残留）。
    registerSessionTailWork(opts.logPath, readingsDone, tailAbort.abort.bind(tailAbort));
    if (finalEvents !== null) return finalEvents;
  }
  return replay(opts.logPath);
}

const unattendedAskGate = new AskGate({ unattended: true });

/** IPC "agent:run" 的处理函数 —— main 暴露的同一入口，ipc:check 直调（不经 UI）。
*  M4a：定时触发同走本入口（headless、unattended 覆盖 + signal 透传），真实代码路径零分叉。 */
export async function handleAgentRun(
  req: RunRequest,
  over: RunOverrides = {},
): Promise<{ ok: boolean; error?: string; failure?: RunFailure; attachmentCount?: number; notStarted?: boolean; denied?: true }> {
  try {
    const validated = validateRunRequestEnvelope(req, { deferModelLookup: true });
    if (!validated.ok) return { ok: false, error: validated.error };
    const settings = await store().get();
    const workspace = resolveRunWorkspace(
      over.workspace, validated.value.workspace, process.env.M0B_WORKSPACE, settings.workspace, DEFAULT_WORKSPACE,
    );
    const loaded = loadCustomProviders(workspace);
    const providers = loaded.kind === "ok" ? loaded.derived : [];
    return await withCustomProviders(providers, customProviderKeyForRun, async () => {
      try {
        const model = over.modelSelection ?? resolveRunModel(await store().runModelPreferences(), validated.value.model);
        validateCustomModelSelection(model);
        return await runValidatedRequest(validated.value, over, workspace, model);
      } catch (error) {
        if (loaded.kind === "broken") {
          throw new Error(`自定义 provider 配置有问题：${loaded.path}（${loaded.message}）`, { cause: error });
        }
        throw error;
      }
    });
  } catch (err) {
    const failure = runFailureOf(err);
    return { ok: false, error: err instanceof Error ? err.message : String(err), ...(failure !== undefined ? { failure } : {}) };
  }
}

async function runValidatedRequest(
  req: RunRequest,
  over: RunOverrides,
  workspace: string,
  modelSelection: MainModelSelection,
): Promise<{ ok: boolean; error?: string; failure?: RunFailure; attachmentCount?: number; notStarted?: boolean; denied?: true }> {
  let runLock: SessionRunLock | null = null;
  try {
    const sessionId = over.sessionId ?? req.sessionId;
    const sessionMode = sessionId !== undefined;
    const logPath = over.logPath ?? (sessionMode ? pathOf(requireSessionsDir(), sessionId) : join(tmpdir(), "m0b-agent-events.jsonl"));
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

    const preparedAttachments = await prepareRunAttachments(
      req.attachments,
      workspace,
      { unattended: over.unattended, noAnswerer: over.noAnswerer, sessionId, signal: over.signal },
      { unattendedAskGate, appAskGate },
    );
    if (!preparedAttachments.ok) return preparedAttachments;
    const attachments = preparedAttachments.attachments;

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
    let message = req.message;
    let goalTurn: GoalTurnOrigin | undefined;
    for (let guard = 0; guard < hardCap; guard++) {
      await runAgent({
        // M2e：M0B_WORKSPACE 工作区覆盖（M2B_MAP_WORKSPACE 同族演示通道，env 门控缺省零行为）——
        // 面板截图/演示指向带 .agent/plugins 的临时工作区，验收与生产路径不变。
        workspace,
        // §S8：思考档位从请求一路带到请求体。这里传的是**校验后的生效档位**：
        // 客户端没显式传时，模型声明的 reasoningDefault 也必须在第一跳就生效。
        ...(effectiveThinking !== undefined ? { thinking: effectiveThinking } : {}),
        message,
        mode: req.mode,
        // Overrides serve trusted hosts; every caller's validated request can override the default.
        planRequired: over.planRequired ?? req.planRequired ?? (await store().get()).planRequiredByDefault,
        ...(goalTurn ? { goalTurn } : {}),
        logPath,
        modelSelection,
        ...(over.memoryPrincipal !== undefined ? { memoryPrincipal: over.memoryPrincipal } : {}),
        ...(over.memoryAuthority !== undefined ? { memoryAuthority: over.memoryAuthority } : {}),
        ...(over.automationTools === false ? { automationTools: false as const } : {}),
        ...(attachmentCount > 0 ? { attachments } : {}),
        ...(sessionMode ? { sessionId } : {}),
        ...(over.unattended ? { unattended: true as const } : {}),
        ...(over.noAnswerer ? { noAnswerer: true as const } : {}),
        ...(over.signal ? { signal: over.signal } : {}),
        ...(over.runId !== undefined ? { runId: over.runId } : {}),
        actionFusion: over.actionFusion ?? (await store().get()).actionFusion,
        autoVerify: over.autoVerify ?? (await store().get()).autoVerify,
        ...(over.verifyDeclaration === undefined ? {} : { verifyDeclaration: over.verifyDeclaration }),
        ...(over.deliveryRepair === true ? { deliveryRepair: true } : {}),
        ...(over.quality === true ? { quality: true } : {}),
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
          over.onEvent?.(e);
          // F1（审查 P1-14）：agent:event 是全局通道——事件载荷带 session_id，renderer 按当前
          // 会话过滤（定时/后台 run 的事件不再串进用户正看的会话）。仅标记 UI 推送面，
          // JSONL 落盘内容不变（pipeline 已 append 原事件）；无 sessionId 的旧脚本路径不带标记。
          hooks.onEvent?.(sessionId !== undefined ? ({ ...e, session_id: sessionId } as AgentEvent) : e, logPath);
        },
        onTurnBoundary: (e) => {
          if (sessionId !== undefined) hooks.onTurnBoundary?.(e, sessionId);
        },
        // #96：`noAnswerer`（cli.ts 在非 TTY 那一路翻的槽）以前只喂 goal 续跑闸，这一行不认它
        // ⇒ 管道形状照样拿交互面那只门去"等人答"，而没有任何人会答：每条写向停 60s。
        // 两个槽现在同向（与下一行 goalNextTurn 的 `unattended || noAnswerer` 同一把判据）。
        askGate: over.unattended || over.noAnswerer === true ? unattendedAskGate : appAskGate,
        sandbox: sandboxState,
      });
      const hasWaitingUserInput = () => (over.steering?.size() ?? 0) > 0;
      const deniedByUser = over.runId !== undefined && appAskGate.consumeUserDeniedRun(over.runId);
      const settled = { ok: true, ...(attachmentCount > 0 ? { attachmentCount } : {}), ...(deniedByUser ? { denied: true as const } : {}) };
      if (deniedByUser || hasWaitingUserInput()) return settled;
      const next = await goalNextTurn({ logPath, sessionId, unattended: over.unattended === true || over.noAnswerer === true, aborted: () => over.signal?.aborted === true, runModel: modelSelection });
      // 读盘判断目标时，主进程仍可能收到排队通知。
      if (next === null || over.signal?.aborted || hasWaitingUserInput()) return settled;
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
    const failure = runFailureOf(err);
    return { ok: false, error: err instanceof Error ? err.message : String(err), ...(failure !== undefined ? { failure } : {}) };
  } finally {
    if (over.runId !== undefined) appAskGate.consumeUserDeniedRun(over.runId);
    if (runLock !== null) await runLock.release();
  }
}
// ---- 公开面（拆分后不变）：以下实现住在轻模块里，本文件按原路径继续导出 ----
export {
  awaitSessionTailWork, bindTailAbort, registerSessionTailWork, waitForSessionTailWork,
} from "./session-tail";
export { resolveRunWorkspace } from "./runner-helpers";
export type { Hooks, ImpactOptions, RunOptions, RunOverrides, RunScope, Session } from "./runner-types";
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
  handleSidechatAsk, handleSidechatCancel, handleSidechatCreate, handleSidechatPromote, handleSidechatState,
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
