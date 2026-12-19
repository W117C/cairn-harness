// Cairn CLI —— 这个 harness 的**唯一产品面**（core-only 迁移之后）。
//
// 定位：接线层，不是发明层。CLI 干的事只有四件：
//   ① 解析 argv（用法错误 exit 2，照 scripts/gym-run.ts:26 的 pick() 口径）
//   ② **搭应用壳**（§1）：initSettingsStore / initSessionsDir / initSandbox / setAppHooks，
//      然后走 `handleAgentRun` 这个装配入口，而不是内层 `runAgent`
//   ③ 把事件流渲染成人能读的 stdout（全仓没有第二份渲染器，这份是第一份）
//   ④ 退出时收干净子进程（接回 killAllTrackedChildren —— 它的天然调用方就是这里）
//
// ②是这一版补上的。此前 CLI 直接调 `runAgent`，绕过了 `handleAgentRun` 那一层，而那一层里装着
// goal 续跑循环、9 个 settings 开关、信封校验——绕过去的后果是 17 个导出入口零生产调用者。
// 这里曾写着「外加三个最值钱的开关（routingBandit / maxBudgetUsd / impactAnalysis）默认全关且无处可翻」，
// 那句现在**只剩一半真**：`maxBudgetUsd` 早有 `--max-usd`（VALUE_FLAGS + parseGoal），`impactAnalysis`
// 的默认已被翻成开（settings.ts 里那条 2026-09-27 裁决）——真缺的只剩 `routingBandit` / `routingCascade`，
// 它们现已由 `--bandit/--no-bandit` 与 `--cascade/--no-cascade` 翻（翻的只是「可翻」，默认值一个字没动，
// 见 main/routing-flags.ts）。
// 「存在 ≠ 接线」不是比喻：那 17 个入口一直都在，只是没人搭那层壳。
//
// 刻意不做的事：不引新依赖、不加构建步骤、不碰 src/agent 与 src/tools。
// 目录名叫 deepseek harness：DeepSeek 自 2026-10-25 起是内置家（providers/deepseek.ts，
// export DEEPSEEK_API_KEY 即通），不再需要借 OPENAI_BASE_URL 走兼容通道。

