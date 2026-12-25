// M1c 评估管线（§11.7.1）：纯函数 evaluate(tool, args, session)，四层固定序、先命中先短路：
//   L0 硬边界（只读档摘除 + 判卷面冻结闸 + M1b 方案门，deny 位次最前——摘除的工具规则库不能复活）
//   → 完全允许档短路面（2026-11-03：除判卷面冻结闸外全部放行）
//   → L1 deny 规则 → L2 ask 规则（其余各档含自主档都绕不过）
//   → L3 档位层（规则库 allow 命中放行 / session_kind 记忆 / 逐次审批）
//   → L4 风险层（三通道，critical 对非完全允许档强制审批——allow 规则也批不掉 critical）。
// 零私有状态：规则库与放行集是仅有的两个输入源；断路器计数在 session 入参里，evaluate 只读不写
// （调用方经 note* helper 更新）——同一输入两次调用结果一致。
import { posix } from "node:path";
import { tokenize } from "./command-shape";
import { FROZEN_TABLE_REL } from "../frozen";
import { TOOL_NAMES, type ToolName } from "../tools/base";
// 判卷闸的补丁取料：与 `apply_patch` 工具层共用同一个解析器（同一个决策点，不在闸里再解析一遍 diff）。
import { parsePatch, type PatchFile } from "../tools/patch-parse";
import type { PermissionMode } from "./index";
import { isKnownToolName, isMcpScopedName } from "./tool-registry";
// 方案门的活判据。直接从 plan-state 拿（不能拿 ./index——index 正 re-export 本文件的符号）。
import { planGateLive } from "./plan-state";
import { judgeChain, type ChainVerdict, type PermissionRule } from "./rules";
import {
  classifyNetworkTool,
  formatOutboundApprovalSummary,
  inspectSearchQueryEgress,
  isOutboundIrreversibleCall,
} from "./network";
import {
  isNetworkCommand,
  isShellFamily,
  maxRisk,
  modelRisk,
  RISK_ORDER,
  sandboxRisk,
  staticRisk,
  type RiskFinding,
  type RiskLevel,
} from "./risk";

/** 判据层 = **决定这次判果的那条判据**（不是代码行号：行号会漂，判据名不会）。
 *  L3-mode 与 L4-* 的分工：前者是「档位规定要问人」，后者是「风险/注解/网络把本来能放的抬成了要问」。
 *  新增一层必须同时在 tests/gate-audit.test.ts 的用例表里给它一条，否则穷尽断言红。 */
export const GATE_LAYERS = [
  "L0-hard", "L1-deny", "L2-ask-rule",
  "L3-rule", "L3-scope", "L3-mode",
  "L4-critical", "L4-risk", "L4-mcp-unannotated", "L4-network", "L4-pass",
  // `X-` = 判定发生在 `evaluate` **之外**的那一面（今天只有会话末沉淀轮：工具白名单 + 分层审批
  // ——项目层免批 auto-approved / 全局层合并审批 approved·rejected，第十一遍裁决）。
  // 单列一层而不是借 `L3-mode` / `L2-ask-rule` 的名字：借名会把"一次问答覆盖整轮"的量混进逐次审批的
  // 分母里，而 §7 第 2 步的免批率与 ECE 恰好是按 `layer × verdict` 逐格算的。
  "X-distill",
] as const;

export type GateLayer = (typeof GATE_LAYERS)[number];

/** 人工/自动结果的枚举（唯一事实源；`GateMeta.verdict` 由它派生）。
 *  复跑面 `scripts/replay/gate-outcomes.ts` 要按 `layer × verdict` 铺全矩阵——
 *  没有这只运行时数组，它就会在新增一种结果时**静默少一列**（读数看着完整，其实漏计）。 */
export const GATE_VERDICTS = ["auto-approved", "approved", "rejected", "timeout", "unattended", "denied"] as const;
export type GateVerdict = (typeof GATE_VERDICTS)[number];

/** 一次权限判定的完整留痕（进 tool_result.gate）。有了它，「当时判了什么、人怎么答的」
 *  才能从事件流回放——这条留痕就是为了第 3 步要的正例（人拒了几次）；
 *  读数面：`scripts/replay/gate-outcomes.ts`。 */
export interface GateMeta {
  layer: GateLayer;
  /** auto-approved = 没问人；approved = 问过且人批了；rejected / timeout / unattended = 问过没成；
   *  denied = 门直接拦（未执行）。 */
  verdict: GateVerdict;
  /** deny 分支缺席：那三条硬边界在风险层**之前**短路，当时并没有算过风险。缺字段比编一个值诚实。 */
  risk?: RiskLevel;
  /** 当时生效的档位。`evaluate` 一侧**必带**（构造口 `gateBase` 要求入参，判卷另钉一条"gateBase 的产物必带 mode"）；
   *  档位机之外的判定（`X-distill`）没有档位可言 ⇒ **宁缺不编**：编一个就等于把不受档位管的量算进该档的免批率。 */
  mode?: PermissionMode;
  /** 人工批准时人选的 scope（§10.4）；自动放行与被拦缺席。 */
  scope?: AskScope;
  /** 命中的规则 id 或 scopeKey（只有 L3-rule / L3-scope 有）。 */
  ruleId?: string;
}

/** 自动放行来源审计（§11.7.5）：**由 gate 派生**，语义与历史逐字一致——只有规则库 allow 与
 *  scope 记忆两种放行记 auto；末行放行、人工批准、拒绝一律不记。留痕统一由 gate 承担。 */
export interface AutoMeta {
  source: "rule" | "session_scope" | "mode";
  ruleId?: string;
}

export function autoOf(gate: GateMeta | undefined): AutoMeta | undefined {
  if (gate === undefined || gate.verdict !== "auto-approved") return undefined;
  if (gate.layer === "L3-rule") return { source: "rule", ...(gate.ruleId !== undefined ? { ruleId: gate.ruleId } : {}) };
  if (gate.layer === "L3-scope") return { source: "session_scope", ...(gate.ruleId !== undefined ? { ruleId: gate.ruleId } : {}) };
  if (gate.layer === "L3-mode") return { source: "mode" };
  return undefined;
}

/** 规则层拒绝 / 出卡那一句理由（L1-deny 与 L2-ask 共用一个构造口，免得两处的边界说明各写各的又漂）。
 *  卡面必须说得出**禁的是哪一段**与**按什么匹配**：09-22 那条过覆盖裁决的教训是
 *  `deny "git push --force"` 顺带禁掉 `--force-with-lease` 时，卡上只有一个 ruleId，
 *  用户既看不懂为什么被拦、也不知道该改哪条规则。 */
