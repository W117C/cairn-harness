// IPC 协议：main / preload / renderer 共享的类型（除协议版本常量外全部 type-only，跨层引用
// 不产生运行时依赖；版本常量是唯一运行时出口，SEMA §3.5/§12——src-execution-path 棘轮的
// 纯类型面豁免随 Phase 3 版本化撤名，执行路径由 tests/ipc-protocol-version.test.ts 供给）。
import type { AgentEvent, EventRef, SessionRef, SessionView, TurnBoundaryEvent } from "../events";
import type { PermissionMode } from "../permissions";
import type { SessionSurfaceMode } from "../surface-mode";
import type { ToolName } from "../tools/base";
import type { SandboxStatus } from "./sandbox";
import type { AppSettings } from "./settings";
import type { OnboardingGroup } from "./onboarding-groups";
import type { ScheduleSnapshot } from "./scheduler";
import type { IdleTaskAction, IdleTaskInput, IdleTaskResult, IdleTaskSnapshot } from "./idle-tasks";
import type { BackgroundTaskStatus } from "../tools/background-tasks";
import type { SubagentMarkdown, SubagentSettingsSnapshot } from "./subagent-settings";
import type { UserIntegrationSaveResult } from "./user-integration-settings";
import type { LicenseImportOutcome, LicenseState } from "./license";
import type { BuildInfo } from "./build-info";
import type { PreferencePatch } from "./preferences";
import type { UpdateCheckResult } from "./updater";
import type { AddProjectInput, ProjectRecord } from "./project-registry";
import type { ChangeDiffPayload } from "./change-diff";
import type { ListDirPayload, ReadTextPayload } from "./workspace-fs";
import type { EmptySessionCandidate } from "./empty-sessions";
import type { SessionMetadataRecord } from "./session-metadata";
import type { RunAttachmentReference } from "./run-attachments";
import type { SessionQueueEntry } from "./sessions";
import type { LspStatus } from "../tools/lsp";
import type { ThinkingEffort } from "../providers/capabilities";
import type { ProviderInfo } from "./provider-runtime";
import type { CapabilityReadout } from "./doctor";
import type { McpServerConfig } from "../agent/plugins/types";
// v9：建议单发的结果形状事实源在 suggest-next（分类 + hint 的构造与失败面同源）；这里只转发类型。
import type { SuggestNextResult } from "./suggest-next";
import type { OrchestrationAddress, OrchestrationSubmitRequest, OrchestrationControlRequest, OrchestrationResponse } from "./orchestration-service";
import type { MarketplaceCatalogReadout } from "./plugin-marketplace-store";
import type { PluginInstallJob } from "./plugin-install-jobs";
import type { InstalledPluginRecord, PluginInstallScope } from "./plugin-install-registry";
import type { PluginImportRequest } from "./plugin-source";
import type { PluginUpdateCheck } from "./plugin-update-check";
export type { OrchestrationAddress, OrchestrationSubmitRequest, OrchestrationControlRequest, OrchestrationResponse, OrchestrationSnapshot } from "./orchestration-service";
export type { MarketplaceCatalogReadout } from "./plugin-marketplace-store";
export type { PluginInstallJob, PluginInstallJobState, PluginInstallReview } from "./plugin-install-jobs";
export type { InstalledPluginRecord, PluginInstallScope } from "./plugin-install-registry";
export type { PluginImportRequest, PluginSource } from "./plugin-source";
export type { PluginUpdateCheck, PluginUpdateStatus } from "./plugin-update-check";

export type { AgentEvent } from "../events";
/** 现有实时推送通道也能通知界面收起上一段回复。会话历史仍用 AgentEvent。 */
export type LiveAgentEvent = AgentEvent | TurnBoundaryEvent;
export type { PermissionMode } from "../permissions";
export type { AppSettings } from "./settings";
export type { AddProjectInput, ProjectRecord } from "./project-registry";
/** 项目列表的派生行：`missing` 由 listProjects 按盘点算，不写进 registry。
 *  侧栏据此标「目录失联」；记录本身仍可被 relocate 修好。 */
export interface ProjectListEntry extends ProjectRecord {
  missing?: boolean;
  /** 这个目录是不是 git 仓库（list 时现算，不写回 registry）。
   *  隔离工作树入口据此在点之前就置灰并说明，而不是点了吃 git fatal。 */
  gitRepo?: boolean;
}
export type { SessionMetadataRecord } from "./session-metadata";
export type { RunAttachmentReference } from "./run-attachments";
export type { SessionQueueEntry } from "./sessions";
export type { ThinkingEffort } from "../providers/capabilities";
export type { SuggestNextResult, SuggestNextReason } from "./suggest-next";
export type { ProviderInfo } from "./provider-runtime";
export type { CapabilityReadout } from "./doctor";
export type { ProjectDiagnosis, ProjectDiagnosisVerdict } from "./project-templates";
export type { DiscoveryProtocol } from "../providers/discovery";
export type { DiscoveredRow } from "../providers/provider-draft";
// 本地也要用这两个名字（`export type { X } from` 只做再导出，不进本文件的作用域）
import type { DiscoveryProtocol } from "../providers/discovery";
import type { DiscoveredRow } from "../providers/provider-draft";
import type { PreviewSnapshot } from "./project-preview";
// v12：导入诊断三态的形状事实源在 project-templates（判定与文案同源）；这里只转发类型。
import type { ProjectDiagnosis } from "./project-templates";
// v25：Evolve 只读报告（经验/实验/候选/预算/冻结）；main 现读工作区 .agent/evolve。
// v44：Evolve 冻结开关（人工治理写/删 STOP；报告仍是只读快照）。
import type { DoctorReport } from "./doctor";
import type { EvolveReport } from "./evolve/report";
export type { EvolveReport } from "./evolve/report";
/** v45：人工激活一条过门经验的结果（拒绝原因可见；报告是动作后的最新快照）。 */
export interface EvolveActivateResult {
  ok: boolean;
  reason?: string;
  report: EvolveReport;
}
// v18：会话正文检索的结果类型（三态联合）。`import type` 编译期擦除 ⇒ 渲染层产物零运行时 import src。
import type { SessionSearchResult } from "./session-search";
export type { SessionSearchResult } from "./session-search";
import type { ProviderConnectionResult } from "./provider-connection";
import type { SearchProvider } from "../tools/web-search";
export type { SearchProvider } from "../tools/web-search";