import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { constants, existsSync, readFileSync } from "node:fs";
import { access, mkdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { argsDigest, firstLine, forkSessionName, formatReplay } from "./agent/fork-cli";
import {
  applyReverts,
  isWorkerDiffReceipt,
  parsePorcelainZ,
  parseSelection,
  reviewActionFor,
  reviewCandidates,
  revertPlan,
  type Selection,
} from "./agent/diff-review";
import { fileURLToPath } from "node:url";
import type { AskRequest } from "./main/ask-gate";
import {
  handleAgentDecide,
  handleAgentRun,
  handleCardAction,
  handleClarifySubmit,
  handleCompact,
  handleGoalSet,
  customInstructionsFace,
  handlePlanDecide,
  handleRunCancel,
  initSandbox,
  pluginRuntimeOpts,
  scheduledTaskCount,
  serveScheduler,
  setAppHooks,
  waitForSessionTailWork,
} from "./main/agent-runner";
import { initSessionsDir } from "./main/session-handlers";
import { acquireSessionRunLock, type SessionRunLock } from "./main/session-lock";
import { createProductFork } from "./main/session-repository";
import { getAppVersion, getSettings, initSettingsStore, settingsLoadIssue } from "./main/settings-handlers";
import { SettingsStore } from "./main/settings";
import { IPC_PROTOCOL_VERSION } from "./main/ipc-protocol";
import { runtimeFaceSettingsOf } from "./main/runtime-face-store";
import { effectiveRepairFlags, selectKernelProfile } from "./agent/kernel-profile";
import { qualityCompactionConfig } from "./agent/quality/policy";
import { faceReportFromEvents, formatFaceReport } from "./agent/runtime-face-report";
import { isValidSessionName, listSessions, pathOf, sessionIdProblem } from "./main/sessions";
import { SessionMetadataRepository } from "./main/session-metadata";
import type { SandboxStatus } from "./main/sandbox";
import { renderDoctor, runDoctor } from "./main/doctor";
import { PluginRuntime, pendingPlugins, trustFilePathOf } from "./agent/plugins";
import {
  pluginDecideText, pluginFaceRows, pluginFaceText, readTrustCountsFile, type PluginCliRequest,
} from "./main/plugin-cli-face";
import { loadCustomProviders } from "./main/custom-provider-store";
import { discoverModels } from "./main/model-discovery";
import { loadCatalog } from "./main/catalog-store";
import { parseRoutingFlags, type RoutingFlagOverrides } from "./main/routing-flags";
import { DISCOVERY_PROTOCOLS, type DiscoveryProtocol } from "./providers/discovery";
import {
  buildProviderDraft,
  mergeDiscoveredWithCatalog,
  suggestApiKeyEnv,
  suggestProviderId,
  wrapProvidersFile,
  type DiscoveredRow,
} from "./providers/provider-draft";
import { PROVIDER_IDS, installCustomProviders, installedCustomProviders } from "./providers/registry";
import { providerKindFromEnv, resolveMainModel, type MainModelSelection } from "./main/provider-runtime";
import type { ProviderKind } from "./main/settings";
import { envKeyOf } from "./providers/env-keys";
import { killAllTrackedChildren } from "./tools/process";
import { closeAllLspClients } from "./tools/lsp";
// 能力 12 交付断言的最终收口（CLI 是 run 结果的消费者，也是唯一能覆盖
// 「handleAgentRun 挂在审批门上从未返回」那一族的一层）。
import {
  DELIVERY_GUARD_CALL_ID,
  EMPTY_RUN_DELIVERY,
  describePhantomDelivery,
  eventsForCurrentRun,
  findEmptyRun,
  findPhantomDelivery,
} from "./agent/delivery-guard";
import {
  createEventLog,
  isEnvVerifyCause,
  readSessionView,
  mergeAssistantDeltas,
  replay,
  type AgentEvent,
  type AssistantDeltaEvent,
  type ClarifyAnswerMap,
  type ClarifyQuestion,
  type PlanProposal,
  type ToolResultEvent,
  type VerifyCause,
  type VerifyDeclaration,
} from "./events";
import { validateVerifyDeclaration } from "./agent/verify-plan";
import { GATE_VERDICTS, PERMISSION_MODES, type PermissionMode } from "./permissions";

/** 权限层的负向结果：门直接拦（未执行）、被问过但没批成、无人值守拒。 */
const BLOCKING_VERDICTS: ReadonlySet<string> = new Set(
  GATE_VERDICTS.filter((v) => v === "denied" || v === "rejected" || v === "timeout" || v === "unattended"),
);

/** 会话末的沉淀轮（`X-` 层）**不算**本轮任务的失败：它是收尾的记账，
 *  在管道/CI 里全局层会被合并审批拒掉、项目层分层免批直写（第十一遍裁决；
 *  非 remember 工具仍被白名单拒：`[distill] 沉淀轮只允许 remember 工具`）。
 *  把它计进退出码，等于让每一次成功的无人值守 run 都返回 1。
 *  `X-` 前缀的语义（见 permissions/autonomy.ts 的 GATE_LAYERS 注）就是「判定发生在 evaluate 之外」，
 *  所以这里按前缀排除，而不是拿 X-distill 这**一个**名字硬编码。 */
function isSessionEndBookkeeping(e: ToolResultEvent): boolean {
  return e.gate?.layer.startsWith("X-") === true;
}

/** 门拒绝的留痕：`gate` 存在**且** verdict 是负向的，且不属于会话末记账。
 *  方案门那条挂起被拒不带 gate（`propose_plan.ts` 在 markPlanProposed 之后 await，
 *  返回值不走 gate 包装）⇒ 它由 `plan_approved{approved:false}` 单独计数。 */
function gateDenied(e: ToolResultEvent): boolean {
  if (isSessionEndBookkeeping(e)) return false;
  return e.gate !== undefined && BLOCKING_VERDICTS.has(e.gate.verdict);
}

/** 验证拍的三档计数（#102）。只有"哪一档"这一件事，没有别的判据。 */
export interface VerifyBeatTally {
  /** 代码红（含未归因——口径 `cause` 缺席 ⇒ 按 `code` 算，与 `isEnvVerifyCause` 注释同一句） */
  codeBeats: number;
  /** 被拒（`cause === "skipped"`：有面未授权，那一拍**一条命令都没执行**） */
  blockedBeats: number;
  /** 其余环境红（`toolchain-missing` / `timeout` / `no-surface` / `hook-error` / `pkg-manager` / `not-run`） */
  envBeats: number;
}

/** 一拍「红着的验证」进哪一档（判据只有一只，见下面那行 `isEnvVerifyCause`）。
 *
 *  为什么这里必须有分档而不是继续 `!e.ok ⇒ 红`：那条拍上「被拒」与「代码红」在**事件流里是同一个形状**
 *  （`ok:false`），只有 `cause` 分得开。不分档的后果就是工单 #102 那一格——被拒那一拍在终端与门禁
 *  读数里长得跟"你的代码跑红了"一样，而它压根没跑到代码。
 *  「红／被拒／环境」为什么是**三档而不是两档**（被拒并进环境）：`skipped` 与 `no-surface` 在
 *  `ENV_VERIFY_CAUSE_SET` 里是分开两格的，分开的理由是下一步动作不同（去授权 vs 去配一条可验面）。
 *  读数因此也得说三档，否则这一格里"是闸没放行"的信息又被糊回"机器不行"那一坨。
 *  ⚠️ 分档**不是第二份真值**：红/不红的界只由 `src/events` 里那只 `isEnvVerifyCause` 判
 *  （`worker-report`／`loop`／`distill`／`lessons`／`compaction`／`gym`／两个 replay 面吃的同一只），
 *  这里不进任何 cause 清单；档内再分「被拒／其余环境」只是给 already-not-red 的那两拍贴标签。 */
export function tallyVerifyBeat(tally: VerifyBeatTally, cause: VerifyCause | undefined): void {
  if (!isEnvVerifyCause(cause)) {
    tally.codeBeats += 1;
    return;
  }
  if (cause === "skipped") {
    tally.blockedBeats += 1;
    return;
  }
  tally.envBeats += 1;
}

/** 三档的印面（#102 那条「别让分档信息只活在内存里」）。一拍都没红 ⇒ 返回 null 不打这一行：
 *  「没跑过验证」与「跑过且全绿」都不该看见一句关于红的读数——那会是一个假的 0 分母。 */
export function formatVerifyBeats(t: VerifyBeatTally): string | null {
  const total = t.codeBeats + t.blockedBeats + t.envBeats;
  if (total === 0) return null;
  return "[cairn] 验证未通过 " + String(total) + " 拍：红 " + String(t.codeBeats) + "（代码）"
    + " · 被拒 " + String(t.blockedBeats) + "（有面未授权，那一拍没执行任何命令）"
    + " · 环境 " + String(t.envBeats) + "（工具链缺失／超时／无可验面／钩子抛错／包管理器／没跑完）"
    + " ⇒ 这一轮没拿到通过的验证";
}

/** 本轮退出码的判据（纯函数，可单测）。
 *
 *  为什么要把「门拒了」算成失败：README 把退出码 1 定义成「跑完了但有失败
 *  （工具失败 / 验证红 / provider 报错）」，而此前只有 `error` 事件与 verify 红会置 1——
 *  **写盘被门拒掉时退出码仍是 0**。2026-09-29 实测两例：`--mode default` 在管道里
 *  写盘被拒、工作区一个字节没动、退出码 0，终端台词还是「任务完成」；demo 通道里
 *  `read_file`/`run_shell` 都 ok=false，退出码同样 0。把它接进脚本或 CI，失败会被当成成功。
 *
 *  两个信号都来自**事件流**，不是猜模型有没有说「完成」：
 *  ① 门拒绝：`plan_proposed` 之后结算成 rejected（那一轮的写禁没解除），或 tool_result 带负向 gate；
 *  ② 真失败：`error` 事件 / verify 红 / 非记账类 tool_result ok=false。
 *
 *  #102 之后 verify 那一格分成三档（`tallyVerifyBeat`）：**分档只改读数，不改退出码契约**——
 *  被拒／环境拍仍然让本轮 exit 1，理由是这两条：
 *  ① 对用户/CI 说的这句话是"这一轮没拿到通过的验证"，它确实没拿到，改成 exit 0 就是另一种骗人；
 *  ② 手动 verify 那一拍在事件流里**还配一条** `tool_result{ok:false}`（loop 的注入通道），它已经走
 *    `plainToolFailures` 置红了；自动拍（harness 补的那拍）没有配对的 tool_result，只由 verify 这一格
 *    驱动。只摘 `verifyRed` 会让「手动拍 exit 1 / 自动拍 exit 0」两条同因异果——那比原缺陷更难解释。
 *  想裁"被拒/环境该不该让 CI 失败"是另一个工单，需要的是 README 那句退出码定义一起改。
 *  两个新槽是**可选参数**：既有调用点与 `tests/cli-exit-code.test.ts` 那份五字段形状逐字不动。 */
export function runFailed(input: {
  errorEvents: number;
  /** 代码红（判据 = `!isEnvVerifyCause(cause)`）：README 里那句「验证红」原本指的就是它。 */
  verifyRed: boolean;
  /** 被拒那一拍数（`cause === "skipped"`）。见上面那段：这一档照旧置红，只是读数分得出来。 */
  verifyBlockedBeats?: number;
  /** 其余环境红那一拍数（toolchain-missing / timeout / no-surface / hook-error / pkg-manager / not-run）。 */
  verifyEnvBeats?: number;
  gateBlocks: number;
  deniedPlans: number;
  plainToolFailures: number;
  /** 能力 12 交付断言：收束时仍未交付（幽灵文件或真正空输出）。 */
  deliveryFailure?: boolean;
}): boolean {
  return input.errorEvents > 0
    || input.verifyRed
    || (input.verifyBlockedBeats ?? 0) > 0
    || (input.verifyEnvBeats ?? 0) > 0
    || input.gateBlocks > 0
    || input.deniedPlans > 0
    || input.plainToolFailures > 0
    || input.deliveryFailure === true;
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// 版本号单一事实源（spec：2026-10-06-productization-b1 §1#5）——`--version` 读这里，
// 不抄第二份；判卷（cli-surface）钉住「与 package.json 同源」。
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };
const PKG_VERSION = PKG.version;

// ---- 退出码（照 scripts/gym-run.ts：2 = 用法错，1 = 跑了但没成，0 = 成）----
const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

class UsageError extends Error {}
/** 配置错（缺 key 之类）：同样 exit 2，但**不**打「用法」行——那行会把这题引到 argv 上去，
 *  而用户该去配的是环境变量。 */
class ConfigError extends Error {}

const argv = process.argv.slice(2);

const VALUE_FLAGS = [
  "--mode", "--provider", "--model", "--ctx-window", "--workspace", "--message", "--log",
  "--session", "--goal", "--max-turns", "--max-usd", "--replay", "--fork", "--from",
  "--discover", "--key-env", "--protocol", "--provider-name", "--label",
  // 取值型旗标必须全在这里：漏一枚，它的值就会被当成位置参数（`--profile deep 任务`
  // 读成「工作区 = deep」，真在工作区外新建一个 deep/ 目录）。2026-12-17 实测撞到。
  "--profile",
  // M5：定向派发到已登记 Bot/Team + ADR 0005 幂等键（取值型）。
  "--bot", "--team", "--request-id",
  // 插件面那两条是**取值型**旗标：名字不进这张表就会被当位置参数，于是
  // `cairn --trust-plugin graphflow` 读成「工作区 = graphflow、任务 = 空」——批准错对象比拒了还坏。
  "--trust-plugin", "--decline-plugin",
  // 任务自带判据（spec 2026-11-04）：可重复，`--verify "cmd"` 与 `--verify="cmd"` 都收。
  "--verify",
];

// 标准 `--` 结束选项：之后一律按位置参数（任务文本以 `-` / `--` 开头时唯一的传法）。
// 旗标解析只看分隔符之前；否则 `cairn -- "--fix 某处"` 会被未知旗标闸拦下（实测）。
const sepIndex = argv.indexOf("--");
const rawFlagArgv = sepIndex === -1 ? argv : argv.slice(0, sepIndex);
const trailingArgv = sepIndex === -1 ? [] : argv.slice(sepIndex + 1);
// `--flag=value`：等号形式是**显式值**（值可以以 `--` 开头：`--message=--差量`）。
// 展开后值不留在 token 流里 ⇒ 既不会被未知旗标闸拦，也不会污染位置参数。
const explicitFlags = new Map<string, string>();
const flagArgv: string[] = [];
for (const token of rawFlagArgv) {
  const eq = token.indexOf("=");
  if (token.startsWith("--") && eq > 2) {
    const flag = token.slice(0, eq);
    if (VALUE_FLAGS.includes(flag)) { explicitFlags.set(flag, token.slice(eq + 1)); continue; }
  }
  flagArgv.push(token);
}

/** 全部合法 `--` 旗标。打错一枚（`--sessoin`）不许悄悄变成位置参数——
 *  `--sessoin s1 hi` 会被读成「工作区 = s1、任务 = hi」，在错的工作区新开一条会话。 */
const KNOWN_FLAGS = new Set([
  "--help", "--version", "--doctor",
  "--mode", "--provider", "--model", "--ctx-window", "--workspace", "--message", "--log",
  "--session", "--goal", "--max-turns", "--max-usd", "--replay", "--fork", "--from",
  "--discover", "--key-env", "--protocol", "--provider-name", "--label", "--allow-local", "--json",
  "--compact", "--unattended", "--auto-verify", "--quality", "--profile", "--delivery-repair", "--serve",
  "--bandit", "--no-bandit", "--cascade", "--no-cascade",
  "--plugins", "--trust-plugin", "--decline-plugin",
  "--sessions", "--verify", "--bot", "--team", "--request-id",
]);

/** flag 给了却没带值 = 用法错误。照 gym-run 的 pick()：静默按缺省跑会让打错的 flag 假装生效。 */
function pick(flag: string): string | null {
  if (explicitFlags.has(flag)) return explicitFlags.get(flag)!;
  const i = flagArgv.indexOf(flag);
  if (i < 0) return null;
  const v = flagArgv[i + 1];
  if (v === undefined || v.startsWith("--")) {
    throw new UsageError(`${flag} 需要一个值（收到：${v === undefined ? "缺省" : v}）`);
  }
  return v;
}

/** 同一个旗标出现多次时全收（`--verify a --verify b`）。`pick` 只取第一枚，判据要全收。 */
function pickAll(flag: string): string[] {
  const out: string[] = [];
  if (explicitFlags.has(flag)) out.push(explicitFlags.get(flag)!);
  for (let i = 0; i < flagArgv.length; i++) {
    if (flagArgv[i] !== flag) continue;
    const v = flagArgv[i + 1];
    if (v === undefined || v.startsWith("--")) {
      throw new UsageError(`${flag} 需要一个值（收到：${v === undefined ? "缺省" : v}）`);
    }
    out.push(v);
    i++;
  }
  return out;
}

interface DiscoverRequest {
  baseURL: string;
  /** key 的**环境变量名**（命令行只收名字，不收值：值会进 shell 历史与 ps）。 */
  keyEnv: string | null;
  protocol: DiscoveryProtocol | null;
  /** 只挑这一条模型写进草稿（缺省把探测到的都放进去，上限 20 条）。 */
  model: string | null;
  json: boolean;
  label: string | null;
  providerId: string | null;
  /** 显式放行本地/内网端点（本地模型：Ollama / LM Studio / vLLM）。 */
  allowLocal: boolean;
}

interface GoalSpec {
  objective: string;
  maxTurns?: number;
  maxUsd?: number;
}

interface Options {
  workspace: string;
  /** 空串只在 `--compact` / `--replay` 下出现（那两条路不跑目标轮）。 */
  message: string;
  compact: boolean;
  /** `--replay <会话>`：只读日志打决策链后退出（不跑模型）。 */
  replayId: string | null;
  /** `--fork <会话> --from <轮次>`：保留前 N 轮、新任务作为第 N+1 轮跑在**新会话**上。 */
  fork: { source: string; round: number } | null;
  mode: PermissionMode;
  /** provider 相关的三个原始 flag（解析推迟到 main() 的 replay 分支之后，见那里注释）。 */
  providerFlag: string | null;
  modelFlag: string | null;
  ctxWindowFlag: string | null;
  /** 会话 id。`handleGoalSet` / `refine_goal` / `--compact` 都按它定位日志，缺了就没法接那三个入口。 */
  sessionId: string;
  /** 这一轮**是不是**一条会话。`--log` 那条路不是（它只写一个文件，且落跑前照旧 rm）。 */
  wireSession: boolean;
  /** 缺省 = `pathOf(<ws>/.agent/sessions, sessionId)`；`--log` 给了就换成那个自定义路径。 */
  logPath: string;
  goal: GoalSpec | null;
  unattended: boolean;
  autoVerify: boolean;
  /** 质量档（`--quality`）：强制绿验、最小工具面、环境事实、分阶段思考档。 */
  quality: boolean;
  /** 内核档位（`--profile lean|standard|deep`）。null = 按任务形状自动选。 */
  kernelProfile: "lean" | "standard" | "deep" | null;
  /** 任务自带判据（spec 2026-11-04）：`--verify <cmd>` 可重复；null = 没给（旧行为）。 */
  verifyDeclaration: VerifyDeclaration | null;
  /** M5b 路由开关覆盖（`--bandit/--no-bandit`、`--cascade/--no-cascade`）。空对象 = 一枚都没给
   *  ⇒ 递进 over 后一个键都不多（等价于今天）。 */
  routingOverrides: RoutingFlagOverrides;
  /** M4 路线图：`--serve` 常驻调度模式（调度器真入口；不跑单次会话）。 */
  serve: boolean;
  /** `--discover <地址>`：问一次「这家有哪些模型」，配目录参数生成可粘贴的配置。 */
  discover: DiscoverRequest | null;
  /** `--plugins`／`--trust-plugin`／`--decline-plugin`：插件与 skill 的发现面及其信任决议。
   *  三条都不跑模型、不落会话；`null` = 一枚都没给（普通任务那一路）。 */
  plugins: PluginCliRequest | null;
  /** `--sessions`：只读列出当前工作区的会话（id / 标题 / 行数 / 时间 / 会话级模型）后退出。 */
  sessions: boolean;
  /** M5：定向派发到已登记 Bot/Team（互斥）；null = 按消息开头的 @handle 或普通 run。 */
  botId: string | null;
  teamId: string | null;
  /** ADR 0005 幂等键；null = 由主进程生成一次性随机值。 */
  requestId: string | null;
}

function parseArgs(): Options | "help" | "version" | "doctor" {
  // 这两个旗标不看其余参数：给了就分派后退出（--version 打一行；--doctor 只做环境自检，
  // 不跑模型也不要求任务描述）。放在 --help 之前，免得被后面的用法校验拦下。
  if (flagArgv.includes("--version")) return "version";
  if (flagArgv.includes("--doctor")) return "doctor";
  if (flagArgv.includes("--help") || flagArgv.includes("-h")) return "help";

  const unknownFlag = flagArgv.find((a) => a.startsWith("--") && !KNOWN_FLAGS.has(a));
  if (unknownFlag !== undefined) {
    throw new UsageError(`未知选项：${unknownFlag.split("=")[0]}（-h 看全部选项）`);
  }

  const modeRaw = pick("--mode") ?? "default";
  if (!PERMISSION_MODES.includes(modeRaw as PermissionMode)) {
    throw new UsageError(`未知 --mode：${modeRaw}（允许 ${PERMISSION_MODES.join(" / ")}）`);
  }
  const mode = modeRaw as PermissionMode;

  // 位置参数：**一个 = 任务描述**（工作区取 cwd），**两个 = 工作区 + 任务描述**。
  // flag 的值不算位置参数（`--mode` 的 "auto" 不是工作区）——按「前一个 token 是取值型 flag」剔除；
  // 等号形式的值不进 token 流，天然不占位。
  // 缺值要在「需要任务描述」之前点名：`cairn --session` 只给了一枚旗标，
  // 用户该看到的是「--session 需要一个值」，不是一句把他引向任务描述的错。
  for (const flag of VALUE_FLAGS) {
    if (explicitFlags.has(flag)) continue;
    if (!flagArgv.includes(flag)) continue;
    const value = flagArgv[flagArgv.indexOf(flag) + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new UsageError(`${flag} 需要一个值（收到：${value === undefined ? "缺省" : value}）`);
    }
  }
  const positional = [...trailingArgv, ...flagArgv.filter((a, i) => !a.startsWith("--") && !VALUE_FLAGS.includes(flagArgv[i - 1] ?? ""))];
  if (positional.length > 2) {
    throw new UsageError(`位置参数最多两个（工作区 + 任务描述），收到 ${String(positional.length)} 个：${positional.join(" / ")}`);
  }
  const flagWorkspace = pick("--workspace");
  if (flagWorkspace !== null && positional.length === 2) {
    throw new UsageError("--workspace 与位置参数重复给工作区，二者只能取一");
  }
  const workspaceArg = flagWorkspace ?? (positional.length === 2 ? positional[0]! : process.cwd());
  const compact = flagArgv.includes("--compact");
  const message = pick("--message") ?? (positional.length === 2 ? positional[1] : positional[0]);

  // ---- 第 438 页：插件／skill 的发现面与信任决议（`--plugins`、`--trust-plugin`、`--decline-plugin`）----
  // 决议入口必须住在 CLI 这一面：项目作用域的样本（含 `.agent/skills` 里那顶根）默认是 pending，
  // 而 v1 交付面上原先只有桌面面板能批——没有这一条，「扫得到」就等于「批不了」，
  // 唯一的绕行是把目录塞进恒 trusted 的 M2E_LOOSE_SKILLS，那是为了可用而拆信任门。
  const trustFlag = pick("--trust-plugin");
  const declineFlag = pick("--decline-plugin");
  if (trustFlag !== null && declineFlag !== null) {
    throw new UsageError("--trust-plugin 与 --decline-plugin 只能给一枚：批准与拒绝是相反的决议，不该让后一枚悄悄赢");
  }
  const plugins: PluginCliRequest | null =
    trustFlag !== null
      ? { mode: "decide", name: trustFlag, trusted: true }
      : declineFlag !== null
        ? { mode: "decide", name: declineFlag, trusted: false }
        : flagArgv.includes("--plugins")
          ? { mode: "list" }
          : null;
  // `--sessions`：只读列举会话，不跑任务。和其他「要做点什么」的旗标同用一律拒——
  // 让它抢跑等于把用户的任务悄悄吃掉，而退码还是 0。
  const sessionsMode = flagArgv.includes("--sessions");
  if (sessionsMode) {
    const conflict = ["--replay", "--discover", "--serve", "--compact", "--fork", "--goal", "--plugins", "--trust-plugin", "--decline-plugin", "--log"]
      .find((flag) => flagArgv.includes(flag));
    if (conflict !== undefined) throw new UsageError(`--sessions 是只读列举，不能与 ${conflict} 同用`);
    if (message !== undefined && message !== "") {
      throw new UsageError(`--sessions 不接受任务描述：去掉「${message}」`);
    }
  }
  if (plugins !== null && message !== undefined && message !== "") {
    // 三条都是「看面／记决议」，不是「跑任务」。带着任务描述时**必须拒**：
    // 让插件面抢跑就是把用户的任务悄悄吃掉，而退码还是 0。
    throw new UsageError(`插件那三条旗标不跑任务：带了任务描述「${message}」⇒ 去掉它，或去掉插件旗标`);
  }

  // `--replay` 也免给任务（它只读日志）——但复用它自己的 pick 会让「--replay 缺值」在这里
  // 先撞成一句含混的用法错；用 includes 放行、把缺值留给下面那处 pick 去点名。
  if ((message === undefined || message === "") && !compact && !flagArgv.includes("--replay") && !flagArgv.includes("--discover")
    && !flagArgv.includes("--serve") && plugins === null && !sessionsMode) {
    throw new UsageError("需要一个任务描述：cairn <任务>（或 --message <任务>；只有 --compact / --replay / --serve / --discover / --sessions 不用给）");
  }

  // provider 的三个原始 flag **只收不解析**：解析推迟到 main() 里 replay 分支之后。
  // 为什么不能在这里解析（2026-10-01 实测）：`--replay` 是纯只读回放、根本不碰 provider，
  // 而解析会在没配 key 的机器上直接 ConfigError ⇒ 「看一条已有会话的决策链」被一把它不需要的
  // 钥匙拦下（正是本仓点名的「读路径被无关闸门挡住」形状）。`--compact` 与目标轮仍需主模型：
  // 它们不走 replay 分支，解析照旧发生在起跑之前。
  const providerFlag = pick("--provider");
  const modelFlag = pick("--model");
  const ctxWindowFlag = pick("--ctx-window");

  const unattended = flagArgv.includes("--unattended");

  // ---- `--discover`：探测一个地址有哪些模型，再配目录参数生成可粘贴的配置 ----
  // 它是**显式 opt-in** 的网络动作（探测默认关：不该在你只是想看帮助时先把钥匙发出去）。
  const discoverBaseURL = pick("--discover");
  const protocolRaw = pick("--protocol");
  if (protocolRaw !== null && !(DISCOVERY_PROTOCOLS as readonly string[]).includes(protocolRaw)) {
    throw new UsageError(`未知 --protocol：${protocolRaw}（允许 ${DISCOVERY_PROTOCOLS.join(" / ")}）`);
  }
  const discover: DiscoverRequest | null =
    discoverBaseURL === null
      ? null
      : {
          baseURL: discoverBaseURL,
          keyEnv: pick("--key-env"),
          protocol: protocolRaw as DiscoveryProtocol | null,
          model: pick("--model"),
          json: flagArgv.includes("--json"),
          label: pick("--label"),
          providerId: pick("--provider-name"),
          allowLocal: flagArgv.includes("--allow-local"),
        };
  // 只在探测面生效的旗标：没有 --discover 时给了也不会生效。静默忽略 = 让旗标假装生效。
  if (discoverBaseURL === null) {
    const stray = ["--key-env", "--protocol", "--label", "--provider-name", "--allow-local", "--json"]
      .find((flag) => flagArgv.includes(flag));
    if (stray !== undefined) {
      throw new UsageError(`${stray} 只配合 --discover 用；单独给会被拒绝`);
    }
  }
  const workspace = resolve(ROOT, workspaceArg);
  const flagLog = pick("--log");
  const flagSession = pick("--session");
  if (flagSession !== null && !isValidSessionName(flagSession)) {
    throw new UsageError(`--session 非法会话名：${flagSession}（${sessionIdProblem(flagSession) ?? "未知原因"}）`);
  }
  const goal = parseGoal();
  if (goal !== null && compact) {
    throw new UsageError("--compact 压缩的是一条已有会话（只调摘要器，不跑目标轮），挂不上 --goal");
  }
  if (compact && flagSession === null) {
    // 压缩一条刚编出来的会话 id 一定报「会话不存在」——那不是运行失败，是 argv 少给了东西。
    throw new UsageError("--compact 要指一条已有会话：加 --session <id>");
  }
  // ---- M8：--replay / --fork 的用法闸（两扇新门前置校验；都只读日志，不猜）----
  const replayId = pick("--replay");
  if (replayId !== null) {
    const conflicts: [string, boolean][] = [
      ["--fork", pick("--fork") !== null],
      ["--compact", compact],
      ["--log", flagLog !== null],
      ["--session", flagSession !== null],
      ["--goal", goal !== null],
    ];
    for (const [flag, on] of conflicts) {
      if (on) throw new UsageError(`--replay 只读日志、不跑模型：与 ${flag} 不能同时给`);
    }
    if (!isValidSessionName(replayId)) {
      throw new UsageError(`--replay 非法会话名：${replayId}（${sessionIdProblem(replayId) ?? "未知原因"}）`);
    }
    if (message !== undefined && message !== "") {
      throw new UsageError("--replay 只读日志、不跑模型：不用给任务描述");
    }
  }
  const forkSource = pick("--fork");
  const forkRoundRaw = pick("--from");
  if (forkSource !== null && forkRoundRaw === null) {
    throw new UsageError("--fork 要与 --from <轮次> 一起给：保留前几轮、从第几轮起换路");
  }
  if (forkRoundRaw !== null && forkSource === null) {
    throw new UsageError("--from 只在 --fork 下有意义：加上 --fork <会话>");
  }
  if (forkSource !== null) {
    if (!isValidSessionName(forkSource)) {
      throw new UsageError(`--fork 非法会话名：${forkSource}（${sessionIdProblem(forkSource) ?? "未知原因"}）`);
    }
    if (flagSession !== null) throw new UsageError("--fork 自带会话来源，与 --session 重复");
    if (flagLog !== null) throw new UsageError("--fork 落新会话（<ws>/.agent/sessions/），与 --log 不能同时给");
    if (compact) throw new UsageError("--fork 跑一轮新任务，与只压缩的 --compact 不能同时给");
  }
  const forkRound = forkRoundRaw === null ? null : Number(forkRoundRaw);
  if (forkRound !== null && (!Number.isInteger(forkRound) || forkRound < 1)) {
    throw new UsageError(`--from 要正整数轮次，收到：${forkRoundRaw ?? ""}`);
  }
  if (flagLog !== null && flagSession !== null) {
    throw new UsageError("--log 与 --session 重复给日志位置：--session 自己就决定落在哪");
  }
  if (flagLog !== null && goal !== null) {
    // goal_set 由 handleGoalSet 写进 <sessions>/<id>.jsonl，而 --log 让 run 写到别处去 ⇒
    // 两份日志分叉，续跑判据读的是没有 goal 的那份。宁可拒，不给一个「设了但不生效」的目标。
    throw new UsageError("--log 与 --goal 不能同时给：目标只能挂在会话上（去掉 --log，日志落在 <ws>/.agent/sessions/）");
  }

  // ---- M4 路线图：--serve 常驻调度（调度器真入口；二选一取常驻而非 goal 内 cron，
  // 理由与代价在台账 258 页：Scheduler 本就是常驻语义——tick 60s/补跑 7 天/并发闸，
  // goal 轮内塞 cron 会把 wall-clock 语义塞进模型驱动的节拍里）----
  const serve = flagArgv.includes("--serve");
  if (serve) {
    const conflicts: [string, boolean][] = [
      ["--goal", goal !== null],
      ["--session", flagSession !== null],
      ["--compact", compact],
      ["--replay", replayId !== null],
      ["--fork", forkSource !== null],
      ["--message", (message ?? "") !== ""],
      ["--log", flagLog !== null],
    ];
    const hit = conflicts.filter(([, bad]) => bad).map(([f]) => f);
    if (hit.length > 0) {
      throw new UsageError(`--serve 是常驻调度模式（不跑单次会话），与 ${hit.join(" / ")} 互斥`);
    }
  }

  // 会话 id 一次就定死：--session 续跑既有会话，缺省新开一条 `cli-<ts>`（与从前默认日志名一致）。
  // 一律走会话模式而不是「裸 runAgent + 一个 logPath」——那样 goal / compact / refine_goal 三个入口
  // 全都没有落脚点，而 `runAgent` 收到 sessionId 时也就不再 rm 日志（既有会话不能被抹掉）。
  // 唯一的例外是 `--log`：它明确是「这一轮只写这个文件」，此时不传 sessionId，让 runAgent 照旧
  // 先 rm 再写（沿用「重跑同一个 --log 路径就是重开一轮」这个从前的语义），代价是这条 run 不是会话。
  const sessionId = flagSession ?? `cli-${String(Date.now())}`;
  const logPath = flagLog !== null
    ? resolve(workspace, flagLog)
    : pathOf(join(workspace, ".agent", "sessions"), sessionId);

  // M5b 路由开关：解析走纯函数（main/routing-flags），矛盾旗标一正一反同时给 ⇒ 在这里拒跑退 2，
  // 而不是让后一枚赢（同 `--replay` 那族口径：两枚都在时读数不知道自己跑在哪副装配上）。
  const routingParsed = parseRoutingFlags(flagArgv);
  if (!routingParsed.ok) throw new UsageError(routingParsed.error);

  const botId = pick("--bot");
  const teamId = pick("--team");
  const requestIdRaw = pick("--request-id");
  if (botId !== null && teamId !== null) {
    throw new UsageError("--bot 与 --team 不能同时给：一条派发只能定向到一个目标");
  }
  for (const [flag, id] of [["--bot", botId], ["--team", teamId]] as const) {
    if (id !== null && (id.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id))) {
      throw new UsageError(`${flag} 非法目标 id：${id}`);
    }
  }
  if (requestIdRaw !== null && (requestIdRaw.trim() === "" || requestIdRaw.length > 256 || /[\u0000-\u001f\u007f]/.test(requestIdRaw))) {
    throw new UsageError("--request-id 须为非空 ≤256 且无控制字符");
  }

  return {
    workspace,
    message: message ?? "",
    compact,
    replayId,
    fork: forkSource !== null ? { source: forkSource, round: forkRound as number } : null,
    mode,
    providerFlag,
    modelFlag,
    ctxWindowFlag,
    sessionId,
    wireSession: flagLog === null,
    logPath,
    goal,
    unattended,
    autoVerify: flagArgv.includes("--auto-verify"),
    quality: flagArgv.includes("--quality"),
    kernelProfile: (() => {
      const raw = pick("--profile");
      if (raw === null) return null;
      if (raw !== "lean" && raw !== "standard" && raw !== "deep") {
        throw new UsageError(`--profile 只接受 lean / standard / deep（收到：${raw}）`);
      }
      return raw;
    })(),
    verifyDeclaration: (() => {
      const commands = pickAll("--verify");
      return commands.length === 0 ? null : { commands };
    })(),
    routingOverrides: routingParsed.overrides,
    serve: flagArgv.includes("--serve"),
    discover,
    plugins,
    sessions: sessionsMode,
    botId,
    teamId,
    requestId: requestIdRaw,
  };
}