function ruleHitReason(
  kind: string,
  chain: Extract<ChainVerdict, { ruleId: string }>,
  note?: string,
): string {
  const boundary = chain.pattern !== undefined ? "——匹配按完整 token 为界" : "";
  return `${kind}（${chain.ruleId}）${boundary}${note !== undefined ? "；" + note : ""}`;
}

/** 判定留痕的公共部分（layer / risk / mode / ruleId）。**故意不含 verdict**——
 *  自动放行、人批、人拒、超时、无人值守这些结果只有持有审批结果的那一侧知道，
 *  由主会话 / MCP / worker 三处出口各自补上，共用同一个构造口免得三份各抄一遍又漂。 */
export function gateBase(d: EvaluateDecision, mode: PermissionMode): Omit<GateMeta, "verdict"> {
  const ruleId = d.verdict === "approve" ? d.auto?.ruleId : undefined;
  return {
    layer: d.layer,
    mode,
    ...("risk" in d ? { risk: d.risk } : {}),
    ...(ruleId !== undefined ? { ruleId } : {}),
  };
}

/** 带判定留痕的工具结果：gatedTool 附 gate，loop 透传进 tool_result 事件并由 autoOf 派生 auto。
 * ToolResult 本体在 src/tools（只读白名单外），故此处做结构扩展而非改动它。 */
export interface ToolResultWithAudit {
  ok: boolean;
  output: string;
  gate?: GateMeta;
}

export type EvaluateDecision =
  | { verdict: "approve"; risk: RiskLevel; layer: GateLayer; auto?: AutoMeta }
  | { verdict: "ask"; reason: string; risk: RiskLevel; riskReasons: string[]; layer: GateLayer }
  | { verdict: "deny"; reason: string; layer: GateLayer };

/** 审批 scope 三档（§10.4 回写 / §11.7.5）。 */
export type AskScope = "once" | "session_kind" | "always";

/** 会话内断路器阈值（§11.7.6）：连续自动放行上限 50。 */
export const MAX_AUTO_APPROVALS = 50;
/** critical 连续被拒 N 次 → 提示降档回默认。 */
export const CRITICAL_DENIAL_LIMIT = 3;

/** 一档的细档政策（§11.7.2 矩阵的行；粗档表在 permissions/index.ts）。
 *  三个字段各有一个「只有这一档在此格上给出不同答案」的判卷用例，见
 *  `tests/permission-mode-guided.test.ts`。
 *  为什么是表不是 if 链：旧写法是 `if (s.mode === "default") … if (s.mode === "auto") …`，
 *  **表外值既不报错也不出卡**——它一路掉到风险层，静默拿到 auto 的行为
 *  （2026-09-23 实测：造一个不存在的档位名，write_file 直接 L4-pass 放行）。
 *  `Record<PermissionMode, …>` 让"少一档"变成编译错误，运行时兜底再取默认档（fail-closed）。 */
export interface ModePolicy {
  /** 写向是否逐笔审批（default/read-only 是；guided/auto 否）。 */
  readonly writeAsk: boolean;
  /** 工作区内的**文件写**（write_file / edit_file / apply_patch）是否免逐次审批。
   *  只有 default 档开：改工作区内的文件有覆盖前快照兜底（tool_result.snapshotId → file_restored 可撤回），
   *  逐次审批对「判断不了 edit 该不该批」的用户只是无脑点允许；shell / 网络 / 工作区外
   *  照旧走 writeAsk 与风险层。2026-12-23 业主裁决。 */
  readonly workspaceWriteAuto: boolean;
  /** 是否吃「本会话允许这类」的记忆快捷（auto 不吃：它本来就没有逐笔卡可跳，断路器因此零计数）。 */
  readonly scopeMemory: boolean;
  /** 风险层送审线。 */
  readonly riskAskAt: RiskLevel;
  /** 完全允许档 = 没有审批卡（2026-11-03 起除判卷面冻结闸外什么都不拦：方案门/deny 规则/
   *  断路器/风险线/critical/未登记工具/出网全部放行）。 */
  readonly askNothing: boolean;
  /** 卡面文案里的档位名。 */
  readonly label: string;
}

const MODE_POLICY: Record<PermissionMode, ModePolicy> = {
  // 只读档的写向在 L0 就被摘除，这一行只兜住"写向漏到 L3"的路径（同默认档口径，不静默放行）。
  "read-only": { writeAsk: true, workspaceWriteAuto: false, scopeMemory: true, riskAskAt: "high", askNothing: false, label: "只读档" },
  default: { writeAsk: true, workspaceWriteAuto: true, scopeMemory: true, riskAskAt: "high", askNothing: false, label: "默认档" },
  guided: { writeAsk: false, workspaceWriteAuto: false, scopeMemory: true, riskAskAt: "medium", askNothing: false, label: "引导档" },
  auto: { writeAsk: false, workspaceWriteAuto: false, scopeMemory: false, riskAskAt: "high", askNothing: false, label: "自主档" },
  "full-access": { writeAsk: false, workspaceWriteAuto: false, scopeMemory: false, riskAskAt: "critical", askNothing: true, label: "完全允许档" },
};

/** 导出给对账判卷：表必须**恰好**覆盖 `PERMISSION_MODES`（少一档 = 编译不过 + 判卷红）。 */
export function modePolicyTable(): Record<PermissionMode, ModePolicy> {
  return { ...MODE_POLICY };
}

function policyOf(mode: PermissionMode): ModePolicy {
  // 类型内五档都已列表；走到兜底只可能是未升级的持久化值或外部构造者 ⇒ 按默认档，不按最松档。
  return MODE_POLICY[mode] ?? MODE_POLICY.default;
}

export interface AutonomySession {
  mode: PermissionMode;
  /** 两层规则库加载结果（deny/ask/allow 并集）。 */
  rules: PermissionRule[];
  /** session_kind 放行集：会话内存放行，不落盘。key = scopeKey()。 */
  sessionScopes: ReadonlySet<string>;
  /** 沙箱可用性：null = 未接线（不触发装不下通道）；false = 自检过但降级。 */
  sandboxAvailable: boolean | null;
  /** 方案门（M1b）：**活委托**，不是快照也不是镜像布尔。缺省挂 planGateLive() ⇒ 任何执行体
   *  （主会话 / worker / 级联）在每次 evaluate 时读当前异步上下文的 plan 态。
   *  上一版是 `planBlocked: boolean` 由调用方每次 evaluate 前刷新，而刷新只接在主会话三处——
   *  worker 那条路从不刷，于是「先批后写」对 spawn 出的 worker 整条失效（评审 C6）。
   *  判据仍归 evaluate 只读；测试可注入 `() => true/false` 保持同一输入两次调用结果一致。 */
  planBlocked: () => boolean;
  /** 判卷面硬闸（L0）：冻结表声明的判卷文件集合（`frozenJudgePathSet(workspace)`）。
   *  空集 = 该工作区没声明判卷面 ⇒ 零行为（用户自己的仓库不被我们的判卷纪律约束）。 */
  frozenJudgePaths: ReadonlySet<string>;
  /** 断路器：会话内连续 scope 自动放行计数（调用方维护）。 */
  consecutiveAutoApprovals: number;
  breakerTripped: boolean;
  consecutiveCriticalDenials: number;
  workspace?: string;
  unattended?: boolean;
  sessionBrowserAuthByDomain?: boolean;
}