// ---- SEMA §3.5/§12：IPC 协议版本化 ----
/** 协议兼容面唯一事实源：renderer 的期望版本经 vite define 构建期注入（App.tsx 挂载即比对
 *  主进程实况 `protocolVersion()`），失配 fail-closed 亮 fatal 面——老渲染层配新主进程（或反向）
 *  不许静默错位。改协议形状（AgentApi 增删/字段语义变）= bump 这里，并以 desktop-panel 提案
 *  走同一流水线（§3.5）。v4 = 变更审阅通道（changeDiff）；v5 = 窗格后端通道批（file/terminal/browser）；
 *  v6 = 产品第一批（模板建项 / 预览运行时 / 项目导出 / 连接自检）；
 *  v7 = 全量补全批（朗读 say / 路径动作 / 浏览器元素选择 / 浏览器清除数据）；
 *  v8 = 附件选择批（dialog 选文件——附件引用「选择文件…」）；
 *  v9 = 建议批（suggestNext——「Tab 想下一条」按上下文单发模型调用）；
 *  v10 = 能力在场性批（capabilities——搜索端点配没配，让「模型为什么少一把工具」上屏）；
 *  v11 = 主界面重做批（git 两闸 / 项目内模糊搜索 / 最近打开 / 粘贴落盘 / 快照还原 / Finder 显示）；
 *  v12 = 导入诊断批（projectDiagnose——导入已有文件夹先给三态诊断，ADR 0004 §4）；
 *  v13 = 记忆正文批（MemoryTopicPayload 增 body——「主题正文」快照面接通，§8 #15 销账）；
 *  v14 = 跨会话用量批（usageLedger——头像菜单「用量统计」的「全部会话」口径）；
 *  v15 = 会话日志批（sessionLog——错误条/命令面板「查看日志」的只读尾部）。
 *  v16 = 会话定位批（openSession 增可选 workspace——跨项目同名 id 必须开对转录）；
 *  v17 = 终端尺寸批（terminalResize——xterm 行列同步到真实 PTY）；
 *  v18 = 会话全文检索批（sessionSearch——搜**会话正文**而不是文件；结果是三态，
 *  「没量到 ≠ 没有」由类型层面分开，见 src/main/session-search.ts）。
 *  v19 = 指针分叉来源批（openSession 附 SessionRef + SessionView；会话 mutation/队列/注释
 *  增加可选 workspace——两个工作区同名 id 必须精确寻址，歧义拒绝）。
 *  v20 = 联网搜索设置（窗口工作区内保存服务地址、安全密钥与显式单次检索测试）。
 *  v21 = 完成通知点击直达（新增 push onNotificationOpen；点击载荷带 sessionId + workspace）。
 *  v22 = 插件面板 MCP 激活态（PluginPanelSnapshot 增 activeMcpServers / activeMcpTools /
 *  mcpServerSummaries——设置页显示整台/按工具激活的 server）。
 *  v23 = Plan 模式一等入口（RunRequest 增可选 planRequired——按轮覆盖 settings 默认）。
 *  v24 = 显式 workspace/session 的编排预览、提交与控制。
 *  v25 = Evolve 只读报告（evolveReport——经验/实验/候选/预算/冻结态上屏）。
 *  v26 = 设置首读问题上屏（StateResponse 增 settingsIssue——设置文件坏了要说出来，不静默用缺省）。
 *  v27 = 签名插件目录只读读数（marketplaceCatalog——live / verified cache / unavailable 三态）。
 *  v28 = 插件安装 job、已装列表、启用/禁用与卸载后端面（市场 UI 仍由 PLUGIN-2 消费）。
 *  v29 = Git/本地统一导入、来源绑定更新、本地目录选择与已安装配置。
 *  v30 = 调度快照带装载警告与损坏标志（ScheduleSnapshot 增 warnings / definitionsCorrupt——
 *        自动化文件坏了要在页面上说出来，桌面没有控制台可看）。
 *  v31 = 设置重读入口（reloadSettings——外部修好 settings.json 后不重启即可恢复）。
 *  v32 = AppSettings 增 notifyOnComplete（完成通知开关；缺省开，行为与既有一致）。
 *  v33 = ＋reportViewing（主进程知道窗口在看哪个会话——通知判据「不在看那个会话」）。
 *  v34 = ＋doctor（桌面「运行诊断」：复用 CLI 的检查核，只读）。
 *  v35 = 会话级偏好（model/thinking 随 sidecar 持久化＋sessionPrefsSet；列表带 model/thinking）。
 *  v47 = 撤销全局经验（evolveGlobalRevoke；全局账 patch 转 dormant，跨 workspace 注入停用）。
 *  v48 = 全局经验冻结开关（evolveGlobalSetFrozen；写/删全局 STOP，与 workspace STOP 分开）。
 *  v49 = 恢复全局经验（evolveGlobalActivate；dormant → active，复核 ≥3 库证据）。
 *  v50 = 会话运行控制携带 workspace；目标校验拒绝带 code，不触发陈旧旗自动续发。
 *  v51 = RunResponse.accepted 区分未接收的请求和已接收后的执行失败，供队列安全恢复。
 *  v52 = 读 LSP 状态（lspStatus；第 996 页那份跨进程可读的运行态第一次进桌面——只读、不起进程、不改授权）。
 *  v53 = 子 Agent 角色、配置迁移、闲时队列与会话后台命令管理。
 *  v54 = 壁纸设置行（wallpaperPick——外观分段里选本机图片，校验后落设置）。
 *  v55 = goal 写入与旁路（sidechat 新建/提问/提升/清单）携带 workspace——都落目标会话自己的
 *        工作区日志/目录；只带 sessionId 会写进启动工作区的单例根 ⇒ 幽灵会话、跨项目串内容。
 *  v56 = 会话组织与只读日志携带 workspace：pin/archive/项目归属的存在性检查按显式根走
 *        （同 id 跨工作区不再因归属歧义整条拒绝）；sessionLog 与 sessionWorktree 的请求带
 *        workspace，日志/隔离动作落在会话自己的工作区，不再回落启动工作区。
 *  v57 = 置顶清单读取带 workspace：listMessagePins 与写入路径共用显式根存在性检查，
 *        同 id 跨工作区不再拿另一根的结果冒充。
 *  v58 = AskPayload 显式携带 workspace：审批卡/等门计数与推送队列按目标根寻址，
 *        同 id 跨工作区的卡不再互相覆盖。
 *  v59 = 壁纸媒体暂停推送（onWallpaperSuspend）：系统休眠/锁屏时主进程推一次
 *        `{paused:true, reason}`，唤醒/解锁推 `{paused:false}`——视频壁纸不必靠猜 document 可见性。
 *  v60 = 团队一轮的发言秩序（teamRoundPlan，发言权的第一个调用方）与会话开新段
 *        （sessionSegmentOpen，段的第一个写入点）。
 *  v61 = 团队名单带三维读数（`insights`：权限成员维 / 记忆作用域 / 按成员用量）与成员的
 *        `memoryScope` 字段——面板族剩下三面的数据形状。
 *  v62 = 给成员派活（`teamMemberDispatch`）：开一条归属该成员的会话（`session_meta.member`）并把
 *        任务书写成它的第一条 user_message；**不自动开跑**（按不按发送仍由人决定）。
 *  v63 = 派活并开跑（`teamMemberStart`）：同一条归属会话，交给正常 run 通道跑起来（不另写任务书，
 *        避免同一条任务写两遍）。
 *  v64 = 团队会话（`teamGroupCreate`）：建一条带 `group=1` 标记的会话；共享流就是它自己的事件流。
 *  v65 = 群的一轮（`teamGroupNext`）：轮次序号写进群会话补丁，下一位发言者按名单轮转。
 *  v66 = 群轮次驱动派活（`teamGroupNext` 增 `start`）：轮到谁，就把群里最后一句交给谁开跑。
 *  v67 = 成员密钥授权（`teamSecretGrants` / `teamSecretGrant`）：成员×密钥的允许/拒绝投影，
 *        默认拒、后写覆盖前写、历史只追加。
 *  v68 = 密钥申请卡（`teamSecretRequest`）：成员发起 pending，人审批后落 allow/deny 并把申请置终态。
 *  v69 = 成员起跑前注入密钥：`teamMemberStart` 按授权把 `DSH_SECRET_<NAME>` 注入那次 run，
 *        收束后撤销；回包带 `injected` / `missingSecrets` / `deniedSecrets`（只报名字，不报值）。
 *  v70 = 群聊共享流（`teamGroupStream`）：读群会话自己的事件流，带轮与说话人，截断如实。
 *  v71 = 记忆面板（`teamMemoryPanel`）：三层记忆的主题数/字节数，成员逐个点名，缺层如实。
 *  v72 = 窗口活跃推送（`onWallpaperActive`）：主进程按真窗口 focus/blur 推 `{active}`，
 *        渲染层的媒体门不再读 `document.hasFocus()`（后台窗口会假阴性 ⇒ 视频永不播）。
 *  v73 = 应用内壁纸选择器（`wallpaperBrowse` / `wallpaperApplyPath`）：列目录、点文件选中并校验，
 *        不依赖原生面板（无辅助功能权限的机器上点选不可自动化）。
 *  v74 = 群轮次带上下文：轮到谁开跑时，把群里最近几条编进任务书（同一批看得见本批之前的话）。
 *  v75 = 成员 run 串行闸：`teamMemberStart` 回包增 `waitedMs`；一次只跑一个成员，密钥注入窗口不重叠。
 *  v76 = 群一轮的波次：`teamGroupNext(start)` 把被 @ 的人**顺序**跑，每人开跑前重读共享流
 *        （后面的人看得见前面刚说的），回包增 `wave`。
 *  v77 = 多显示器壁纸：`wallpaperDisplays` 读每块屏解析结果与孤儿键；`wallpaperSetForDisplay` 把
 *        当前壁纸设为某块屏专属。
 *  v78 = 天气来源可插拔：`wallpaperWeatherNow` 返回当前解析出的天气（manual / file），
 *        file 源读外部 JSON（读不到回落手动档并说明）。
 *  v79 = 联网天气源（默认关）：`wallpaperWeatherFetch` 按设置里的 URL 取一次并解析；
 *        `wallpaperWeatherSetKey` 把 key 交给钥匙串（不明文落盘）。
 *  v80 = IM 通道（飞书 / 邮件 / 企业微信 / 微信）的连接、审批与消息后端面。
 *  v81 = 微信 iLink 扫码登录（imLoginStart / imLoginWait）。
 *  v82 = imList 成功响应增 pendingInbound（同连接入站 FIFO 的待处理计数）；
 *        团队成员可信恢复（TeamMemberInput.restore；复用 teamMemberSave，无新通道）；
 *        会话级 surfaceMode（Claude/Code）随偏好 sidecar 持久化并进入列表。
 *  v83 = sidechatCancel（按父会话归属根取消在途旁路回答）。
 *  v85 = 默认权限档不得为「完全允许」（StateResponse 增 permissionDefaultDowngraded：
 *        存量 full-access 默认档迁回 default 并写回，降档要通知）。
 *  v86 = 任务级权限覆盖（SessionInfoPayload.mode + sessionPrefsSet prefs.mode；完全允许不可落盘）。
 *  v87 = 一轮 run 的身份：RunResponse.runId 与 openSession 回包的 runId；主进程额外推送
 *        run_started / run_finished 合成事件（不带 agent_id，与 agent_status 的 worker 子流区分）。
 *  v88 = AskPayload.alwaysEffect（卡上「总是允许」实际落在哪一档：tool / host / downgraded）；
 *        web_fetch 的 always 改按 URL host 落库（permissions.always.json 的 pattern 列）。 */
export const IPC_PROTOCOL_VERSION = 89;

/** 团队名单（v59）：成员档案是投影，`records` 是补丁条数（面板据此说「有几条历史」）。 */
export interface TeamRosterPayload {
  members: {
    id: string; name: string; role: string; tier: string; model?: string; thinking?: string;
    /** 记忆作用域（v61）：team / member / project。 */
    memoryScope?: "team" | "member" | "project";
    capabilities: string[];
  }[];
  /** 三维读数（v61）：权限成员维 / 记忆作用域 / 按成员用量（当前会话）。 */
  insights?: {
    permissions: {
      teamTier: string;
      clamped: { id: string; requested: string; applied: string }[];
      rows: { id: string; name: string; requested: string; applied: string; clamped: boolean }[];
    };
    memory: { scopes: { scope: string; members: string[] }[] };
    /** `byOwner` 的 owner：`main` / worker 的 agent_id / 成员级 `member:<id>`。 */
    usage: { byOwner: { owner: string; inputTokens: number; outputTokens: number; events: number }[]; totalEvents: number };
  };
  /** 被团队档裁剪过的成员（裁剪出声，不静默降级）。 */
  clamped: { id: string; requested: string; applied: string }[];
  /** 被拒的补丁（坏输入不静默）。 */
  rejected: { at: number; id: string | null; error: string }[];
  /** 日志里的补丁条数。 */
  records: number;
}

/** 写一条成员档案（v59/v82）：remove 写墓碑；restore 优先并轮换可信记忆世代，均不删历史。 */
export interface TeamMemberInput {
  id: string;
  name?: string;
  role?: string;
  tier?: string;
  /** v61：记忆作用域（team / member / project）。 */
  memoryScope?: string;
  remove?: boolean;
  /** v82 可信恢复动作：主进程写 removed=0 并生成新世代；渲染层不能提交世代。 */
  restore?: boolean;
}

/** 一轮的发言秩序（v60）：`mode` 决定主持优先还是按序，点名为解析后的成员 id。 */
export interface TeamRoundInput {
  mode: "chairFirst" | "turnOrder";
  mentioned?: string[];
  silent?: string[];
  idleRounds?: number;
  idleLimit?: number;
}

export interface TeamRoundPlanPayload {
  batches: { order: number; speakers: string[] }[];
  paused: boolean;
  pausedReason: "idle" | null;
  silent: string[];
  unknown: string[];
  /** 参与这一轮的全部成员 id（按声明顺序）；UI 用它把 id 翻成名字。 */
  roster: { id: string; name: string; tier: string }[];
}

/** v80：IM 通道连接视图（ImHostView.connection 的镜像；状态如实点名）。 */
export interface ImConnectionViewPayload {
  id: string;
  platform: string;
  account: { id: string; name: string } | null;
  sessionId: string;
  workspace?: string;
  settings: Record<string, string>;
  /** 密钥键名（值在 safeStorage；UI 只显示「已存/缺失」）。 */
  secretKeys: Record<string, string>;
  enabled: boolean;
  paired: { id: string; name: string; at: number }[];
  requests: { id: string; name: string; chat: { key: string; kind: string; title: string }; at: number }[];
  chats: Record<string, { key: string; kind: string; title: string }>;
  createdAt: number;
  status: { state: "off" | "connecting" | "ready" | "retrying" | "error"; error?: string; at?: number };
}

/** v82：imList 判别响应；成功必带待处理入站计数，失败只带原因。 */
export type ImListResponse =
  | {
      ok: true;
      connections: ImConnectionViewPayload[];
      pendingInbound: number;
      platforms: {
        id: string;
        name: string;
        ws: boolean;
        login?: "fields" | "qr";
        fields: { key: string; label: string; secret?: boolean; hint?: string }[];
        textLimit: number;
      }[];
    }
  | { ok: false; error: string };

/** 壁纸媒体的系统级暂停信号（v59）。`reason` 只描述「为什么停」，不描述渲染层怎么做。 */
export interface WallpaperActivePayload {
  /** 窗口是否活跃（由主进程按真窗口的 focus/blur 判定）。 */
  active: boolean;
}

export interface WallpaperSuspendPayload {
  paused: boolean;
  reason: "suspend" | "lock-screen" | "resume" | "unlock-screen";
}

export type SettingsMigrationSource = "claude-code" | "codex";
export interface SettingsMigrationItem {
  id: string;
  kind: "instructions" | "mcp" | "unsupported";
  name: string;
  status: "ready" | "collision" | "unsupported" | "skipped";
  detail?: string;
}
export interface SettingsMigrationPreview { id: string; items: SettingsMigrationItem[] }
export interface SettingsMigrationResult { imported: string[]; skipped: Array<{ id: string; detail: string }> }

/** 密钥只允许写入；读取面只报告状态，不回传明文。端点为空时 Brave/Tavily 使用官方地址。 */
export interface SearchSettingsInput {
  enabled: boolean;
  provider: SearchProvider;
  endpoint: string;
  allowLocalEndpoint: boolean;
  apiKey?: string;
  clearApiKey?: boolean;
}
export interface SearchSettingsSnapshot {
  workspace: string;
  enabled: boolean;
  provider: SearchProvider;
  endpoint: string;
  allowLocalEndpoint: boolean;
  hasKey: boolean;
  keySource: "stored" | "environment" | "none";
  secureStorageAvailable: boolean;
  error?: string;
}
export type SearchSettingsSaveResult =
  | { ok: true; settings: SearchSettingsSnapshot }
  | { ok: false; error: string };