/** `--sessions` 的输出面：只读、无凭据也跑。元数据坏了照列文件事实（坏档不当成零会话）。 */
export async function printWorkspaceSessions(workspace: string): Promise<number> {
  const dir = join(workspace, ".agent", "sessions");
  let metadataById = new Map<string, Awaited<ReturnType<SessionMetadataRepository["get"]>>>();
  let metadataWarning: string | null = null;
  try {
    const repo = new SessionMetadataRepository(join(dir, "session-metadata.json"));
    const records = await repo.list();
    metadataById = new Map(records.map((record) => [record.id, record]));
  } catch (err) {
    metadataWarning = err instanceof Error ? err.message : String(err);
  }
  const list = await listSessions(dir, metadataById);
  if (metadataWarning !== null) {
    process.stderr.write(paint(YELLOW, `[cairn] 会话元数据读不了（只列文件事实）：${metadataWarning}\n`));
  }
  if (list.length === 0) {
    process.stdout.write(`还没有会话（${dir}）\n`);
    return EXIT_OK;
  }
  process.stdout.write(`会话（${String(list.length)} 条，${dir}）：\n`);
  for (const s of list) {
    const flags = [
      s.pinned === true ? "置顶" : null,
      s.archived === true ? "已归档" : null,
      s.model !== undefined ? `模型 ${s.model}` : null,
      s.thinking !== undefined ? `思考 ${s.thinking}` : null,
    ].filter((f): f is string => f !== null).join(" · ");
    const when = new Date(s.mtimeMs).toLocaleString();
    process.stdout.write(`  ${s.id}  ${s.title ?? ""}  ${String(s.lines)} 行  ${when}${flags === "" ? "" : "  " + flags}\n`);
  }
  return EXIT_OK;
}

function parseGoal(): GoalSpec | null {
  const objective = pick("--goal");
  if (objective === null) {
    // 闸值单独给 = 用户以为自己设了上限，其实目标根本没设。静默忽略是把上限当免费。
    for (const flag of ["--max-turns", "--max-usd"]) {
      if (argv.includes(flag)) throw new UsageError(`${flag} 需要一个 --goal 才能落在什么上`);
    }
    return null;
  }
  const maxTurns = pick("--max-turns");
  const maxUsd = pick("--max-usd");
  return {
    objective,
    ...(maxTurns !== null ? { maxTurns: positiveInt("--max-turns", maxTurns) } : {}),
    ...(maxUsd !== null ? { maxUsd: positiveNumber("--max-usd", maxUsd) } : {}),
  };
}

function positiveInt(flag: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new UsageError(`${flag} 要正整数，收到：${raw}`);
  return n;
}

function positiveNumber(flag: string, raw: string): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) throw new UsageError(`${flag} 要正数，收到：${raw}`);
  return n;
}

function resolveProviderSelection(flagProvider: string | undefined, flagModel?: string, flagCtxWindow?: string): MainModelSelection {
  const explicitModel = flagModel ?? undefined;
  // --ctx-window 只对 --model 有意义：表内档位的窗口由 registry 说了算，用户申报反而是把它盖掉。
  // 不给 --model 却给了它 ⇒ 报错，不静默忽略——静默忽略等于让用户以为窗口已经按他说的算了（M-2 那一族）。
  const rawCtx = flagCtxWindow ?? undefined;
  if (rawCtx !== undefined && explicitModel === undefined) {
    throw new UsageError(`--ctx-window 只配合 --model 用（表内档位的窗口由档位表决定，不接受申报）：收到 --ctx-window ${rawCtx} 但没有 --model`);
  }
  // 窗口是 token 数 ⇒ 要正整数，不收小数（`positiveInt` 与 --max-turns 同一把尺）。
  const explicitCtxWindow = rawCtx === undefined ? undefined : positiveInt("--ctx-window", rawCtx);
  const forward = (kind: ProviderKind) => resolveMainModel({
    forcedKind: kind,
    configuredKind: kind,
    settingsModel: "",
    ...(explicitModel !== undefined ? { explicitModel } : {}),
    ...(explicitCtxWindow !== undefined ? { explicitCtxWindow } : {}),
  });
  const forced = providerKindFromEnv(flagProvider ?? process.env.M0A_PROVIDER);
  if (forced === "demo") {
    // demo 是预录剧本、不拨号。显式点名了模型却落到 demo = 静默把用户的意图换掉，
    // 与 resolveMainModel 里 requestModel 对 demo 的拒绝同一条纪律。
    if (explicitModel !== undefined) {
      throw new UsageError(`--model ${explicitModel} 与预录剧本档不匹配（不拨号、不选模型）`);
    }
    return { kind: "demo" };
  }
  if (forced === undefined) {
    // 没显式给：谁配了 key 就用谁。一个都没配 ⇒ **报错退出**，不静默换一家、也不静默回落预录剧本。
    //
    // 顺序：**内置家在前、自定义家在后**。理由不是偏好，是稳定：内置那四家的先后是一份写死的
    // 产品裁决（见注释上文的「否则加一个 provider 就静默改默认」），把自定义家插进去会让老用户
    // 的默认通道因为他新加了一个 provider 而改变。自定义家之间按**配置文件里的书写顺序**，可预期。
    for (const kind of PROVIDER_IDS) {
      const envName = envKeyOf(kind);
      if (envName !== null && (process.env[envName] ?? "").trim() !== "") {
        return forward(kind);
      }
    }
    for (const custom of installedCustomProviders()) {
      const value = (process.env[custom.keyEnvName] ?? "").trim();
      if (value !== "") return forward(custom.id);
    }
    const names = PROVIDER_IDS
      .map((k) => envKeyOf(k))
      .filter((n): n is string => n !== null)
      .join(" / ");
    const custom = installedCustomProviders();
    const customHint =
      "  DeepSeek（V4.1 Flash）：export DEEPSEEK_API_KEY=<你的 key>（缺省模型 deepseek-flash）\n" +
      (custom.length > 0
        ? `  你已声明自定义 provider：${custom.map((p) => `${p.id}（需要 ${p.keyEnvName}）`).join("、")}\n`
        : "");
    throw new ConfigError(
      `没有配置任何 provider 的 API key（查过：${names}${custom.length > 0 ? `，以及自定义家的 ${custom.map((p) => p.keyEnvName).join(" / ")}` : ""}）。\n` +
        "  设一个再跑，例如：export CAIRN_API_KEY=<你的 key>\n" +
        customHint +
        "  想接一家自己的（不改源码）：写 .agent/providers.json，或在设置页里填地址与钥匙\n"
    );
  }
  return forward(forced);
}

// ---- 事件 → stdout 渲染器（全仓第一份；worker-report 是判决逻辑不是渲染器）----