export function newAutonomySession(
  mode: PermissionMode,
  init: {
    rules?: PermissionRule[];
    sessionScopes?: Set<string>;
    sandboxAvailable?: boolean | null;
    planBlocked?: () => boolean;
    frozenJudgePaths?: ReadonlySet<string>;
    workspace?: string;
    unattended?: boolean;
    sessionBrowserAuthByDomain?: boolean;
  } = {},
): AutonomySession {
  return {
    mode,
    rules: init.rules ?? [],
    sessionScopes: init.sessionScopes ?? new Set<string>(),
    sandboxAvailable: init.sandboxAvailable ?? null,
    planBlocked: init.planBlocked ?? planGateLive,
    frozenJudgePaths: init.frozenJudgePaths ?? NO_JUDGE_SURFACE,
    consecutiveAutoApprovals: 0,
    breakerTripped: false,
    consecutiveCriticalDenials: 0,
    sessionBrowserAuthByDomain: init.sessionBrowserAuthByDomain ?? true,
    ...(init.workspace !== undefined ? { workspace: init.workspace } : {}),
    ...(init.unattended !== undefined ? { unattended: init.unattended } : {}),
  };
}

/** 写向工具（含 shell 写面）：只读档摘除、方案门、沙箱通道按此判定。
 *  注：shell_ro 是静态白名单只读面，**不算**写向——否则只读档会把 worker 的只读 shell 一并摘掉；
 *  shell_rw 可执行任意非 git 命令，必须计入写向（否则沙箱降级通道对它整体失效）。 */
const SIDE_EFFECT_TOOLS: ReadonlySet<string> = new Set([
  "write_file",
  "edit_file",
  // M2 补丁工具：批量形态的 edit（跨文件、一次可覆盖多份），写向判定必须与 edit_file 同判。
  // 漏登的后果三处同时发生：只读档不摘除、方案门不挡、沙箱通道对它失效。
  "apply_patch",
  // M3 诊断工具：执行进程（跑配置的 lint/test；测试会写缓存/产物）。写向类不等于"改仓库"，
  // 而是本仓对**任意非白名单执行**的一贯口径（`mayHaveWrittenDisk` 同一纪律）——
  // 沙箱降级时正是靠这一格把它抬成强制审批。
  "diagnose",
  "run_shell",
  "shell_rw",
  // 派生 worker 会写盘且花真钱（并发预算 + token 代价）：计入写向 ⇒ 只读档从模型面一并摘除。
  // 派生本身的审批在 orchestrator 按风险分级出卡（租约相交 / pipeline / supervise / merge）。
  // 变异锚点：删掉本行 ⇒ session-tools「只读档随写向工具一并摘除」必红（实测）。
  "spawn_agent",
]);

export function isSideEffectTool(tool: string): boolean {
  return SIDE_EFFECT_TOOLS.has(tool);
}

/** scope 记忆键：shell 类保留批准的原始命令，引号内的空白可能属于参数。其余按工具级。
 *  键里保留字面工具名——主会话 run_shell 与 worker shell_rw/shell_ro 的放行集不互相串门。 */
export function scopeKey(tool: string, args: Record<string, unknown>): string {
  if (isShellFamily(tool) && typeof args.command === "string") {
    return tool + "\u241F" + args.command;
  }
  return tool + "\u241F*";
}

export function isNetworkCommandCall(tool: ToolName, args: Record<string, unknown>): boolean {
  // web_fetch：出网**就是**这个工具本身（不是"某个命令碰巧要联网"）。
  // 这一支的用处不在 L4-network 那条出口（它长在 `if (!policy.writeAsk)` 里，只读/默认两档
  // `writeAsk: true` ⇒ 那两档永远走不到，而 `web_fetch` 的 risk=high 已由 L4-risk 一网打尽）——
  // 而在 `gatedTool` 里 `wantsNetwork` 那一处：`effScope = wantsNetwork ? "once" : r.scope`。
  // 没有它，用户在审批卡上点一次"总是允许"就会 `persistAlwaysRule` 落一条 allow 规则，
  // 之后每次出网都在 `L3-rule` 直接 approve（那一层只豁免 critical）⇒ "出网永不免批"
  // 退化成"出网点一次就永久免批"。与 `run_shell` 跑 curl 同口径：**网络类不放行 scope 记忆**。
  // `as string` 的理由同 `staticRisk` 里那一支：web_fetch 是运行时注入，不在 TOOL_NAMES。
  // web_search / browser_navigate 同族：检索与侧栏页加载都出网、都带回外部不可信内容
  // ⇒ 同一条口径（scope 钉 once + 卡面措辞）。runtime 注入名同样不在 TOOL_NAMES 联合里。
  if ((tool as string) === "web_fetch" || (tool as string) === "web_search") return true;
  if ((tool as string) === "browser_navigate") return true;
  if (isOutboundIrreversibleCall(tool as string, args)) return true;
  if (!isShellFamily(tool)) return false;
  return isNetworkCommand(typeof args.command === "string" ? args.command : undefined);
}

interface RiskChannels {
  risk: RiskLevel;
  reasons: string[];
}

/** §11.7.2「MCP 工具」那一行的输入：server 在 tools/list 里自带的注解。
 *  `annotated` = server **给过** annotations 对象（哪怕只给了 title）；没给 = 无注解 ⇒ 按写处理，
 *  而且自主档也不自动放行——表里豁免的是"写注解"，不是"什么都没标"。 */
export interface McpGrade {
  annotated: boolean;
  readOnly?: boolean;
  destructive?: boolean;
}

/** 第四风险通道：注解。destructiveHint 是 server 自己声明"会破坏远端状态" ⇒ high，
 *  自主档也要送审（§11.7.2 自主列的"risk≥high 送审"）。 */
export function annotationRisk(mcp?: McpGrade): RiskFinding | null {
  return mcp?.destructive === true ? { level: "high", reason: "MCP destructiveHint=true（注解通道）" } : null;
}

/** MCP scoped 注册名（`mcp__plugin_<p>_<s>__<t>` 与 `mcp__<server>__<t>` 两种形态都算）。
 *  实现搬到 ./tool-registry（那边要 import 本模块的依赖链）：本文件从那儿 re-export，导出面逐字不变。 */
