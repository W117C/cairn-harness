// kernel-host：内核装配单点（spec §3.2 预留 C 缝）。electron-free——
// headless 判卷直接 import；Electron main / 未来 utilityProcess 宿主都只消费本文件出口。
// 只装配、不实现：全部能力都是 src/main 既有出口的直调/小包装，缺的缝就地补一行。
// 装配出口是进程级单例：二次 createKernelHost 会静默覆盖前一次的装配
// （setAppHooks/initSettingsStore 等进程级出口「最后一个赢」），v0.1 契约是每进程只建一次。
//
// M3 T1（多工作区运行面）：deps 升级为 workspaces[] + activeWorkspace。会话→工作区归属、
// 跨工作区列举/建会话/读会话一律走 sessions.ts 的 root 注入族（listSessions(root)/createSession(root)/
// readSessionEvents(root)/sessionExists(root)）——不用 session-handlers 的全局单例 handleSessionList
// （那只认 initSessionsDir 的单一根）。run 以 RunOverrides 的 logPath/workspace 第一优先注入
// （agent-runner.ts:2057/2058 实测口径）⇒ 多工作区并发 run 零 core 改动。
// 漂移检测（Global Constraints）：每会话记 {size, mtimeMs} 快照（openSession 与本端 run 收束时刷新）；
// run 启动前重读 stat，不一致 ⇒ 拒绝该次 run（不静默覆盖），快照比对只对 sessionMode 生效。
// M3 T2（每会话取消）：run 建 per-session AbortController 经 RunOverrides.signal 注入（零 core 改动），
// cancel(sessionId) 只 abort 该会话的 controller；run 响应带 aborted 真值（desktop 扩展字段）。
import { createSteeringChannel, type SteeringChannel } from "../../../../src/agent/steering-channel";
import { realpathSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { join, sep } from "node:path";
import { readSessionView } from "../../../../src/events";
import type { AgentEvent } from "../../../../src/events";
import type {
  RunRequest,
  RunResponse,
  RunControlResponse,
  SessionInfoPayload,
  SessionWorktreeRequest,
  SessionWorktreeResult,
  SessionLogPayload,
  SessionSearchResult,
  UsageLedgerPayload,
} from "../../../../src/main/ipc-protocol";
// 会话级 worktree 隔离（§3.7 · G4）：创建/合并/清理全在 core 侧（src/main/session-worktree.ts），
// 这里只做三件宿主事——按会话归属解析工作区、在跑就拒、把结果原样交回渲染层。
import {
  createSessionWorktree,
  discardSessionWorktree,
  isSessionIsolated,
  listIsolatedSessions,
  mergeSessionWorktree,
  sessionWorktreePath,
} from "../../../../src/main/session-worktree";
import { cleanOrphanWorktree, parseWorktreeRef, worktreeDiff as readWorktreeDiff } from "../../../../src/agent/worktree";
import { ownedWorktreeAgentIds } from "../../../../src/agent/orchestrator";
import { scheduledRunCount } from "../../../../src/main/scheduler-runtime";
import { forgetBackgroundTasks, listBackgroundTasks, stopBackgroundTask, type BackgroundTaskStatus } from "../../../../src/tools/background-tasks";
import {
  handleAgentDecide,
  handleAgentRun,
  initMemoryHome,
  initSandbox,
  resolveProviderKind,
  setAppHooks,
  setRecoveryMemoryAuthority,
  updateScheduleCap,
} from "../../../../src/main/agent-runner";
import {
  applyCrashRecovery,
  handleSessionPrefsSet,
  initSessionsDir,
  listSessionMetadataForRoot,
  requireSessionMetadataForMutation,
  setSessionRootResolver,
  setSessionRootsProvider,
} from "../../../../src/main/session-handlers";
import { readSessionPreferences, type SessionPreferences } from "../../../../src/main/session-preferences";
import { initSettingsStore, setSettingsHostDeps, store } from "../../../../src/main/settings-handlers";

// ---- 自动化保唤（2026-11-04）：实现注入缝（见装配处注释）----
let keepAwakeApplier: ((on: boolean) => void) | null = null;
/** shell（Electron main）注入 powerSaveBlocker 开关；headless 不注入 = noop。 */
export function setKeepAwakeApplier(fn: ((on: boolean) => void) | null): void {
  keepAwakeApplier = fn;
}
import {
  createSession as createSessionInRoot,
  deriveSessionTitle,
  listSessions as listSessionsInRoot,
  pathOf,
  readSessionQueue,
  writeSessionQueue,
  readSessionEvents,
  sessionExists,
  isSessionInRoot,
  listSessionIds,
  type SessionQueueEntry,
} from "../../../../src/main/sessions";
import { searchSessions } from "../../../../src/main/session-search";
import type { SessionMetadataRecord, SessionMetadataRepository } from "../../../../src/main/session-metadata";
import { addUsageTotals, emptyUsageTotals } from "../../../../src/main/usage-ledger";
import { scanUsageFile, type UsageFileCache } from "../../../../src/main/usage-ledger-scan";
import { emptyUsageAnalytics, mergeUsageAnalytics, usageAnalyticsSnapshot } from "../../../../src/main/usage-analytics";
import { readSessionLogTail } from "../../../../src/main/session-log";
import { createHash } from "node:crypto";
import { OrchestrationService, type OrchestrationAddress, type OrchestrationSubmitRequest, type OrchestrationControlRequest, type OrchestrationResponse } from "../../../../src/main/orchestration-service";
import { readEventsStrict, readTeamRecords, teamLogPath } from "./team-store";
import { createMemoryAuthority } from "./memory-authority";
import { anonymousMemoryPrincipal, MemoryIdentityError, type MemoryPrincipal } from "../../../../src/agent/memory/principal";
import { globalMemoryDir } from "../../../../src/agent/memory/store";
import { projectMembers } from "../../../../src/agent/team/members";
import { teamRoundArbiter } from "../../../../src/orchestration/round-arbiter";
import { createWorkspaceOrchestrationBackend } from "../../../../src/main/orchestration-backend";

export interface KernelHostDeps {
  /** 全部已注册工作区（绝对路径）；listSessions 按此清单逐根扫描。
   *  M3-3 修复轮起可经 addWorkspace 动态扩（addProject 接线）。 */
  workspaces: string[];
  /** 当前工作区（新会话缺省归属）。必须 ∈ workspaces——装配错位当场炸，不让会话静默落错根。 */
  activeWorkspace: string;
  userDataDir: string; // app userData（settings/日志）
  outbox: (channel: "onEvent" | "onAsk" | "onAskDone", payload: unknown) => void;
  /** 收束时等审计/落名的最长时间（毫秒，2026-12-07 业主裁）。
   *  缺省 8s：sidecar 写盘卡死时不能让 controller 永远不释放——否则整个会话再也发不出消息。
   *  测试传一个小值来验「超时也能起下一轮」。 */
  auditSettleMs?: number;
}

/** 有界等待：任务完成（成功或失败都算有结果）或到点，先到者。
 *  true = 有结果；false = 超时（含「预算已耗尽」）。调用方据此决定是否放弃这条 sidecar 写的**等待**。
 *  纯函数（无 IO），可直接判卷；生产值见 KernelHostDeps.auditSettleMs。
 *
 *  `ms <= 0` ⇒ 立即 false，**不再等任务**（2026-12-07 抓到：第一版在这里退化成无界等待——
 *  前一段吃完全部预算后，后一段反而永远等下去，总预算形同虚设）。 */
export function settleWithin(task: Promise<unknown> | undefined, ms: number): Promise<boolean> {
  if (task === undefined) return Promise.resolve(true);
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (value: boolean): void => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const timer = setTimeout(() => finish(false), ms);
    void task.then(() => { clearTimeout(timer); finish(true); }, () => { clearTimeout(timer); finish(true); });
  });
}

export const DEFAULT_AUDIT_SETTLE_MS = 8_000;