export interface SearchSettingsTestResult {
  ok: boolean;
  elapsedMs: number;
  resultCount: number;
  error?: string;
}

// ---- v11：主界面重做批的载荷（git 读数 / 克隆 / 项目内搜索）----
/** git 在场读数：branch 为 null = detached HEAD（如实，不拿 "HEAD" 冒充分支名）。 */
export type GitStatusPayload = { ok: true; branch: string | null; dirtyFiles: number } | { ok: false; error: string };
/** 克隆结果：path = 落成的项目目录（成功后调用方登记为项目并切过去）。 */
export type GitCloneResult = { ok: true; path: string } | { ok: false; error: string };
/** 项目内搜索：hits 为 workspace 相对路径（正斜杠）；truncated = 扫描或命中超帽（不假装完整）。 */
export type WorkspaceSearchPayload =
  | { ok: true; hits: { path: string; kind: "file" | "directory" }[]; truncated: boolean }
  | { ok: false; error: string };

/** v14：跨会话用量账本（头像菜单「用量统计」→「全部会话」）。
 *  口径与渲染层 `usageSummary` 同源（core 纯函数 `usage-ledger.ts` 折叠，面板不再另算一套）：
 *  token 累加、缓存缺字段不计、工具步数与对话轮数只数主会话（worker 子流不计）。
 *  `sessions` / `workspaces` 是**有会话的**数量（不是已注册项目数——空项目不冒充工作量）；
 *  `skipped` = 读不了的会话文件数，`badLines` = 坏行数：统计不全时界面如实提示，不假装完整。 */
export interface UsageLedgerTotalsPayload {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  usageCount: number;
  toolSteps: number;
  rounds: number;
}

/** 按事件真实时间与模型分桶；null 是旧日志没有记录，不能推算补齐。 */
export interface UsageLedgerBucketPayload {
  day: string | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  usageCount: number;
  workerUsageCount: number;
  /** 有有效字段的 usage 行数；显式 0 也算量到，缺字段不算。 */
  inputMeasured: number;
  outputMeasured: number;
  cacheReadMeasured: number;
}

export interface UsageLedgerActivityPayload {
  day: string | null;
  sessions: number;
  rounds: number;
  toolSteps: number;
}

export interface UsageLedgerAnalyticsPayload {
  buckets: UsageLedgerBucketPayload[];
  activity: UsageLedgerActivityPayload[];
  sessionsWithUsage: number;
  sessionsWithoutUsage: number;
  /** day 采用扫描主机时区，附带时区名使归日口径可见。 */
  timeZone: string;
  generatedAt: number;
}

export type UsageLedgerPayload =
  | {
      ok: true;
      totals: UsageLedgerTotalsPayload;
      sessions: number;
      workspaces: number;
      skipped: number;
      badLines: number;
      /** 可选以兼容旧客户端；当前 host 总会返回这份只读投影。 */
      analytics?: UsageLedgerAnalyticsPayload;
    }
  | { ok: false; error: string };

/** v15：会话日志尾部（错误条/命令面板「查看日志」）。`path` 是**本会话日志的真实落点**
 *  （只经主进程按会话归属解析，不接受渲染层传任意路径）；`truncated` = 不是整份文件
 *  （字节窗口或行数截断），界面必须如实提示。 */
export type SessionLogPayload =
  | { ok: true; path: string; text: string; truncated: boolean; bytes: number; lines: number }
  | { ok: false; error: string };

/** S7：探测结果（表单据此渲染那张可勾选的表）。 */
export type ProviderDiscoverPayload =
  | {
      ok: true;
      rows: DiscoveredRow[];
      truncated: number;
      /** 目录与探测都没给、**必须用户自己填**的字段名（界面据此把输入框标出来）。 */
      missing: string[];
      warnings: string[];
      catalogOrigin: "snapshot" | "cache" | "live";
      catalogNote?: string;
      matchedProviderId?: string;
    }
  | { ok: false; reason: string; message: string };

/** 自定义供应商配置坏掉时的只读回执（2026-12-04）：文件在但读不了 / JSON 坏 / 校验不过。
 *  绝不把 broken 折成 absent：界面要能说清「这个文件为什么没生效」，而不是显示成空列表。 */
export interface ProviderCustomListBroken {
  path: string;
  message: string;
}

/** `providerCustomList` 的界面投影（编辑预填 + broken 回执）。 */
export interface ProviderCustomListEntry {
  id: string;
  label: string;
  protocol: string;
  baseURL: string;
  apiKeyEnv: string;
  modelIds: readonly string[];
  /** 每模型的思考声明（`reasoningEfforts` 空 = 不支持；`reasoningDefault` 缺席 = off）。 */
  models?: readonly { id: string; reasoningEfforts?: readonly string[]; reasoningDefault?: string }[];
}

export interface ProviderCustomListResult {
  ok: boolean;
  error?: string;
  entries: readonly ProviderCustomListEntry[];
  /** 仅当 `.agent/providers.json` 在但不可用时出现；absent / ok 不带此字段。 */
  broken?: ProviderCustomListBroken;
}

export interface ProviderSaveRequest {
  providerId: string;
  label?: string;
  protocol: DiscoveryProtocol;
  baseURL: string;
  apiKeyEnv: string;
  allowLocalEndpoint?: boolean;
  models: {
    id: string;
    model?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    price?: { inputPerMTok?: number; outputPerMTok?: number; cacheReadPerMTok?: number; cacheWritePerMTok?: number };
    /** 声明这一档是**只读**的：渲染层那边它来自逐模型的声明的派生（`readonly string[]`），
     *  主进程这头 `provider-setup.ts` 收的也是 `readonly string[]`。协议中间这一格写成可变数组时，
     *  「渲染层 → 协议」那一步 TS2322（readonly 不能赋给可变），桌面 tsc 与打包都会红。 */
    reasoningEfforts?: readonly string[];
    /** 首选思考档（必须在 `reasoningEfforts` 里，或 "off"/缺席）。
     *  2026-11-03：用户自己声明某模型「支持哪些思考档、首选哪一档」——逐模型一条，与 provider 配置同一层。 */
    reasoningDefault?: string;
  }[];
  /** 有值就顺手存进 safeStorage（加密落盘，明文不落）。 */
  keyValue?: string;
}

export type ProviderSaveResult =
  | { ok: true; path: string; providers: string[]; installed: number; warnings: string[] }
  | { ok: false; error: string; problems?: { kind: string; where: string; message: string }[] };

export interface RunRequest {
  message: string;
  mode: PermissionMode;
  /** M1e 会话模式：带上它 run 才追加到既有会话 JSONL（缺省 = 临时日志 + 每轮 rm 的旧行为）。 */
  sessionId?: string;
  /** SoL-Pi P-1 步骤 3：本次 run 的工作区（绝对路径）；缺省按 overrides → env → settings → 内置靶子解析。 */
  workspace?: string;
  /** Stable registry id (for example openai-standard). Provider wire model names are settings-only legacy input. */
  model?: string;
  /** Provider capability gate. All current adapters only accept off until thinking is wired to the wire. */
  thinking?: ThinkingEffort;
  /** Local references only. Main validates canonical location/type before the run starts. */
  attachments?: RunAttachmentReference[];
  /** v23：本轮是否强制“先方案、批准后才写文件”。缺省 = 用 settings.planRequiredByDefault；
   *  Composer 的「方案」开关按轮显式覆盖。 */
  planRequired?: boolean;
}

/** 一次 run 的**结构化**失败（2026-12-03）。
 *
 *  为什么不靠 `error` 的字符串前缀判：错误原文是给人和日志看的散文，不是协议。
 *  拿 `startsWith("provider=")` 之类去分支，意味着文案一改分支就静默失效，而且同一个
 *  判据会在两个进程里各写一遍、迟早不同步。这里只运事实（哪一类、哪一家、缺哪枚变量），
 *  人话与按钮文案交给渲染层按当前语言拼；`error` 原串继续保留给日志与「查看详情」。
 *
 *  未知的 `kind` 渲染层必须当「没有结构化信息」处理（回落到 `error` 那句原文）。 */
export type RunFailure =
  /** 这家 provider 没配 key，且不会静默回落 demo。 */
  | { kind: "provider-key-missing"; provider: string; envName: string };

export interface RunResponse {
  ok: boolean;
  error?: string;
  /** 桌面会话宿主的接收回执；false 表示用户轮未进入日志，可恢复待发送消息。缺席 = 未知。 */
  accepted?: boolean;
  /** Present only when validated references were consumed as path context. */
  attachmentCount?: number;
  /** 结构化失败（配置类）；缺席 = 没有结构化信息，按运行时失败渲染。 */
  failure?: RunFailure;
  /** v87：这一轮 run 的身份（与 run_started / run_finished 事件同值）。缺席 = 旧宿主。 */
  runId?: string;
}

/** v21：完成通知点击后回传的目标会话。workspace 缺省 = 由 renderer 按唯一命中解析；
 *  跨项目同名 id 必须带 workspace，否则 renderer 侧 fail-closed（不开错转录）。 */
export interface RunNotificationPayload {
  sessionId: string;
  workspace?: string;
}
/** 会话级 worktree 动作（§3.7 · G4）。`workspace` 缺省时 main 侧按会话归属解析；
 *  同 id 跨工作区必须显式给，否则归属歧义 fail-closed（不猜树在哪）。 */
export type SessionWorktreeRequest =
  | { kind: "create"; sessionId: string; title?: string; workspace?: string }
  | { kind: "merge"; sessionId: string; workspace?: string }
  | { kind: "discard"; sessionId: string; workspace?: string };

export interface SessionWorktreeResult {
  ok: boolean;
  /** 工作区绝对路径（create）。 */
  path?: string;
  branch?: string;
  /** symlink 降级警告（成功也可能有：链不上只是少一份共享，不阻断隔离）。 */
  warnings?: string[];
  /** merge 冲突：主 checkout 已被 abort 回干净态，清单交给人处理。 */
  conflict?: boolean;
  conflictedFiles?: string[];
  error?: string;
}

export interface AskPayload {
  askId: string;
  /** 这张卡所属工作区（run 的显式根优先；headless/旧载荷缺省 = 未知）。 */
  workspace?: string;
  // M2d：remember 等运行时注入工具不进 ToolName 静态键域，审批卡只作展示串
  tool: ToolName | string;
  args: Record<string, unknown>;
  /** M1c：送审原因与风险注记（审批卡必显，§11.1）。 */
  reason?: string;
  risk?: "none" | "low" | "medium" | "high" | "critical";
  riskReasons?: string[];
  /** 2026-12-07：卡上「总是允许」实际会落在哪一档（门侧现算，渲染层不重复判）：
   *  host = web_fetch 按域名生效；downgraded = 点了也会被 L4-risk 降回逐次确认；
   *  tool = 裸工具名。缺席 = 旧宿主，按 tool 处理。 */
  alwaysEffect?: "tool" | "host" | "downgraded";
  /** M1e：审批送达时间戳（徽标 ≤1s 验收用，Date.now 毫秒）；缺省 = 未标注。 */
  sentAt?: number;
  /** 这张卡属于哪个会话。此前缺省 ⇒ 渲染层的单一 `ask` 态渲染"最后到达的那张卡"，
   *  跨会话时既串台又不敢按会话锁输入框（误锁别的会话）。缺省 = 归属未知（老载荷/headless
   *  路径本就没有会话面），渲染层按未知处理，**不许猜成当前会话**。 */
  sessionId?: string;
  /** 连拦降级提示（§2.2 双向断路器）：审批卡上明说"这一档最近连续被拒"并给一键降档。
   *  缺省 = 未达阈值（不是"没有这一档"）。 */
  tierWarning?: string;
}
export interface AskOutcomePayload {
  askId: string;
  outcome: "approved" | "rejected";
  /** M4a 增 "unattended"：无人值守 fail-closed 自动拒绝（§12.2.4）。 */
  /** superseded（v89）：卡被新消息取代（作废），不是用户动手拒的。 */
  reason: "user" | "superseded" | "timeout" | "unattended";
}
/** 导入许可证的结果：取消是合法结果；ok=false 时 state 供界面解释（文件未被覆盖）。 */
export type LicenseImportResult = { canceled: true } | ({ canceled?: false } & LicenseImportOutcome);