export { isMcpScopedName };

/** 这次调用算不算写向：MCP 只有 server 自己标了 readOnlyHint 才算读（fail-closed），
 *  其余（写注解 / 无注解 / 注解里根本没有 readOnly 字段）都按写管；非 MCP 走静态写向表。
 *  入参是 `string` 而非 `ToolName`：MCP 的 scoped 名不在那个联合里，规格面按名判时也拿的是裸名。 */
/** 免逐次审批的文件写三件套（default 档工作区内写）：
 *  只有这三把的目标可以静态归位到工作区；shell / MCP / 未登记名字不在其列，照旧走逐次审批。 */
const WORKSPACE_FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(["write_file", "edit_file", "apply_patch"]);

/** 这次文件写调用的目标是否**全部**落在工作区内（default 档免逐次审批的判据）。
 *  取料复用与冻结闸同一套口径：`args.path`（write_file / edit_file）与补丁逐段路径（apply_patch）。
 *  返回 false = 不能确认全在工作区 ⇒ 照旧逐次审批（fail-closed）：
 *  ① 相对路径归一后仍在工作区内（`relTargetKeyOf` 非 null）——绝对路径里的 `..` 逃逸也被它挡住；
 *  ② 绝对路径必须落在 `workspace` 前缀内；workspace 未接线时绝对路径一律不免批；
 *  ③ 取不出目标（路径缺失 / 畸形补丁）不算「安全」，退回逐次审批。
 *  高风险目标（`.env`、`.git/hooks` 等 pathRisk=high）不在这里挡——风险层先于此分支出卡。 */
function workspaceFileWriteTargets(tool: string, args: Record<string, unknown>, workspace?: string): boolean {
  if (!WORKSPACE_FILE_WRITE_TOOLS.has(tool)) return false;
  const raws: string[] = [];
  if (tool === "apply_patch") {
    if (typeof args.patch !== "string") return false;
    let files: PatchFile[];
    try {
      files = parsePatch(args.patch);
    } catch {
      return false;
    }
    for (const f of files) raws.push(f.path);
  } else if (typeof args.path === "string" && args.path !== "") {
    raws.push(args.path);
  }
  if (raws.length === 0) return false;
  const wsPrefix = workspace !== undefined ? posix.normalize(workspace) : undefined;
  for (const raw of raws) {
    if (relTargetKeyOf(raw) !== null) continue;
    // 归一失败 = 绝对路径（`..` 逃逸返回 null 的两条路已在下面统一处理为不免批——
    // 绝对路径要靠 workspace 前缀判，`..` 相对路径直接不配）。
    if (typeof raw === "string" && raw.startsWith("/") && wsPrefix !== undefined) {
      const norm = posix.normalize(raw);
      if (norm === wsPrefix || norm.startsWith(wsPrefix.endsWith("/") ? wsPrefix : wsPrefix + "/")) continue;
    }
    return false;
  }
  return true;
}

export function isWriteCall(tool: string, mcp?: McpGrade): boolean {
  if (mcp === undefined) return isSideEffectTool(tool);
  return !(mcp.annotated && mcp.readOnly === true);
}

/** 空判卷面（缺省值）：共享一个实例，省掉每次 new Set 的分配。 */
const NO_JUDGE_SURFACE: ReadonlySet<string> = new Set<string>();

/** 目标路径（`path` 键或补丁里的段路径）→ 工作区相对的 posix 键。
 *  返回 null = **不归本闸管**：非字符串 / 空 / 绝对路径 / 带 `..`（那些落在工作区外，
 *  冻结表的键是工作区相对路径，拿它们去查集合只会得到假阴性——不如显式不判，
 *  越界写另有路径校验那一层管）。
 *  两个取料面（`args.path` 与 `parsePatch` 的逐段路径）共用这一格：同一件事两套归一写法
 *  迟早漂成两套口径（本仓点名的「同族出口策略副本」）。 */