export interface KernelHost {
  /** 会话模式（sessionId 在场）时工作区/日志路径由归属表给出并以 over 第一优先注入；
   *  非会话模式原样透传（M2 语义逐字不变）。aborted 增强字段（desktop 扩展，不进 ipc-protocol 类型）：
   *  当且仅当该会话的 per-session controller 被 abort 时为 true——判定在包装返回处做。 */
  run(req: RunRequest & { workspace?: string }): Promise<RunResponse & { aborted?: boolean }>;
  decide(askId: string, approved: boolean, scope?: "once" | "session_kind" | "always", reason?: "user" | "superseded"): boolean;
  /** 排队消息播报（2026-12-07 运行状态第二批）：只记长度，不触发生成。 */
  queueHint(sessionId: string, count: number, workspace?: string): Promise<boolean>;
  /** 会话级取消（M3 T2 接管 T1 的缝）：只 abort 匹配工作区的会话在跑 run 的 AbortController；
   *  该会话不在运行 ⇒ { ok:false, error:"会话不在运行" }。不再走 M2 全局缝 handleRunCancel
   *  （那只认最后注册的 interactiveRunAbort——并发会话下取消的是最后启动的那场，杀错对象）。 */
  cancel(sessionId: unknown, workspace?: unknown): Promise<RunControlResponse>;
  /** 第 9 点·轮中插话：把用户这句话递进**正在跑**的那一轮（不发新 run、不改轮次）。
   *  会话不在跑 ⇒ `{ ok:false, error }` fail-visible：渲染层据此回落为「入队」，
   *  而不是假装送进去了（两种结局在界面上必须分得开）。 */
  steer(sessionId: unknown, text: unknown, workspace?: unknown): Promise<RunControlResponse>;
  /** 会话级 worktree 隔离（§3.7 · G4）：create / merge / discard。
   *  三条都先按会话归属解析工作区（与 run 同一张归属表），并在该会话**正在跑**时拒绝——
   *  run 正在那棵树里写东西，此刻合并/删除等于把脚下的地板抽走。 */
  sessionWorktree(req: SessionWorktreeRequest): Promise<SessionWorktreeResult>;
  /** 孤儿 worktree 清理：按当前工作区解析、仍有归属则拒绝（与 card_action clean 同一道闸）。 */
  worktreeClean(name: string, workspace?: string): Promise<{ ok: boolean; error?: string }>;
  /** 读 worker worktree 的 diff（`diff_ref`）：路径/基线先过形状闸，绝不接受任意路径。 */
  worktreeDiff(ref: string, workspace?: string): Promise<{ ok: true; stat: string; patch: string; files: string[] } | { ok: false; error: string }>;
  /** 全工作区合并的会话清单，每条带 workspace 归组标记（T3 分组侧栏的数据源）；
   *  并按每个会话自己的根合并 pinned/archived/projectId（见实现处注释）。 */
  listSessions(): Promise<(SessionInfoPayload & { workspace: string })[]>;
  sessionPrefsSet(sessionId: unknown, prefs: unknown, workspace?: unknown): Promise<{ ok: boolean; error?: string }>;
  /** v14：跨全部已登记工作区的用量账本（只读；不触发 openSession 的恢复/漂移副作用）。
   *  按「路径 + size + mtime」缓存单文件读数——重复打开面板只重读变过的会话。 */
  usageLedger(): Promise<UsageLedgerPayload>;
  orchestrationView(address: OrchestrationAddress): Promise<OrchestrationResponse>;
  orchestrationSubmit(request: OrchestrationSubmitRequest): Promise<OrchestrationResponse>;
  orchestrationControl(request: OrchestrationControlRequest): Promise<OrchestrationResponse>;
  orchestrationClose(): Promise<void>;
  /** v15：读该会话日志尾部（只读；会话归属由本 host 解析——不接受渲染层传路径）。
   *  v56：显式 workspace 优先（同 id 跨工作区时归属歧义 fail-closed）。 */
  sessionLog(id: string, tailLines?: number, workspace?: string): Promise<SessionLogPayload>;
  /** v18：会话正文全文检索（只读；工作区归属由本 host 解析——渲染层不传路径）。
   *  结果是三态（ok / partial / unavailable）：「没量到」不许被折成「没有匹配」。 */
  sessionSearch(
    workspace: string,
    query: string,
    options?: { budgetBytes?: number; maxSessions?: number },
  ): Promise<SessionSearchResult>;
  /** 新建会话；缺省落 activeWorkspace。参数是工作区不是会话名
   *  （M3 起 id 恒为时间戳名——秒级粒度、host 级唯一，命名走 rename）。
   *  M3 终审：显式传入的 workspace 须 ∈ workspaces（含 addWorkspace 动态并入），
   *  未注册 ⇒ throw（与构造期 activeWorkspace 校验同式 fail-visible）——堵 IPC 注入面
   *  （否则 renderer 可指任意路径，会话目录被凭空 mkdir）。 */
  createSession(workspace?: string): Promise<{ id: string; workspace: string }>;
  /** 动态并入一个工作区（M3-3 修复轮）：push 进扫描面（去重幂等）——新工作区的会话立即经
   *  listSessions 出现，归属表解析的兜底扫描同步生效。仅在 main 进程内由 addProject handler
   *  成功后调用（同进程直调，不经 IPC、renderer 无感知自动生效）；入参须为 canonical 绝对路径
   *  （ProjectRegistry.add 的 realpath 产物），本出口不重复校验。 */
  addWorkspace(ws: string): void;
  /** 动态缩面（M4-5）：addWorkspace 的逆操作——removeProject handler 成功后对称调用。
   *  workspaces 数组移除（未注册 ⇒ 幂等静默，与 addWorkspace 去重对称）＋归属表清该组条目
   *  ＋漂移快照按该组会话根前缀清理（过期基线残留会让重并后的 run 把「缩面期间的外部改动」
   *  误判成 drift 拒绝——缩面即弃守，重并后由 openSession/run 重建基线）。
   *  **该组有在跑会话（runControllers 有键）⇒ fail-visible throw**：在途 run 的收束基线会写进
   *  已移除的组，取消/等收束是调用方前置动作（throw 经 IPC reject 上抛 renderer，不静默缩面）。
   *  仅 main 进程内由 removeProject handler 成功后直调（同 addWorkspace，不经 IPC）；入参为
   *  canonical 绝对路径（ProjectRecord.path，与 addWorkspace 同源），本出口不重复校验。 */
  removeWorkspace(ws: string): void;
  /** 读回会话事件并登记归属/漂移基线；workspace 缺省时按归属表 → 全工作区扫描解析。
   *  返回值带 running（desktop 扩展字段，同 aborted 先例不动 ipc-protocol 必填面）：
   *  main 侧 runControllers 实况——渲染层开会对账用（换实例后旧标记没有主人，真值只在 main）。 */
  openSession(id: string, workspace?: string): Promise<{ events: AgentEvent[]; session: import("../../../../src/events").SessionRef; view: import("../../../../src/events").SessionView; running: boolean; startedAt?: number; runId?: string }>;
  /** 在跑会话数（per-session runController 键数）——§3.3 退出告知闸的判据（main 内直调，不经 IPC）。 */
  runningCount(): number;
  hasWorkspace(workspace: string): boolean;
  backgroundTaskList(sessionId: string, workspace?: string): Promise<BackgroundTaskStatus[]>;
  backgroundTaskStop(sessionId: string, taskId: string, workspace?: string): Promise<BackgroundTaskStatus | null>;
  /** 发送队列 sidecar 读回（重启恢复的数据面）；会话不存在 fail-visible。 */
  queueGet(sessionId: string, workspace?: string): Promise<{ items: SessionQueueEntry[] }>;
  /** 覆盖写发送队列 sidecar（空数组 = 删除 sidecar）；非法载荷 fail-visible。 */
  queueSet(sessionId: string, items: SessionQueueEntry[], workspace?: string): Promise<{ ok: boolean; error?: string }>;
  /** 会话删除或重命名成功后清理内存归属表、漂移快照与用量缓存（幂等）。 */
  forgetSession(sessionId: string, workspace?: string, renamedTo?: string): void;
}

/** 漂移拒绝文案（计划 Global Constraints 原文，逐字）。 */
const DRIFT_ERROR = "会话已被外部修改（CLI？），请刷新后重试";
const OTHER_WORKSPACE_RUN = "同名会话被其他工作区的执行占用，请等待它结束";

/** 漂移快照：stat 之外还记基线行数与本端事件计数锚——见 externalDrift 的归因慢路径。 */
export interface DriftSnapshot {
  size: number;
  mtimeMs: number;
  /** 基线时刻的非空行数（与本端事件一一对应：pipeline 每事件恰落一行）。 */
  lines: number;
  /** 基线时刻的 ownAppends 计数（归因减法的减数）。 */
  ownAtSnapshot: number;
  /** 取不到稳定三面时的 fail-closed 标记；下一轮必须刷新重建基线。 */
  unstable?: true;
}

/** 漂移判定的**结论**（纯函数面，便于判卷真跑这一格而不是只钉源码）。 */
export type DriftVerdict =
  /** 放行：没有外部改动。 */
  | { kind: "allow" }
  /** 拒绝：有外部改动的证据。 */
  | { kind: "reject" };

/** 漂移判据（纯函数）：基线 + 当前读数 + 本端归因 ⇒ 放行/拒绝。
 *
 *  四条判据与它们的理由：
 *  ① **无基线** ⇒ 放行（首场 run，基线在这一轮收束时建立）。
 *  ② **文件不在场** ⇒ 拒绝（快照在而文件没了 = 外部删除）。
 *  ③ **文件自基线起逐字未动** ⇒ 放行（零 I/O 快路径）。**这条排在不稳之前**：
 *     快照不稳只说明"我们测不准"，不是"别人改了"；文件确实没动时不该被拒。
 *  ④ **基线不稳且文件变了** ⇒ 拒绝，交由 openSession 显式刷新。自身尾随写不能证明
 *     没有同时发生外部修改；自动重建会把外部行吸收进基线。文件未动仍由③正常放行。
 *  ⑤ **增长行数 == 本端事件数** ⇒ 增长全来自本端 ⇒ 刷新基线放行；否则拒绝。
 */
export function decideDrift(input: {
  baseline: DriftSnapshot | undefined;
  current: { size: number; mtimeMs: number } | null;
  /** 自基线以来本端追加的事件数（ownTotal - ownAtSnapshot）。 */
  ownSinceSnapshot: number;
  /** 当前的非空行数（读不到时传 null）。 */
  currentLines: number | null;
}): DriftVerdict {
  const snap = input.baseline;
  if (snap === undefined) return { kind: "allow" };
  if (input.current === null) return { kind: "reject" };
  if (input.current.size === snap.size && input.current.mtimeMs === snap.mtimeMs) return { kind: "allow" };
  if (snap.unstable === true) return { kind: "reject" };
  if (input.ownSinceSnapshot > 0 && input.currentLines !== null && input.currentLines === snap.lines + input.ownSinceSnapshot) {
    return { kind: "allow" };
  }
  return { kind: "reject" };
}