export interface StateResponse {
  sandbox: SandboxStatus;
  /** M2d：记忆两层快照（缺省 = 尚未初始化）。 */
  memory?: MemorySnapshot;
  /** M2e：插件面板快照（加载清单 + 信任 + MCP 状态；缺省 = 无插件运行时）。 */
  plugins?: import("../agent/plugins").PluginPanelSnapshot;
  /** M2f：辅助对话面板快照（sidechat 会话清单 + 已提升记录；缺省 = 无会话目录）。 */
  sidechat?: SidechatPanelSnapshot;
  /** M3b：孤儿 worktree 扫描（§4.4.9 只列不自动删；git 面板「可清理」列表数据源）。 */
  worktree?: { workspace: string; orphans: string[]; details?: { name: string; dirty: boolean }[] };
  /** M4a：定时任务面板快照（任务定义 + 运行历史投影 + 并发计数；journal/会话纯投影）。 */
  schedule?: ScheduleSnapshot;
  /** M4b：license 状态（valid/expired/inactive/invalid；inactive → 引导横幅，§2.2）。 */
  license?: LicenseState;
  /** M4b：provider key 状态面（safeStorage 可用性 + 已存 provider 清单 + env 并存提示；不含 key 值）。 */
  providerKeys?: { available: boolean; stored: string[]; envActive: boolean; envProviders: string[] };
  /** v26：设置文件首读失败（坏 JSON / 读不了）。缺省 = 没有文件或读得动；界面据此出横幅。 */
  settingsIssue?: import("./settings").SettingsLoadIssue;
  /** v85：存量默认档是「完全允许」，已迁回「需要审批」并写回。缺省 = 没发生迁移。
   *  完全允许只能是任务级覆盖，不得当新任务起点；降档必须通知，不静默。 */
  permissionDefaultDowngraded?: boolean;
  /** M4b：关于信息（版本展示；关于/更新组与引导第 4 步消费）。 */
  about?: { version: string; build?: BuildInfo };
}

/** M2f sidechat 面板快照（纯投影：会话清单 + 最近消息 + 已提升记录）。
 *  M2g：每会话带 usage 聚合（token 面板按会话 kind 分解的数据源；§10.8.4 序 4）。 */
export interface SidechatPanelSnapshot {
  parentSessionId: string | null;
  sessions: {
    id: string;
    parentId: string | null;
    lines: number;
    mtimeMs: number;
    messages: { eventId: number; role: "user" | "assistant"; text: string }[];
    /** M2g：该旁路会话的 usage 聚合（从自身 JSONL 投影，sidechat kind 的归因依据）。 */
    usage: { inputTokens: number; outputTokens: number; usageCount: number; compactionCount: number };
  }[];
  /** 已提升记录（主会话 user_message.origin 反向投影）。 */
  promoted: { eventId: number; sessionId: string; sourceEventIds: number[]; note?: string }[];
}

/** M1d：手动 /compact 结果（压缩卡 payload 与 compaction-check 同源）。 */
export interface CompactResponse {
  ok: boolean;
  error?: string;
  cardPayload?: Record<string, unknown>;
}

/** 澄清表单提交值：key = 问题原文，value = 选中项或自由补充。 */
export type ClarifyAnswers = Record<string, string | string[]>;

/** M1e 会话列表条目（main → renderer）。CX-01 的 sidecar 字段仅在确有 metadata 时出现，
 *  因而老会话保持旧 payload 形状，不被列表读取凭空补造。 */
export interface SessionInfoPayload {
  id: string;
  mtimeMs: number;
  lines: number;
  origin?: "scheduled";
  automationId?: string;
  automationName?: string;
  title?: string;
  pinned?: boolean;
  archived?: boolean;
  projectId?: string;
  /** 会话级模型（registry id）。缺席 = 跟随全局设置（v35 持久化）。 */
  model?: string;
  /** 会话级思考档。缺席 = 跟随全局/会话缺省（v35 持久化）。 */
  thinking?: string;
  /** v86：任务级权限覆盖。缺席 = 跟随默认档；**完全允许不可落盘**（只在本次运行期间有效）。 */
  mode?: PermissionMode;
  /** 会话表面模式（v82）。缺席/非法存储值 = Code。 */
  surfaceMode?: SessionSurfaceMode;
  /** 审计 sidecar 字段；缺席 = 未记录，不能补成 epoch/0。 */
  viewedAt?: string;
  archivedAt?: string;
  idleSince?: string;
  resumeAttempts?: number;
  createdAt?: string;
  updatedAt?: string;
  /** 这条会话有自己的 git worktree（§3.7 · G4）。读侧由目录存在与否给真值，不另存状态。 */
  isolated?: boolean;
}

// ---- M2d 记忆快照（getState 透传：两层记忆 + 外部引用待批清单）----
export interface MemoryTopicPayload {
  topic: string;
  type: string;
  modified: string;
  bytes: number;
  /** v13：正文（frontmatter 已剥；无正文 = 空串）——「主题正文」面板此前是「待接」占位，
   *  快照只带索引与元信息（§8 #15）。正文读取本就在外部引用扫描里发生过，这里只是带上。
   *  展示口径：面板向人展示，不进模型上下文（与 index 同）。 */
  body: string;
}
export interface MemoryLayerSnapshot {
  /** 该层根目录（展示用绝对路径——面板向人展示，不进模型上下文）。 */
  path: string;
  /** MEMORY.md 索引全文（null = 尚无索引）。 */
  index: string | null;
  topics: MemoryTopicPayload[];
  /** 已发现但未批准/未拒绝的工作区外 @path 引用。 */
  pendingExternalRefs: string[];
}
export interface MemorySnapshot {
  project: MemoryLayerSnapshot;
  global: MemoryLayerSnapshot;
}

/** 目标校验失败与「会话已结束」不同：前者不能据此自动出队或恢复运行。 */
export interface RunControlResponse {
  ok: boolean;
  error?: string;
  code?: "invalid_target" | "workspace_mismatch";
  queued?: number;
}