const DIM = "\x1b[2m";
const BOLD = "\x1b[1m";
const RED = "\x1b[31m";
const GREEN = "\x1b[32m";
const YELLOW = "\x1b[33m";
const RESET = "\x1b[0m";
const color = process.stdout.isTTY === true && process.env.NO_COLOR === undefined;

function paint(code: string, text: string): string {
  return color ? code + text + RESET : text;
}

export function renderEvent(e: AgentEvent): string | null {
  switch (e.type) {
    case "assistant_message":
      return e.content === "" ? null : paint(BOLD, e.content);
    case "tool_call":
      return paint(DIM, `  ⚙ ${e.name} ${argsDigest(e.args)}`);
    case "tool_result": {
      // worker diff 借 tool_result 落地，output 是 `[diff] vN …## stat ## patch` **整块**。
      // 走首行压缩的话 patch 一行都不剩——看不见的 diff 等于没有审查面。
      // 判定：第 245 页起收据 callId 走 spawnCallId（回执合并语义），旧的 `diff-` 前缀只在
      // 兜底支成立 ⇒ 曾经的 `startsWith("diff-")` 在主干路径上**从来匹配不到**（2026-10-01
      // M8 增量实测）。现在用生产端有意埋的 `[diff] v` 标记（两侧同标记有棘轮钉着）。
      // patch 上游已截断在 32KB 且 redactSecrets 脱敏过，这里整块打是安全的。
      if (isWorkerDiffReceipt(e)) return e.output;
      const head = e.ok ? paint(GREEN, "  ✓") : paint(RED, "  ✗");
      const gate = e.gate === undefined ? "" : paint(DIM, ` [${e.gate.verdict}]`);
      return `${head}${gate} ${firstLine(e.output)}`;
    }
    case "verify_result":
      return e.ok
        ? paint(GREEN, `  ✓ 验证通过（第 ${String(e.attempt)}/${String(e.maxAttempts)} 次）`)
        : paint(RED, `  ✗ 验证失败（第 ${String(e.attempt)}/${String(e.maxAttempts)} 次）`);
    case "security_report":
      return paint(YELLOW, `  ⚑ 安全报告：${String((e as { bySeverity?: Record<string, number> }).bySeverity?.high ?? 0)} 项高危`);
    case "error":
      return paint(RED, `  ✗ 第 ${String(e.step ?? 0)} 轮出错：${e.message}`);
    case "turn_truncated":
      return paint(YELLOW, "  ⚠ 本轮输出被截断");
    case "usage":
      return paint(DIM, `  · tokens in=${String(e.inputTokens)} out=${String(e.outputTokens)}`);
    // ---- worker 生命周期：用户看不见 worker，就等于没发生过多 agent 编排 ----
    case "agent_spawned":
      return paint(DIM, `  ◆ 派出 ${e.agent_id}（${e.mode} 档 ${e.permission_mode}）${firstLine(e.task)}`);
    case "agent_status": {
      const tone = e.status === "done" ? GREEN : e.status === "failed" || e.status === "cancelled" ? RED : DIM;
      return paint(tone, `  · ${e.agent_id} → ${e.status}${e.reason === undefined ? "" : `（${firstLine(e.reason, 80)}）`}`);
    }
    case "agent_message":
      // report 是 worker 交给父上下文的结论，值得整块；progress 是过程，压首行。
      return e.kind === "report"
        ? `\n${paint(BOLD, `[${e.agent_id}]`)} ${e.text}`
        : paint(DIM, `  [${e.agent_id}] ${firstLine(e.text)}`);
    case "agent_result": {
      const files = e.artifacts.files_changed ?? [];
      const cost = e.artifacts.spent_usd;
      const tail = [
        files.length > 0 ? `改 ${String(files.length)} 个文件` : "未改文件",
        e.artifacts.verified === undefined ? "" : `证据 ${e.artifacts.verified}`,
        cost === undefined ? "" : `$${cost.toFixed(4)}`,
      ].filter((s) => s !== "");
      const head = e.status === "done" ? paint(GREEN, "  ✓") : paint(RED, "  ✗");
      return `${head} ${e.agent_id} ${tail.join(" · ")}\n${paint(DIM, "    " + firstLine(e.summary, 160))}`;
    }
    case "impact_report": {
      const up = e.up.length;
      // 波及半径 0 是最该看见的那一档（「改这个文件没人调用」），别让它缩成一个空列表。
      const reach = up === 0 ? "无跨文件调用点" : `波及 ${String(up)} 处调用点`;
      return paint(DIM, `  ↔ ${e.file}：${reach}${e.truncated ? "（已截断）" : ""}`);
    }
    case "goal_set":
      return paint(DIM, `  ◎ 目标已设：${firstLine(e.objective)}（上限 ${String(e.max_turns)} 轮${e.max_usd > 0 ? ` / $${String(e.max_usd)}` : ""}）`);
    case "goal_stopped":
      return paint(YELLOW, `  ⏹ 目标停止（第 ${String(e.turn)} 轮，证据 ${e.evidence}）：${e.reason}`);
    default:
      return null; // 其余事件类型不进 stdout（它们在 JSONL 里，需要时 replay）
  }
}

// AskGate.notify 是**同步**回调，不能 await；这里把问题打出去、把读行挂起，
// 拿到答案再 decide()——decide 本来就是为「外部结算」准备的。
//
// 走 `handleAgentRun` 之后，那道门是 agent-runner 自己的 `appAskGate`（handleAgentRun 不收
// askGate 参数），所以决议入口也换成它导出的 `handleAgentDecide`——**同一块审批面**，
// 不在 CLI 另造一个 AskGate 实例（那样就是两扇门，模型问的那道和人能答的那道会分叉）。
//
// 三条不能省的守卫：
//  ① 没人能答（非 TTY / 管道 / CI）时当场拒，不等 60s 超时（见调用处 `unattended` 那段）。
//  ② rl.question 在 rl 已 close 时**抛异常**（Node 的 readline 不返回错误码，直接 throw）。
//     这个 throw 会从 notify 一路冒到工具执行里，被 loop 记成「工具失败：readline was closed」
//     ——一次没人应答的审批，伪装成模型写盘失败。必须吞掉并转成拒绝。
//     （`rl.closed` 运行时存在但不在 @types/node 的 Interface 上，所以自己跟踪。）
/** 审批门/方案门的输入→决议映射（纯函数，业主 2026-11-07 裁决：回车=拒绝）。
 *  旧形状 `a !== "n"` 把空回车和一切打错的字都当批准——默认不安全（误触放行写操作）。
 *  三档：y/yes ⇒ 批准一次；a/all ⇒ 批准 + 本会话内同类；其余（含空回车）⇒ 拒绝。 */
export function approvalDecisionFor(answer: string): { approved: boolean; scope: "once" | "session_kind" } {
  const a = answer.trim().toLowerCase();
  if (a === "a" || a === "all") return { approved: true, scope: "session_kind" };
  if (a === "y" || a === "yes") return { approved: true, scope: "once" };
  return { approved: false, scope: "once" };
}

function promptForApproval(
  rl: ReturnType<typeof createInterface>,
  isClosed: () => boolean,
  req: AskRequest,
): void {
  const risk = req.risk === undefined ? "" : ` 风险=${req.risk}`;
  const why = req.riskReasons === undefined || req.riskReasons.length === 0 ? "" : `\n  理由：${req.riskReasons.join("；")}`;
  try {
    rl.question(
      `\n${color ? YELLOW : ""}批准？${color ? RESET : ""} ${req.tool} ${argsDigest(req.args)}${risk}${why}\n` +
      `  [y] 批准一次  [a] 本会话内同类批准  [n] 拒绝（回车=拒绝） > `,
      (answer) => {
        const { approved, scope } = approvalDecisionFor(answer);
        const ok = handleAgentDecide(req.askId, approved, scope);
        // 迟到的输入必须出声（与 submitClarify 的「无人等待」同一纪律）：交互审批 60s 无响应已
        // 按拒绝收束（AskGate 缺省超时），用户对着死卡打 y 却毫无反馈 = 最难查的一类静默。
        // 60s 超时本身是业主 2026-11-07 裁决定案：维持按拒绝收束（与 clarify/plan 无限等的不对称接受）。
        if (!ok) process.stderr.write(paint(YELLOW, "[cairn] 该审批已超时或已被处理（默认 60s 无响应按拒绝收束），本次输入未生效\n"));
        if (!isClosed()) rl.prompt();
      },
    );
  } catch {
    process.stderr.write(paint(YELLOW, `[cairn] 拒绝 ${req.tool}：stdin 已关闭，交互审批不可用\n`));
    handleAgentDecide(req.askId, false);
  }
}

// 方案门（propose_plan）是**唯一有强制力的门**，但它不走 AskGate：挂在 PlanGate 上，
// 决议入口是 agent-runner 导出的 handlePlanDecide。桌面层被删后没人调那个入口，
// 于是模型一提交方案，propose_plan 就卡在 `await waiting`（src/tools/propose_plan.ts:71）
// 永久悬挂——进程以「unsettled top-level await」退出，文件一个字节没动。
//
// 无人能答时**当场拒，不等那个 60s 看门狗**：看门狗只在 opts.unattended 时才接上
// （agent-runner.ts:1512），而 CLI 刻意不把「stdin 非 TTY」透成 unattended
// （见下面 unattended 那段——那是另一件事）。所以非交互时这扇门**无超时**，等就是挂死。
// 当场拒还能让模型拿到 tool_result「方案被拒绝：请修订后重新提交」，
// 于是这一轮是**可恢复**的失败，而不是整轮蒸发。
function decidePlan(approved: boolean, callId: string): void {
  // handlePlanDecide 是 async（决议要经会话管线落盘），调用点却都在同步回调里。
  // fire-and-forget 没问题——propose_plan 挂的是 waitApproval，decide 只是解挂它。
  // 但落盘那一 await 可能抛，而没人接的 promise 拒绝会直接打崩进程。
  // 迟到的决议（run 已推进/中止 ⇒ settle false）同样要出声——静默吞掉 = 用户对着死卡打字没反馈。
  handlePlanDecide(approved, callId)
    .then((ok) => {
      if (!ok) process.stderr.write(paint(YELLOW, "[cairn] 该方案卡已失效或已被处理（会话已推进/中止），本次输入未生效\n"));
    })
    .catch((err: unknown) => {
      process.stderr.write(paint(RED, `[cairn] 方案决议落盘失败：${err instanceof Error ? err.message : String(err)}\n`));
    });
}

/** 方案门在 CLI 上该给出什么决议（纯函数，可单测）。
 *
 *  为什么把这一格抽成纯函数：缺陷原本埋在 `promptForPlan` 的分支里，而那个函数要真的起一次
 *  provider、模型真的提方案才走得到——离线判卷跑不到，于是它一直没被测过。
 *  抽出来之后判据可以逐格穷举；**装配**仍由真模型实测背书
 *  （2026-10-01：12 个 bug 的长任务靶子，修复前 0 次写／9 轮退出／12 个 bug 全废，
 *   修复后 12 次写／方案 1 次批准／12-12 全修 + verify 通过／35 秒）。
 *
 *  三档语义：
 *   · `auto` —— 命令行显式授权（README：auto 必须点名，不是缺省）⇒ 当场批准；
 *   · 交互终端 —— 问人（"ask"，调用方走 rl.question）；
 *   · 管道/CI 且非 auto —— fail-closed 拒绝（"reject"）。 */
export function planDecisionFor(input: { mode: PermissionMode; ask: boolean }): "approve" | "ask" | "reject" {
  if (input.mode === "auto" || input.mode === "full-access") return "approve";
  return input.ask ? "ask" : "reject";
}

function promptForPlan(
  rl: ReturnType<typeof createInterface>,
  isClosed: () => boolean,
  plan: PlanProposal,
  callId: string,
  ask: boolean,
  mode: PermissionMode,
): void {
  const files = plan.files.map((f) => `    ${f.action}  ${f.path}  ${f.summary}`).join("\n");
  const header = `\n${color ? YELLOW : ""}方案待批${color ? RESET : ""}：${plan.goal}\n${files}\n`;
  const decision = planDecisionFor({ mode, ask });
  if (decision === "approve") {
    /* `--mode auto` 是用户在命令行上**显式给的**授权。既然整轮写操作都已获授权，
     *  方案门再按「没人能答 ⇒ 拒」收束就自相矛盾：模型提交方案 → 当场被拒 → 写禁不解除
     *  → 连读工具都进不去，最后什么都没做成。
     *  2026-09-29 实测：管道里 `--mode auto` 建一个 hello.txt，两次方案被自动拒、约 32k token 白烧，
     *  模型还反过来建议用户「去 git 面板点批准」——而 core-only 树里没有那个面板。
     *  2026-10-01 复现（12 个独立 bug 的长任务靶子）：auto 档下 **写操作 0 次**、9 轮退出、
     *  12 个 bug 一个都没修。这条不是"体验问题"，是**任务直接做不成**。
     *  批准时把「依据是命令行授权、不是有人看过了」印出来，免得把策略放行读成人工审阅。 */
    process.stderr.write(paint(YELLOW, `${header}  --mode auto：按命令行授权自动批准方案（无人审阅，写禁即解除）\n`));
    decidePlan(true, callId);
    return;
  }
  if (decision === "reject") {
    process.stderr.write(paint(YELLOW, `${header}  stdin 非交互（管道 / CI / --unattended）——按 fail-closed 拒绝，模型可修订后重新提交；全自动请显式 --mode auto\n`));
    decidePlan(false, callId);
    return;
  }
  try {
    rl.question(`${header}  [y] 批准  [n] 拒绝（回车=拒绝） > `, (answer) => {
      // 业主 2026-11-07 裁决：回车=拒绝，与审批门同一份映射（approvalDecisionFor）。
      decidePlan(approvalDecisionFor(answer).approved, callId);
      if (!isClosed()) rl.prompt();
    });
  } catch {
    // 与 promptForApproval 同一个坑：rl 已 close 时 question 直接 throw，
    // 不吞掉就会冒进工具执行，被 loop 记成「工具失败」——一次没人应答的方案审批，
    // 在日志里伪装成模型写盘失败。
    process.stderr.write(paint(YELLOW, "[cairn] 拒绝方案：stdin 已关闭，交互审批不可用\n"));
    decidePlan(false, callId);
  }
}