const SNAPSHOT_STABLE_ATTEMPTS = 8;

/** 文件三面取同一时点：stat 前后一致且本端计数未动，才把 size / lines / own 锚一起落基线。
 *  收束后的 worker 尾随写可能恰好插在 stat 与 countLines 之间；若只取一次，会把“新行数 +
 *  旧文件尺寸 + 新计数”拼成不相容的快照，下一次 run 便把自己的尾随写误判成外部修改。 */
export async function stableSessionSnapshot(
  statSession: () => Promise<{ size: number; mtimeMs: number } | null>,
  countLines: () => Promise<number | null>,
  ownAppends: () => number,
  pendingAppends: () => number = () => 0,
): Promise<DriftSnapshot | null> {
  let latest: DriftSnapshot | null = null;
  for (let attempt = 0; attempt < SNAPSHOT_STABLE_ATTEMPTS; attempt++) {
    const pendingBefore = pendingAppends();
    const ownBefore = ownAppends();
    const before = await statSession();
    if (before === null) return null;
    const lines = await countLines();
    if (lines === null) return null;
    const after = await statSession();
    if (after === null) return null;
    const ownAfter = ownAppends();
    const pendingAfter = pendingAppends();
    latest = { size: after.size, mtimeMs: after.mtimeMs, lines, ownAtSnapshot: ownAfter };
    if (
      pendingBefore === 0 &&
      pendingAfter === 0 &&
      ownBefore === ownAfter &&
      before.size === after.size &&
      before.mtimeMs === after.mtimeMs &&
      ownAfter <= lines
    ) {
      return latest;
    }
    await new Promise<void>((resolve) => { setImmediate(resolve); });
  }
  // 持续尾随写时不把最后一组读数冒充可信基线；下一轮 fail-closed，刷新后重建。
  return latest === null ? null : { ...latest, unstable: true };
}

/** run 前检查漂移；只在确认全为本端追加后返回可替换的基线。 */
export async function checkSessionDrift(
  baseline: DriftSnapshot,
  statSession: () => Promise<{ size: number; mtimeMs: number } | null>,
  countLines: () => Promise<number | null>,
  ownAppends: () => number,
  pendingAppends: () => number = () => 0,
): Promise<DriftVerdict & { snapshot?: DriftSnapshot }> {
  const st = await statSession();
  if (st === null) return { kind: "reject" };
  // 文件未动时不读整份日志；不稳基线也不能吸收未经确认的变化。
  if (st.size === baseline.size && st.mtimeMs === baseline.mtimeMs) return { kind: "allow" };
  if (baseline.unstable === true) return { kind: "reject" };
  // 尾随写可插进任一次 await：当前读数与追加计数也必须来自同一稳定时点。
  const current = await stableSessionSnapshot(statSession, countLines, ownAppends, pendingAppends);
  if (current === null || current.unstable === true) return { kind: "reject" };
  const verdict = decideDrift({
    baseline,
    current,
    ownSinceSnapshot: current.ownAtSnapshot - baseline.ownAtSnapshot,
    currentLines: current.lines,
  });
  return verdict.kind === "allow" ? { ...verdict, snapshot: current } : verdict;
}

/** 第十八遍「首条消息自动命名」（业主 21.50.54：侧栏一水「会话 2026-10-15 21:51:38」戳名）：
 *  空会话 + 标题仍是缺省（记录缺省 title=id，或无记录）⇒ 以消息提炼的短标题写 sidecar title。
 *  无记录 = CLI/外部建的会话首次在桌面里跑——写侧懒建记录（同 setPinned 的 mutate 懒建语义；
 *  读侧「不补造」契约不动，listSessions 依旧只回在场记录）。
 *  id 与 JSONL 一字不动（秒戳身份不换——渲染层活动会话、settings.currentSession、归属表都持着它）。
 *  返回落下的标题；任一门槛不满足或提炼不出（纯附件/全空白）= null（保留戳名，不硬凑）。 */
export async function autoTitleFirstMessage(
  repo: Pick<SessionMetadataRepository, "ensureTitle">,
  sessionId: string,
  isEmptySession: boolean,
  message: string,
): Promise<string | null> {
  if (!isEmptySession) return null;
  // P1 主界面重做：侧栏标题预算 40 宽（≈ 汉字 20 字）——旧 32 宽在侧栏里 16 个汉字就断，
  // 业主口径「标题 20 字」。只改桌面这条调用；core 缺省 32 不动（CLI/其他调用面零影响）。
  const title = deriveSessionTitle(message, 40);
  if (title === null) return null;
  // 「真标题才写」的读改写收进仓库单个入队操作（ensureTitle）：外层 find（直读）与并发懒建
  // mutate（markViewed/markActive 同拍 title=id 占位）有竞态——判卷实锤 find 读到懒建前空态、
  // create 撞「已存在」、标题丢失。落位后的记录回读：标题没写上（已有真标题，永不覆盖）⇒
  // 返回 null——push-only session_titled 只在真落名时发。
  const record = await repo.ensureTitle(sessionId, title);
  return record.title === title ? title : null;
}

/** 工作区串真实化 + 去重（2026-10-17 真机实证的重复会话）：env 给的默认工作区可能是
 *  /tmp/x，而项目注册表存的是 realpath /private/tmp/x——同一个目录两种写法会被当成两个
 *  工作区，listSessions 把同一份会话列两遍（侧栏两行同 id）。realpath 失败（目录不存在）
 *  保留原串，让后续 IO 自己 fail-loud。纯函数导出给判卷直接钉。 */
export function canonicalWorkspacePath(ws: string): string {
  try { return realpathSync(ws); } catch { return ws; }
}

export function normalizeWorkspaces(
  workspaces: readonly string[],
  active: string,
): { workspaces: string[]; activeWorkspace: string } {
  return {
    workspaces: [...new Set(workspaces.map(canonicalWorkspacePath))],
    activeWorkspace: canonicalWorkspacePath(active),
  };
}