/** preload 暴露给 renderer 的 API（window.agent）。 */
export interface AgentApi {
  run(req: RunRequest & { sessionId?: string }): Promise<RunResponse>;
  /** 决议一张审批卡。reason（2026-12-07 运行状态第二批）：`user` = 用户亲手点；
   *  `superseded` = 这张卡被新消息取代（作废），**不**算用户拒绝（不置 denied 收束）。 */
  decide(askId: string, approved: boolean, scope?: "once" | "session_kind" | "always", reason?: "user" | "superseded"): Promise<boolean>;
  /** 排队消息播报（2026-12-07 运行状态第二批）：渲染层把该会话队列长度告诉主进程。
   *  loop 的自动返修/goal 续跑据此让路——「用户有话在等」不只 steering 盒里那一种。 */
  queueHint(sessionId: string, count: number, workspace?: string): Promise<boolean>;
  /** 澄清门：表单提交（card_action form_submit），值挂回原 tool_use id。 */
  submitClarify(callId: string, answers: ClarifyAnswers): Promise<boolean>;
  /** 方案门：批准 / 拒绝当前 plan（card_action plan_decide）。 */
  decidePlan(approved: boolean, callId?: string): Promise<boolean>;
  /** goal 模式：给某个会话设定/改设目标（轮次上限 + 美元上限），或 `clear:true` 清除。
   *  不发 = 会话不自动续跑。`clamped` 回条 = 入参被钳制过的字段点名（不静默改用户的预算）。
   *  v2.16：`pause:true` 挂起（停自动续跑、目标仍武装）、`resume:true` 恢复（只清挂起位，
   *  不重置窗口/轮次）。挂起 ≠ 清除：清除落 `goal_stopped`（终态、不可复活）。
   *  v55：`workspace` 显式指定目标会话的归属工作区（同 `run` / `compact` 的消歧）——
   *  只带 sessionId 时主进程会按归属解析器定位；两个工作区同名 id 必须显式指定，歧义拒绝。 */
  setGoal(req: { sessionId?: string; workspace?: string; objective?: string; maxTurns?: number; maxUsd?: number; clear?: boolean; pause?: boolean; resume?: boolean }): Promise<{ ok: boolean; error?: string; clamped?: string[] }>;
  /** P3（审查）：取消当前交互 run——信号沿 runLoop 轮界/门等待/长驻工具透传。
   *  M3-5：补可选 sessionId 走会话级取消（kernel-host cancel(sessionId)，T2 per-session controller）；
   *  workspace 显式指定时必须匹配执行归属；旧调用省略 workspace 时会话 id 须无歧义。 */
  runCancel(sessionId?: string, workspace?: string): Promise<RunControlResponse>;
  /** 第 9 点·轮中插话（steering）：把用户这一句话递进**正在跑**的那一轮。
   *
   *  与 `runCancel` 同一族但语义相反：cancel 收束这一轮，steer 让这一轮**继续**但多知道一件事。
   *  它落成一条带 `origin:{kind:"steering"}` 的 `user_message`，**不开新轮**（轮界取料口
   *  `eventsForCurrentRun` 会跳过它，否则本轮之前的交付承诺会静默失效）。
   *
   *  会话不在跑 ⇒ `{ok:false, error}` fail-visible：渲染层据此把这句话转成「入队」
   *  （下一轮首发），而不是假装已经送进去了。`queued` = 盒子里当前待取条数（观测用）。 */
  runSteer(sessionId: string, text: string, workspace?: string): Promise<RunControlResponse>;
  /** M1d 手动压缩入口（M1e 起 preload 暴露：token 面板按钮）。 */
  compact?(sessionId?: string, workspace?: string): Promise<CompactResponse>;
  onEvent(cb: (e: LiveAgentEvent) => void): () => void;
  onAsk(cb: (p: AskPayload) => void): () => void;
  /** 原生菜单命令（main → 渲染层）：id 见 apps/desktop/src/shared/menu-commands.ts。
   *  为什么走 push 而不是让主进程直接干活：菜单里绝大多数动作的真身在渲染层（要点亮浮层、
   *  要读「本轮是否在跑」、要移动焦点），主进程没有那些状态。 */
  onMenu(cb: (id: string) => void): () => void;
  onAskDone(cb: (p: AskOutcomePayload) => void): () => void;
  /** v21：用户点击完成通知 → 主进程已聚焦窗口，渲染层据此打开目标会话。 */
  onNotificationOpen(cb: (p: RunNotificationPayload) => void): () => void;
  /** v59：系统休眠/锁屏 ⇒ 暂停视频壁纸；唤醒/解锁 ⇒ 恢复。只在壁纸挂视频时才有意义。 */
  onWallpaperSuspend(cb: (p: WallpaperSuspendPayload) => void): () => void;
  /** v72：窗口活跃推送（主进程听真 focus/blur）。 */
  onWallpaperActive(cb: (payload: WallpaperActivePayload) => void): () => void;
  /** v59：团队名单（成员档案＝投影；读的是团队事件日志，不是 JSON 配置文件）。 */
  teamRoster(): Promise<TeamRosterPayload>;
  /** v59：写一条成员档案（新增/改档/删人/恢复都是同一条通道；删＝写墓碑，不删历史）。
   *  v82：restore 优先于 remove，由主进程写 removed=0 并轮换记忆世代；无新增通道。 */
  teamMemberSave(input: TeamMemberInput): Promise<{ ok: boolean; error?: string; roster?: TeamRosterPayload }>;
  /** v60：算一轮的发言秩序（发言权的第一个调用方；名单从团队事件日志读，UI 只渲染结果）。 */
  teamRoundPlan(input: TeamRoundInput): Promise<{ ok: boolean; error?: string; plan?: TeamRoundPlanPayload }>;
  /** v62：给成员派活——开一条归属该成员的会话，任务书成为它第一句；不自动开跑。 */
  teamMemberDispatch(memberId: string, task: string, workspace?: string): Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  /** v63：派活并开跑——建归属会话，然后把任务交给正常 run 通道（任务书由 run 写，不重复）。 */
  teamMemberStart(memberId: string, task: string, workspace?: string): Promise<{
    ok: boolean;
    sessionId?: string;
    /** v69：这次 run 注入的密钥个数（不露名字与值）。 */
    injected?: number;
    /** v69：授权了但本机没有值的名字。 */
    missingSecrets?: string[];
    /** v69：被拒的名字。 */
    deniedSecrets?: string[];
    /** v75：排队等了多久（毫秒）——串行闸不静默拖慢。 */
    waitedMs?: number;
    error?: string;
  }>;
  /** v64：建一条团队会话（`group=1`）。共享流＝该会话自己的事件流；轮次仲裁尚未接。 */
  teamGroupCreate(name?: string, workspace?: string): Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  /** v67：读成员密钥授权（成员×密钥的最终态 + 被拒补丁）。 */
  teamSecretGrants(): Promise<{
    ok: boolean;
    grants?: { memberId: string; secret: string; allow: boolean; at: number }[];
    /** v68：申请（pending 排最前）。 */
    requests?: { memberId: string; secret: string; state: "pending" | "approved" | "denied"; at: number }[];
    rejected?: { at: number; error: string }[];
    error?: string;
  }>;
  /** v71：记忆面板（三层：project / team / member；每层主题数 + 字节，缺层点名）。 */
  teamMemoryPanel(workspace?: string): Promise<{
    ok: boolean;
    rows?: { scope: string; dir: string; topics: number; bytes: number; memberId?: string }[];
    total?: { topics: number; bytes: number };
    missingScopes?: string[];
    error?: string;
  }>;
  /** v70：群聊共享流（只读有效条目，带轮/说话人；dropped/truncated 如实）。 */
  teamGroupStream(sessionId: string, workspace?: string, limit?: number): Promise<{
    ok: boolean;
    items?: { seq: number; kind: "user" | "agent" | "other"; speaker: string; round: number | null; text: string; at: number | null }[];
    dropped?: number;
    truncated?: number;
    error?: string;
  }>;
  /** v68：成员发起一条密钥申请（pending）。人审批走 `teamSecretGrant`，它会把申请置终态。 */
  teamSecretRequest(memberId: string, secret: string): Promise<{ ok: boolean; error?: string }>;
  /** v67：写一条授权（allow=true 允许 / false 拒绝；后写覆盖前写，历史只追加）。 */
  teamSecretGrant(memberId: string, secret: string, allow: boolean): Promise<{ ok: boolean; error?: string }>;
  /** v65：群里推进一轮——轮次序号落群会话补丁，下一位发言者按名单轮转。
   *  v66：`start` 为真时顺带把「群里最后一句」当作任务书交给那位成员开跑。 */
  teamGroupNext(sessionId: string, workspace?: string, start?: boolean): Promise<{
    ok: boolean;
    round?: number;
    speaker?: string;
    speakers?: string[];
    unknownMentions?: string[];
    sessionId?: string;
    /** v76：这一波实际跑了谁（按顺序），以及各自是否看得见前面的话。 */
    wave?: { memberId: string; sessionId?: string; sawPrior: boolean }[];
    error?: string;
  }>;
  // ---- v80：IM 通道（飞书/邮件）；v82：清单带待处理入站计数────────────────────────
  /** v80：连接清单（含状态与待审申请；平台表单面由返回的 platforms 渲染）；v82：pendingInbound 不含活跃 run。 */
  imList(): Promise<ImListResponse>;
  /** v80：加连接（check 失败=拒存；密钥值落 safeStorage，记录里只有键名）。 */
  imAdd(input: { platform: string; fields: Record<string, string>; sessionId?: string; workspace?: string }): Promise<{ ok: boolean; error?: string; id?: string }>;
  /** v80：改绑定会话/启用开关/改字段（含重存密钥）。 */
  imUpdate(input: { id: string; sessionId?: string; enabled?: boolean; fields?: Record<string, string> }): Promise<{ ok: boolean; error?: string }>;
  /** v80：移除连接（主进程顺带删 safeStorage 条目）。 */
  imRemove(id: string): Promise<{ ok: boolean; error?: string }>;
  /** v80：审批外部发件人的连接申请（allow=false 拒绝并撤下申请）。 */
  imPair(id: string, senderId: string, allow: boolean): Promise<{ ok: boolean; error?: string }>;
  /** v80：解除某发件人的配对。 */
  imUnpair(id: string, senderId: string): Promise<{ ok: boolean; error?: string }>;
  /** v80：手动重连（停适配器再对账）。 */
  imRetry(id: string): Promise<{ ok: boolean; error?: string }>;
  /** v81：扫码登录出码（微信 iLink）——loginId 由适配器持有，等待按它查。 */
  imLoginStart(platform: string): Promise<{ ok: boolean; error?: string; loginId?: string; qr?: string; expiresAt?: number }>;
  /** v81：查一次二维码状态；done 时建连（密钥落 safeStorage，扫码人直接进配对名单）。 */
  imLoginWait(input: { platform: string; loginId: string }): Promise<{ ok: boolean; status?: "waiting" | "scanned" | "expired" | "done"; error?: string; id?: string }>;
  /** v60：给会话开新段（段的第一个写入点：追加一条 `session_meta_update`，序数由日志算）。 */
  sessionSegmentOpen(sessionId?: string, workspace?: string): Promise<{ ok: boolean; segment?: number; error?: string }>;
  getState(): Promise<StateResponse>;
  /** Provider/model/capability catalog derived from the same registry used by workers. */
  getProviderInfo(): Promise<ProviderInfo>;
  /** §13 新手引导覆盖面（只读，唯一事实源在主进程 `onboarding-groups.ts`）。
   *  必选而非 `?`：删掉桥接行就 typecheck 红，不用运行时 typeof 自证。 */
  getOnboarding(): Promise<OnboardingGroup[]>;
  // ---- M1e：settings（布局 + 设置页持久化，主进程 app data）----
  getSettings(): Promise<AppSettings>;
  setSettings(patch: Partial<AppSettings>): Promise<AppSettings>;
  /** v31：外部修好/改坏 settings.json 后重读盘（设置页横幅的「重新读取」，不重启即可恢复）。 */
  reloadSettings(): Promise<{ ok: boolean; error?: string }>;
  /** v20：当前调用窗口的工作区；打开设置不会发送网络请求。 */
  searchSettingsGet(): Promise<SearchSettingsSnapshot>;
  searchSettingsSave(input: SearchSettingsInput): Promise<SearchSettingsSaveResult>;
  /** 显式单次真实检索；传草稿只测试不保存，缺省使用已保存配置。 */
  searchSettingsTest(input?: SearchSettingsInput): Promise<SearchSettingsTestResult>;
  // ---- M1e：会话列表（JSONL 即会话）----
  listSessions(): Promise<SessionInfoPayload[]>;
  /** v35/v82/v86：会话级模型/思考档/表面模式/权限覆盖落 sidecar（null = 清除、回到缺省）。
   *  权限覆盖里的「完全允许」不可落盘，主进程拒收。 */
  sessionPrefsSet(
    sessionId: string,
    prefs: { model?: string | null; thinking?: string | null; surfaceMode?: SessionSurfaceMode | null; mode?: PermissionMode | null },
    workspace?: string,
  ): Promise<{ ok: boolean; error?: string }>;
  /** v14：跨全部已登记工作区的用量账本（只读；按会话日志投影，不触发 openSession）。 */
  usageLedger(): Promise<UsageLedgerPayload>;
  /** v25：当前窗口工作区的 Evolve 只读报告（不注入、不晋升；冻结/预算/证据态如实上屏）。 */
  evolveReport(): Promise<EvolveReport>;
  /** v44：人工治理开关——冻结写 STOP、解冻删 STOP；返回动作后的最新报告。 */
  evolveSetFrozen(frozen: boolean): Promise<EvolveReport>;
  /** v45：人工激活一条过门经验（只写 playbook active；拒绝时 reason 可见）。 */
  evolveActivate(id: string): Promise<EvolveActivateResult>;
  /** v46：人工把一条 active 经验转 dormant（负证据/人工裁决出口；拒绝时 reason 可见）。 */
  evolveDormant(id: string): Promise<EvolveActivateResult>;
  /** v47：撤销一条全局经验（全局账 patch → dormant；拒绝时 reason 可见）。 */
  evolveGlobalRevoke(id: string): Promise<EvolveActivateResult>;
  /** v48：全局经验冻结开关（写/删全局 STOP；返回动作后的最新报告）。 */
  evolveGlobalSetFrozen(frozen: boolean): Promise<EvolveReport>;
  /** v49：恢复一条 dormant 全局经验（复核 ≥3 库证据；失败保持 dormant）。 */
  evolveGlobalActivate(id: string): Promise<EvolveActivateResult>;
  /** v52：读当前工作区的 LSP 状态（配了几台 / 实测支持哪几支 / 哪台起不来 / 授权态）。
   *  只读：这条通道**不会**启动任何语言服务器（`lspServerStatus` 一次都不碰起进程入口），
   *  也不写授权——授权仍走审批卡那一面。三档运行态（现值 / 陈旧 / 判不出来）由主进程算好送上。 */
  lspStatus(): Promise<LspStatus>;
  orchestrationView(address: OrchestrationAddress): Promise<OrchestrationResponse>;
  orchestrationSubmit(request: OrchestrationSubmitRequest): Promise<OrchestrationResponse>;
  orchestrationControl(request: OrchestrationControlRequest): Promise<OrchestrationResponse>;
  /** v15：读该会话日志的尾部（只读；`tailLines` 缺省 400，上限 2000）。 */
  sessionLog(id: string, tailLines?: number, workspace?: string): Promise<SessionLogPayload>;
  /** 新建会话；`workspace` = 该会话实际落点的规范工作区（缺省 = host 的 activeWorkspace）。
   *  回传归属：渲染层空屏直接发任务时 activeWorkspace 仍是 null，不回传就只能靠猜。 */
  createSession(name?: string): Promise<{ id: string; workspace: string }>;
  /** v19：`events` = 本地 raw；`session`/`view` = 来源视图（父前缀 + 物理行号）。
   *  workspace 显式给出会话归属（同名 id 跨项目时按它定位）；缺省 = host 自行解析，歧义拒绝。 */
  /** v87：回包带运行实况（以前一直是 desktop 扩展、靠渲染层断言）：
   *  running = main 侧 runControllers 真值；runId/startedAt 只在该会话真在跑时给。
   *  渲染层用它对账（换实例后的陈旧运行旗、看门狗的「是否真死」第二道闸）。 */
  openSession(id: string, workspace?: string): Promise<{ events: AgentEvent[]; session: SessionRef; view: SessionView; running: boolean; startedAt?: number; runId?: string }>;
  /** 恢复闭环：读回 / 覆盖写该会话的发送队列 sidecar。队列不是 AgentEvent，不混入 JSONL；
   *  重启后由 renderer 读回并显式继续发送，仍走原有权限与沙箱链路。 */
  queueGet(sessionId: string, workspace?: string): Promise<{ items: SessionQueueEntry[] }>;
  queueSet(sessionId: string, items: SessionQueueEntry[], workspace?: string): Promise<{ ok: boolean; error?: string }>;
  renameSession(oldId: string, newName: string, workspace?: string): Promise<{ id: string }>;
  deleteSession(id: string, workspace?: string): Promise<{ currentSession: string | null }>;
  /** M8 分叉（v2.15 IPC 接线）：保留前 N 轮（含）→ 新会话 `<id>-f<N>`；源会话只读、字节不变。 */
  forkSession(sessionId: string, round: number, unique?: boolean, workspace?: string): Promise<{ ok: boolean; id?: string; error?: string }>;
  /** #7 文件级回滚（v2.16 IPC 接线）：把第 N 轮主会话改过的文件还原成该轮之前的原件（源自 D7 覆盖前快照）。
   *  只动主会话直写；worker 改动在各自 worktree（另有合并控制塔）。取不到原件 / 轮后又改过的逐条 manual 报出。 */
  revertTurn(sessionId: string, round: number, workspace?: string): Promise<{
    ok: boolean;
    error?: string;
    restored: string[];
    deleted: string[];
    manual: { path: string; why: string }[];
    failed: { path: string; error: string }[];
  }>;
  /** v4 变更审阅：某文件的逐 hunk 差异（D7 覆盖前快照 vs 当前文件）。snapshotId 缺席 = 新建。
   *  二进制/超帽/快照缺失都 fail-visible；路径越界即拒（审阅面不许成为任意读通道）。 */
  changeDiff(req: { path: string; snapshotId?: string }): Promise<ChangeDiffPayload>;
  /** v5 file 窗格：列 workspace 内一层目录（懒加载树；条目数帽截断如实标注）。 */
  /** 当前活动工作区上下文（desktop 专用，2026-10-17）：diff / 文件窗格 / 回滚 / 路径动作
   *  不再只认「最近一次 run 的工作区」——冷启动或切项目后还没跑过 run 也要能用。
   *  空串 = 清除上下文（回到旧口径）。 */
  setWorkspaceContext(path: string): Promise<{ ok: boolean; error?: string }>;
  /** v33：当前窗口正在看哪个会话（null = 主页/无）；完成通知据此判断「你不在看那个会话」。 */
  reportViewing(sessionId: string | null, workspace: string): Promise<{ ok: boolean }>;
  /** v34：桌面「运行诊断」——同一套 CLI 检查核（Node/凭据/档位/沙箱/工作区/设置/会话/搜索/信任）。 */
  doctor(): Promise<{ ok: true; report: DoctorReport } | { ok: false; error: string }>;
  workspaceListDir(relPath: string): Promise<ListDirPayload>;
  /** v5 file 窗格：读 workspace 内文本文件（单侧 512 KiB 帽；二进制拒）。 */
  workspaceReadText(relPath: string): Promise<ReadTextPayload>;
  /** v7 路径动作（§2.3 右键菜单）：relPath 相对当前工作区（越界即拒——同 workspace-fs 口径）。
   *  "abs" 只解析并回绝对路径（复制路径用）；"reveal" 在 Finder 中显示；"open" 用默认应用打开。 */
  workspacePathAction(relPath: string, action: "abs" | "reveal" | "open"): Promise<{ ok: boolean; path?: string; error?: string }>;
  /** v7 朗读（§2.2 消息操作条 read aloud）：macOS 走系统 say；非 darwin fail-visible。
   *  重复调用先停上一条；进程随应用退出清理（will-quit）。 */
  speakText(text: string): Promise<{ ok: boolean; error?: string }>;
  /** v7 停止朗读（幂等）。 */
  stopSpeaking(): Promise<{ ok: boolean }>;
  /** v5 terminal 窗格（macOS）：起一个登录 shell（PTY 经 script(1)）；非 darwin fail-visible。 */
  terminalStart(): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  /** 用户输入 → shell stdin（未知 id 返回 false，不静默丢）。 */
  terminalWrite(id: string, data: string): Promise<boolean>;
  /** v17：同步真实 PTY 行列；非法尺寸、未知或已关闭终端返回 false。 */
  terminalResize(id: string, cols: number, rows: number): Promise<boolean>;
  /** 杀终端（幂等）。 */
  terminalKill(id: string): Promise<void>;
  /** v5 terminal 窗格推送：pty 输出（按 id 归因）。 */
  onTerminalData(cb: (e: { id: string; data: string }) => void): () => void;
  /** v5 terminal 窗格推送：终端退出（code null = 被信号杀）。 */
  onTerminalExit(cb: (e: { id: string; code: number | null }) => void): () => void;
  /** v5 browser 窗格：创建/导航某 id 的 WebContentsView（独立干净 profile；站点授权在渲染层先问）。 */
  browserOpen(id: string, url: string): Promise<{ ok: boolean; error?: string }>;
  /** v5 browser 窗格：容器矩形同步（窗口内像素；宽高 ≤0 = 隐藏视图）。 */
  browserBounds(id: string, rect: { x: number; y: number; width: number; height: number }): Promise<void>;
  /** v5 browser 窗格：后退/前进/刷新。 */
  browserNav(id: string, action: "back" | "forward" | "reload"): Promise<void>;
  /** v5 browser 窗格：销毁视图（窗格关闭时）。 */
  browserClose(id: string): Promise<void>;
  /** v7 browser 窗格：清除浏览数据（独立干净 profile 的存储；keepCookies=true 时保留 cookies）。 */
  browserClearData(id: string, opts: { keepCookies: boolean }): Promise<{ ok: boolean; error?: string }>;
  /** 渲染层授权清单变更（移除站点/忘记全部）同步到主进程：页内跳转/重定向的逐跳闸读这一份。 */
  browserSetAllowedHosts(hosts: string[]): Promise<{ ok: boolean }>;
  /** v7 browser 窗格：元素选择（§3.6 ⌘⇧S）——进入取色态，点击页面元素返回选择器/片段/URL；Esc 取消。
   *  取消是结果不是错误（ok:false + error 文案），界面如实呈现。 */
  browserPickElement(id: string): Promise<{ ok: boolean; selector?: string; snippet?: string; url?: string; error?: string }>;
  /** v5 窗格弹出：把某个窗格弹成独立窗口（#pane=<kind>&session=<id> 路由；事件推送已广播所有窗口）。 */
  panePopout(kind: string, sessionId?: string): Promise<{ ok: boolean; error?: string }>;
  /** v5 browser 窗格推送：导航状态（URL/标题/可否后退前进/加载中）。
   *  v7：`pick` 为元素选择的回程（页内 ⌘⇧S 由主进程 before-input-event 捕获——页面持有焦点时
   *  渲染层收不到按键；结果经本字段推回，与 browserPickElement 的返回同形）。 */
  onBrowserState(cb: (s: { id: string; url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading: boolean; pick?: { ok: boolean; selector?: string; snippet?: string; url?: string; error?: string }; pending?: { url: string }; escape?: boolean }) => void): () => void;
  // ---- CX-01：真实项目注册表 + Session-plane 组织记录（必选桥；不是 renderer-local state）----
  /** v11：options.recentFirst = 最近打开序（lastOpenedAt 优先、旧记录退回 updatedAt）；
   *  includeRemoved = 含软删除（「最近打开」菜单列历史上用过的项目，一键重加）。缺省 = 旧行为。 */
  listProjects(options?: { includeRemoved?: boolean; recentFirst?: boolean }): Promise<ProjectListEntry[]>;
  addProject(input: AddProjectInput): Promise<ProjectRecord>;
  /** v36：项目目录被移动/改名后按同一条记录重新定位（保住 id/name/createdAt）。 */
  relocateProject(id: string, path: string): Promise<ProjectRecord>;
  removeProject(id: string): Promise<ProjectRecord>;
  // ---- v11：主界面重做批（七通道）----
  /** v11：读某项目的 git 在场信息（分支名 + 未提交条目数）——项目 chip 与快速建议的数据面。
   *  非仓库 / git 缺席分别可辨，一切失败进 ok:false（不抛）。 */
  gitStatus(path: string): Promise<GitStatusPayload>;
  /** v11：把远端仓库克隆到 parentDir（目录名取仓库名）；URL 限 https/ssh/git@ 白名单。
   *  目标已存在即拒（不合并不覆盖）；失败原文上屏（git 的报错本身是人话）。 */
  gitClone(req: { url: string; parentDir: string }): Promise<GitCloneResult>;
  /** v11：项目内文件模糊搜索（@ 引用补全）：命中 = workspace 相对路径 + 文件/目录；
   *  跳过 .git/node_modules 等，扫描与命中双帽截断如实标注。 */
  workspaceSearch(workspace: string, query: string): Promise<WorkspaceSearchPayload>;
  /** v18：**会话正文**全文检索（不是文件检索）——只读，扫该工作区下的会话 JSONL。
   *  结果是**三态**：`ok`（扫完了；空数组＝量过了没命中）／`partial`（预算用尽，命中为真但可能还有）／
   *  `unavailable`（**没量**——会话根读不到；绝不能被渲染成「没有匹配」）。
   *  可见语料 = 用户看得见的正文（用户消息 + 助手消息 + 按 callId 合并的流式片段）；模型自己的思考
   *  与工具载荷**不进语料**。逐工作区检索（工作区由主进程解析归属，渲染层不传路径）。 */
  sessionSearch(
    workspace: string,
    query: string,
    options?: { budgetBytes?: number; maxSessions?: number },
  ): Promise<SessionSearchResult>;
  /** v11：标记项目「最近打开」（打开会话 / 切换项目时调用）；未知 id 拒绝。 */
  touchProject(id: string): Promise<ProjectRecord>;
  /** v11：⌘V 粘贴素材落临时文件（截图等）；字节帽 20MB，返回路径此后走既有附件引用链。 */
  saveTempFile(req: { name: string; bytes: Uint8Array }): Promise<{ ok: boolean; path?: string; error?: string }>;
  /** v11：把覆盖前快照还原回目标文件（检查器「撤销此文件改动」）——写前先给当前版本备份，
   *  撤销本身可再撤销；快照与路径配对校验与 changeDiff 完全同口径（越界即拒、防串文件）。
   *  成功后向该会话的事件流落一条 `file_restored`（sessionId 给了才落）——
   *  否则改动面还当这个文件没撤（行上仍写"修改"、徽标仍数着它、交付卡仍说"改动已验证"）。 */
  snapshotRestore(req: { path: string; snapshotId: string; sessionId?: string; workspace?: string }): Promise<{ ok: boolean; error?: string }>;
  /** v11：在 Finder 中显示某绝对路径（项目右键菜单 / 项目外附件 chip 的落点）。只显示不打开。 */
  revealInFinder(path: string): Promise<{ ok: boolean; error?: string }>;
  /** 附件图片缩略图（2026-10-18 desktop 扩展）：仅图片扩展名、≤25MB；返回 40px PNG data URL。 */
  attachmentThumb(path: string): Promise<{ ok: boolean; dataUrl?: string; error?: string }>;
  /** 桌面端壁纸：选一个本地图片/视频（设计规格 §3.3）。单选、带扩展名过滤；
   *  返回 kind 与绝对路径——**路径只留在主进程与 settings.json**，渲染层经
   *  `cairn-wallpaper://` 协议取媒体（白名单＝当前那一个文件）。
   *  `canceled` 是用户自己取消（不是错误）——不拿错误文案做判断。 */
  wallpaperPick(): Promise<{ ok: boolean; canceled?: boolean; kind?: "image" | "video"; path?: string; error?: string }>;
  /** v73：应用内选择器——列目录（只列白名单扩展名，目录排前）。 */
  wallpaperBrowse(dir?: string): Promise<{
    ok: boolean;
    dir?: string;
    parent?: string | null;
    entries?: { name: string; path: string; kind: "dir" | "file" }[];
    error?: string;
  }>;
  /** v79：按设置里的 URL 取一次天气（联网源；默认关，只有 source=http 才会用到）。 */
  wallpaperWeatherFetch(): Promise<{ ok: boolean; kind?: string | null; reason?: string; status?: number; error?: string }>;
  /** v79：把天气源 key 交给钥匙串（`null` = 清除）。 */
  wallpaperWeatherSetKey(key: string | null): Promise<{ ok: boolean; error?: string }>;
  /** v78：当前解析出的天气（manual / file；file 读不到会回落并说明）。 */
  wallpaperWeatherNow(): Promise<{ ok: boolean; kind?: string; source?: string; detail?: string; error?: string }>;
  /** v77：多显示器——每块屏解析结果（专属 / 回落 / 无）+ 孤儿键。 */
  wallpaperDisplays(): Promise<{
    ok: boolean;
    displays?: { id: string; width: number; height: number; scaleFactor: number; source: "display" | "fallback" | "none"; path?: string }[];
    orphans?: string[];
    error?: string;
  }>;
  /** v77：把当前壁纸设为某块屏的专属（写 settings.wallpaper.perDisplay）。 */
  wallpaperSetForDisplay(displayId: string): Promise<{ ok: boolean; error?: string }>;
  /** v73：应用内选择器——按路径应用（跑同一条 validateWallpaperFile，渲染层拿不到没验过的路径）。 */
  wallpaperApplyPath(path: string): Promise<{ ok: boolean; kind?: "image" | "video"; path?: string; error?: string }>;
  /** v2.16 用户反馈沉淀（赞/踩）：落 sidecar `feedback.jsonl`（append-only，不进事件流）。
   *  `rating:"none"` = 撤销（读时取最后一条生效）。未接线前界面只选中、不假提交。 */
  submitFeedback(req: { sessionId: string; eventId: number; rating: "up" | "down" | "none"; note?: string; workspace?: string; eventRef?: EventRef }): Promise<{ ok: boolean; error?: string }>;
  /** 当前生效的反馈（按 eventId 去重、撤销的不返回）：界面据此点亮赞/踩。 */
  listFeedback(sessionId: string, workspace?: string): Promise<{ sessionId: string; eventId: number; rating: "up" | "down"; note?: string; at: string; eventRef?: EventRef }[]>;
  /** 2026-10-20 消息置顶（规范 §3.11 操作条 pin）：sidecar `pins.jsonl`，append-only、不进事件流。
   *  `pinned:false` = 取消置顶（追加一条撤销行，读时取最后一条生效）。 */
  setMessagePinned(req: { sessionId: string; eventId: number; pinned: boolean; workspace?: string; eventRef?: EventRef }): Promise<{ ok: boolean; error?: string }>;
  /** 某会话当前生效的置顶锚点（eventId 升序）。 */
  listMessagePins(sessionId: string, workspace?: string): Promise<{ eventId: number; eventRef?: EventRef }[]>;
  /** 会话级 worktree 隔离（§3.7 · G4）：一条会话可以在自己的 git worktree 里跑，做完合并回来。
   *  三动作一个通道——它们共用同一条事实（磁盘上那棵树在不在），拆成三条只是把同一份状态抄三遍。 */
  sessionWorktree(req: SessionWorktreeRequest): Promise<SessionWorktreeResult>;
  /** 孤儿 worktree 清理（显式动作）：主进程按当前工作区解析、仍有归属则拒绝（第 688 页）。 */
  worktreeClean(name: string, workspace?: string): Promise<{ ok: boolean; error?: string }>;
  /** 读 worker worktree 的 diff（`diff_ref` = `<worktree>@<baseCommit>`）：只认 .agents/wt-* 与 hex 基线。 */
  worktreeDiff(ref: string, workspace?: string): Promise<{ ok: true; stat: string; patch: string; files: string[] } | { ok: false; error: string }>;
  setSessionPinned(sessionId: string, pinned: boolean, workspace?: string): Promise<SessionMetadataRecord>;
  setSessionArchived(sessionId: string, archived: boolean, workspace?: string): Promise<SessionMetadataRecord>;
  assignSessionProject(sessionId: string, projectId: string | null, workspace?: string): Promise<SessionMetadataRecord>;
  /**
   * 只读：可清理的空任务候选（2026-12-03 业主批准）。
   * **不修改任何文件** —— 清理动作仍走 setSessionArchived（归档=可恢复，不删盘）。
   * 返回的 preselect 为 false 的项（C 档：只有用户消息）必须由用户自己勾选。
   */
  emptySessionCandidates(workspace?: string): Promise<EmptySessionCandidate[]>;
  // ---- M2g：preload 清账（六条通道全部桥接完成，`?` 按实际**收紧**为必选）----
  // 收紧理由：preload 现已无条件暴露这六条，optional 只会掩盖「桥接被删」的回归——
  // 收紧后谁删桥接行 typecheck 即红（静态兜住，不再靠运行时 typeof 探测）。
  /** M2d：记忆删除（仅用户经记忆面板；模型无删除权，§8.1.7）。 */
  deleteMemory(scope: "project" | "global", topic: string): Promise<{ ok: boolean; error?: string }>;
  /** M2e：插件信任卡决议（仅用户经插件面板；未信任不激活）。 */
  pluginDecide(plugin: string, trusted: boolean, workspace?: string): Promise<{ ok: boolean; error?: string }>;
  /** 写插件 userConfig（敏感字段走 safeStorage；值绝不回读给渲染层）。 */
  pluginUserConfigSet(plugin: string, values: Record<string, string>): Promise<{ ok: boolean; error?: string }>;
  /** v27：签名插件目录只读读数。没有可信 URL/公钥或 verified cache 时诚实 unavailable。 */
  marketplaceCatalog(refresh?: "never" | "auto" | "force"): Promise<MarketplaceCatalogReadout>;
  /** v29：目录、Git、本地目录统一进入同一套暂存、扫描、审查与发布 job。 */
  marketplacePluginImport(request: PluginImportRequest, scope: PluginInstallScope, workspace?: string): Promise<PluginInstallJob>;
  /** v29：更新只使用 registry 中保存的来源；renderer 不能改写来源、commit、摘要或安装目标。 */
  marketplacePluginUpdate(entryId: string, scope: PluginInstallScope, workspace?: string): Promise<PluginInstallJob>;
  marketplacePluginCheckUpdate(entryId: string, scope: PluginInstallScope, workspace?: string): Promise<PluginUpdateCheck>;
  /** v29：只返回用户经原生目录选择器真实选中的 canonical 路径。 */
  pluginPickLocalSource(): Promise<string | null>;
  /** v29：已安装包的配置由主进程重新解析 manifest 后校验；可配置 disabled 包。 */
  pluginConfigureInstalled(request: { entryId: string; scope: PluginInstallScope; workspace?: string; values: Record<string, string> }): Promise<{ ok: boolean; error?: string }>;
  /** v28：按已验签目录里的 entryId 启动安装 job；renderer 不提供 URL、摘要、大小或目标路径。 */
  marketplacePluginInstall(entryId: string, scope: PluginInstallScope, workspace?: string): Promise<PluginInstallJob>;
  marketplacePluginInstallStatus(jobId: string): Promise<PluginInstallJob | null>;
  marketplacePluginInstallCommit(jobId: string): Promise<{ ok: boolean; error?: string }>;
  marketplacePluginInstallCancel(jobId: string): Promise<{ ok: boolean; error?: string }>;
  /** v28：启用/禁用只移动 registry 拥有的包；操作从下一次 run 起生效。 */
  pluginSetEnabled(entryId: string, scope: PluginInstallScope, enabled: boolean, workspace?: string): Promise<{ ok: boolean; error?: string }>;
  /** v28：卸载 registry 拥有的包并清掉对应信任记录；手工目录不受影响。 */
  pluginUninstall(entryId: string, scope: PluginInstallScope, workspace?: string): Promise<{ ok: boolean; error?: string }>;
  pluginsInstalled(): Promise<InstalledPluginRecord[]>;
  /** M2f：辅助对话（sidechat）+ /promote。v55：`workspace` 指名父会话的归属工作区——
   *  旁路档案、提问、清单三处必须与父会话同根，否则换项目会读到另一个项目的旁路内容。 */
  sidechatCreate(parentSessionId: string, name?: string, workspace?: string): Promise<{ id: string }>;
  sidechatAsk(sidechatId: string, message: string, parentSessionId?: string, workspace?: string): Promise<{ ok: boolean; error?: string; events?: AgentEvent[] }>;
  /** 取消一条 sidechat 的在途回答；workspace 与提问同一口径，按归属根寻址。 */
  sidechatCancel(sidechatId: string, parentSessionId?: string, workspace?: string): Promise<{ ok: boolean; error?: string }>;
  /** /promote：把 sidechat 结论提升进主会话（渲染为主会话一条 user_message + origin）。 */
  sidechatPromote(req: {
    sidechatId: string;
    parentSessionId: string;
    sourceEventIds: number[];
    note?: string;
    workspace?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  sidechatState(parentSessionId?: string, workspace?: string): Promise<SidechatPanelSnapshot>;
  /** M3a：card_action 回写协议（§10.3）——worker 审批应答 / agent 取消的唯一事件流入口。 */
  cardAction(req: {
    cardId: string;
    sourceEventId: number;
    /** 指针分叉的祖先行：数字 id 是该行在**来源**日志里的行号，落记录时用引用钉住来源。 */
    eventRef?: EventRef;
    cardType: string;
    action: string;
    payload?: Record<string, unknown>;
    scope?: "once" | "session_kind" | "always";
    targetAgentId?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  /** M4a：定时任务（§12.2.6 schedule 面板）：快照 / 创建或更新 / 删除 / 手动触发。
   *  upsert 的 form 缺省 true（表单四 kind 白名单）；既有任务的 enabled 开关等数据模型更新传 false。 */
  scheduleSnapshot(): Promise<ScheduleSnapshot>;
  scheduleUpsert(def: unknown, form?: boolean): Promise<{ ok: boolean; error?: string }>;
  scheduleDelete(id: string): Promise<{ ok: boolean; error?: string }>;
  scheduleRunNow(id: string): Promise<{ ok: boolean; error?: string }>;
  // ---- M4b：BYOK key（safeStorage）/ license / 更新检查（§2.1/§2.2/§2.3）----
  /** M4b §2.1：保存 provider key 到钥匙串（safeStorage；不可用 = fail-closed 拒绝，不落明文）。 */
  providerKeySet(provider: string, key: string): Promise<{ ok: boolean; error?: string }>;
  /** M4b §2.1：删除已存 provider key。 */
  providerKeyDelete(provider: string): Promise<{ ok: boolean; error?: string }>;
  /** M4b §2.1：key 状态面（不含 key 值）：safeStorage 可用性 / 已存 provider / env 并存提示。 */
  providerKeyStatus(): Promise<{ available: boolean; stored: string[]; envActive: boolean; envProviders: string[] }>;
  /** v38：导入外部签发的 license（验签通过才覆盖；取消是合法结果）。 */
  importLicense(): Promise<LicenseImportResult>;
  // ---- S7：自定义接口（BYO 端点）——「填地址+钥匙 → 拉取模型 → 勾选 → 存盘」三段 ----
  /** 探测一个地址有哪些模型，并用本地目录补窗口/价格。**不改任何文件**（「拉取」必须零副作用）。 */
  providerDiscover(req: {
    baseURL: string;
    protocol?: DiscoveryProtocol;
    keyEnv: string;
    /** 表单里刚输入、还没落盘的钥匙（一次性；不给则读环境变量）。 */
    keyValue?: string;
    allowLocal?: boolean;
  }): Promise<ProviderDiscoverPayload>;
  /** ③：按项目名建一个同名文件夹，登记成工作区并交回 canonical 路径（用户实测要求
   *  「先建一个以项目名命名的文件夹，再进入项目」）。 */
  createProject(req: { name: string; parentDir?: string }): Promise<
    | { ok: true; name: string; path: string }
    | { ok: false; reason: string; message: string }
  >;
  /** 把一家写进工作区 `.agent/providers.json`（按 id upsert，别的家原样保留）；
   *  给了 `keyValue` 就顺手存进 safeStorage（存失败则整件事失败，不写半个配置）。 */
  providerSave(req: ProviderSaveRequest): Promise<ProviderSaveResult>;
  /** 已装自定义供应商的预填数据（编辑模式）：DerivedCustomProvider 的界面投影（不含 key 明文）。
   *  `models` 带每个模型的思考声明：编辑时表单要回填「支持哪些档 / 首选哪一档」（缺了它，
   *  用户改个 key 再保存就会把自己手写的声明悄悄冲掉）。
   *  `broken` 是只读回执：文件在但读不了 / JSON 坏 / 校验不过 ⇒ 带 path + message 且 entries 空；
   *  absent / ok 不带这个字段。保存仍由 providerSave 的 prepare/commit 把关（fail-closed）。 */
  providerCustomList(): Promise<ProviderCustomListResult>;
  // ---- 用户级 MCP 服务器管理（ZCode 独立管理对应面，2026-11-05 业主裁）----
  /** 用户级 MCP 配置（<appData>/mcp.json）：当前服务器表 + 解析期错误（fail-visible）。
   *  这些 server 在运行时以虚拟插件 user-mcp 激活，工具名 = mcp__plugin_user-mcp_<server>__<tool>。 */
  mcpUserConfig(): Promise<{
    ok: boolean;
    path: string;
    revision: string;
    servers: readonly { name: string; config: McpServerConfig }[];
    errors: readonly string[];
  }>;
  /** 整表覆盖保存用户级 MCP 配置：逐台校验，坏台拒绝整次保存（错误行原样回给设置面）。 */
  mcpUserSave(req: { servers: Record<string, unknown>; expectedRevision?: string }): Promise<UserIntegrationSaveResult>;
  /** 探测一台用户级 MCP server：真连 + tools/list（真握手；不落任何文件，连接即关）。 */
  mcpUserProbe(req: { name: string; config: unknown }): Promise<{ ok: boolean; tools?: readonly string[]; toolCount?: number; error?: string }>;
  // ---- 用户级 hooks（ZCode Hooks 管理对应面，2026-11-05）----
  /** 用户级 hooks 配置（<appData>/hooks.json）：事件表原样 + 解析期错误（fail-visible）。
   *  运行时以虚拟插件 user-hooks 跑在既有 HookEngine 上，下一场 run 生效。 */
  hooksUserConfig(): Promise<{
    ok: boolean;
    path: string;
    revision: string;
    hooks: Record<string, unknown>;
    errors: readonly string[];
  }>;
  /** 整表覆盖保存用户级 hooks：以 hooks 同一把解析尺校验（坏结构拒绝整次保存）。 */
  hooksUserSave(req: { hooks: Record<string, unknown>; expectedRevision?: string }): Promise<UserIntegrationSaveResult>;
  /** M4b §2.3：轻量更新检查（未配置 / 网络失败 / 已最新 / 有新版 全显式态）。 */
  checkUpdate(): Promise<UpdateCheckResult>;
  /** M4b §2.3：打开下载页（shell.openExternal，仅 http(s) 白名单——防 manifest 注入协议）。 */
  openExternal(url: string): Promise<{ ok: boolean; error?: string }>;
  /** 能力在场性读数：搜索端点配没配、配在哪。**它回答的是「模型为什么少了一把工具」**——
   *  没配 `search.endpoint` 时 `web_search` 整族不注入（规格面与执行面同时摘），
   *  而这件事此前只存在于 CLI 的 --doctor 输出里，桌面端用户看到的是「模型说它不会搜」。 */
  capabilities(): Promise<CapabilityReadout>;
  // ---- v6：产品第一批（模板建项 / 预览运行时 / 项目导出 / 连接自检）----
  /** 模板目录：三条零依赖（展示网页 / 表单小工具 / 数据展示页）+ 一条 React/Vite。 */
  projectTemplates(): Promise<{ id: string; name: string; description: string; runKind: "static" | "vite" }[]>;
  /** 按模板建一个**能运行**的项目（模板文件 + .cairn/project.json；写盘失败自动回滚）。 */
  projectCreateFromTemplate(req: { name: string; templateId: string; parentDir?: string }): Promise<
    | { ok: true; name: string; path: string; parentDir: string; templateId: string }
    | { ok: false; reason: string; message: string }
  >;
  /** 起预览：static 走进程内静态服务；vite 先装依赖再起 dev server。失败分类见 PreviewSnapshot.stage。 */
  previewStart(projectPath: string): Promise<PreviewSnapshot>;
  /** 停预览（幂等）：进程组回收 + 静态服务关闭。 */
  previewStop(projectPath: string): Promise<PreviewSnapshot>;
  /** 当前预览状态（不触发启动）。 */
  previewStatus(projectPath: string): Promise<PreviewSnapshot>;
  /** v12 导入诊断：这个目录现在能不能受控预览（三态 supported / needs-info / unsupported + 原因 + 下一步）。
   *  只读判定，不写盘、不登记项目——诊断只提示不阻断（ADR 0004 §4：先给结果，再开始工作）。 */
  projectDiagnose(projectPath: string): Promise<ProjectDiagnosis>;
  /** 预览状态推送（准备/启动/就绪/失败/停止）。 */
  onPreviewState(cb: (s: PreviewSnapshot) => void): () => void;
  /** 导出项目到用户选的目录：排除 node_modules/dist/.git/.agent/.DS_Store，不覆盖已有目标。 */
  projectExport(projectPath: string): Promise<
    { ok: true; dest: string; copiedFiles: number } | { ok: false; error: string; cancelled?: boolean }
  >;
  /** 一次「检查连接」：GET 模型清单（不产生 token 费用），返回分类结果与下一步。 */
  providerCheck(provider: string): Promise<ProviderConnectionResult>;
  /** 导出当前对话为 Markdown 文件（2026-10-18）：原生保存面板（默认 Downloads），取消 ⇒ canceled。
   *  内容由渲染层生成（transcriptMarkdown），主进程只负责选路径与落盘。 */
  exportTranscript(markdown: string, suggestedName: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
  /** v43：导出全部记忆为 Markdown（项目层/全局层分节；同样只走原生保存面板）。 */
  exportMemory(markdown: string, suggestedName: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
  /** v39：导出诊断包（诊断报告 + 主进程日志尾部，一个 Markdown 文件）。 */
  exportDiagnostics(reportMarkdown: string, suggestedName: string): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
  /** v40：导出偏好备份（不含 provider / model / 项目路径 / 会话 / 首启标记）。 */
  exportPreferences(): Promise<{ ok: boolean; canceled?: boolean; path?: string; error?: string }>;
  /** v40：读取偏好备份并严格校验；返回 patch 由渲染层走 setSettings 应用（沿用主题/材质热更新）。 */
  importPreferences(): Promise<{ ok: boolean; canceled?: boolean; error?: string; patch?: PreferencePatch; ignored?: string[] }>;
  /** v41：把偏好恢复默认（只动偏好键；provider/model/项目/会话/布局不动），返回新设置。 */
  resetPreferences(): Promise<AppSettings>;
  /** 斜杠菜单列技能（2026-10-18）：当前工作区的 loose skills（调用名/描述/信任态）。
   *  workspace 缺省 = 当前工作区；桌面端显式传，避免切项目时的竞态。 */
  listSkills(workspace?: string): Promise<{
    skills: { invoke: string; description: string; trust: string }[];
    /** 容器插件的 prompt command（2026-10-18）：与技能同进斜杠补全；信任随插件。 */
    commands: { invoke: string; description: string; trust: string }[];
  }>;
  /** 技能指令正文（2026-10-18，§8 #15 待接收口）：设置页技能抽屉「读了再信任」。
   *  只读当前工作区 loose skill 的 SKILL.md 正文；超过 20000 字符截断并标 truncated。 */
  skillBody(name: string, workspace?: string): Promise<{ ok: boolean; body?: string; truncated?: boolean; path?: string; error?: string }>;
  /** M4-5：dialog 选目录（侧栏添加工作区表单「浏览…」的后端；M3 deferred 收口）。
   *  系统目录选择器（openDirectory，非模态）；取消/关窗 ⇒ null——文本手输兜底据此保留。 */
  pickDirectory(): Promise<string | null>;
  /** v8：dialog 选文件（附件引用「选择文件…」的后端）：系统文件选择器（openFile 多选，非模态）；
   *  取消/关窗 ⇒ null（空选不假报空数组）——手输路径兜底据此保留。 */
  pickFiles(): Promise<string[] | null>;
  /** v9：「Tab 想下一条」（业主 2026-10-16 裁 A②）：空输入框按 Tab → 按会话上下文单发一次模型调用，
   *  把「用户下一句最可能说的话」取回来填入输入框（只填不发）。单发不进会话流、不落 JSONL、不计量；
   *  失败按类分说（demo/no-key/empty/timeout/error + hint）——renderer 原样上屏，不静默凑字。 */
  suggestNext(input: { model: string | null; excerpt: string }): Promise<SuggestNextResult>;
  subagentSettingsList(): Promise<SubagentSettingsSnapshot>;
  subagentSettingsRead(file: string): Promise<SubagentMarkdown>;
  subagentSettingsSave(file: string, markdown: string, expectedRevision: string | null): Promise<void>;
  subagentSettingsRemove(file: string, expectedRevision: string): Promise<void>;
  settingsPreviewMigration(source: SettingsMigrationSource): Promise<SettingsMigrationPreview | null>;
  settingsApplyMigration(previewId: string, itemIds: string[]): Promise<SettingsMigrationResult>;
  idleTaskList(): Promise<IdleTaskSnapshot>;
  idleTaskEnqueue(input: IdleTaskInput): Promise<IdleTaskResult>;
  idleTaskUpdate(id: string, action: IdleTaskAction): Promise<IdleTaskResult>;
  backgroundTaskList(sessionId: string, workspace?: string): Promise<BackgroundTaskStatus[]>;
  backgroundTaskStop(sessionId: string, taskId: string, workspace?: string): Promise<BackgroundTaskStatus | null>;
  /** SEMA §3.5/§12：主进程实况协议版本（唯一事实源 = 本文件 IPC_PROTOCOL_VERSION）。
   *  renderer 挂载即比对构建期注入的期望版本，失配即 fatal——通道本身恒答得上来（版本化
   *  的第一格就是它自己），查询失败也按失配面处理。 */
  protocolVersion(): Promise<number>;
}