// 澄清门（clarify）与方案门同一个坑：等的是 ClarifyGate.submit，而那个入口
// 同样只被删掉的桌面层调过。它排在方案门**前面**，所以只接方案门的话，
// 模型一发问就照样永久悬挂——那扇接好的门根本走不到。
//
// 两扇门的 fail-closed 形状**刻意不同**：
//   方案门 = 审批。有人能答就问，没人能答就拒（拒了写禁不解除，模型必须重提）。
//   澄清门 = 要信息。ClarifyGate 只有 submit 没有 reject，唯一的负向出口是 abort/超时，
//            而那个 signal 归 run 自己的 AbortController，CLI 拿不到。
//            硬凑「拒绝」只能去 abort 整轮，那是拿一个提问把整轮杀掉。
//   所以这里提交**空答案**={}：它不是批准，也不解除任何门（写禁只由 propose_plan 的
//   markPlanProposed 落下，全仓唯一生产调用者），只是如实告诉模型「没人答，自己拿主意」。
//   编造答案才是这里唯一真正危险的事，而空 map 恰好是最不编造的那一种。
function submitClarify(callId: string, answers: ClarifyAnswerMap): void {
  const ok = handleClarifySubmit(callId, answers);
  if (!ok) {
    process.stderr.write(paint(YELLOW, `[cairn] 澄清 ${callId} 无人等待（run 已推进），提交丢弃\n`));
  }
}

/** 答卷解析：命中选项序号取该 label；多选吃逗号分隔的多个序号；其余一律当自由补充文本。
 *  空输入 = 这题不答（不进 map）——把「没答」和「答了空」分开，别替人编。 */
function parseClarifyAnswer(question: ClarifyQuestion, raw: string): string | string[] {
  const pick = (token: string): string | undefined => {
    const n = Number(token);
    const opts = question.options;
    if (!Number.isInteger(n) || n < 1 || !opts || n > opts.length) return undefined;
    return opts[n - 1]?.label;
  };
  const text = raw.trim();
  if (text === "") return "";
  if (question.multiSelect) {
    const labels = text.split(/[,，\s]+/).map(pick).filter((l): l is string => l !== undefined);
    return labels.length > 0 ? labels : text;
  }
  return pick(text) ?? text;
}

function promptForClarify(
  rl: ReturnType<typeof createInterface>,
  isClosed: () => boolean,
  questions: ClarifyQuestion[],
  callId: string,
  ask: boolean,
): void {
  const body = questions
    .map((q, i) => {
      const opts = (q.options ?? [])
        .map((o, j) => `      [${String(j + 1)}] ${o.label}${o.description === undefined ? "" : ` — ${o.description}`}`)
        .join("\n");
      return `    ${String(i + 1)}. ${q.question}${opts === "" ? "" : "\n" + opts}`;
    })
    .join("\n");
  const header = `\n${color ? YELLOW : ""}模型要澄清${color ? RESET : ""}：\n${body}\n`;
  if (!ask) {
    process.stderr.write(paint(YELLOW, `${header}  stdin 非交互（管道 / CI / --unattended）——提交空答案，模型须自行拿主意；写禁仍由方案门把关\n`));
    submitClarify(callId, {});
    return;
  }
  const pending = [...questions];
  const answers: ClarifyAnswerMap = {};
  const askNext = (): void => {
    const q = pending.shift();
    if (q === undefined) {
      submitClarify(callId, answers);
      return;
    }
    try {
      rl.question(`${header}  ${q.question}\n  > `, (answer) => {
        const parsed = parseClarifyAnswer(q, answer);
        if (parsed !== "") answers[q.question] = parsed;
        if (!isClosed()) askNext();
      });
    } catch {
      process.stderr.write(paint(YELLOW, "[cairn] 澄清提交空答案：stdin 已关闭，交互提问不可用\n"));
      submitClarify(callId, answers);
    }
  };
  askNext();
}

/** 一行问答（promise 化的 rl.question；rl 已关时返回 null——与既有 prompt 同一条守卫口径）。 */
function askLine(rl: ReturnType<typeof createInterface>, isClosed: () => boolean, prompt: string): Promise<string | null> {
  return new Promise((settle) => {
    if (isClosed()) {
      settle(null);
      return;
    }
    try {
      rl.question(prompt, (answer) => settle(answer));
    } catch {
      settle(null);
    }
  });
}

/** M8 增量：跑完后的 worker diff **逐文件审阅**（只在交互 TTY 里弹——合并永远是人决定的事，
 *  无人值守里不自动发生）。三个决策落点都走既有协议：全要 → merge 卡；全拒 → reject 卡；
 *  子集 → 先把被拒文件在 worktree 里还原（`applyReverts`），再发 merge 卡（payload 记下两侧清单，
 *  进事件流审计）。**还原失败/需人工时不发卡**——绝不把用户明确拒绝的文件混进合并。
 *  合并不成/跳过时把现场（worktree、分支）与手工命令打出来：合并塔随本进程退出失效，
 *  这句话不说，"保留了"就只是一个动词。 */