function relTargetKeyOf(raw: unknown): string | null {
  if (typeof raw !== "string" || raw === "") return null;
  const rel = raw.split("\\").join("/").replace(/^\.\//, "");
  if (rel === "" || rel.startsWith("/")) return null;
  // 词法归一：`foo/../tests/todo.test.ts` 与 `tests/todo.test.ts` 是同一个文件。
  // 旧实现见到 `..` 直接返回 null（「不归本闸管」）⇒ 冻结文件被 `..` 绕过。
  const norm = posix.normalize(rel);
  if (norm === "" || norm === "." || norm === ".." || norm.startsWith("../") || norm.startsWith("/")) return null;
  return norm;
}

/** 冻结表的命中判定：归一大小写（macOS/Win 默认大小写不敏感；`.AGENT` 与 `.agent` 同文件）。
 *  Linux 保持逐字符：那是两个不同文件，误拒会挡掉合法路径。 */
const CASE_INSENSITIVE_FS = process.platform === "darwin" || process.platform === "win32";
function frozenHit(paths: ReadonlySet<string>, target: string): string | null {
  if (paths.has(target)) return target;
  if (!CASE_INSENSITIVE_FS) return null;
  const lower = target.toLowerCase();
  for (const key of paths) if (key.toLowerCase() === lower) return key;
  return null;
}

/** 单路径那一格（`write_file` / `edit_file` 与所有走 `path` 键的写向调用）：口径逐字不变。 */
function judgeTargetPathOf(args: Record<string, unknown>): string | null {
  return relTargetKeyOf(args.path);
}

/** 一次写向调用要落的**全部**目标路径，外加「这一格的取料是否失败」。
 *  形状取自本闸实测到的缺口：`apply_patch` 的参数键是 `args.patch`——一份统一 diff 全文，
 *  路径躺在正文的 `--- a/x` / `+++ b/x` 里（`src/tools/apply_patch.ts:168`）。只读 `args.path`
 *  ⇒ 它对这条闸整条不可见：**同一张冻结表下 `write_file` 写不动判卷文件、`apply_patch` 写得动**。
 *  `unreadable` 必须单独成一格，不许折进「targets 为空」再当成放行：**读不出这次要写哪些文件**
 *  不等于**要写的文件都安全**（同 `src/frozen.ts` 表解析失败显式抛、`src/providers/catalog.ts`
 *  认不出形状就抛那条成文口径——认不出时必须说出「认不出」）。 */
interface JudgeTargets {
  /** 工作区相对 posix 键；批量形态（apply_patch）逐段一条，可能多条。 */
  targets: string[];
  /** 取料失败 ⇒ 调用方必须 fail-closed（deny），不许静默放行。 */
  unreadable: boolean;
  /** 失败时点名读不出的是哪一格（畸形 / 没有任何段 / 段有内容却没有目标路径）。 */
  why?: string;
}

/** 补丁正文 → **每一个**被改文件的路径（逐条，不许只看第一条：多文件补丁正是绕过单路径取料
 *  的天然形状——第一条落在别处、冻结文件排在第二位就能整笔溜过去）。
 *  路径口径的归一**在这一层**做完，不在调用点各削一次：`parsePatch` 已经剥掉 `--- a/` / `+++ b/`
 *  前缀与成对引号，并把 `/dev/null` 折成 op（create / delete）而不是当路径留着
 *  （`src/tools/patch-parse.ts` 的 `pathOf`）；剩下接住的就是 `relTargetKeyOf` 那一格——
 *  工作区外目标按既有口径不归本闸管，段里连目标都没有才算读不出。 */
function patchTargetsOf(patch: string): { targets: string[]; unreadable: boolean; why?: string } {
  let files: PatchFile[];
  try {
    files = parsePatch(patch);
  } catch (e) {
    // 畸形补丁（半截 hunk、表头不在段内）在工具层也会被拒，但那条回执走的是执行侧：
    // 解析不开就是「读不出要写谁」，判卷闸不能等到执行再出声。
    return { targets: [], unreadable: true, why: e instanceof Error ? e.message : String(e) };
  }
  if (files.length === 0) {
    return { targets: [], unreadable: true, why: "补丁里没有任何 `diff --git` 段（空补丁或全是噪声行）" };
  }
  const targets: string[] = [];
  const blind: string[] = [];
  for (const f of files) {
    const key = relTargetKeyOf(f.path);
    if (key !== null) {
      targets.push(key);
      continue;
    }
    // 只有「带内容 hunk 却没有可识别目标」的段才算读不出。两格刻意不合并：
    //  · 绝对路径 / 带 `..` 的段是**认得出但落在工作区外**，与 `args.path` 那格同口径（越界另有校验层）；
    //  · 纯模式变更 / 删除 / 改名 / 二进制那几类段 `apply_patch` 自己不落盘（`apply_patch.ts:190-205`
    //    逐类拒绝或跳过），把它们也算成读不出会误伤合法补丁。
    if (f.path.trim() === "" && f.hunks.length > 0) {
      blind.push(`补丁第 ${String(f.headerLine)} 行的段有内容改动，却没有可识别的目标路径`);
    }
  }
  if (blind.length > 0) return { targets, unreadable: true, why: blind.join("；") };
  return { targets, unreadable: false };
}

/** 判卷闸的取料面：这一调用要写的**所有**目标路径（原来只有一条 `args.path`，于是批量形态整条不可见）。 */
function judgeTargetsOf(tool: string, args: Record<string, unknown>): JudgeTargets {
  const one = judgeTargetPathOf(args);
  const targets = one === null ? [] : [one];
  // 只认 `apply_patch` 这一个参数契约（`args.patch` = diff 全文）。`patch` 不是字符串时
  // 工具层自己先拒（`apply_patch.ts:169`），这一次调用根本没有可落的目标，此处不编「读不出」。
  if (tool === "apply_patch" && typeof args.patch === "string") {
    const parsed = patchTargetsOf(args.patch);
    return {
      targets: [...targets, ...parsed.targets],
      unreadable: parsed.unreadable,
      ...(parsed.why !== undefined ? { why: parsed.why } : {}),
    };
  }
  // ⑥号边界关闭（2026-11-13）：shell 写/毁原语的目标也进冻结闸的取料面。
  if (tool === "run_shell" && typeof args.command === "string") {
    return {
      targets: shellWriteTargetsOf(args.command).map((t) => relTargetKeyOf(t)).filter((t): t is string => t !== null),
      unreadable: false,
    };
  }
  return { targets, unreadable: false };
}

const REDIRECT_RE = /^[0-9*&]?>{1,2}\|?$/;

/** shell 写/毁原语的目标提取（覆盖集与边界见 judgeTargetsOf 的注释）。
 *  伪目标无害：非冻结键（如 `&&`、`git`）归一后不落冻结集，照旧放行。 */
function shellWriteTargetsOf(command: string): string[] {
  const toks = tokenize(command);
  const out: string[] = [];
  const push = (t: string | undefined): void => {
    if (t === undefined) return;
    out.push(t);
  };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i] as string;
    if (REDIRECT_RE.test(t)) {
      push(toks[i + 1]);
      continue;
    }
    switch (t) {
      case "tee":
      case "rm":
      case "mv":
        for (const f of toks.slice(i + 1)) if (!f.startsWith("-")) push(f);
        break;
      case "cp": {
        const rest = toks.slice(i + 1).filter((f) => !f.startsWith("-"));
        push(rest.at(-1));
        break;
      }
      case "sed": {
        const rest = toks.slice(i + 1);
        if (rest.some((f) => f === "-i" || f.startsWith("-i."))) {
          const positional = rest.filter((f) => !f.startsWith("-"));
          for (const f of positional.slice(1)) push(f);
        }
        break;
      }
    }
  }
  return out;
}

function collectRisk(
  tool: ToolName,
  args: Record<string, unknown>,
  s: AutonomySession,
  mcp?: McpGrade,
): RiskChannels {
  const ann = annotationRisk(mcp);
  const findings: (RiskFinding | null)[] = [
    staticRisk(tool, args),
    modelRisk(args),
    // 沙箱通道仍按静态表判：它说的是「本仓 Seatbelt 罩不住的本地写面」，MCP 调用根本不经过那层，
    // 无注解的 MCP 写在下面 L0/档位层按写处理（不是靠这条通道抬风险）。
    sandboxRisk(s.sandboxAvailable, tool, isSideEffectTool(tool)),
    ann,
  ];
  let risk: RiskLevel = "none";
  const reasons: string[] = [];
  for (const f of findings) {
    if (f === null || f.level === "none") continue;
    risk = maxRisk(risk, f.level);
    reasons.push(f.reason);
  }
  if (isOutboundIrreversibleCall(tool as string, args)) {
    reasons.push(formatOutboundApprovalSummary(tool as string, args).summaryText);
  }
  return { risk, reasons };
}

/** 四层评估管线（纯函数，先命中先短路）。
 *  `mcp` = 该工具的 MCP 注解（非 MCP 调用不传）；§11.7.2 的 MCP 那一行没有别的输入源。 */