export function createKernelHost(deps: KernelHostDeps): KernelHost {
  const { workspaces, activeWorkspace } = normalizeWorkspaces(deps.workspaces, deps.activeWorkspace);
  if (!workspaces.includes(activeWorkspace)) {
    throw new Error(`activeWorkspace 不在 workspaces 里: ${deps.activeWorkspace}`);
  }
  const orchestration = new OrchestrationService({
    dataDir: join(deps.userDataDir, "orchestration"), allowedWorkspaces: () => workspaces,
    sessionExists: (workspace, sessionId) => sessionExists(join(workspace, ".agent", "sessions"), sessionId),
    backendFor: address => createWorkspaceOrchestrationBackend(address.workspace, join(deps.userDataDir, "orchestration-backends", createHash("sha256").update(JSON.stringify(address)).digest("hex"))),
    // 一轮的自动仲裁（发言权的引擎调用点）：名单从团队事件日志投影；**没有成员就没有仲裁器**
    // ⇒ 引擎行为与今天逐字一致（零团队 = 零干预）。
    roundArbiterFor: async () => {
      const records = await readTeamRecords(teamLogPath(deps.userDataDir)).catch(() => []);
      if (records.length === 0) return null;
      const roster = projectMembers(records, "read-only");
      if (roster.members.length === 0) return null;
      return teamRoundArbiter({ members: roster.members.map((m) => ({ id: m.id, role: m.role })) });
    },
  });
  // 会话根按工作区解析（spec §4.1）：与 CLI 同根 <ws>/.agent/sessions。
  // 单例 initSessionsDir 仍指 activeWorkspace：core 里 requireSessionsDir 的兜底路径
  // （压缩/调度器等未接线通道）需要一个 coherent 根；本文件的所有会话 IO 都显式传 root，
  // metadata 也按 root 取各自卷，装配根只是其中一卷。
  const wsRoot = (ws: string) => join(ws, ".agent", "sessions");
  initSessionsDir(wsRoot(activeWorkspace));
  setSessionRootsProvider(() => workspaces.map(wsRoot));
  // 审计是 sidecar，不是主任务：写失败明确出声，不把已成功的打开/run 反签为失败。
  // 读侧仍由 repository 抛错，坏档不能被折成空数据。
  const writeSessionAudit = async (
    id: string,
    sessionsRoot: string,
    method: "recordResumeAttempt" | "markViewed" | "markActive" | "markIdle",
  ): Promise<void> => {
    try { await (await requireSessionMetadataForMutation(id, sessionsRoot))[method](id); }
    catch (error) {
      console.warn(`[session-audit] ${id} ${method} 写入失败（主任务继续，审计未记录）:`, error instanceof Error ? error.message : String(error));
    }
  };
  // Resolve once: core lifecycle writes and this authority must use the same lock key,
  // including the M2D_MEMORY_HOME override.
  const memoryHome = globalMemoryDir();
  initMemoryHome(memoryHome);
  const memoryAuthority = createMemoryAuthority({ teamLogPath: teamLogPath(deps.userDataDir), memoryHome });
  // 恢复发生在下一次新 run 之前，必须在宿主创建权威的同一刻注册，不能等某场 run 再带入。
  setRecoveryMemoryAuthority(memoryAuthority);
  // settings 存储挂 userData（task-3-brief 把这一行记在 setSettingsHostDeps 名下——实测
  // settings-handlers 的存储走独立出口 initSettingsStore(filePath)，宿主依赖面另两个回调：
  // provider 判定与 run 同源（resolveProviderKind），并发上限变更转发调度器缓存（updateScheduleCap）。
  initSettingsStore(join(deps.userDataDir, "settings.json"));
  // 自动化保唤（2026-11-04 业主截图那行）：powerSaveBlocker 是 Electron 面，kernel-host 保持
  // electron-free——实现由 shell 经 setKeepAwakeApplier 注入；未注入（headless 判卷）= noop。
  // 初值在装配时按 settings 落一次；此后每次 setSettings({keepAwake}) 经 host 回调即时生效。
  setSettingsHostDeps({
    resolveProviderKind,
    onScheduleCapChange: updateScheduleCap,
    onKeepAwakeChange: (on) => { keepAwakeApplier?.(on); },
  });
  void store().get().then((s) => { if (s.keepAwake) keepAwakeApplier?.(true); }).catch(() => undefined);
  // 沙箱自检（与 CLI 同一份事实：`initSandbox()` 写模块级 `sandboxState`，`handleAgentRun` 读它）。
  // 为什么必须在这里做：`agent-runner.ts:788` 的缺省值是 `{ available:false, reason:"尚未自检" }`，
  // 而 `permissions/risk.ts:258` 的 `sandboxRisk` 把 `false` 读成「自检过但降级」⇒ 每一次写向工具
  // 都被抬成 risk=high ⇒ auto 档（riskAskAt 就是 high）永远送审，`auto` 档名不副实。
  // 自检失败只降级（打印一句，不抛）：宿主跑不了 Seatbelt 时行为与今天逐字相同。
  initSandbox().then(
    (s) => { if (!s.available) console.warn(`[sandbox] 自检不可用（${s.reason ?? "未自检通过"}）——写向工具将按降级送审`); },
    (err: unknown) => { console.warn(`[sandbox] 自检抛错：${err instanceof Error ? err.message : String(err)}`); },
  );

  // ---- 会话→工作区归属表（M3 T1）：createSession/openSession 登记，run 时解析（缺省 activeWorkspace）。
  const owner = new Map<string, string>();
  let sessionSeq = 0;

  // **会话归属解析器**（多根面）：core 侧那些「按会话 id 找它自己的日志」的动作
  // （存在性检查 / 改名 / 删除 / 还原事件落哪个日志）问这一个函数，而不是问单例根。
  // 旧形状（不注册 ⇒ core 落回单例根）会让**项目工作区**里的会话：
  //   ① 置顶/赞踩/归档/改名/删除一律被判成「会话不存在」（用户加一个项目文件夹就全废——
  //      而"加项目文件夹"是这产品的主入口）；
  //   ② 还原文件那一笔落进默认工作区的日志 ⇒ 侧栏多一个幽灵会话，真会话里没有这次还原
  //      ⇒ 还原不持久（重开又变回"已改"）。
  // 两处是同一个 bug 的两个出口 ⇒ 收成**一个**解析器。
  // ⚠️ 找不到就返回 null（**不回落 activeWorkspace**）：回落 = 往别人的日志里写 = 造幽灵会话。
  setSessionRootResolver(async (sessionId) => {
    const known = owner.get(sessionId);
    const hits: string[] = [];
    for (const ws of workspaces) if (await sessionExists(wsRoot(ws), sessionId)) hits.push(ws);
    // 同名 id 在多个登记根里同时存在 ⇒ 不猜；显式 workspace 的调用方走 sessionsRoot 参数绕过这里。
    if (hits.length > 1) {
      throw new Error(`会话 id 在多个工作区同时存在（${hits.join("、")}），必须显式指定 workspace：${sessionId}`);
    }
    if (hits.length === 1) return wsRoot(hits[0]!);
    return known === undefined ? null : wsRoot(known);
  });

  // ---- 每会话取消（M3 T2）：run 启动建 per-session AbortController，经 RunOverrides.signal 注入
  //  （agent-runner.ts:1584 AbortSignal.any 并入运行信号 ⇒ 轮界 loop.ts:363 + 门等待 ask-gate.ts:92-97
  //  + 长驻工具 loop.ts:484 全语义，实测见 task-2-report 勘误裁决）；run 收束清 map。
  //  同会话并发 run 被 core 的 isSessionLogBusy 拒（第二场速死），首场的 controller 保持 canonical
  //  ——set 只在缺位时发生、清只在还是自己时发生，cancel 永远指向真正在跑的那一场。
  // ---- 第 9 点·轮中插话（steering）：每会话一只收件盒 ----
  // 与 runControllers 同一个生命周期：run 起来时建、收束时清。**为什么按会话而不是按 run**：
  // 用户在两次 run 之间（上一轮刚收束、下一轮还没起来）说的那句话，语义上仍属于同一段对话；
  // 但它**不能跨 run 泄漏**成「下一轮的首条任务」——盒子里没被取走的插话随 run 收束一起丢弃，
  // 不会静默变成另一个任务的指令（`steering-channel` 头注释同一条纪律）。
  const runSteering = new Map<string, SteeringChannel>();
  /** 2026-12-07（运行状态第二批）：该会话待发（已排队）条数。渲染层播报（queueHint）。
   *  与 steering 同权：loop 在自动返修/goal 续跑前把两者都当成「用户在等」。 */
  const queuedByLogPath = new Map<string, number>();
  // runId（2026-12-07 第一批 b）：每一轮 run 的身份。run_started/run_finished 事件、run 响应与
  // openSession 回包都带它——渲染层据此判「这个终态是不是我当前这一轮」（迟到的旧终态不摘新旗）。
  const runControllers = new Map<string, { controller: AbortController; workspace: string; runId: string }>();
  let transientRuns = 0;
  /** v14 用量账本的单文件缓存：跨面板开合复用，文件变了（size/mtime）才重读。 */
  const usageCache: UsageFileCache = new Map();
  // 每会话这一轮 run 的**起点**（毫秒）：渲染层换实例（HMR/重载）后秒表要接着真值算，
  // 不能从 0 起（2026-10-20 独立评审追出，LOW-MEDIUM：旧形状换实例后秒表恒读 "0s"——
  // 而 `setElapsedSec(0)` 是同值更新 ⇒ React 根本不重渲染 ⇒ 那个 0 永远冻在那儿）。
  const runStartedAt = new Map<string, number>();

  // ---- 漂移检测状态 ----
  // 快照按 logPath（=工作区×会话）记，不按裸 id：同一秒在两工作区外部建的会话 id 可同名
  // （core 撞名规避只在各自根内），按 id 记会让两个文件的基线互相覆盖。
  const drift = new Map<string, DriftSnapshot>();
  // 追加归因按实际日志路径计数，与漂移基线共用键。不同工作区或旧 host 的同名会话
  // 不能补偿当前日志里的外部追加；没有落盘路径的 UI 推送不参与归因。
  const ownAppends = new Map<string, number>();
  const pendingAppends = new Map<string, number>();
  const changePending = (logPath: string, delta: number): void => {
    const next = (pendingAppends.get(logPath) ?? 0) + delta;
    if (next <= 0) pendingAppends.delete(logPath);
    else pendingAppends.set(logPath, next);
  };

  // 推送带归属工作区（计划 Task 5b）：渲染层不能只拿 session id 分同名会话。
  // owner 表是同步 Map（open/create/run 登记过），推送点拿不到归属就原样发、不编。
  const withWorkspace = <T extends object>(payload: T, sessionId: string | undefined): T => {
    if (sessionId === undefined || sessionId === "") return payload;
    const ws = runControllers.get(sessionId)?.workspace ?? owner.get(sessionId);
    return ws === undefined ? payload : { ...payload, workspace: ws };
  };
  setAppHooks({
    onAppend: (_e, logPath) => {
      if (logPath !== undefined) {
        changePending(logPath, 1);
        return () => { changePending(logPath, -1); };
      }
      return undefined;
    },
    onAppendFailed: (_e, logPath) => {
      if (logPath !== undefined) changePending(logPath, -1);
    },
    onEvent: (e, logPath) => {
      if (logPath !== undefined) ownAppends.set(logPath, (ownAppends.get(logPath) ?? 0) + 1);
      const sid = (e as { session_id?: unknown }).session_id;
      deps.outbox("onEvent", withWorkspace(e, typeof sid === "string" ? sid : undefined));
    },
    onTurnBoundary: (event, sessionId) => {
      deps.outbox("onEvent", withWorkspace({ ...event, session_id: sessionId, ts: Date.now() }, sessionId));
    },
    onAsk: (p) => deps.outbox("onAsk", withWorkspace(p, p.sessionId)),
    onAskOutcome: (p) => deps.outbox("onAskDone", p),
  });

  const statSession = async (p: string) => {
    try {
      return await stat(p);
    } catch {
      return null;
    }
  };
  /** 非空行数（口径与 sessions.ts countSessionLines 一致；只比增量，不需要逐字一致）。 */
  const countLines = async (p: string): Promise<number | null> => {
    try {
      const raw = await readFile(p, "utf8");
      let n = 0;
      for (const line of raw.split("\n")) if (line.trim() !== "") n++;
      return n;
    } catch {
      return null;
    }
  };
  /** 刷新基线为同一稳定时点的文件三面。worker 尾随写可能插在任意两次异步读取之间，
   *  由 stableSessionSnapshot 反复取到 stat / 行数 / 本端计数都不再变化才落盘。 */
  const refreshSnapshot = async (logPath: string, preserveStable = false): Promise<void> => {
    const snapshot = await stableSessionSnapshot(
      () => statSession(logPath),
      () => countLines(logPath),
      () => ownAppends.get(logPath) ?? 0,
      () => pendingAppends.get(logPath) ?? 0,
    );
    if (snapshot === null) {
      drift.delete(logPath); // 文件不可见 = 无从守护；下次 run 重建基线
      return;
    }
    const previous = drift.get(logPath);
    // 收束时仍有尾随写：保留可信旧基线，下一轮按该文件的真实追加数归因。
    // 显式 openSession 刷新则接受当前快照；不稳快照仍由 decideDrift 拒绝未经确认的变化。
    if (preserveStable && snapshot.unstable === true && previous !== undefined && previous.unstable !== true) return;
    drift.set(logPath, snapshot);
  };
  /** run 启动前的漂移判：true = 外部改动 ⇒ 拒绝。快路径 stat 全等放行；慢路径做归因——
   *  本端 worker 子流在父 run 收束后仍会落盘（实测 demo 剧本尾随写持续 ≥5s，agent-runner.ts:1624
   *  「a late worker append reopens through createEventLog」），单纯「收束即 stat」会把这部分
   *  自身增长误判成外部改动。归据：增长行数 == 快照后本端事件数 ⇒ 全部自身 ⇒ 刷新基线放行；
   *  行数对不上（含外部追加/删改/触碰）⇒ 拒绝，恢复走 openSession 重建基线（「请刷新后重试」）。 */
  const externalDrift = async (logPath: string): Promise<boolean> => {
    const snap = drift.get(logPath);
    if (snap === undefined) {
      await refreshSnapshot(logPath); // 首场 run 前保存基线，收束读数不稳时仍有可信参照。
      return false;
    }
    const verdict = await checkSessionDrift(
      snap,
      () => statSession(logPath),
      () => countLines(logPath),
      () => ownAppends.get(logPath) ?? 0,
      () => pendingAppends.get(logPath) ?? 0,
    );
    if (verdict.kind === "allow") {
      if (verdict.snapshot !== undefined) drift.set(logPath, verdict.snapshot);
      return false;
    }
    return true;
  };

  /** 会话工作区解析：显式参 > 归属表 > 全工作区扫描（CLI 建的会话/进程重启后的首开）> activeWorkspace。 */
  const resolveSessionWs = async (sessionId: string, explicit?: string, remember = true): Promise<string> => {
    if (explicit !== undefined) {
      const ws = canonicalWorkspacePath(explicit);
      // 显式 workspace 同样过已登记根闸：否则 openSession/run 的 workspace 参数就是一个任意目录读面。
      if (!workspaces.includes(ws)) throw new Error(`workspace 不在 workspaces 里: ${explicit}`);
      if (remember) owner.set(sessionId, ws);
      return ws;
    }
    const known = owner.get(sessionId);
    // 同名 id 在多个登记根里同时存在时**不猜**（旧实现扫到第一个就用 ⇒ 读/写别的项目的日志）。
    const hits: string[] = [];
    for (const ws of workspaces) if (await sessionExists(wsRoot(ws), sessionId)) hits.push(ws);
    if (hits.length > 1) {
      throw new Error(`会话 id 在多个工作区同时存在（${hits.join("、")}），必须显式指定 workspace：${sessionId}`);
    }
    if (hits.length === 1) {
      if (remember) owner.set(sessionId, hits[0]!);
      return hits[0]!;
    }
    if (known !== undefined) return known;
    return activeWorkspace;
  };

  const backgroundLogPath = async (id: string, workspace?: string): Promise<string> => {
    if (typeof id !== "string" || id.trim() === "") throw new Error("会话 id 必须是非空字符串");
    if (workspace !== undefined && (typeof workspace !== "string" || workspace.trim() === "")) {
      throw new Error("workspace 必须是非空字符串");
    }
    const ws = await resolveSessionWs(id, workspace, false);
    const root = wsRoot(ws);
    if (!(await sessionExists(root, id))) throw new Error(`会话不存在: ${id}`);
    return pathOf(root, id);
  };

  // 控制面不修改 owner：另一个项目的同名会话不能借打开/停止来改写运行归属。
  // 校验中的 IO 完成后才取当前 controller，并同步执行动作，避免 await 跨过 run 的代际。
  const controlRun = async (
    sessionId: unknown, workspace: unknown,
    action: (controller: AbortController, box: SteeringChannel | undefined) => RunControlResponse,
  ): Promise<RunControlResponse> => {
    try {
      if (typeof sessionId !== "string" || sessionId.trim() === "") throw new Error("会话 id 必须是非空字符串");
      let ws: string | undefined;
      if (workspace !== undefined) {
        if (typeof workspace !== "string" || workspace.trim() === "") throw new Error("workspace 必须是非空字符串");
        ws = canonicalWorkspacePath(workspace);
        if (!workspaces.includes(ws)) throw new Error(`workspace 不在 workspaces 里: ${workspace}`);
      } else {
        // 兼容旧调用，但同名 id 的目标不能靠「恰好谁在跑」来猜。
        const hits = await Promise.all(workspaces.map(async (candidate) =>
          await sessionExists(wsRoot(candidate), sessionId) ? candidate : null));
        const matches = hits.filter((candidate): candidate is string => candidate !== null);
        if (matches.length > 1) throw new Error("会话 id 在多个工作区同时存在，必须显式指定 workspace");
        ws = matches[0];
      }
      const live = runControllers.get(sessionId);
      if (live === undefined) return { ok: false, error: "会话不在运行" };
      if (ws !== undefined && live.workspace !== ws) return { ok: false, code: "workspace_mismatch", error: OTHER_WORKSPACE_RUN };
      return action(live.controller, runSteering.get(sessionId));
    } catch (error) {
      return { ok: false, code: "invalid_target", error: error instanceof Error ? error.message : String(error) };
    }
  };

  return {
    orchestrationView: address => orchestration.view(address),
    orchestrationSubmit: request => orchestration.submit(request),
    orchestrationControl: request => orchestration.control(request),
    orchestrationClose: () => orchestration.close(),
    run: async (req) => {
      const sessionId = req.sessionId;
      if (sessionId === undefined) {
        // 非会话模式：临时日志，无归属无漂移无可取消缝；plan 覆盖仍随请求透传。
        transientRuns++;
        try {
          return await handleAgentRun(req, {
            memoryPrincipal: anonymousMemoryPrincipal("session"), memoryAuthority,
            ...(req.planRequired !== undefined ? { planRequired: req.planRequired } : {}),
          });
        } finally {
          transientRuns--;
        }
      }
      const live = runControllers.get(sessionId);
      if (live !== undefined && req.workspace !== undefined && canonicalWorkspacePath(req.workspace) !== live.workspace) {
        return { ok: false, accepted: false, error: OTHER_WORKSPACE_RUN };
      }
      const ws = await resolveSessionWs(sessionId, req.workspace);
      const root = wsRoot(ws);
      const logPath = pathOf(root, sessionId);
      // 显式工作区必须落在这条会话**自己的**根里：同 id 跨工作区是合法语义，但会话已在别处
      // 存在、本根却没有 ⇒ core 会在这里 createEventLog，把消息写进另一个项目的日志（幽灵会话）。
      // 归属未知（盘上哪儿都没有 = 新建会话）照常放行。只在 run 收口，不动全局解析：
      // 删除/归档/重命名等通道的「按显式根操作」语义不在这里重判。
      if (req.workspace !== undefined && !(await sessionExists(root, sessionId))) {
        for (const other of workspaces) {
          if (other !== ws && await sessionExists(wsRoot(other), sessionId)) {
            return { ok: false, accepted: false, error: `会话 ${sessionId} 不属于工作区 ${ws}（它在另一个工作区里），已拒绝写入` };
          }
        }
      }
      // 会话级 worktree 隔离（§3.7 · G4）：隔离会话的 run 工作区 = 它自己那棵 worktree
      // （工具 cwd / 写面 / 验证全在里面，主 checkout 不被并行会话踩）。会话存储**不受影响**：
      // logPath 已显式钉在主 checkout 侧，而 worktree 里的 `.agent` 是指回主 checkout 的 symlink
      // ⇒ 权限表/记忆/配置/会话根仍是同一份（这正是「配置跨面共享」那一环，缺了隔离会话就成活孤岛）。
      const runWs = (await isSessionIsolated(ws, sessionId)) ? sessionWorktreePath(ws, sessionId) : ws;
      if (await externalDrift(logPath)) return { ok: false, accepted: false, error: DRIFT_ERROR };
      // 身份只从原始会话日志的有效投影解析；严格读只在 ENOENT 时返回空历史，
      // 坏尾行与合法 JSON 非事件都不能被 replay 的降级容错折成 anonymous。
      const events = await readEventsStrict(logPath);
      let memoryPrincipal: MemoryPrincipal;
      try {
        memoryPrincipal = await memoryAuthority.resolveSession(events);
      } catch (error) {
        if (error instanceof MemoryIdentityError) return { ok: false, error: error.message };
        throw error;
      }
      // Identity resolution performs async IO. Recheck and reserve only after it completes,
      // with no await between the two, so concurrent callers cannot both become the owner.
      const controller = new AbortController();
      const existing = runControllers.get(sessionId);
      if (existing !== undefined) return { ok: false, accepted: false, error: existing.workspace === ws ? "session already running or being deleted" : OTHER_WORKSPACE_RUN };
      const runId = randomUUID();
      const startedAt = Date.now();
      runControllers.set(sessionId, { controller, workspace: ws, runId });
      runStartedAt.set(sessionId, startedAt);
      // 运行开始**当场**推送（在下面第一个 await 之前）：渲染层从这一拍起就知道「哪一轮在跑」，
      // 不再靠「谁最后发了消息」猜。run_started/run_finished 是 push-only 合成事件（同 session_titled），
      // 不落 JSONL、不进漂移计数——它们是界面状态，不是对话事实。
      deps.outbox("onEvent", {
        workspace: ws,
        type: "run_started",
        session_id: sessionId,
        run_id: runId,
        ts: startedAt,
      });
      // 插话盒随 run 建：收件箱是 per-run 的（见上方 runSteering 处注释）。
      // 2026-12-07（运行状态第二批）：size() 把「排队消息」也算进去——默认回车已经是排队，
      // 主进程看不到那条消息本身；只有长度，所以让闸读同一格（插话 + 队列）。
      const baseSteering = createSteeringChannel();
      const steering: SteeringChannel = {
        push: baseSteering.push,
        take: baseSteering.take,
        size: () => baseSteering.size() + (queuedByLogPath.get(logPath) ?? 0),
      };
      runSteering.set(sessionId, steering);
      // 空会话前提在 run 前拍下（落名参数与原时序同参）。
      const wasEmptySession = (await statSession(logPath))?.size === 0;
      let settledOk = false;
      // 2026-12-07（运行状态第二批）：用户亲手拒绝过 ⇒ 终态 denied（不是 failed）。
      let deniedByUser = false;
      let accepted = false;
      let activeAudit: Promise<void> | undefined;
      // 落名 promise 挂变量：finally（controller 守卫块）里等待它——run 应答返回前标题已可查询
      // （kernel-host 判卷钉过「run → listSessions 立即可见标题」的时序），又不把 run 应答拖到
      // user_message 之前。
      let titlePromise: Promise<void> | undefined;
      try {
        const res = await handleAgentRun(req, {
          sessionId, logPath, workspace: runWs, signal: controller.signal, steering, runId,
          memoryPrincipal, memoryAuthority,
          ...(req.planRequired !== undefined ? { planRequired: req.planRequired } : {}),
          onEvent: (event) => {
            // 只有本 run 真正接收了主面用户轮才记 active；请求校验/busy 拒绝没有这拍。
            if (!accepted && event.type === "user_message" &&
              (!("agent_id" in event) || event.agent_id === undefined) && runControllers.get(sessionId)?.controller === controller) {
              accepted = true;
              activeAudit = writeSessionAudit(sessionId, root, "markActive");
              // 第十八遍：首条消息自动命名——空会话（wasEmptySession，run 前拍下）才出手。
              // **落名时机（2026-11-07 真机实证改）**：挪到「run 真正接收用户轮」这一拍异步落，
              // 不再在起跑前抢先落名——此前请求校验/模型解析失败（resolveRunModel 抛
              // 「未知主会话 provider」）也会把标题落进 metadata，侧栏多出有名字的 0 字节空会话
              // 垃圾（真机两个）。装饰性增强不挡跑（sidecar 写不上就留戳名，catch 不吞 run，
              // 与原纪律同式）。落名后 push-only 合成事件（同收束终态先例，不落 JSONL）让渲染层
              // 秒级刷新侧栏标题。controller 注册时序不动（demo 剧本 21ms 收束的观察窗约束仍成立：
              // user_message 是 run 的第一拍，早于任何模型输出）。
              titlePromise = requireSessionMetadataForMutation(sessionId, root)
                .then((metadataForRun) => autoTitleFirstMessage(metadataForRun, sessionId, wasEmptySession, req.message))
                .then((titled) => {
                  if (titled !== null) {
                    deps.outbox("onEvent", withWorkspace({ type: "session_titled", session_id: sessionId, title: titled, ts: Date.now() }, sessionId));
                  }
                })
                .catch(() => { /* 同原 .catch(() => null)：装饰性增强，写不上就留戳名 */ });
            }
          },
        });
        settledOk = res.ok === true;
        deniedByUser = res.denied === true;
        // aborted / runId：desktop 扩展字段（aborted 不动 ipc-protocol 必填面；runId 自 v87 进协议）。
        // runId 让渲染层的 begin/finish 用同一个身份：响应里的 runId = run_started 事件里的 runId。
        return { ...res, accepted, runId, ...(controller.signal.aborted ? { aborted: true } : {}) };
      } finally {
        const owns = runControllers.get(sessionId)?.controller === controller;
        // 终态推送必须发生在**任何 await 之前**（业主 2026-12-07 抓「失败后转圈不停」）：
        // 审计写盘 / 首条消息落名 / markIdle 都是 sidecar 收尾，慢一拍不该拖住界面收旗。
        // push-only 合成事件（同 session_titled）：不落 JSONL、不进漂移计数。
        deps.outbox("onEvent", {
          workspace: ws,
          type: "run_finished",
          session_id: sessionId,
          run_id: runId,
          // 不带 agent_id：主会话终态；带 agent_id 的形状属于 worker 子流。
          status: controller.signal.aborted ? "cancelled" : deniedByUser ? "denied" : settledOk ? "done" : "failed",
          // denied 只表示「这一轮按用户的拒绝收束」，不表示出错；渲染层据此给「换个办法继续」。
          ts: Date.now(),
        });
        if (owns) {
          // 摘旗放在审计**之后**（session-audit-lifecycle 的不变量）：旧 run 的 markIdle
          // 必须在它仍持有 controller 时写，否则同一拍起跑的新 run 会被标成 idle。
          // 但三段桥接共用一个**总预算**（2026-12-07 业主裁）：sidecar 写盘卡死时不能让
          // controller 永远不释放（那会让整个会话再也发不出消息），也不能按段叠加——
          // 三段各给一份预算的最坏耗时是 3×settleMs。这里按一个 deadline 往下扣：
          // activeAudit → titlePromise → markIdle 保持**顺序**（markActive 不能晚于 markIdle），
          // 但每段只领剩余预算；前一卡死则后续不再等（剩余 0 ⇒ 立即放行）。
          const settleMs = deps.auditSettleMs ?? DEFAULT_AUDIT_SETTLE_MS;
          const auditDeadline = Date.now() + settleMs;
          const remaining = (): number => Math.max(0, auditDeadline - Date.now());
          await settleWithin(activeAudit, remaining());
          await settleWithin(titlePromise, remaining());
          if (accepted) {
            // markIdle 仍在持有 controller 时开始写（不变量）；超时后仅放弃等待。
            // 超时后已经开始的这次写入可能迟到落盘，影响限于 sidecar 的 idleSince 一字段，
            // 不参与任何运行态/权限/路由判定（runId + run_finished 才是运行态真相）。
            await settleWithin(writeSessionAudit(sessionId, root, "markIdle"), remaining());
          }
          // 无论如何摘旗（业主 2026-12-07）：超时不能把下一轮永久挡在门外。
          runControllers.delete(sessionId);
          runStartedAt.delete(sessionId);
          runSteering.delete(sessionId); // 未取走的插话随 run 一起丢弃（不跨 run 变成「首条任务」）
        }
        await refreshSnapshot(logPath, true); // 收束读数不稳时保留旧基线，由下一轮按路径归因。
      }
    },
    decide: (askId, approved, scope, reason) => handleAgentDecide(askId, approved, scope, reason),
    // 2026-12-07（运行状态第二批）：排队消息播报。渲染层每次入队/出队都报长度；
    // loop 的自动返修/goal 续跑把「还有排队消息」当成用户在等（与 steering 盒同权）。
    // 返回 true 只表示记下了；没有在跑的 run 也回 true（下一轮起跑时读最新值）。
    queueHint: async (sessionId, count, workspace) => {
      if (typeof sessionId !== "string" || sessionId.trim() === "" || !Number.isSafeInteger(count) || count < 0) return false;
      try {
        const ws = await resolveSessionWs(sessionId, workspace, false);
        const key = pathOf(wsRoot(ws), sessionId);
        if (count === 0) queuedByLogPath.delete(key);
        else queuedByLogPath.set(key, count);
        return true;
      } catch {
        return false;
      }
    },
    // 会话级取消（M3 T2）：abort 该会话在跑 run 的 controller（经 RunOverrides.signal 全语义收束）；
    // 不在跑 ⇒ fail-visible。M2 全局缝 handleRunCancel 不再经此出口（并发会话下它杀的是最后启动的 run）。
    cancel: (sessionId, workspace) => controlRun(sessionId, workspace, (controller) => {
      controller.abort();
      return { ok: true };
    }),
    // 第 9 点·轮中插话：把用户这句话递进**正在跑**的那一轮的收件盒。
    // 不在跑 ⇒ fail-visible（渲染层据此把消息转成「入队」而不是假装送进去了）：
    // 「送进去了但其实没人收」比明说「这一轮已经结束」坏得多。
    steer: async (sessionId, text, workspace) => {
      if (typeof text !== "string" || text.trim() === "") return { ok: false, code: "invalid_target", error: "插话内容必须是非空字符串" };
      return controlRun(sessionId, workspace, (controller, box) => {
        if (box === undefined || controller.signal.aborted) return { ok: false, error: "会话不在运行（插话无人接收）" };
        box.push(text);
        return { ok: true, queued: box.size() };
      });
    },
    sessionPrefsSet: async (sessionId, prefs, workspace) => {
      try {
        if (typeof sessionId !== "string") return { ok: false, error: "会话 id 必须是字符串" };
        if (workspace !== undefined && workspace !== null && typeof workspace !== "string") return { ok: false, error: "workspace 必须是字符串" };
        const ws = await resolveSessionWs(sessionId, typeof workspace === "string" && workspace !== "" ? workspace : undefined);
        const owners = await Promise.all(workspaces.map((candidate) => sessionExists(wsRoot(candidate), sessionId)));
        return await handleSessionPrefsSet({ sessionId, prefs }, wsRoot(ws), { inheritLegacy: owners.filter(Boolean).length === 1 });
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    listSessions: async () => {
      // 组织字段按各自会话根读取：每个根一份 `session-metadata.json`，同 id 不再共用记录。
      // 旧版装配根全局卷只在 id 唯一归属某个根时回退；无 `workspaceScoped` 标记的重复 id
      // 仍保持不确定，不能把旧记录冒充给任一新根。
      const out: (SessionInfoPayload & { workspace: string })[] = [];
      const scopedPrefs = new Map<SessionInfoPayload, SessionPreferences>();
      const recordByRow = new Map<SessionInfoPayload, SessionMetadataRecord>();
      for (const ws of workspaces) {
        const root = wsRoot(ws);
        const records = await listSessionMetadataForRoot(root);
        const metadataById = new Map(records.map((record) => [record.id, record]));
        // 隔离标记读侧现算（目录存在即真）：不落 sidecar、不进事件流 ⇒ 也不会有第二份会漂的状态。
        const isolated = new Set(await listIsolatedSessions(ws));
        const infos = await listSessionsInRoot(root, metadataById);
        // 有界并发读偏好 sidecar（上限 32），防止数百条会话同时 open 撞上 macOS GUI 进程默认 fd 软限。
        const prefs: (SessionPreferences | null)[] = new Array(infos.length).fill(null);
        const concurrency = Math.min(32, infos.length);
        let nextIdx = 0;
        await Promise.all(
          Array.from({ length: concurrency }, async () => {
            while (nextIdx < infos.length) {
              const cur = nextIdx++;
              prefs[cur] = await readSessionPreferences(pathOf(root, infos[cur]!.id));
            }
          }),
        );
        for (const [index, info] of infos.entries()) {
          const row = { ...info, workspace: ws, ...(isolated.has(info.id) ? { isolated: true } : {}) };
          out.push(row);
          const record = metadataById.get(info.id);
          if (record !== undefined) recordByRow.set(row, record);
          if (prefs[index] !== null && prefs[index] !== undefined) scopedPrefs.set(row, prefs[index]!);
        }
      }
      // 同 id 跨工作区：已按根落卷的记录各归各行；只有迁移前没有 root 标记的旧记录仍是
      // 不确定来源，此时宁可隐去组织字段，也不把 A 的 pinned/title 套到 B。
      const counts = new Map<string, number>();
      for (const s of out) counts.set(s.id, (counts.get(s.id) ?? 0) + 1);
      for (const s of out) {
        const duplicate = (counts.get(s.id) ?? 0) > 1;
        const record = recordByRow.get(s);
        if (duplicate && record !== undefined && record.workspaceScoped !== true) {
          const mutable = s as unknown as Record<string, unknown>;
          delete mutable.model;
          delete mutable.thinking;
          delete mutable.surfaceMode;
          delete mutable.mode;
          delete mutable.title;
          delete mutable.pinned;
          delete mutable.archived;
          delete mutable.projectId;
          delete mutable.viewedAt;
          delete mutable.archivedAt;
          delete mutable.idleSince;
          delete mutable.resumeAttempts;
        }
        if (scopedPrefs.has(s)) {
          delete s.model;
          delete s.thinking;
          delete s.surfaceMode;
          delete s.mode;
          Object.assign(s, scopedPrefs.get(s));
        }
      }
      return out;
    },
    usageLedger: async () => {
      // 只读扫描：不 openSession（那条路会补崩溃终态、刷新漂移基线——看用量不该写状态）。
      // 侧栏 sidecar（pins/feedback）由 listSessionsInRoot 的首行形状判定挡掉，不在本函数里重抄一套。
      try {
        // 评审修：不再经 listSessions（它会整份读文件数行）也不读 metadata（这里根本用不上）。
        const totals = emptyUsageTotals();
        const analyticsAcc = emptyUsageAnalytics();
        let sessionsWithUsage = 0;
        let sessionsWithoutUsage = 0;
        const seenWorkspaces = new Set<string>();
        const seenFiles = new Set<string>();
        let sessions = 0;
        let skipped = 0;
        let badLines = 0;
        for (const ws of workspaces) {
          const root = wsRoot(ws);
          const ids = await listSessionIds(root);
          for (const id of ids) {
            sessions += 1;
            seenWorkspaces.add(ws);
            const filePath = pathOf(root, id);
            seenFiles.add(filePath);
            try {
              const scan = await scanUsageFile(filePath, usageCache);
              addUsageTotals(totals, scan.totals);
              mergeUsageAnalytics(analyticsAcc, scan.analytics);
              if (scan.totals.usageCount > 0) sessionsWithUsage += 1;
              else sessionsWithoutUsage += 1;
              badLines += scan.badLines;
            } catch {
              // 单个会话读不了（权限/删除竞态/损坏）不拖垮整本账：计数后如实上报。
              skipped += 1;
            }
          }
        }
        // 清掉已删除/已重命名会话残留的缓存键，避免长周期常驻内存单向增长。
        for (const cachedPath of usageCache.keys()) {
          if (!seenFiles.has(cachedPath)) usageCache.delete(cachedPath);
        }
        return {
          ok: true, totals, sessions, workspaces: seenWorkspaces.size, skipped, badLines,
          analytics: { ...usageAnalyticsSnapshot(analyticsAcc), sessionsWithUsage, sessionsWithoutUsage, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, generatedAt: Date.now() },
        };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    // v18：会话**正文**全文检索（只读）。逐工作区扫会话 JSONL——结果三态由 core 判别式联合给出
    // （ok / partial / unavailable），这里**不重写**那套语义，也不把 unavailable 折成空数组：
    // 「没量到」必须一路传到渲染层，否则界面会说「没有匹配」——那是谎报。
    sessionSearch: async (workspace, query, options) => {
      // 工作区归属由 host 自己判：渲染层传的是工作区名，不是路径（路径面是泄露面）。
      const known = workspaces.find((ws) => ws === workspace);
      if (known === undefined) {
        return { kind: "unavailable", reason: "workspace-unknown", detail: `项目未添加：${workspace}` };
      }
      const records = await listSessionMetadataForRoot(wsRoot(known));
      const metadataById = new Map(records.map((record) => [record.id, record]));
      return await searchSessions({
        root: wsRoot(known),
        query,
        metadataById,
        ...(options?.budgetBytes !== undefined ? { budgetBytes: options.budgetBytes } : {}),
        ...(options?.maxSessions !== undefined ? { maxSessions: options.maxSessions } : {}),
      });
    },
    sessionLog: async (id, tailLines, workspace) => {
      try {
        // 显式 workspace 优先：同 id 跨工作区时不让「查看日志」因归属歧义变成一条无解释的错误。
        const ws = await resolveSessionWs(id, workspace);
        const root = wsRoot(ws);
        // 只认**真会话**：只读该文件首行判 sidecar（评审修：不要为看一眼日志扫全目录数行）。
        if (!(await isSessionInRoot(root, id))) return { ok: false, error: `会话不存在: ${id}` };
        const path = pathOf(root, id);
        const tail = await readSessionLogTail(path, tailLines);
        return { ok: true, path, ...tail };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    sessionWorktree: async (req) => {
      const kind = req.kind;
      const sessionId = req.sessionId;
      // 显式 workspace 优先：同 id 跨工作区时归属解析会歧义 fail-closed，而侧栏知道这一行属于哪。
      const ws = await resolveSessionWs(sessionId, req.workspace);
      // 在跑就拒（fail-visible）：合并/丢弃会动这棵树与主 checkout，run 正在里面写。
      // 只拒**这条根里的这一场**：同 id 在另一工作区跑，不能挡住这里的工作区操作。
      if (runControllers.get(sessionId)?.workspace === ws) {
        return { ok: false, error: "这条会话正在运行——先等它收束或取消，再动它的工作区" };
      }
      if (kind === "create") {
        const r = await createSessionWorktree(ws, sessionId, req.title?.trim() || sessionId);
        if (r.ok) console.log(`[worktree] 会话 ${sessionId} 已隔离：${r.path ?? "?"}（分支 ${r.branch ?? "?"}）`);
        return r;
      }
      if (kind === "merge") {
        const r = await mergeSessionWorktree(ws, sessionId);
        if (r.ok) console.log(`[worktree] 会话 ${sessionId} 已合并回主 checkout（${r.branch ?? "?"}）`);
        else if (r.conflict === true) console.warn(`[worktree] 会话 ${sessionId} 合并冲突：${(r.conflictedFiles ?? []).join("、")}`);
        else console.warn(`[worktree] 会话 ${sessionId} 合并失败：${r.error ?? "未知原因"}`);
        return r;
      }
      return await discardSessionWorktree(ws, sessionId);
    },
    worktreeClean: async (name, workspace) => {
      // 显式传工作区（与 getState 的 workspace 同源）：activeWorkspace 是构造期固定的默认值，
      // 用户切项目后 getState 列的是新工作区的孤儿；拿 activeWorkspace 去删会删错仓/找不到。
      const ws = canonicalWorkspacePath(workspace ?? activeWorkspace);
      if (!workspaces.includes(ws)) return { ok: false, error: `项目未添加：${ws}` };
      const r = await cleanOrphanWorktree(ws, name, { ownedAgentIds: new Set(ownedWorktreeAgentIds()) });
      return r.removed ? { ok: true } : { ok: false, error: r.error ?? "worktree 清理失败" };
    },
    worktreeDiff: async (ref, workspace) => {
      const parsed = parseWorktreeRef(ref);
      if (parsed === null) return { ok: false, error: "diff_ref 形状非法（只认 .agents/wt-<id>@<hex>）：" + ref };
      const ws = canonicalWorkspacePath(workspace ?? activeWorkspace);
      if (!workspaces.includes(ws)) return { ok: false, error: `项目未添加：${ws}` };
      const wt = join(ws, parsed.worktree);
      const prefix = join(ws, ".agents") + sep;
      if (!wt.startsWith(prefix)) return { ok: false, error: "diff_ref 逃出 .agents： " + ref };
      try {
        const r = await readWorktreeDiff(wt, parsed.baseCommit);
        return { ok: true, ...r };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    addWorkspace: (wsInput) => {
      // 动态并入扫描面（M3-3 修复轮）：唯一调用方是 main 进程 addProject handler（registry.add
      // 成功后传 canonical realpath）。去重幂等——workspaces 数组被 listSessions/resolveSessionWs
      // 闭包按引用迭代，重复 push 会让新工作区被逐根扫描两遍、清单出重复条目。
      // 2026-10-17：入参也先 realpath，防调用方给 symlink/非 canonical 串绕过去重。
      const ws = canonicalWorkspacePath(wsInput);
      if (workspaces.includes(ws)) return;
      workspaces.push(ws);
    },
    removeWorkspace: (wsInput) => {
      const ws = canonicalWorkspacePath(wsInput);
      // 在跑拒绝（M4-5 fail-visible）：该组任一会话仍在 run（runControllers 有键）⇒ 拒绝缩面。
      // 判据走归属表（owner: sid→ws，run 启动时已登记）——按 sid 逐个对组，命中即 throw。
      for (const sid of runControllers.keys()) {
        if (runControllers.get(sid)?.workspace === ws) {
          throw new Error(`工作区有正在运行的会话，无法移除: ${ws}`);
        }
      }
      const i = workspaces.indexOf(ws);
      if (i >= 0) workspaces.splice(i, 1); // 未注册 = 幂等（与 addWorkspace 去重对称）
      for (const [sid, w] of owner) if (w === ws) owner.delete(sid); // 归属表清该组
      // 漂移基线按 logPath 前缀（= 该组会话根 <ws>/.agent/sessions/）清理；Map 迭代中删当前键安全。
      const prefix = `${wsRoot(ws)}${sep}`;
      for (const logPath of drift.keys()) {
        if (logPath.startsWith(prefix)) drift.delete(logPath);
      }
    },
    createSession: async (workspace) => {
      const ws = canonicalWorkspacePath(workspace ?? activeWorkspace);
      // M3 终审（Important）：显式 workspace 加白名单校验——与构造期 activeWorkspace 校验同式
      // fail-visible。清单含 addWorkspace 动态并入（addProject 成功后），合法增量不被误拒；
      // 未注册路径在 mkdir 之前就被拒，IPC 注入面（任意路径凭空建 .agent/sessions）收口。
      if (!workspaces.includes(ws)) {
        throw new Error(`workspace 不在 workspaces 里: ${ws}`);
      }
      // ---- host 级 id 唯一（T1 审查强制前置，T3 收口）----
      // core createSession 缺省名只到秒、撞名规避只在各自根内（stat 同根文件）⇒ 同秒跨工作区
      // 两建可能返回同名 id，归属表「后建覆盖先建」，先建会话的 run/open 被路由到后建工作区
      // （task-1-report Concern 2；核验结论：T1 的「create 返回后立即 owner.set」不解歧——
      // id 本身同名时覆盖照旧发生）。修法（T1 审查建议：name 参传自定义名避开分钟粒度）：
      // 秒级时间戳 ＋ host 内单调序号；「查重→占位」是同步段（无 await 夹缝），并发同秒
      // 两建也必分先手。序号让每个请求名跨根不同，避免 core 对两根本地残留加出同一后缀。
      const p2 = (n: number) => String(n).padStart(2, "0");
      const now = new Date();
      const stamp = `会话 ${now.getFullYear()}-${p2(now.getMonth() + 1)}-${p2(now.getDate())} `
        + `${p2(now.getHours())}:${p2(now.getMinutes())}:${p2(now.getSeconds())}`;
      const serial = ++sessionSeq;
      let name = `${stamp} #${String(serial)}`;
      for (let n = 2; owner.has(name); n++) name = `${stamp} #${String(serial)} (${n})`;
      owner.set(name, ws); // 占位：键先于盘上文件在场，键面即保证 host 级唯一
      try {
        const id = await createSessionInRoot(wsRoot(ws), name);
        if (id !== name) {
          owner.delete(name); // 根内序号避让改写了名（盘上残留撞名）：以返回 id 为准
          if (owner.has(id)) {
            await rm(pathOf(wsRoot(ws), id), { force: true }).catch(() => undefined);
            throw new Error(`会话 ID 冲突，已拒绝覆盖: ${id}`);
          }
          owner.set(id, ws);
        }
        return { id, workspace: ws };
      } catch (error) {
        owner.delete(name); // 建失败不留幽灵占位
        throw error;
      }
    },
    // §3.3 退出告知闸判据（main 内直调）：在跑 run 的 per-session controller 键数。
    runningCount: () => runControllers.size + transientRuns + scheduledRunCount(),
    hasWorkspace: (workspace) => {
      try {
        return workspaces.includes(workspace) && realpathSync(workspace) === workspace;
      } catch {
        return false;
      }
    },
    backgroundTaskList: async (id, workspace) => listBackgroundTasks(await backgroundLogPath(id, workspace)),
    backgroundTaskStop: async (id, taskId, workspace) => stopBackgroundTask(await backgroundLogPath(id, workspace), taskId),
    openSession: async (id, workspace) => {
      const ws = await resolveSessionWs(id, workspace);
      const root = wsRoot(ws);
      if (!(await sessionExists(root, id))) throw new Error(`会话不存在: ${id}`);
      await writeSessionAudit(id, root, "recordResumeAttempt");
      const logPath = pathOf(root, id);
      // M3c 崩溃恢复随开随扫（M2 handleSessionOpen 同语义，显式 logPath 化——补发的 failed(interrupted)
      // 不经 onEvent 通道，但在下面的基线刷新之后落盘 ⇒ 计入基线，不污染归因）。
      await applyCrashRecovery(logPath);
      const events = await readSessionEvents(root, id);
      await refreshSnapshot(logPath); // open 即基线（含补发行）
      await writeSessionAudit(id, root, "markViewed");
      // running 实况（desktop 扩展字段）：渲染层开会对账——换实例后的新渲染层靠这条把陈旧的
      // 「运行中」标记收敛到 main 真值（真在跑 ⇒ 补上；已收束 ⇒ 摘掉）。收束补发终态是正路，
      // 这条是开一条会话就自愈一次的兜底（两者互不依赖）。
      // runId（v87）：真在跑时把**这一轮的身份**一并给回去——渲染层据此把本地记录认成同一轮
      // （秒表接真起点、迟到的旧终态不摘新旗）。startedAt 缺席 = 起点未知。
      const session = { workspace: ws, sessionId: id };
      const view = await readSessionView(session, root);
      const live = runControllers.get(id);
      const running = live?.workspace === ws;
      return { events, session, view, running, ...(running && live !== undefined ? { startedAt: runStartedAt.get(id), runId: live.runId } : {}) };
    },
    queueGet: async (sessionId, workspace) => {
      const ws = await resolveSessionWs(sessionId, workspace);
      const root = wsRoot(ws);
      if (!(await sessionExists(root, sessionId))) throw new Error(`会话不存在: ${sessionId}`);
      return { items: await readSessionQueue(root, sessionId) };
    },
    queueSet: async (sessionId, items, workspace) => {
      const ws = await resolveSessionWs(sessionId, workspace);
      const root = wsRoot(ws);
      if (!(await sessionExists(root, sessionId))) throw new Error(`会话不存在: ${sessionId}`);
      try {
        await writeSessionQueue(root, sessionId, items);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
    },
    forgetSession: (sessionId, workspace, renamedTo) => {
      if (typeof sessionId !== "string" || sessionId === "") return;
      if (workspace !== undefined && workspace !== "") {
        const ws = canonicalWorkspacePath(workspace);
        if (owner.get(sessionId) === ws) owner.delete(sessionId);
        const logPath = pathOf(wsRoot(ws), sessionId);
        forgetBackgroundTasks(logPath, renamedTo === undefined ? undefined : pathOf(wsRoot(ws), renamedTo));
        drift.delete(logPath);
        usageCache.delete(logPath);
        ownAppends.delete(logPath);
        queuedByLogPath.delete(logPath);
        return;
      }
      owner.delete(sessionId);
      for (const ws of workspaces) {
        const logPath = pathOf(wsRoot(ws), sessionId);
        forgetBackgroundTasks(logPath, renamedTo === undefined ? undefined : pathOf(wsRoot(ws), renamedTo));
        drift.delete(logPath);
        usageCache.delete(logPath);
        ownAppends.delete(logPath);
        queuedByLogPath.delete(logPath);
      }
    },
  };
}