async function reviewWorkerDiffs(
  rl: ReturnType<typeof createInterface>,
  isClosed: () => boolean,
  opts: Options,
): Promise<void> {
  const events = await replay(opts.logPath).catch(() => [] as AgentEvent[]);
  const cands = reviewCandidates(events);
  if (cands.length === 0) return;
  const tty = process.stdin.isTTY === true;
  for (const c of cands) {
    const st = spawnSync("git", ["-C", c.worktree, "status", "--porcelain", "-z"], { encoding: "utf8" });
    if (st.status !== 0) {
      process.stdout.write(paint(DIM, `\n[cairn] worker ${c.agentId}：worktree 已不在（${c.worktree}）——跳过审阅\n`));
      continue;
    }
    const files = parsePorcelainZ(st.stdout ?? "");
    if (files.length === 0) continue;
    const manualHint = (): void => {
      const branch = spawnSync("git", ["-C", c.worktree, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8" }).stdout?.trim() ?? "?";
      process.stdout.write(
        paint(
          DIM,
          `  现场保留：worktree ${c.worktree}（未提交改动在里面）、分支 ${branch}；\n` +
            `  人工合并：git -C "${c.worktree}" add -A && git -C "${c.worktree}" commit -m "worker ${c.agentId}" && git merge --no-ff ${branch}\n`,
        ),
      );
    };
    if (!tty) {
      process.stdout.write(
        paint(YELLOW, `\n[cairn] 有 1 份待合并的 worker diff（${c.agentId}，${String(files.length)} 个文件）——非交互不弹审阅（合并永远是人决定的事）。\n`),
      );
      manualHint();
      continue;
    }
    const ns = spawnSync("git", ["-C", c.worktree, "diff", "--numstat"], { encoding: "utf8" });
    const counts = new Map<string, string>();
    for (const line of (ns.stdout ?? "").split("\n")) {
      const [a, r, ...rest] = line.split("\t");
      const p = rest.join("\t");
      if (p !== "") counts.set(p, ` +${a ?? "?"} −${r ?? "?"}`);
    }
    process.stdout.write(`\n[cairn] 待审阅：worker ${c.agentId}（${firstLine(c.task, 80)}）\n`);
    files.forEach((f, i) => {
      const label = f.code.includes("?") || f.code.startsWith("A") ? "新增" : f.code.includes("D") ? "删除" : "修改";
      const from = f.from !== undefined ? `（改名自 ${f.from}）` : "";
      process.stdout.write(paint(DIM, `  ${String(i + 1)}) ${label} ${f.path}${counts.get(f.path) ?? ""}${from}\n`));
    });
    let sel: Selection | null = null;
    for (let attempt = 0; attempt < 3 && sel === null; attempt += 1) {
      const answer = await askLine(
        rl,
        isClosed,
        "怎么处理？[a] 全部合并 / [r] 全部拒绝（worktree 删除，未提交改动一并消失）/ [1,3,…] 只合并这些（其余在 worktree 还原）/ 回车跳过 > ",
      );
      if (answer === null) return;
      const parsed = parseSelection(answer, files.length);
      if (parsed === null) {
        process.stdout.write(paint(DIM, `  跳过 ${c.agentId}：\n`));
        manualHint();
        break;
      }
      if ("error" in parsed) {
        process.stdout.write(paint(YELLOW, `  ${parsed.error}\n`));
        continue;
      }
      sel = parsed;
    }
    if (sel === null) continue;
    const rejectedPaths = sel.rejected.map((n) => files[n - 1]!.path);
    const acceptedPaths = sel.accepted.map((n) => files[n - 1]!.path);
    if (rejectedPaths.length > 0) {
      const r = applyReverts(c.worktree, revertPlan(files, rejectedPaths));
      for (const f of r.failed) process.stderr.write(paint(RED, `  [还原失败] ${f.path}：${f.error}\n`));
      for (const m of r.manual) process.stderr.write(paint(YELLOW, `  [需人工] ${m.path}：${m.why}\n`));
      if (r.failed.length > 0 || r.manual.length > 0) {
        process.stdout.write(paint(RED, `  未发合并卡：被拒文件没能全部还原（拒绝的绝不混进合并）。\n`));
        manualHint();
        continue;
      }
      process.stdout.write(paint(DIM, `  已还原被拒文件 ${String(r.done.length)} 个：${r.done.join("、")}\n`));
    }
    const action = reviewActionFor(sel);
    const res = await handleCardAction({
      cardId: "cli-review-" + c.agentId,
      sourceEventId: c.resultEventIndex,
      cardType: "diff",
      action,
      targetAgentId: c.agentId,
      payload: { via: "cli-review", accepted_files: acceptedPaths, rejected_files: rejectedPaths },
    });
    process.stdout.write(
      res.ok
        ? paint(GREEN, `  ✓ ${action === "merge" ? "已合并" : "已拒绝"} ${c.agentId}（accepted ${String(acceptedPaths.length)} / rejected ${String(rejectedPaths.length)}）\n`)
        : paint(RED, `  ✗ ${action} 失败：${res.error ?? "未知"}\n`),
    );
  }
}

// ---- 主流程 ----

function printHelp(): void {
  process.stdout.write(`Cairn —— 可重放的 agent harness（core-only）

用法：
  cairn <任务描述>                  在当前工作区跑一轮
  cairn --workspace <目录> <任务>   在指定工作区跑一轮
  cairn --session <id> <任务>       接着已有会话跑（不抹掉之前的转录）
  cairn --session <id> --compact    手动压缩那条会话后退出
  cairn --fork <id> --from <n> <任务>  分叉：保留前 n 轮（含），新任务作为第 n+1 轮跑在**新会话** <id>-f<n> 上
  cairn --replay <id>               只读回放这条会话的决策链（不跑模型）
  cairn --sessions                  列出当前工作区的会话（id / 标题 / 行数 / 时间 / 会话级模型）

选项：
  --mode <档>          read-only | default | guided | auto | full-access（默认 default = 逐次审批）
  --provider <哪家>    glm | openai | anthropic | gemini | deepseek（默认：按已配置的 key 推断）
  --model <模型名>     自由档位：直接点名线上模型（如 stealth/space-bunny-alpha），不进档位表
  --ctx-window <n>     只配 --model：申报该模型的真实上下文窗口（token 数）。
                       缺省取档位表里最小的那个，对更小的模型是高估 ⇒ 撞远端 400。
                       指向小窗/网关模型时请显式给。
  --session <id>       接着这条会话跑（缺省新开一条 cli-<时间戳>）
  --message <任务>     与位置参数等价（给包装脚本用）；也可写 --message=<任务>，值可带前导 --
  --fork <id>          分叉源会话（配合 --from）：原会话只读、新会话 <id>-f<n>，事件溯源本来就是这么设计的
  --from <n>           保留前 n 轮（含）再分叉；「轮」以 user_message 为界
  --replay <id>        回放决策链（每行一条事件、带 gate 判定与验证结果）后退出，不跑模型、不改日志
  --sessions           只读列出当前工作区的会话（id / 标题 / 行数 / 时间 / 会话级 model/thinking）后退出
  --goal "<目标>"       给这条会话设目标：一轮收束后按判据自动续跑，不达标就再来一轮
  --serve               常驻调度模式：启动定时任务调度器（tick 60s，补跑 7 天），不跑单次会话
  --max-turns <n>      目标轮次上限（配 --goal）
  --max-usd <n>        目标花费上限 USD（配 --goal；表里查不到价的模型上这道闸会明写自己没生效）
  --compact            用摘要模型压缩 --session 那条会话后退出（需 CAIRN_API_KEY：不配就 fail-closed 拒，不静默截断）
  --log <路径>         事件日志落盘位置（与 --goal / --session 互斥，见下）
  --unattended         无人值守：一切审批 fail-closed 拒绝（不给交互门）
  --auto-verify        收束前补一拍验证（模型没自调 verify 时）
  --quality            质量档，写盘后必须通过验证才能成功收束
  --profile <档>       内核档位 lean|standard|deep：步数帽/思考档/返修开关/压缩触发线成组切换
                       缺省按任务形状自动选；选定结果写进运行时面指纹，回放时可点名
  --delivery-repair    交付断言落红后再要一轮补做（幽灵文件 / 空输出；缺省关）
  --bandit             本会话开「路由 bandit」：每轮可能换模型档位，改花钱行为（--no-bandit 显式关；都不给=按设置）
  --cascade            本会话开「级联升档」：客观判据不过时升一档重跑，多花一遍钱（--no-cascade 显式关；都不给=按设置）
  --version            打印版本（cairn <version>）后退出
  --doctor             环境自检（Node/凭据在位/沙箱/工作区可写；不回显密钥值）后退出
  --plugins            列出插件与 skill 的发现面（扫了哪几顶根、每支的信任状态、信任表在哪）后退出
  --trust-plugin <名>  批准上面列出的那一条（决议按「绝对路径@内容指纹」记账，内容改了要重批）
  --decline-plugin <名> 拒绝它；与 --trust-plugin 同时给 = 用法错，不让后一枚悄悄赢
                       三条都不跑模型、不落会话，也不要求 CAIRN_API_KEY
  --bot <id>           定向派发到已登记的 Bot（带模型锁/工具白名单/预算/独立记忆；需本机有登记）
  --team <id>          定向派发到已登记的 Team（与 --bot 互斥）
  --request-id <key>   ADR 0005 幂等键：同一 key 重复提交不会重复执行（缺省随机一次）
  --discover <地址>    问一次「这家有哪些模型」，再用模型目录把窗口/价格补上，
                       打印一份可粘贴的 .agent/providers.json（探测默认关，只有这条命令会发请求）
                       配合：--key-env <变量名>（默认由地址推）｜--protocol openai|anthropic|gemini
                             --model <名字>（只挑一条）｜--provider-name <id>｜--allow-local｜--json
  -h, --help           本帮助
  --                   之后的 token 一律按位置参数（任务以 - 或 -- 开头时用：
                       cairn --provider deepseek -- "--以破折号开头的任务"）
  取值型旗标也可写 --flag=value（值以 - 开头时只有这一种写法：--message=--差量）

退出码：0 成功 / 1 跑完但失败 / 2 用法错

provider 的 key 从环境变量读（见 README）。缺 key 会明确报错退出，不会静默换一家。
--log 把日志写到任意路径，代价是这条 run 不再是会话（目标挂不上去、既有会话也接不上），
所以它与 --goal / --session 互斥。
`);
}

/** `--discover <baseURL>`：问一句「这家有哪些模型」，再用目录把窗口/价补上，最后打印可粘贴的配置。
 *
 *  为什么值得做成命令而不是只在界面里做：接一家自己的模型最费力的一步是**把参数填对**
 *  （窗口填大了会撞远端 400、价填假了美元闸就悄悄失效）。命令行里跑一次就能拿到一份填好的配置，
 *  比在表单里逐个猜要快。桌面表单（S7）会把同一套逻辑包成界面。
 *
 *  三段式在这里各就各位：① 探测拿清单（本函数第一跳，显式 opt-in）② 目录补参数（catalog）
 *  ③ 剩下的缺口**打印出来交给用户**（绝不填假数）。 */
async function runDiscover(req: DiscoverRequest, workspace: string): Promise<number> {
  const protocol: DiscoveryProtocol = req.protocol ?? "openai";
  const suggested = suggestProviderId(req.baseURL);
  const providerId = req.providerId ?? suggested.id;
  const keyEnv = req.keyEnv ?? suggestApiKeyEnv(providerId);

  process.stdout.write(paint(BOLD, `模型清单：${req.baseURL}\n`));
  process.stdout.write(paint(DIM, `  协议 ${protocol}｜provider id ${providerId}｜鉴权读环境变量 ${keyEnv} 的值（命令行不收 key 本身）\n`));
  if (suggested.note !== undefined && req.providerId === null) {
    process.stdout.write(paint(YELLOW, `  ⚠️ ${suggested.note}\n`));
  }

  const found = await discoverModels({
    baseURL: req.baseURL,
    protocol,
    keyEnv,
    env: process.env,
    ...(req.allowLocal ? { allowLocalEndpoint: true } : {}),
  });
  if (!found.ok) {
    const usageLevel = found.reason === "bad-url" || found.reason === "insecure-endpoint" || found.reason === "no-key";
    process.stderr.write(paint(RED, `[cairn] 探测失败（${found.reason}）：${found.message}\n`));
    if (!usageLevel) {
      process.stderr.write(
        paint(DIM, "  这家可能没有 /models 端点（自建网关很常见）。可以跳过探测，直接手写 .agent/providers.json。\n"),
      );
    }
    return usageLevel ? EXIT_USAGE : EXIT_FAILED;
  }

  process.stdout.write(paint(GREEN, `  ✓ 上游回 ${String(found.models.length)} 条模型（${found.requestURL}）\n`));

  // 目录：联网时顺手更新（用户已明确选了这个口径：带一份快照 + 联网刷新）。读数来源必须显示出来。
  const readout = await loadCatalog({ refresh: "auto" });
  const catalogLine =
    `  目录：${readout.origin === "live" ? "刚拉到的" : readout.origin === "cache" ? "本地缓存" : "内置快照"}` +
    (readout.generatedAt !== undefined ? `（生成于 ${readout.generatedAt}）` : "");
  process.stdout.write(paint(DIM, catalogLine + "\n"));
  if (readout.note !== undefined) process.stdout.write(paint(YELLOW, `  ⚠️ 目录：${readout.note}\n`));

  const merged = mergeDiscoveredWithCatalog({
    models: found.models,
    catalog: readout.catalog,
    baseURL: req.baseURL,
    ...(req.model !== null ? { only: req.model } : {}),
  });
  if (req.model !== null && merged.rows.length === 0) {
    process.stderr.write(paint(RED, `[cairn] 上游清单里没有这条模型：${req.model}\n`));
    return EXIT_USAGE;
  }
  if (merged.matchedProviderId !== undefined) {
    process.stdout.write(paint(DIM, `  目录认出了这家：${merged.matchedProviderId}（${merged.matchedKind ?? "exact"}）\n`));
  }

  const draft = buildProviderDraft({
    providerId,
    label: req.label ?? providerId,
    protocol,
    baseURL: req.baseURL,
    apiKeyEnv: keyEnv,
    models: merged.rows,
  });

  if (req.json) {
    process.stdout.write(
      JSON.stringify(
        {
          providerId,
          protocol,
          baseURL: req.baseURL,
          apiKeyEnv: keyEnv,
          catalogOrigin: readout.origin,
          models: merged.rows,
          truncated: merged.truncated,
          missing: draft.missing,
          warnings: draft.warnings,
        },
        null,
        2,
      ) + "\n",
    );
    return EXIT_OK;
  }

  process.stdout.write(renderDiscoveredRows(merged.rows));
  if (merged.truncated > 0) {
    process.stdout.write(paint(DIM, `  …另有 ${String(merged.truncated)} 条未列出（表格只放参数最全的 20 条；要别的用 --model <名字>）\n`));
  }
  for (const warning of draft.warnings) process.stdout.write(paint(YELLOW, `  ⚠️ ${warning}\n`));
  if (draft.missing.length > 0) {
    process.stdout.write(paint(DIM, `  这几项目录也查不到，得你自己填：${draft.missing.join(" / ")}\n`));
  }

  process.stdout.write("\n" + paint(BOLD, `这一段可以存成 ${join(workspace, ".agent", "providers.json")}\n`));
  process.stdout.write(paint(DIM, "（本命令只打印、不动你的文件；文件已存在的话把这一项加进 providers 数组）\n\n"));
  process.stdout.write(wrapProvidersFile([draft.json]));
  process.stdout.write(
    "\n" +
      paint(DIM, `接下来：export ${keyEnv}=<你的 key>，然后 cairn --provider ${providerId} "你的任务"\n`),
  );
  return EXIT_OK;
}

/** 探测结果的表格：终端里能扫，缺项一眼看得出空在哪。 */
function renderDiscoveredRows(rows: readonly DiscoveredRow[]): string {
  const width = Math.min(44, Math.max(12, ...rows.map((r) => r.id.length)));
  const head =
    "  " + "模型".padEnd(width) + "窗口".padStart(10) + "  输入/输出价(USD/百万)".padEnd(24) + "推理".padEnd(6) + "来源";
  const lines = [paint(DIM, head)];
  for (const r of rows) {
    const price =
      r.price === undefined
        ? "—"
        : `${r.price.inputPerMTok ?? "?"} / ${r.price.outputPerMTok ?? "?"}`;
    const reasoning = r.reasoningEfforts !== undefined && r.reasoningEfforts.length > 0 ? r.reasoningEfforts.join(",") : "—";
    const origin = r.origin === "both" ? "探测+目录" : r.origin === "discovery" ? "探测" : "目录";
    const id = r.id.length > width ? r.id.slice(0, width - 1) + "…" : r.id;
    lines.push("  " + id.padEnd(width) + String(r.contextWindow ?? "—").padStart(10) + "  " + price.padEnd(24) + reasoning.padEnd(6) + origin);
  }
  return lines.join("\n") + "\n";
}

/** `--plugins` 那一拍的取料层。两条不许漂的地方：扫面用的配置＝一次真 run 用的那一份
 *  （`pluginRuntimeOpts`，不在这里重拼 env 与路径），决议出口＝`PluginRuntime.trustDecide`
 *  （桌面面板点批准走的是同一个方法，本文件不碰 `TrustStore`）。文字全部由纯函数产，见 face 模块。 */
async function runPluginFace(req: PluginCliRequest, workspace: string): Promise<number> {
  const runtimeOpts = pluginRuntimeOpts(workspace);
  const rt = await PluginRuntime.load(runtimeOpts);
  try {
    const rows = pluginFaceRows(rt.manifest);
    const trustFile = trustFilePathOf(runtimeOpts);
    const trust = await readTrustCountsFile(trustFile);
    if (req.mode === "list") {
      process.stdout.write(pluginFaceText({
        workspace,
        roots: rt.manifest.roots ?? null,
        rows,
        pending: pendingPlugins(rt.manifest).length,
        trustFile,
        trust,
      }));
      return EXIT_OK;
    }
    const ok = await rt.trustDecide(req.name, req.trusted);
    process.stdout.write(pluginDecideText(req.name, req.trusted, ok, rows));
    return ok ? EXIT_OK : EXIT_FAILED;
  } finally {
    await rt.shutdown().catch(() => {});
  }
}

/** 会话目录可写性（不建目录）：只读挂载 / 他人所有的目录会让锁与事件都写不进去。
 *  不在这里报的话，用户看到的是「运行失败：EACCES … cli-….jsonl.lock」——一句没有出路的系统错误。 */
async function sessionDirWriteProblem(dir: string): Promise<string | null> {
  try {
    await access(dir, constants.W_OK);
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; // 还没建：后面的 mkdir 会建
    return error instanceof Error ? error.message : String(error);
  }
}

/** 工作区路径的**形状**校验（不建目录）。ENOENT = 还没建，放行给后面的 mkdir；
 *  其余错误（普通文件挡路 / 无权限 / 符号链接成环）都该以「工作区不可用」出现，
 *  而不是被 providers.json 的读取失败冒充成「配置有问题」。 */
async function workspacePathProblem(path: string): Promise<string | null> {
  try {
    const info = await stat(path);
    return info.isDirectory() ? null : "它是一个普通文件，不是目录";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    return error instanceof Error ? error.message : String(error);
  }
}

async function main(): Promise<number> {
  let opts: Options | "help" | "version" | "doctor";
  try {
    opts = parseArgs();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(paint(RED, `[cairn] ${msg}\n`));
    if (err instanceof UsageError) {
      process.stderr.write("[cairn] 用法：cairn <任务描述>（-h 看全部选项）\n");
    }
    return EXIT_USAGE;
  }
  if (opts === "help") {
    printHelp();
    return EXIT_OK;
  }
  if (opts === "version") {
    process.stdout.write(`cairn ${PKG_VERSION}\n`);
    return EXIT_OK;
  }
  // ---- 产品化 B1：`--doctor` 环境自检（不跑模型、不落日志）----  // 工作区只认写得对的 --workspace <值>，其余一律按 cwd——doctor 本身不该因为 argv 另有毛病而炸，
  // 所以不走 pick()（它对缺值抛 UsageError）。
  if (opts === "doctor") {
    const wsIdx = flagArgv.indexOf("--workspace");
    const wsFlag = wsIdx >= 0 ? flagArgv[wsIdx + 1] : undefined;
    const ws = wsFlag !== undefined && !wsFlag.startsWith("--") ? wsFlag : process.cwd();
    const report = await runDoctor(ws);
    process.stdout.write(renderDoctor(report));
    return report.exitCode;
  }

  const workspaceProblem = await workspacePathProblem(opts.workspace);
  if (workspaceProblem !== null) {
    process.stderr.write(paint(RED, `[cairn] 工作区路径不可用：${opts.workspace}（${workspaceProblem}）\n`));
    return EXIT_USAGE;
  }

  // ---- 第 438 页：`--plugins` 列发现面／`--trust-plugin`、`--decline-plugin` 落一条信任决议 ----
  // 与 --doctor 同族：不跑模型、不起沙箱、不落会话，所以排在 provider 解析之前（没配 key 的机器
  // 也要能看面、能决议——读路径被无关闸门挡住是这一族反复栽的那格）。
  if (opts.plugins !== null) return await runPluginFace(opts.plugins, opts.workspace);

  // ---- `--discover`：问一句「这家有哪些模型」+ 用目录补参数（不搭壳、不起沙箱、不落会话）----
  if (opts.discover !== null) {
    return await runDiscover(opts.discover, opts.workspace);
  }

  // ---- M8：`--replay` 只读日志打决策链（不搭壳、不起沙箱、不跑模型）----
  if (opts.replayId !== null) {
    const path = pathOf(join(opts.workspace, ".agent", "sessions"), opts.replayId);
    let events: AgentEvent[];
    try {
      events = await replay(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        process.stderr.write(paint(RED, `[cairn] 会话不存在：${opts.replayId}（看了 ${path}）\n`));
        return EXIT_FAILED;
      }
      process.stderr.write(paint(RED, `[cairn] 读日志失败：${err instanceof Error ? err.message : String(err)}\n`));
      return EXIT_FAILED;
    }
    // 指针分叉：显示序号不是 raw id。先打来源视图（每行属于哪个文件、哪个物理行），再回放有效历史。
    let provenance = "";
    const head = events[0];
    if (head !== undefined && head.type === "session_meta" && head.fork !== undefined) {
      try {
        const view = await readSessionView(
          { workspace: opts.workspace, sessionId: opts.replayId },
          join(opts.workspace, ".agent", "sessions"),
        );
        events = view.entries.map((entry) => entry.event);
        const rows = view.entries.map((entry, index) =>
          `#${String(index + 1)} = ${entry.ref.sessionId} 第 ${String(entry.ref.eventId)} 行${entry.inherited ? "（继承）" : ""}`);
        provenance = "[cairn] 来源视图（父前缀 + 本地；**显示序号 ≠ raw 行号**）：\n" + rows.join("\n") + "\n\n";
      } catch (error) {
        process.stderr.write(paint(YELLOW, `[cairn] 来源视图不可读（按 raw 回放）：${error instanceof Error ? error.message : String(error)}\n`));
      }
    }
    process.stdout.write(provenance + formatReplay(events) + "\n");
    // 运行时面审计（动态加载的可重放底座）：日志里记了「当时按哪张面跑」，这里把它与当前面
    // 对照一遍。**不重算工具面**——回放时没有当时的插件运行时 / CLI 的 omitTools / Bot 白名单，
    // 重算必然不同，那是回放器的局限而非用户改了工具（口径见 `runtime-face-report.ts`）。
    // 只读：设置文件用独立实例按只读方式读，不经过 CLI 的应用壳（回放不建目录、不写盘）。
    // 读不到设置就只对照版本与协议，并明说「配置面未对照」，不把「没读到」折成「没变化」。
    let currentSettings: Record<string, string> | undefined;
    try {
      // 没有设置文件 ⇒ 默认值**就是**此刻真实生效的配置（新工作区照默认跑），照实对照；
      // 「没文件」不是「不知道」，折成「未对照」反而会把一处真差异藏起来。
      const replaySettings = await new SettingsStore(join(opts.workspace, ".agent", "settings.json"), "workspace").get();
      // 档位是**按任务形状**选的（同一句任务应选到同一档）。回放拿不到当时的 CLI 旗标，
      // 但拿得到任务原文——用它重算「当前会选哪一档」，避免用空任务句换出一个假的档位漂移。
      const replayTask = events.find((e) => e.type === "user_message")?.content ?? "";
      // 回放时用户仍可给 `--profile/--quality`：它们是「现在会按哪档跑」的一部分。
      // 忽略它们会把「我这次带 deep 回放」误报成档位漂移（同一条任务、同一个旗标应得同一面）。
      // 没给旗标时按 run 侧同一优先级（override ?? 设置盘）读已保存的 kernelProfile；
      // 只看旗标会把设置里钉了 deep 的短任务误报成自动档漂移。
      const replayProfile = selectKernelProfile({
        task: replayTask,
        mode: replaySettings.mode,
        requested: opts.kernelProfile ?? replaySettings.kernelProfile,
        quality: opts.quality,
      });
      // 返修开关与 run 侧同一份合成：回放器不重跑 loop，但要重算「此刻按同一档跑会记什么面」。
      // 直接抄档位表会让 deep 在 autoVerify 关闸时显示 kernelAutoVerifyRepair=true —— 那正是
      // 我们刚在 run 侧修掉的假面，回放侧抄一份等于把它又造回来。
      const replayFlags = effectiveRepairFlags(replayProfile, {
        autoVerify: opts.autoVerify ? true : replaySettings.autoVerify,
        quality: opts.quality,
      });
      currentSettings = Object.fromEntries(
        Object.entries(runtimeFaceSettingsOf(replaySettings, replayProfile, {
          autoVerify: replayFlags.autoVerify,
          autoVerifyRepair: replayFlags.autoVerifyRepair,
          deliveryRepair: replayFlags.deliveryRepair,
          quality: opts.quality,
          // 回放不重跑 loop，也没有当时的自进化偏置读数；质量档能确定，其余按档位表。
          compactionRatio: opts.quality ? qualityCompactionConfig().ratio : replayProfile.compactionRatio,
          // 工作区来源的设置一律不自动批准联网（`networkPolicyForRun` 的 fail-closed 口径）。
          // 回放读的是工作区设置（source = workspace），与 run 侧同一条 fail-closed 口径。
          webAutoApprove: false,
          autoMemory: replaySettings.autoMemory,
          promptCache: replaySettings.promptCache,
          maxBudgetUsd: replaySettings.maxBudgetUsd,
          planRequired: replaySettings.planRequiredByDefault,
          // 全局指令只记指纹与字符数（正文不进日志）；回放读的是同一份设置，所以能同口径对照。
          customInstructions: customInstructionsFace(replaySettings.customInstructions),
          solpi: {
            requestMetering: replaySettings.requestMetering === true,
            observationPack: replaySettings.observationPack === true,
            evidenceReceipts: replaySettings.evidenceReceipts === true,
            economicCompaction: replaySettings.economicCompaction === true,
          },
        }))
          .map(([k, v]) => [k, String(v)]),
      );
    } catch {
      currentSettings = undefined;
    }
    const currentFace = {
      appVersion: getAppVersion(),
      protocolVersion: IPC_PROTOCOL_VERSION,
      ...(currentSettings !== undefined ? { settings: currentSettings } : {}),
    };
    process.stdout.write("\n" + formatFaceReport(faceReportFromEvents(events, currentFace), currentFace) + "\n");
    process.stdout.write(paint(DIM, `\n会话日志：${path}（${String(events.length)} 条事件）\n`));
    return EXIT_OK;
  }

  // `--sessions`：只读列举，不碰 provider / 沙箱 / 设置（没配 key 的机器也要能查会话 id）。
  if (opts.sessions) return await printWorkspaceSessions(opts.workspace);

  // 自定义 provider（`.agent/providers.json`）：必须在 provider 解析**之前**装上。
  // 顺序不是风格问题：装上之前 `--provider deepseek` 会被判成未知家 —— 配置写得再对也不通，
  // 那正是本仓点名过的「能力发货、入口不通」。配坏了则 exit 2 并把**每一条**问题打出来。
  const custom = loadCustomProviders(opts.workspace);
  if (custom.kind === "broken") {
    process.stderr.write(paint(RED, `[cairn] ${custom.path} 配置有问题（${custom.message}）：\n`));
    for (const problem of custom.problems) {
      process.stderr.write(paint(RED, `  · ${problem.where === "" ? "(顶层)" : problem.where}：${problem.message}\n`));
    }
    return EXIT_USAGE;
  }
  if (custom.kind === "ok") {
    installCustomProviders(custom.derived);
    const names = custom.derived.map((d) => `${d.label}(${d.specs.length} 个模型)`).join("、");
    process.stderr.write(paint(DIM, `[cairn] 已装自定义 provider：${names}\n`));
    for (const warning of custom.warnings) process.stderr.write(paint(YELLOW, `[cairn] ⚠️ ${warning}\n`));
  }

  // provider 解析：旗标/env 显式覆盖 → key 探测（内置家按 PROVIDER_IDS 固定序，自定义家按配置书写序）。
  // **settings 的 provider/model 不参与 CLI 的通道选择**（resolveProviderSelection 从第一天起就传
  // settingsModel:""，见 resolveProviderSelection 内的 forward）——settings 那一格是桌面面
  // resolveRunModel(settings, …) 的输入；CLI 的通道控制在 --provider/--model 旗标。
  // （2026-11-07 评审订正：原文「其次 settings」与实现自诞生起不符——注释不许描述不存在的步骤。）
  // 推断顺序写死在这里而不是「挑第一个有的」——否则加一个 provider 就静默改默认。
  // 门的位置也在这一行说话：**放在 replay 之后**（回放不碰 provider，没 key 也得能看日志）；
  // `--compact` 与目标轮要主模型，解析照旧发生在起跑前。ConfigError 同样 exit 2，但不打「用法」行。
  let provider: MainModelSelection;
  try {
    provider = resolveProviderSelection(opts.providerFlag ?? undefined, opts.modelFlag ?? undefined, opts.ctxWindowFlag ?? undefined);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(paint(RED, `[cairn] ${msg}\n`));
    return EXIT_USAGE;
  }

  // ---- 应用壳（§1）：这三行是 CLI 从「直接调 runAgent」变成「走装配入口」的全部前提 ----
  // 顺序有讲究：settings 与 sessions 必须先于任何 handler（它们各自在未初始化时抛或回落
  // 到 /tmp 假档），沙箱自检的最后一份结果正好是 `handleAgentRun` 读的那份（只自检一次）。
  const settingsPath = join(opts.workspace, ".agent", "settings.json");
  const sessionsDir = join(opts.workspace, ".agent", "sessions");
  initSettingsStore(settingsPath, { source: "workspace" });
  initSessionsDir(sessionsDir);
  // 运行与压缩都要往会话目录写（锁文件、事件、压缩记录）；写不进去时先给一句产品话。
  const sessionsWrite = await sessionDirWriteProblem(sessionsDir);
  if (sessionsWrite !== null) {
    process.stderr.write(paint(RED, `[cairn] 会话目录不可写：${sessionsDir}（${sessionsWrite}）\n`));
    process.stderr.write(paint(DIM, "[cairn] 检查 .agent/sessions 的目录权限（只读挂载 / 属主不是当前用户）\n"));
    return EXIT_USAGE;
  }
  // 设置文件坏了不许静默用缺省：先读一次，把首读结论说出来（用户以为的设置没生效，他得知道）。
  await getSettings();
  const settingsIssue = settingsLoadIssue();
  if (settingsIssue !== null) {
    process.stderr.write(paint(YELLOW, `[cairn] 设置文件未生效：${settingsPath}（${settingsIssue.message}）——本轮按缺省设置继续；修好或删掉它再跑\n`));
  }
  const sandbox: SandboxStatus = await initSandbox();
  if (!sandbox.available) {
    process.stderr.write(paint(YELLOW, `[cairn] 沙箱不可用（${sandbox.reason ?? "未自检通过"}）——run_shell 将不过 Seatbelt\n`));
  }

  // ---- M4 路线图：`--serve` 常驻调度（调度器真入口；第 258 页记录的二选一决策与理由）----
  // 放在应用壳之后：触发的会话（handleAgentRun）依赖 settings/sessions/沙箱这三样先就位。
  if (opts.serve) {
    const handle = await serveScheduler({ workspace: opts.workspace });
    const taskCount = scheduledTaskCount();
    process.stdout.write(paint(GREEN, `[cairn] 调度器已启动（workspace ${opts.workspace}；tick 60s，补跑 7 天，并发闸 ≤2；已装载 ${String(taskCount)} 个任务${taskCount === 0 ? "；本工作区还没有定时任务（在桌面端「定时任务」页添加）" : ""}；Ctrl-C 退出）\n`));
    process.on("SIGINT", () => {
      handle.stop();
      process.stdout.write("\n[cairn] 调度器已停止\n");
      process.exit(0);
    });
    await new Promise<never>(() => {}); // 常驻：调度器的 interval 持有事件循环，此处显式挂起
    return EXIT_OK; // 不可达
  }

  // 工作区/日志目录建不出来时给一句产品话，不让 ENOENT/EACCES 以堆栈形式冒到用户面前。
  const logDir = dirname(opts.logPath);
  try {
    await mkdir(logDir, { recursive: true });
  } catch (error) {
    process.stderr.write(paint(RED, `[cairn] 无法准备工作区目录：${logDir}（${error instanceof Error ? error.message : String(error)}）\n`));
    process.stderr.write(paint(DIM, "[cairn] 检查这条路径是否可写、路径上有没有普通文件挡路\n"));
    return EXIT_USAGE;
  }

  // ---- M8：`--fork` 的落点动作（读源日志 → 算分叉点 → 写新会话；源会话只读，字节不变）----
  if (opts.fork !== null) {
    const newId = forkSessionName(opts.fork.source, opts.fork.round);
    if (!isValidSessionName(newId)) {
      process.stderr.write(paint(RED, `[cairn] 分叉出的会话名非法（多半过长）：${newId}\n`));
      return EXIT_USAGE;
    }
    const created = await createProductFork(
      { workspace: opts.workspace, sessionId: opts.fork.source },
      opts.fork.round,
      { workspace: opts.workspace, sessionId: newId },
    );
    if (!created.ok) {
      process.stderr.write(paint(RED, `[cairn] 分叉失败：${created.error}\n`));
      return EXIT_USAGE;
    }
    process.stderr.write(
      paint(
        DIM,
        `[cairn] 已分叉：${opts.fork.source} 前 ${String(opts.fork.round)} 轮（共 ${String(created.totalRounds)} 轮）→ 新会话 ${newId}；` +
        `父边界 = ${created.parent.sessionId} 第 ${String(created.boundaryEventId)} 行（指针，不复制父事件）\n`,
      ),
    );
    opts = { ...opts, sessionId: newId, logPath: created.eventsPath };
  }

  // 交互面能不能真的接上人：stdin 不是 TTY（管道 / CI / 重定向）时没人能答审批。
  // 这时**门按 fail-closed 收束**（当场拒绝），而不是挂一个永远等不到的 60s 超时。
  // 注意这只改门，不改 run 的 unattended——后者还管着会话尾沉淀，管道输出不该顺手关掉它。
  const interactive = process.stdin.isTTY === true;
  const unattended = opts.unattended || !interactive;
  if (!opts.unattended && !interactive) {
    process.stderr.write(paint(YELLOW, "[cairn] stdin 非交互（管道 / CI）——审批一律 fail-closed 拒绝；需要审批请在终端里跑，或显式 --mode auto\n"));
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let rlClosed = false;
  rl.on("close", () => { rlClosed = true; });

  // 事件流是唯一的事实出口：goal 事件（handleGoalSet 走 emitGoalEvent）、worker 事件、
  // diff 借道的那条 tool_result 全都从这里上来，所以渲染只接一次。
  // 退出码的计数器全从事件流取（判据是纯函数 runFailed）——不猜模型说了什么。
  // verify 那一格按归因分三档计数（`tallyVerifyBeat`，#102）：判据仍只有 `isEnvVerifyCause` 那一只。
  const tally = { errorEvents: 0, gateBlocks: 0, deniedPlans: 0, plainToolFailures: 0 };
  // 交付失败的最终状态：只看收束时的工作区与当前轮事件，不把中间返修哨兵当永久失败。
  let deliveryFailure = false;
  let deliveryGuardObserved = false;
  const verifyBeats: VerifyBeatTally = { codeBeats: 0, blockedBeats: 0, envBeats: 0 };
  const pendingPlanIds = new Set<string>();
  // 真实 provider 的一轮只发 assistant_delta，聚合的 assistant_message 是 mock/demo 通道才有的东西
  //（见 agent-runner 里那几处脚本化 emit）。renderEvent 只认后者 ⇒ 不在这里攒起来的话，
  // 用任何真实 provider 跑都是**终端上一个字都看不到**。按到达顺序攒，在第一个非 delta 边界事件
  // 与收尾时各冲一次。**刻意不去事件流里补发 assistant_message**：那会让同一轮同时存在 message 与
  // delta，而 context / compaction / prune 三处都按**文本量**计数 ⇒ 同一段话被计两遍，
  // 压缩与裁剪边界整体漂移。渲染层补，事件流零改动。
  const pendingText: AssistantDeltaEvent[] = [];
  const flushAssistantText = (): void => {
    if (pendingText.length === 0) return;
    const text = mergeAssistantDeltas(pendingText);
    pendingText.length = 0;
    if (text !== "") process.stdout.write(paint(BOLD, text) + "\n");
  };

  const onEvent = (e: AgentEvent): void => {
    if (e.type === "assistant_delta") {
      pendingText.push(e);
      return;
    }
    flushAssistantText();
    if (e.type === "plan_proposed") {
      // 记下这一次提交，等 plan_approved 结算——被拒的方案意味着写禁没解除，
      // 那一轮**没有真正开工**，退出码要认这个（见 runFailed）。
      pendingPlanIds.add(e.callId);
      // 门不等 renderEvent：它要的是一次决策，不是一行摘要。
      promptForPlan(rl, () => rlClosed, e.plan, e.callId, !unattended, opts.mode);
      return;
    }
    if (e.type === "plan_approved") {
      if (!e.approved && pendingPlanIds.delete(e.callId)) tally.deniedPlans += 1;
      return;
    }
    if (e.type === "clarify_requested") {
      promptForClarify(rl, () => rlClosed, e.questions, e.callId, !unattended);
      return;
    }
    const line = renderEvent(e);
    if (line !== null) process.stdout.write(line + "\n");
    if (e.type === "error") tally.errorEvents += 1;
    // 红着的验证按归因分档（#102）：被拒那一拍不再长得像「你的代码跑红了」。
    if (e.type === "verify_result" && !e.ok) tallyVerifyBeat(verifyBeats, e.cause);
    if (e.type === "tool_result") {
      if (e.callId === DELIVERY_GUARD_CALL_ID && (e.agent_id === undefined || e.agent_id === "")) {
        deliveryGuardObserved = true;
      }
      if (gateDenied(e)) tally.gateBlocks += 1;
      // 会话末记账轮的失败不算本轮的（X- 层），其余 ok=false 一律算。
      else if (!e.ok && e.callId !== DELIVERY_GUARD_CALL_ID && !isSessionEndBookkeeping(e)) tally.plainToolFailures += 1;
    }
  };

  setAppHooks({
    onEvent,
    // 没人能答时**当场结算**（同一个 tick 内 decide），不等 AskGate 那个 60s 定时器：管道里等 60s
    // 再拒，用户看到的就是「卡了一分钟然后失败」，而那不是任何人的真实体验。
    onAsk: (req) => {
      if (unattended) handleAgentDecide(req.askId, false);
      else promptForApproval(rl, () => rlClosed, req);
    },
  });

  // --compact 不跑目标轮，但**真的要调模型**（compactSessionLog 里的摘要器），所以它自己带
  // try：抛错要变成 exit 1 + 一行 stderr，不许把栈喷到用户脸上。
  if (opts.compact) {
    try {
      const r = await handleCompact({ sessionId: opts.sessionId });
      if (!r.ok) {
        process.stderr.write(paint(RED, `[cairn] 压缩失败：${r.error ?? "未知原因"}\n`));
        return EXIT_FAILED;
      }
      process.stdout.write(paint(DIM, `已压缩会话 ${opts.sessionId}（${opts.logPath}）\n`));
      return EXIT_OK;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      process.stderr.write(paint(RED, `[cairn] 压缩失败：${msg}\n`));
      return EXIT_FAILED;
    } finally {
      rl.close();
      killAllTrackedChildren();
    void closeAllLspClients();
    }
  }

  // CLI 的一整轮（goal_set → run → 交付断言 / diff 审阅）全程持有会话锁：
  // 否则 goal_set 会在锁外先落（实测：会话被占用时仍写 goal_set，然后才报运行失败），
  // 收束旁路同样会插进别人的转录。
  let cliLock: SessionRunLock | null = null;
  try {
    // 续跑一条已存在的会话前先验日志：非尾部坏行会让事件 id 与 1-based 行号错位。
    // 此前这种日志要等到 tool 已经写盘、收束读数时才炸——副作用落了盘，转录却接不上。
    // 坏行只许在尾部（replay 对尾部坏行本就降级容错）；验不过就不开始这一轮。
    if (opts.wireSession && existsSync(opts.logPath)) {
      try {
        await replay(opts.logPath);
      } catch (error) {
        process.stderr.write(paint(RED, `[cairn] 无法续跑这条会话：${error instanceof Error ? error.message : String(error)}\n`));
        return EXIT_FAILED;
      }
    }
    const acquiredLock = await acquireSessionRunLock(opts.logPath);
    if (!acquiredLock.ok) {
      process.stderr.write(paint(RED, `[cairn] 运行失败：${acquiredLock.error}\n`));
      return EXIT_FAILED;
    }
    cliLock = acquiredLock.lock;
    // --goal 必须**先于** handleAgentRun 写进同一份 JSONL：续跑判据是 run 收束时 projectGoal
    // 重放这条日志读出来的，run 里再设就晚一轮。
    if (opts.goal !== null) {
      const g = await handleGoalSet({
        sessionId: opts.sessionId,
        objective: opts.goal.objective,
        ...(opts.goal.maxTurns === undefined ? {} : { maxTurns: opts.goal.maxTurns }),
        ...(opts.goal.maxUsd === undefined ? {} : { maxUsd: opts.goal.maxUsd }),
      });
      if (!g.ok) {
        process.stderr.write(paint(RED, `[cairn] 目标未设：${g.error ?? "未知原因"}\n`));
        return EXIT_USAGE;
      }
      for (const c of g.clamped ?? []) {
        process.stderr.write(paint(YELLOW, `[cairn] 目标参数已收敛：${c}\n`));
      }
    }

    // 任务自带判据（spec 2026-11-04）：与 `--goal` 同一时序——**先于** handleAgentRun 落进同一份 JSONL，
    // 否则「这一轮按什么判」只活在内存里，重放看不见。坏声明当场拒，不带着它开工。
    if (opts.verifyDeclaration !== null) {
      const checked = validateVerifyDeclaration(opts.verifyDeclaration);
      if (!checked.ok) {
        process.stderr.write(paint(RED, `[cairn] --verify 声明无效：${checked.error}\n`));
        return EXIT_USAGE;
      }
      await createEventLog(opts.logPath).append({ type: "session_meta_update", patch: {}, verify: checked.value });
      opts.verifyDeclaration = checked.value;
    }

    const r = await handleAgentRun(
      {
        message: opts.message,
        mode: opts.mode,
        ...(opts.botId !== null ? { botId: opts.botId } : {}),
        ...(opts.teamId !== null ? { teamId: opts.teamId } : {}),
        ...(opts.requestId !== null ? { requestId: opts.requestId } : {}),
      },
      {
        workspace: opts.workspace,
        logPath: opts.logPath,
        ...(opts.wireSession ? { sessionId: opts.sessionId } : {}),
        // **这里刻意不传 onEvent**。`handleAgentRun` 的事件有两个出口（agent-runner.ts:1808-1814）：
        // 每轮的 `over.onEvent`，与全局的 `hooks.onEvent`（`setAppHooks` 那一个）。它们本该是两个
        // 不同的消费者——前者是本次 run 的 IPC，后者是带 `session_id` 的全局通道，UI 靠它分流。
        // CLI 把同一个渲染函数接到两头 ⇒ **每一行打两遍**（2026-09-28 真机跑当场看见：
        // `⚙ read_file` / `✓ …` / `· tokens` / 整段正文全部成对出现，CLI 基本没法用）。
        // 只接 `hooks.onEvent` 那一头，因为它才是**全的**：goal 的 `goal_set`/`goal_stopped`
        // 走 `emitGoalEvent`，只调 `hooks.onEvent`（:1842）——而那正是「为什么不跑了」唯一
        // 让用户看得见的一格，少了它就又是一次两路不一致。
        // 只把用户显式给的 --unattended 透下去：它还管着会话尾沉淀（runAgent 的 autoMemory，
        // agent-runner.ts:1611），「stdin 非 TTY」不该顺手把那件也关了——那是另一件事。
        ...(opts.unattended ? { unattended: true as const } : {}),
        // 但「这场 run 没有人能应答」本身必须另透一路（noAnswerer）。goal 续跑闸只认
        // `over.unattended`（agent-runner.ts:1818），于是管道里 `cairn --goal …` 会一路自动续跑到
        // 轮次闸（≤25 轮 + 兜底 2）——而这条路上三扇门全 fail-closed 拒 ⇒ 写不了盘、验不出绿
        // ⇒ 没有任何一轮可能成功。叠上 `--model` 表外模型时 `--max-usd` 还因 `spentUsd === null`
        // 整道惰掉（goal.ts:116）⇒ 连美元顶都没有。这与 README「stdin 是管道不会自动续跑」
        // 直接矛盾，也正是 #53 那条裁决要防的形状。
        // 拆成两个槽就是为了不翻转上面那半：沉淀留开，只有续跑停。
        ...(!interactive ? { noAnswerer: true as const } : {}),
        ...(opts.autoVerify ? { autoVerify: true } : {}),
        ...(opts.quality ? { quality: true } : {}),
        ...(opts.kernelProfile !== null ? { kernelProfile: opts.kernelProfile } : {}),
        ...(opts.verifyDeclaration === null ? {} : { verifyDeclaration: opts.verifyDeclaration }),
        // 能力 12 交付断言的返修环（`--delivery-repair`）：承诺了没落盘时再要一轮去补做。
        // 与 `--auto-verify` 不共享旗标：那一支接的是 verify 拍出的代码红，
        // 而恰恰是「一个字节都没写」的趟走不到收束闸，才需要这一支独立接住。
        ...(flagArgv.includes("--delivery-repair") ? { deliveryRepair: true } : {}),
        // M5b 路由开关（`--bandit/--no-bandit`、`--cascade/--no-cascade`）：空对象 ⇒ 一个键都不多，
        // 与「这两枚旗标存在前」逐字同形。真值由 agent-runner 与 settings 合（resolveRoutingFlags）。
        ...opts.routingOverrides,
        // 武装了长任务目标 ⇒ 保留 refine_goal（它在无目标时恒 fail-closed，摘掉省 85 tok/轮）。
        ...(opts.goal !== null ? { goalArmed: true as const } : {}),
        // --model 自由档只能走这个槽：那一档的模型名按定义不在 DEFAULT_MODEL_TABLE 里，
        // 过不了 validateRunRequestEnvelope 的登记校验（run-request.ts:48）。
        modelSelection: provider,
        // 定时任务是长驻进程语义（tick 60s / 补跑 7 天 / 并发闸 ≤2），CLI 是一次性进程。
        // 装上那五个工具，模型看得见就会去建，然后每次都撞「调度器未初始化」白烧一轮审批。
        automationTools: false,
        // 锁由本层整轮持有（含 goal_set 与收束旁路）：装配入口不再自己取/放。
        ...(cliLock !== null ? { sessionLock: cliLock } : {}),
      },
    );
    // 这一趟是否真的开始过：被会话锁 / 信封校验拒在门外时，收束后的旁路（交付断言、diff 审阅）
    // 一律不许再写同一份日志——那正是「锁住了却还插一条」的漏洞。
    const runStarted = r.ok || r.notStarted !== true;
    if (!r.ok) {
      process.stderr.write(paint(RED, `[cairn] 运行失败：${r.error ?? "未知原因"}\n`));
      tally.errorEvents += 1;
    }
    // ---- 能力 12 交付断言：**最终收口**（2026-10-17）----
    // loop 里三个出口 + agent-runner 的 finally 都补落过，但**都够不着这一族**：
    // 实测 r3–r6（qwen）四趟都停在 `plan_proposed`——run 是在**方案审批门**上被
    // `UNATTENDED_GATE_WAIT_MS` 超时收走的，`handleAgentRun` 从未返回 ⇒ 它自己那个 finally 也没跑。
    // 这一趟在用户眼里是「正常结束」（退 0、无红字），实际上承诺的文件一个都没造。
    // 所以把收口立在**这一层**（run 结果的消费者）：不管这一趟是走完的、崩的、
    // 还是卡在门上被收走的，只要承诺过要造而盘上没有，就落一条红进事件日志。
    // 这是最后一道，也是唯一一道能覆盖「从未回到调用方」那一族的。
    if (runStarted) try {
      const seen = eventsForCurrentRun(await replay(opts.logPath));
      const already = seen.some((e) => e.type === "tool_result" && e.callId === DELIVERY_GUARD_CALL_ID);
      // 去重只约束“还要不要再写一条日志”；最终失败状态必须继续按当前工作区计算。
      const phantom = findPhantomDelivery(seen, opts.workspace);
      const emptyRun = findEmptyRun(seen);
      deliveryFailure = phantom !== null || emptyRun !== null;
      if (deliveryFailure) {
        if (!already) {
          const output = phantom !== null ? describePhantomDelivery(phantom) : EMPTY_RUN_DELIVERY;
          const guardLog = createEventLog(opts.logPath);
          try {
            await guardLog.append({
              type: "tool_result",
              callId: DELIVERY_GUARD_CALL_ID,
              ok: false,
              output,
            });
          } finally {
            await guardLog.close?.();
          }
          const warning = phantom !== null
            ? `承诺要造的 ${phantom.missing.join("、")} 没有落盘（检查补齐，或说明实际阻塞点）`
            : "这一轮没有工具调用，也没有收尾消息（检查任务是否真正开始）";
          process.stderr.write(paint(YELLOW, `[cairn] 交付断言：${warning}\n`));
        }
      }
    } catch (err) {
      // 断言自己不能把这一趟拖崩：它的全部价值是留下一条证据。
      // 已经看到交付红却读不到最终状态时，宁可保留红，也不把“算不了”读成修好了。
      deliveryFailure ||= deliveryGuardObserved;
      console.warn("[delivery] 交付断言收口失败:", err instanceof Error ? err.message : String(err));
    }
    // M8 增量：跑完后的 worker diff 逐文件审阅（TTY 才弹；被 Ctrl-C 取消的轮次不弹）
    if (runStarted && !cancelling) {
      try {
        await reviewWorkerDiffs(rl, () => rlClosed, opts);
      } catch (err) {
        process.stderr.write(paint(YELLOW, `[cairn] diff 审阅出错（不影响已跑完的这一轮）：${err instanceof Error ? err.message : String(err)}\n`));
      }
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(paint(RED, `[cairn] 运行失败：${msg}\n`));
    return EXIT_FAILED;
  } finally {
    await waitForSessionTailWork(opts.logPath);
    if (cliLock !== null) await cliLock.release();
    // 抛错退出时那一段已收到的正文照样该打出来——它正是判断「模型走到哪一步」的唯一线索。
    flushAssistantText();
    // 接回 killAllTrackedChildren：它零调用的原因是 Electron 入口被删，CLI 正是它的天然调用方。
    // 暴露面是**优雅退出**（SIGINT 带着活着的 bash 子树）；超时路径由 killGroup 覆盖。
    rl.close();
    killAllTrackedChildren();
    void closeAllLspClients();
  }

  // 分档必须印得出来（#102）：只存在内存里的话，用户看到的还是上一行那句「✗ 验证失败」，
  // 而那句在三种结局（代码红／有面未授权／机器跑不了）上是同一个形状——假读数就是这么留下的。
  const verifyReadout = formatVerifyBeats(verifyBeats);
  if (verifyReadout !== null) process.stdout.write(paint(YELLOW, verifyReadout) + "\n");
  process.stdout.write(paint(DIM, `\n事件日志：${opts.logPath}\n`));
  // 跨面接力（规范 §3.9 · 必抄 #6）：CLI 收尾时把这一面续到桌面的入口印出来——桌面与 CLI 是
  // **同一个 sessions 存储的两个面**，而这一行是 CLI 侧唯一能把用户领过去的地方（反过来由桌面
  // 会话菜单给「在 CLI 续跑」的等价命令）。`--log` 那条路不印：它写的不是会话，桌面列表里没有它，
  // 印出来就是一句指向不存在的 id 的空话。
  if (opts.wireSession) process.stdout.write(paint(DIM, `在桌面打开：${opts.sessionId}\n`));
  return runFailed({
    ...tally,
    // 三档各自进退出码：红那一格仍是 README 那句「验证红」，被拒／环境两档按上面那段说明照旧置 1，
    // 但印面已经把三种结局分开了。
    verifyRed: verifyBeats.codeBeats > 0,
    verifyBlockedBeats: verifyBeats.blockedBeats,
    verifyEnvBeats: verifyBeats.envBeats,
    // 幽灵交付进退码（第 318 页）：11 趟实测里 8 趟交付了不存在的文件而退 0，
    // 「说了没做」与「做成了」在 CI 上同形。这一格让它真的红。
    deliveryFailure,
  }) ? EXIT_FAILED : EXIT_OK;
}

// Ctrl-C：先让 run 自己收束（handleRunCancel 触达 interactiveRunAbort ⇒ 轮界收束、门等待按拒结算、
// 落一条可审计的取消），再把子进程收干净。**不要**直接 process.exit(130)——那会把这一轮的
// 事件流截断在半路：转录里最后一条是 tool_call 而没有对应的 tool_result，重放时对不上账。
let cancelling = false;
process.on("SIGINT", () => {
  if (cancelling) {
    // 第二次 Ctrl-C：第一次已经请 run 收束了，它还在跑说明用户等不及。硬退是这时候唯一诚实的动作。
    killAllTrackedChildren();
    void closeAllLspClients();
    process.exit(130);
  }
  cancelling = true;
  const r = handleRunCancel();
  process.stderr.write(
    paint(YELLOW, r.ok ? "\n[cairn] 已请求停止，等这一轮收束（再按一次 Ctrl-C 硬退）…\n" : `\n[cairn] ${r.error ?? "无活动 run"}\n`),
  );
});

process.exitCode = await main();