export function evaluate(
  tool: ToolName,
  args: Record<string, unknown>,
  s: AutonomySession,
  mcp?: McpGrade,
): EvaluateDecision {
  const cmd = isShellFamily(tool) && typeof args.command === "string" ? args.command : undefined;
  // 名字带 `mcp__` 就是 MCP 调用：调用方没递注解时**按无注解处理**（写向、fail-closed）。
  // 把"少传一个参数"读成"这不是 MCP"，等于把本次要修的洞换成另一种形状再埋一遍。
  const grade: McpGrade | undefined = isMcpScopedName(tool) ? (mcp ?? { annotated: false }) : undefined;
  const channels = collectRisk(tool, args, s, grade);
  const risk = channels.risk;

  // ---- L0 硬边界：只读档摘除（规则库不能复活被摘除的工具）+ 方案门（M1b 写禁）----
  if (s.mode === "read-only" && isWriteCall(tool, grade)) {
    return {
      verdict: "deny",
      layer: "L0-hard",
      reason: grade === undefined ? "只读档摘除写向工具" : "只读档只放行带 readOnlyHint 注解的 MCP 工具（§11.7.2 只读注解白名单）",
    };
  }
  // ---- L0 Tier 3 认证浏览器隔离：无人值守/定时运行严禁读取或驾驶侧栏浏览器（persist:cairn-browser）----
  if (s.unattended === true && classifyNetworkTool(tool as string, args) === "session-auth-browser") {
    return {
      verdict: "deny",
      layer: "L0-hard",
      reason: "无人值守运行禁止访问认证浏览器（Tier 3 session-auth-browser 隔离，禁止读取 persist:cairn-browser 登录态）",
    };
  }
  if (s.sessionBrowserAuthByDomain === false && classifyNetworkTool(tool as string, args) === "session-auth-browser") {
    return {
      verdict: "deny",
      layer: "L0-hard",
      reason: "Tier 3 会话内认证浏览器已在网络权限设置中关闭（需在设置中开启按域授权后方可使用）",
    };
  }
  // ---- L0 判卷面：冻结表点名的文件，任何档位、任何 allow 规则都写不了 ----
  // 放在 deny/ask/allow 之前与只读档、方案门同层，理由是同一条：**规则库不许复活被硬闸摘掉的动作**。
  // 真模型评测实测到模型会改 `tests/todo.test.ts`（`BASE_SYSTEM` 纪律 6 明文禁止却没拦住），
  // ⇒ 判卷面的完整性不能靠提示词自觉。
  // 取料走 `judgeTargetsOf`（一次调用的**全部**目标）：闸原先只读 `args.path`，而 `apply_patch`
  // 的路径在 `args.patch` 正文里 ⇒ 同一张表下 write_file 写不动、apply_patch 写得动（2026-10-08 修）。
  // run_shell 一并进闸（⑥号边界关闭的一半）：它不在写向静态表里，旧条件把它整族漏掉——
  // 闸进了 shell 也不扰民：提取不出目标的常规命令 targets 为空、原路放行。
  if (s.frozenJudgePaths.size > 0 && (isWriteCall(tool, grade) || tool === "run_shell")) {
    const targets = judgeTargetsOf(tool, args);
    if (targets.unreadable) {
      // 取不出目标 ⇒ 这条闸**没法判**。没法判不许折成判通过：把「读不到目标」读成「目标安全」，
      // 等于给绕过留第二道门（畸形补丁＝不用交代目标就能写）。成文口径：认不出必须说出「认不出」。
      return {
        verdict: "deny",
        layer: "L0-hard",
        reason:
          `判卷面冻结闸没法判：认不出这条补丁要写哪些文件（${targets.why ?? "取料失败"}）` +
          "⇒ 无法确认它不落在冻结判卷文件上，按 fail-closed 拒绝（「读不到目标」不等于「目标安全」）。" +
          "请把 diff 补成每段都带 `--- a/<路径>` / `+++ b/<路径>` 的完整 `diff --git` 段，或改用 write_file / edit_file 显式给 path；" +
          "判据有缺陷请写 BLOCKED.md 要求换判据，不许改代码去绕",
      };
    }
    // 逐条判，不是只判第一条（批量形态一次可落多处）。
    for (const target of targets.targets) {
      const hit = frozenHit(s.frozenJudgePaths, target);
      if (hit === null) continue;
      return {
        verdict: "deny",
        layer: "L0-hard",
        reason:
          `判卷文件冻结：${hit}（sha256 基线在 ${FROZEN_TABLE_REL}）` +
          "——判据有缺陷请写 BLOCKED.md 要求换判据，不许改代码去绕",
      };
    }
  }

  // ---- 完全允许档（2026-11-03 业主裁决）：判卷面冻结闸之后、其余一切之前短路放行 ----
  // 保留的唯一硬边界是上面那道判卷面冻结闸（评测文件完整性，不是"要不要人点头"）。
  // 2026-11-03 起不再保留 L0 方案门、L1 deny 规则、出网一次性批准——业主原话是
  // 「完全允许是什么都允许，让 agent 足够自治」；这条与旧注释（2026-10-24 保留 L1/方案门/出网）
  // 相反，旧口径作废。撤下的还有 L2 ask 规则、L3 断路器、L4 风险/critical/MCP 未注解。
  if (policyOf(s.mode).askNothing === true) {
    // 沙箱不可用（自检 false）时写向操作不得无审批裸跑：sandboxRisk 已把这类调用抬成 high，
    // 完全允许档的 askNothing 短路会把这条通道一起绕掉（没有审批卡、也不进 Seatbelt）。
    // 退回 ask：交互态出审批卡，无人值守 askGate 缺席按 fail-closed 拒绝。
    if (s.sandboxAvailable === false && isSideEffectTool(tool)) {
      return {
        verdict: "ask",
        layer: "L4-risk",
        reason: "沙箱不可用（降级）：完全允许档的写向操作仍需逐次确认",
        risk,
        riskReasons: channels.reasons,
      };
    }
    return { verdict: "approve", risk, layer: "L3-mode", auto: { source: "mode" } };
  }

  // ---- L0 方案门：先批后写（完全允许档之外仍生效）----
  // 同样按「写向」的统一口径判：一个 allow 规则能复活未批 plan 期间的 MCP 写调用，
  // 却复活不了 write_file——同一轮里两种口径就是这条规则的漏洞形状。
  if (s.planBlocked() && isWriteCall(tool, grade)) {
    return {
      verdict: "deny",
      layer: "L0-hard",
      reason:
        grade === undefined
          ? "方案门：先批后写（当前没有已批准的方案）"
          : "方案门：先批后写（当前没有已批准的方案；MCP 未标 readOnlyHint 按写处理）",
    };
  }

  // ---- Tier 1 出站检查：web_search 查询含密钥或工作区内部草稿时，无论是否已绑定/免批一律拦下 ----
  if ((tool as string) === "web_search" && typeof args.query === "string" && args.query.trim() !== "") {
    const egress = inspectSearchQueryEgress(
      args.query,
      s.workspace !== undefined ? { workspace: s.workspace } : {},
    );
    if (!egress.ok) {
      return {
        verdict: "deny",
        layer: "L1-deny",
        reason: "web_search 出站检查拦截：" + (egress.reason ?? "包含敏感凭据或工作区内部草稿"),
      };
    }
  }

  // ---- L1 deny 规则：命中即拦 ----
  const chain = judgeChain(s.rules, tool, cmd);
  if (chain.verdict === "deny") {
    return { verdict: "deny", layer: "L1-deny", reason: ruleHitReason("deny 规则命中", chain) };
  }

  // ---- L2 ask 规则：命中即强制审批，任何档位含自主档都绕不过 ----
  // 「总是允许」的前缀命中后还剩载荷（consentGap）也走这一层：决策根据同样是"规则层要问人"，
  // 只是命中的是 allow 条目的**同意范围**而不是某条 ask 规则，所以 reason 分开写。
  if (chain.verdict === "ask") {
    return {
      verdict: "ask",
      layer: "L2-ask-rule",
      reason:
        chain.consentGap === true
          ? `「总是允许」不覆盖这条命令的载荷（原规则 ${chain.ruleId}）`
          : chain.headBeyondKnown === true
            ? ruleHitReason("deny 命中但降为必问", chain, `命令首词「${chain.headToken ?? ""}」不在已知包装器表里，判不准它是包装器还是被输出的文本`)
            : ruleHitReason("ask 规则命中", chain),
      risk,
      riskReasons: channels.reasons,
    };
  }

  // ---- L3 档位层 ----
  // 规则库 allow 命中放行（§11.7.2 矩阵）；但 critical 任何档位强制审批，allow 规则也批不掉
  if (chain.verdict === "allow") {
    if (risk === "critical") {
      return {
        verdict: "ask",
        layer: "L4-critical",
        reason: isOutboundIrreversibleCall(tool as string, args)
          ? "critical 任何档位强制审批（allow 规则不豁免）：" + formatOutboundApprovalSummary(tool as string, args).summaryText
          : "critical 任何档位强制审批（allow 规则不豁免）",
        risk,
        riskReasons: channels.reasons,
      };
    }
    // 「总是允许」在 UI 上落成**裸工具名** allow（无 pattern）：一次普通 write_file 批准
    // 不能把 `.env` / `.git/hooks` 这类 high 风险路径一起免掉（非 shell 的 scopeKey 也是工具级）。
    // 例外（2026-11-12）：宿主设置种下的联网免批规则（id 前缀 `web-auto-approve:`，agent-runner 只在
    // host settings 总闸开时种内存 allow，workspace 层永远拿不到）不是 UI「总是允许」——不豁免它，
    // 「联网免批」这条 2026-11-05 业主裁决就永远被这条守卫打不通（实测：设置开 ⇒ 仍每次问）。
    // 豁免面按 id 前缀收口，不按工具名：用户手写的裸 allow（UI 批准落库／permissions.json，加载器
    // 会重生成 id，伪造不了前缀）照旧被拦。critical 守卫与 shell 侧网络红线（L4-network／sandbox 出口）
    // 原样不动——豁免的是「问不问」，不是风险判据本身。
    if (risk === "high"
        && chain.pattern === undefined
        && !isShellFamily(tool)
        && staticRisk(tool, args).level === "high"
        && !chain.ruleId?.startsWith("web-auto-approve:")) {
      return {
        verdict: "ask",
        layer: "L4-risk",
        reason: "高风险路径不随「总是允许该工具」一起放行：仍需逐次确认",
        risk,
        riskReasons: channels.reasons,
      };
    }
    return { verdict: "approve", layer: "L3-rule", risk, auto: { source: "rule", ruleId: chain.ruleId } };
  }
  const policy = policyOf(s.mode);
  // ---- Tier 4 外发/不可逆操作：任何设置、档位或工具名登记状态均始终逐次人工确认（携带收件人/载荷/目标摘要）----
  if (isOutboundIrreversibleCall(tool as string, args)) {
    return {
      verdict: "ask",
      layer: "L4-critical",
      reason: "Tier 4 外发/不可逆操作始终需逐次人工确认：" + formatOutboundApprovalSummary(tool as string, args).summaryText,
      risk,
      riskReasons: channels.reasons,
    };
  }
  // ---- 未登记工具名（M7）：默认方向曾经是反的 ----
  // 走到这里的名字，规则库（L1/L2/L3-rule）与 MCP 注解**都没对它说过一句话**。旧实现对此一律放行
  //  （`isWriteCall` → `isSideEffectTool` 是黑名单 ⇒ 未登记即非写向 ⇒ 一路 L4-pass），
  //  于是「新增一族工具却忘了登 SIDE_EFFECT_TOOLS」会静默绕过只读档与方案门。
  //  与同一个函数里「未列出的**档位**取 ask」的方向相反：未知档位保守、未知工具激进，标准不一。
  //
  //  位置：L1/L2/L3-rule **之后**——用户在权限文件里对某个名字写了 allow/deny/ask，
  //  那就是对这个名字**做过决定**，通用规则不该覆盖它（否则一条 allow 规则会被这条守卫吃掉）。
  //  裁决取 **ask** 而不是 deny：ask 在这里会真的出审批卡（agent-runner 的 gatedTool/gatedMcpTool），
  //  交互时人看得见；无人值守时 askGate 缺席自动降 unattended-deny。
  //  刻意**不**在 checkPermission 那侧也加一条：那边收不到会话工具表，加了必然误拒运行期注入的
  //  工具，且会把 loop.ts:423 那道 blockedBy:"unknown-tool" 的会话闸顶掉（撤回理由见 index.ts）。
  if (!isKnownToolName(tool)) {
    return {
      verdict: "ask",
      layer: "L4-mcp-unannotated",
      reason:
        `未登记工具名「${tool}」：按写处理并逐次审批` +
        "（新增工具族未登 KNOWN_TOOL_NAMES / SIDE_EFFECT_TOOLS——规则库与注解都没判过它，没人判过不等于没人有害）",
      risk,
      riskReasons: channels.reasons,
    };
  }
  // 断路器：凡吃 scope 记忆的档位，触发后一律退回逐次审批（§11.7.6「直至会话重开」）。
  // auto 不吃记忆 ⇒ 那条计数在 auto 永远不涨，本式对 auto 恒等于 policy.writeAsk。
  const askEachWrite = policy.writeAsk || (policy.scopeMemory && s.breakerTripped);
  if (isWriteCall(tool, grade)) {
    // 「本会话允许这类」在两档生效（默认档 / 引导档）：引导档的风险线以下本就直接放行，
    // 这条快捷存在的意义就是让**中风险**的那批（编辑、装包）也只问一次。
    const key = scopeKey(tool, args);
    // 单行不折：`autonomy-network-once` 锚点的针脚是这条表达式的一部分（拆行会把它顶成空操作）。
    // high/critical 不因 scope 记忆免批：非 shell 的 scopeKey 是工具级（`write_file␟*`），
    // 一次普通写批准会把 `.env` / `.git/hooks/*` 这类敏感路径一起放行——风险层必须仍能出卡。
    const scopeAllowed = policy.scopeMemory && risk !== "high" && risk !== "critical" && !s.breakerTripped && !isNetworkCommandCall(tool, args) && s.sessionScopes.has(key);
    if (scopeAllowed) {
      return { verdict: "approve", layer: "L3-scope", risk, auto: { source: "session_scope", ruleId: key } };
    }
    // default 档的工作区内文件写免逐次审批（2026-12-23 业主裁决）：改工作区内的文件有覆盖前
    // 快照兜底（snapshotId → file_restored 可撤回），逐次审批对判断不了 edit 内容的用户只是
    // 无脑点允许。安全网不在这里的四处：
    //  · 风险层先于此分支：敏感路径（.env / .git/hooks）、模型 requires_approval、沙箱降级
    //    都把 risk 抬到 high/critical ⇒ 走不到这里，照旧出卡；
    //  · 目标不全在工作区（绝对路径出界 / `..` 逃逸 / 补丁读不出）⇒ 退回逐次审批；
    //  · 断路器触发 ⇒ 整档退回逐次审批（与 scope 记忆同一闸）；
    //  · 方案门（L0）与冻结判卷面（L0）在这之前已经各自拦过一遍。
    //  · 无人值守不免批：审批门在管道/CI/--unattended 下当场按拒绝收束的契约不因免批被绕开
    //    ——免批省的是「人点允许」这一步，无人值守本来就没有人可问，维持 fail-closed。
    if (
      policy.workspaceWriteAuto
      && s.unattended !== true
      && !s.breakerTripped
      && risk !== "high"
      && risk !== "critical"
      && workspaceFileWriteTargets(tool, args, s.workspace)
    ) {
      return { verdict: "approve", layer: "L3-mode", risk, auto: { source: "mode" } };
    }
    if (askEachWrite) {
      return {
        verdict: "ask",
        layer: "L3-mode",
        reason: s.breakerTripped
          ? `断路器触发：连续自动放行达 ${String(MAX_AUTO_APPROVALS)}，降级为逐次审批（直至会话重开）`
          : grade === undefined ? `${policy.label}逐次审批` : `${policy.label}逐次审批（MCP 未标 readOnlyHint）`,
        risk,
        riskReasons: channels.reasons,
      };
    }
  }

  // ---- L4 风险层：三通道任一命中即产生审批；critical 任何档位强制审批（自主档不是 bypass）----
  if (risk === "critical") {
    return { verdict: "ask", layer: "L4-critical", reason: "critical 任何档位强制审批", risk, riskReasons: channels.reasons };
  }
  // 出口顺序 = 今天的顺序（风险线在前、注解与网络在后），改顺序会让同一调用换一层，
  // askByLayer 读数与既有判据都会跟着动——本笔只换「哪条线」，不换「谁先答」。
  if (RISK_ORDER[risk] >= RISK_ORDER[policy.riskAskAt]) {
    return {
      verdict: "ask",
      layer: "L4-risk",
      reason: policy.writeAsk
        ? `风险≥${policy.riskAskAt} 送审`
        : `风险≥${policy.riskAskAt} 送审（${policy.label}）`,
      risk,
      riskReasons: channels.reasons,
    };
  }
  if (!policy.writeAsk) {
    const network = isNetworkCommandCall(tool, args);
    if (grade !== undefined && !grade.annotated) {
      // 表里自主/引导两列豁免的是"写注解"（server 明说了它是写），**什么都没标**不在豁免之列：
      // 让一个自报家门的 server 比沉默的 server 拿到更少审批，等于奖励不写注解。
      return {
        verdict: "ask",
        layer: "L4-mcp-unannotated",
        reason: `MCP 无注解：按写处理，${policy.label}亦逐次（§11.7.2 fail-closed）`,
        risk,
        riskReasons: channels.reasons,
      };
    }
    // 引导档的风险线已在 medium，网络命令在那之前就被上一条拦下了 ⇒ 这条出口服务的是自主档
    // （它的线是 high，出网审计要比一般动作严一级）。
    if (network && RISK_ORDER[risk] >= RISK_ORDER.medium) {
      return {
        verdict: "ask",
        layer: "L4-network",
        reason: "网络类命令 risk≥medium 送审（自主档，出网审计）",
        risk,
        riskReasons: channels.reasons,
      };
    }
  }

  return { verdict: "approve", layer: "L4-pass", risk };
}
// ---- 断路器 helper（调用方维护计数，evaluate 保持纯函数）----

/** scope 自动放行生效一次：计数 +1；达到上限即触发断路器（此后逐次审批，直至会话重开）。 */
export function noteScopeApproval(s: AutonomySession): void {
  s.consecutiveAutoApprovals += 1;
  if (s.consecutiveAutoApprovals >= MAX_AUTO_APPROVALS) s.breakerTripped = true;
}

/** 手工决议打断「连续」链（断路器计的是连续自动放行）。 */
export function noteManualDecision(s: AutonomySession): void {
  s.consecutiveAutoApprovals = 0;
}

export function noteCriticalDenial(s: AutonomySession): void {
  s.consecutiveCriticalDenials += 1;
}

export function noteCriticalResolved(s: AutonomySession): void {
  s.consecutiveCriticalDenials = 0;
}

/** critical 连续被拒达上限 → 降档提示（§11.7.6）。 */
export function downgradeSuggestion(s: AutonomySession): string | null {
  if (s.consecutiveCriticalDenials < CRITICAL_DENIAL_LIMIT) return null;
  return `critical 连续 ${String(s.consecutiveCriticalDenials)} 次被拒——建议降档回默认档`;
}

/** 模型可见工具表：只读档把写向工具摘除（§11.7.2，Claude bare-name deny 同构）。
 *  ⚠️ 覆盖范围**只有静态注册表那一组**（名单读 `TOOL_NAMES`，不再手抄第二份）；
 *  注入工具（`spawn_agent` / `remember` / 定时五件 / `cancel_agents` …）不在这里，
 *  它们的只读可达性由 `src/agent/tool-surface.ts` 声明、`tool-surface-parity` 拿真发货的
 *  `gateToolSpecs("read-only")` 逐行对账。原先这句写「与 gateToolSpecs 同源」是假的
 *  （实测面 20 把 / 表 10 把），而 `autonomy-check` 的只读断言读的是这张表 ⇒ 它证明的是静态子集。 */
export function toolTableFor(mode: PermissionMode): ToolName[] {
  const all: ToolName[] = [...TOOL_NAMES];
  if (mode === "read-only") {
    return all.filter((t) => !isSideEffectTool(t));
  }
  return all;
}
