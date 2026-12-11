import { existsSync } from "node:fs";
import { rm, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { createEventLog, replay, type AgentEvent, type EventRef } from "../events";
import { scanStreamEvent } from "../agent/worker-projection";
import { forkSessionName } from "../agent/fork-cli";
import { applyTurnRevert, planTurnRevert, planTurnRevertView, type FileRevertResult } from "../agent/file-revert";
import { isEventRef, readSessionView } from "../events";
import { getLastWorkspace } from "./runner-workspace";
import { readChangeDiff, restoreSnapshot } from "./change-diff";
import { listDir, readTextFile } from "./workspace-fs";
import { interruptedWorkers, respawnArgsFrom } from "../agent/recovery";
import { orchestratorForAgent } from "../agent/orchestrator";
import { isSessionLogBusy } from "./session-liveness";
import { removePrivateSessionData } from "../agent/solpi-runtime";
import { attachmentPrefixFor, legacyAttachmentPrefixFor } from "../agent/prune";
import {
  createSession,
  deleteSession,
  isSessionInRoot,
  isValidSessionName,
  listSessions,
  pathOf,
  readSessionEvents,
  renameSession,
  sessionExists,
  workspaceOfSessionsRoot,
  type SessionInfo,
} from "./sessions";
import { createProductFork, withSessionMutation } from "./session-repository";
import { assertNoDependents } from "./session-dependencies";
import { ProjectRegistry, type AddProjectInput, type ProjectRecord } from "./project-registry";
import { SessionMetadataRepository, type SessionMetadataRecord } from "./session-metadata";
import { isSessionId } from "./session-id";
import { FeedbackStore, type FeedbackRating, type ResolvedFeedback } from "./feedback";
import { PinStore } from "./pins";
import { store } from "./settings-handlers";
import { writeSessionPreferences, type SessionPreferencesPatch } from "./session-preferences";
import { isDefaultPermissionMode, type PermissionMode } from "../permissions/modes";
import { isSessionSurfaceMode, type SessionSurfaceMode } from "../surface-mode";

// ---- M1e：会话列表 IPC（会话目录由 index.ts 初始化；headless 脚本未初始化 → 未配置错误） ----
let sessionsDir: string | null = null;
let projects: ProjectRegistry | null = null;
let metadata: SessionMetadataRepository | null = null;
let feedback: FeedbackStore | null = null;
let pins: PinStore | null = null;
// 多根桌面：显式会话根有自己的 sidecar；装配根仍复用带自定义路径的全局实例。
// 同名 id 在两个项目里必须各有各的 pins/feedback 卷，不能因为文件名相同就共卷。
const feedbackByRoot = new Map<string, FeedbackStore>();
const pinsByRoot = new Map<string, PinStore>();
const metadataByRoot = new Map<string, SessionMetadataRepository>();
let sessionRootsProvider: (() => readonly string[]) | null = null;

export interface SessionRepositoryPaths {
  projectRegistryPath?: string;
  sessionMetadataPath?: string;
  /** 用户反馈 sidecar（赞/踩）；缺省 `<sessions>/feedback.jsonl`。 */
  feedbackPath?: string;
  /** 消息置顶 sidecar；缺省 `<sessions>/pins.jsonl`。 */
  pinsPath?: string;
}

/** shell 启动时初始化会话目录与 CX-01 组织仓库。生产路径由 userData 显式传入。 */
export function initSessionsDir(dir: string, paths: SessionRepositoryPaths = {}): void {
  sessionsDir = dir;
  feedbackByRoot.clear();
  pinsByRoot.clear();
  metadataByRoot.clear();
  sessionRootsProvider = null;
  projects = new ProjectRegistry(paths.projectRegistryPath ?? join(dir, "projects.json"));
  metadata = new SessionMetadataRepository(paths.sessionMetadataPath ?? join(dir, "session-metadata.json"));
  feedback = new FeedbackStore(paths.feedbackPath ?? join(dir, "feedback.jsonl"));
  pins = new PinStore(paths.pinsPath ?? join(dir, "pins.jsonl"));
}

/** 只读访问会话目录（未初始化 = null）：调度器的 emitTimeline 需要「有目录才落盘」的判定。 */
export function getSessionsDir(): string | null {
  return sessionsDir;
}

/** 会话归属根解析（多根面）：**这条会话的日志住在哪个根**。
 *
 *  单例形态（headless/CLI）：只有装配根 ⇒ 缺省就是 `requireSessionsDir()`。
 *  多根形态（桌面端注册了项目文件夹 ⇒ 会话散在多个工作区下）：由宿主注入解析器，
 *  它知道每个会话属于哪个工作区（桌面端那份归属表就是 `resolveSessionWs`）。
 *
 *  **为什么要有这一层**（2026-10-20 独立评审追出）：会话的「存在性检查」与
 *  「事件落哪个日志」必须问**同一个**问题。两处各问一次（一次问单例根、一次问别处）
 *  就会同时出两种自相矛盾的结果：
 *   ① 存在性检查问单例根 ⇒ 项目工作区里的会话被判成「会话不存在」⇒
 *      置顶/赞踩/归档/改名/删除**全部**对项目会话失效（用户加一个项目文件夹就全废）；
 *   ② 事件落盘问单例根 ⇒ 还原文件那一笔落进**默认工作区**的日志里
 *      ⇒ 侧栏多出一个只含这一行的幽灵会话，而真会话里**没有**这次还原
 *      ⇒ 还原不持久（重开会话又变回"已改"）。
 *  这两处是同一个 bug 的两个出口 ⇒ 收成**一个**解析器。 */
export type SessionRootResolver = (sessionId: string) => Promise<string | null>;
let sessionRootResolver: SessionRootResolver | null = null;

/** 注册会话归属解析器（宿主注入；传 null = 回到单例形态）。 */
export function setSessionRootResolver(fn: SessionRootResolver | null): void {
  sessionRootResolver = fn;
}

/** 这条会话的日志根。解析器说"不知道" ⇒ null（**不回落单例根**：回落就是往别人的日志里写）。 */
export async function resolveSessionRoot(sessionId: string): Promise<string | null> {
  if (sessionRootResolver === null) return requireSessionsDir();
  return await sessionRootResolver(sessionId);
}

export function requireSessionsDir(): string {
  if (!sessionsDir) throw new Error("会话目录未初始化（shell 未启动？）");
  return sessionsDir;
}

export function requireProjectRegistry(): ProjectRegistry {
  if (!projects) throw new Error("项目注册表未初始化（shell 未启动？）");
  return projects;
}

export function requireSessionMetadata(): SessionMetadataRepository {
  if (!metadata) throw new Error("会话元数据仓库未初始化（shell 未启动？）");
  return metadata;
}

/** 宿主登记全部会话根，供旧全局 metadata 的唯一归属回退判定使用。 */
export function setSessionRootsProvider(fn: (() => readonly string[]) | null): void {
  sessionRootsProvider = fn;
}

/** 显式会话根对应的 metadata 卷。装配根复用全局实例以保留自定义路径与单根形态。 */
export function requireSessionMetadataFor(sessionsRoot: string): SessionMetadataRepository {
  if (sessionsRoot === sessionsDir) return requireSessionMetadata();
  let repository = metadataByRoot.get(sessionsRoot);
  if (repository === undefined) {
    repository = new SessionMetadataRepository(join(sessionsRoot, "session-metadata.json"));
    metadataByRoot.set(sessionsRoot, repository);
  }
  return repository;
}

function knownSessionRoots(): string[] {
  const roots = new Set<string>();
  if (sessionsDir !== null) roots.add(sessionsDir);
  for (const root of sessionRootsProvider?.() ?? []) roots.add(root);
  return [...roots];
}

/** 这条会话是否只住在一个根里。旧全局卷没有 root 标记，只有唯一归属才可回退。 */
async function hasUniqueSessionOwner(sessionId: string, owner: string): Promise<boolean> {
  let owners = 0;
  let ownerMatched = false;
  for (const root of new Set([...knownSessionRoots(), owner])) {
    if (!(await sessionExists(root, sessionId))) continue;
    owners += 1;
    if (root === owner) ownerMatched = true;
  }
  return owners === 1 && ownerMatched;
}

/**
 * 一个会话根的 metadata 读面：本地卷优先；旧版装配根全局卷只在该 id 唯一归属此根时回退。
 * 同 id 在两个根同时存在时绝不把旧卷套到任一边。
 */
export async function listSessionMetadataForRoot(sessionsRoot: string): Promise<SessionMetadataRecord[]> {
  const repository = requireSessionMetadataFor(sessionsRoot);
  const records = await repository.list();
  const roots = knownSessionRoots();
  // 装配根就是旧全局卷本身。旧版桌面把所有工作区的记录都写进这一卷，重复 id 且没有
  // `workspaceScoped` 标记的记录归属未决（第 1241 页）：这一卷也不能把它当成自己的组织事实，
  // 否则 A 侧栏会把业主还没裁决的标题/置顶显示出来——与「不猜」相违。
  // 单根 CLI/headless 形态（根集合只有装配根自己）不受影响：owners=1 时照旧读。
  if (sessionsRoot === sessionsDir) {
    const filtered: SessionMetadataRecord[] = [];
    for (const record of records) {
      if (record.workspaceScoped === true) { filtered.push(record); continue; }
      let owners = 0;
      for (const root of roots) {
        if (await sessionExists(root, record.id)) owners += 1;
      }
      if (owners <= 1) filtered.push(record);
    }
    return filtered;
  }
  const localIds = new Set(records.map((record) => record.id));
  for (const record of await requireSessionMetadata().list()) {
    if (localIds.has(record.id)) continue;
    if (!(await sessionExists(sessionsRoot, record.id))) continue;
    if (await hasUniqueSessionOwner(record.id, sessionsRoot)) records.push(record);
  }
  return records;
}

/**
 * 旧装配根全局卷里「归属未决」的记录：两个（或更多）已登记根里都有同 id 会话，
 * 而这条记录没有 `workspaceScoped` 标记 ⇒ 无法从数据本身判断它属于哪一边。
 *
 * 裁决（第 1241 页 / ADR 0016）：**不猜、不自动迁移、不静默丢弃**。
 * 本机哪条记录属于哪个项目只有业主知道；自动按 mtime / 标题 / 根顺序选边，正是本轮在修的串根 bug。
 * 这里只把「孤儿」变成可枚举、可诊断的事实，消解必须走 `claimSessionMetadata` 的显式认领。
 */
export async function listUnattributedSessionMetadata(): Promise<SessionMetadataRecord[]> {
  const legacy = await requireSessionMetadata().list();
  const roots = knownSessionRoots();
  const out: SessionMetadataRecord[] = [];
  for (const record of legacy) {
    if (record.workspaceScoped === true) continue;
    let owners = 0;
    for (const root of roots) {
      if (await sessionExists(root, record.id)) owners += 1;
    }
    // 唯一归属的记录由 listSessionMetadataForRoot / readSessionMetadataForSession 回退并按需搬迁，
    // 不属于「未决」；只有 0 个或 2 个以上拥有者才需要业主裁决（0 = 孤儿日志已不在任何根里）。
    if (owners === 1) continue;
    out.push(record);
  }
  return out;
}

export interface ClaimSessionMetadataResult {
  ok: boolean;
  /** 认领后落在目标根的记录（带 `workspaceScoped` 标记）。失败时缺席。 */
  record?: SessionMetadataRecord;
  error?: string;
}

/**
 * 显式认领一条归属未决的旧记录到指定会话根。
 *
 * 三道闸，缺一不可（第 1241 页）：
 *  ① 目标根必须是**已登记根集合**里的显式根——调用方（CLI / 维护脚本）必须先过
 *     `explicitSessionsRoot` 那一侧的登记闸；这里不采信路径字符串，只认集合成员。
 *  ② 该根里必须**当场存在**这条会话日志（闸只说「去哪儿」，不替它说「存在」）。
 *  ③ 只允许认领无 `workspaceScoped` 标记的旧全局记录；本地卷已有记录时不覆盖
 *     （`adoptIfAbsent` 原样返回），新卷的权威事实永远赢。
 *
 * 不做唯一归属回退、不按 mtime/标题/根顺序选边：那是自动猜，正是本裁决禁止的。
 * 成功后从旧全局卷移出该 id；清理失败只出声（本地卷优先的读面已挡住残留）。
 */
export async function claimSessionMetadata(
  sessionId: string,
  sessionsRoot: string,
): Promise<ClaimSessionMetadataResult> {
  try {
    if (!isSessionId(sessionId)) return { ok: false, error: `会话名非法: ${JSON.stringify(sessionId)}` };
    const roots = knownSessionRoots();
    if (!roots.includes(sessionsRoot)) {
      return { ok: false, error: `未登记的会话根，已拒绝：${sessionsRoot}` };
    }
    if (!(await sessionExists(sessionsRoot, sessionId))) {
      return { ok: false, error: `会话不存在: ${sessionId}` };
    }
    const legacy = await requireSessionMetadata().find(sessionId);
    if (legacy === undefined) return { ok: false, error: `旧全局卷里没有这条记录: ${sessionId}` };
    if (legacy.workspaceScoped === true) {
      return { ok: false, error: `这条记录已按根落卷，无需认领: ${sessionId}` };
    }
    const adopted = await requireSessionMetadataFor(sessionsRoot).adoptIfAbsent(legacy);
    await requireSessionMetadata().remove(sessionId).catch((error: unknown) => {
      console.warn("[session-metadata] 认领后旧卷清理失败:", error instanceof Error ? error.message : String(error));
    });
    return { ok: true, record: adopted };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 单条 metadata 的读面（偏好迁移等只读调用）：本地记录优先，唯一归属时回退旧全局卷。 */
export async function readSessionMetadataForSession(
  sessionId: string,
  sessionsRoot: string,
): Promise<SessionMetadataRecord | undefined> {
  const local = await requireSessionMetadataFor(sessionsRoot).find(sessionId);
  if (local !== undefined || sessionsRoot === sessionsDir) return local;
  const legacy = await requireSessionMetadata().find(sessionId);
  if (legacy === undefined) return undefined;
  return await hasUniqueSessionOwner(sessionId, sessionsRoot) ? legacy : undefined;
}

/**
 * 写前面的落点解析：项目根第一次组织一条旧会话时，把唯一归属的旧记录复制进本根并移出旧卷。
 * 无唯一归属 ⇒ 不搬、不猜；后续写入只影响显式指定的这一根。
 */
export async function requireSessionMetadataForMutation(
  sessionId: string,
  sessionsRoot: string,
): Promise<SessionMetadataRepository> {
  const repository = requireSessionMetadataFor(sessionsRoot);
  if (sessionsRoot === sessionsDir) return repository;
  if (await repository.find(sessionId)) return repository;
  const legacy = await requireSessionMetadata().find(sessionId);
  if (legacy === undefined || !(await hasUniqueSessionOwner(sessionId, sessionsRoot))) return repository;
  await repository.adoptIfAbsent(legacy);
  await requireSessionMetadata().remove(sessionId).catch((error: unknown) => {
    console.warn("[session-metadata] 旧记录迁移后清理失败:", error instanceof Error ? error.message : String(error));
  });
  return repository;
}

export function requireFeedbackStore(): FeedbackStore {
  if (!feedback) throw new Error("反馈仓库未初始化（shell 未启动？）");
  return feedback;
}

/** 只读访问置顶 sidecar（未初始化 = 未配置错误，与 feedback 同一形制）。 */
export function requirePinStore(): PinStore {
  if (pins === null) throw new Error("置顶仓库未初始化（shell 未启动？）");
  return pins;
}

/** 显式根对应的反馈仓库：装配根复用全局实例（保留测试/自定义路径），项目根按需建。 */
function feedbackStoreFor(sessionsRoot?: string): FeedbackStore {
  if (sessionsRoot === undefined || sessionsRoot === sessionsDir) return requireFeedbackStore();
  let store = feedbackByRoot.get(sessionsRoot);
  if (store === undefined) {
    store = new FeedbackStore(join(sessionsRoot, "feedback.jsonl"));
    feedbackByRoot.set(sessionsRoot, store);
  }
  return store;
}

/** 同上：置顶 sidecar 跟着会话根走。 */
function pinStoreFor(sessionsRoot?: string): PinStore {
  if (sessionsRoot === undefined || sessionsRoot === sessionsDir) return requirePinStore();
  let store = pinsByRoot.get(sessionsRoot);
  if (store === undefined) {
    store = new PinStore(join(sessionsRoot, "pins.jsonl"));
    pinsByRoot.set(sessionsRoot, store);
  }
  return store;
}

export async function handleSessionList(): Promise<SessionInfo[]> {
  const records = await requireSessionMetadata().list();
  return await listSessions(requireSessionsDir(), new Map(records.map((record) => [record.id, record])));
}

export async function handleSessionCreate(name?: string): Promise<{ id: string }> {
  return { id: await createSession(requireSessionsDir(), name, requireSessionMetadata()) };
}

/** v35/v82：会话级模型/思考档/表面模式落 sidecar（null = 清除）。只接受对象且只认这三键。
 *  会话不存在先拒（不给一个不存在的 id 造 sidecar 记录）。 */
export async function handleSessionPrefsSet(
  req: { sessionId?: unknown; prefs?: unknown },
  sessionsRoot?: string,
  scope?: { inheritLegacy: boolean },
): Promise<{ ok: boolean; error?: string }> {
  try {
    const id = typeof req.sessionId === "string" ? req.sessionId : "";
    if (!isSessionId(id)) {
      return { ok: false, error: `会话名非法: ${JSON.stringify(req.sessionId)}` };
    }
    const dir = sessionsRoot ?? await resolveSessionRoot(id);
    if (dir === null || !(await sessionExists(dir, id))) return { ok: false, error: `会话不存在: ${id}` };
    const raw = req.prefs;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "prefs 必须是对象" };
    const record = raw as Record<string, unknown>;
    const unknown = Object.keys(record).filter((k) => k !== "model" && k !== "thinking" && k !== "surfaceMode" && k !== "mode");
    if (unknown.length > 0) return { ok: false, error: `prefs 未知字段：${unknown.join("、")}` };
    const patch: SessionPreferencesPatch = {};
    for (const key of ["model", "thinking", "surfaceMode", "mode"] as const) {
      const v = record[key];
      if (v === undefined) continue;
      if (v !== null && typeof v !== "string") return { ok: false, error: `prefs.${key} 必须是字符串或 null` };
      if (key === "surfaceMode") {
        if (v !== null && !isSessionSurfaceMode(v)) return { ok: false, error: "prefs.surfaceMode 必须是 claude 或 code" };
        patch.surfaceMode = v as SessionSurfaceMode | null;
      } else if (key === "mode") {
        // 完全允许不可落盘：它只在本次打开应用期间有效（只活在渲染层内存表）。
        if (v !== null && !isDefaultPermissionMode(v)) return { ok: false, error: "prefs.mode 只能是只读 / 需要审批 / 自动模式（完全允许不可落盘）" };
        patch.mode = v as PermissionMode | null;
      } else patch[key] = v as string | null;
    }
    if (patch.model === undefined && patch.thinking === undefined && patch.surfaceMode === undefined && patch.mode === undefined) return { ok: false, error: "prefs 至少要给 model、thinking、surfaceMode 或 mode" };
    if (scope === undefined) {
      await (await requireSessionMetadataForMutation(id, dir)).setPrefs(id, patch);
    } else {
      await withSessionMutation(dir, async () => {
        if (!(await sessionExists(dir, id))) throw new Error(`会话不存在: ${id}`);
        const legacy = scope.inheritLegacy ? await readSessionMetadataForSession(id, dir) : undefined;
        await writeSessionPreferences(pathOf(dir, id), patch, legacy);
      });
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 切换会话：settings.currentSession 落盘（重启还原）；返回该会话全部事件（重放投影）。
 *  M3c 崩溃恢复（§4.4.9）：重开即扫描无终态 worker → 补发 failed(interrupted) + 恢复卡载荷
 *  （幂等：补发即有终态，重扫不再命中；V1 不做热恢复，重派 = 全新 agent_id）。 */
export async function handleSessionOpen(id: string, sessionsRoot?: string): Promise<{ events: AgentEvent[] }> {
  const dir = sessionsRoot ?? await resolveSessionRoot(id);
  if (dir === null || !(await sessionExists(dir, id))) throw new Error(`会话不存在: ${id}`);
  await store().set({ currentSession: id });
  const logPath = pathOf(dir, id);
  await applyCrashRecovery(logPath);
  return { events: await readSessionEvents(dir, id) };
}

/** M3c 崩溃恢复扫描 + 补发（§4.4.9）：无终态 worker → failed(interrupted) + 恢复卡（respawn 载荷）。
 *  纯投影层模拟口径（裁决 5）：headless 验收直接对本函数断言；UI 走 session:open 同路。 */
export async function applyCrashRecovery(logPath: string, emit?: (e: AgentEvent) => Promise<void>): Promise<string[]> {
  // 活着的会话不做恢复：worker 的生命周期刻意长于父 turn（父 run 收束后 worker 仍在跑/等审批），
  // 只按「事件流里没有终态」判崩溃会给活 worker 补 failed(interrupted)，随后真完成又落 done。
  if (isSessionLogBusy(logPath)) return [];
  const events = await replay(logPath).catch(() => [] as AgentEvent[]);
  // 本进程仍能路由到的 agent 也是活的（run 已收束但 worker 未收束的场景，日志不再登记为 busy）。
  const interrupted = interruptedWorkers(events).filter((iw) => orchestratorForAgent(iw.agentId) === null);
  if (interrupted.length === 0) return [];
  const out: string[] = [];
  const sink = emit ?? (async (e: AgentEvent) => { await createEventLog(logPath).append(e); });
  for (const iw of interrupted) {
    const respawn = respawnArgsFrom(iw.spawned);
    const ts = Date.now();
    await sink({ type: "agent_status", agent_id: iw.agentId, status: "failed", reason: "interrupted", ts } as AgentEvent);
    await sink({
      type: "agent_result",
      agent_id: iw.agentId,
      status: "failed",
      reason: "interrupted",
      summary: "[recovery] 崩溃恢复：该 worker 上次任务被中断（重启扫描无终态事件）。" +
        "可在恢复卡「重派」（全新 agent_id 按原 spawn 参数再 spawn，V1 无热恢复）或忽略。" +
        "write worker 的旧 worktree 走孤儿列表（可清理，不自动删）。",
      artifacts: {
        report: "[recovery] interrupted（无终态事件；重派参数见 artifacts.respawn）",
        respawn,
      },
      usage: { inputTokens: 0, outputTokens: 0 },
      tool_stats: {},
    } as AgentEvent);
    out.push(iw.agentId);
  }
  return out;
}

export async function handleSessionRename(oldId: string, newName: string, sessionsRoot?: string): Promise<{ id: string }> {
  // 归属根来自解析器（多根面）：项目工作区里的会话不在单例根下，
  // 用单例根去改名 = 改不到（或改到同 id 的另一条）——桌面端「改名」对项目会话整条失效。
  // `sessionsRoot` = 调用方已过登记根闸的显式根（两个工作区同名 id 必须精确寻址）。
  const dir = sessionsRoot ?? await resolveSessionRoot(oldId);
  if (dir === null) throw new Error(`会话不存在: ${oldId}`);
  return await withSessionMutation(dir, async () => {
    await assertNoDependents({ workspace: workspaceOfSessionsRoot(dir) ?? dir, sessionId: oldId }, dir);
    const metadata = await requireSessionMetadataForMutation(oldId, dir);
    const id = await renameSession(dir, oldId, newName, metadata);
    const cur = await store().get();
    if (cur.currentSession === oldId) await store().set({ currentSession: id });
    return { id };
  });
}

/** 删除会话：若删的是当前会话 → 回退到最近一个（列表 mtime 降序首个）；无会话 → null。 */
export async function handleSessionDelete(
  id: string,
  sessionsRoot?: string,
  registeredSessionRoots: readonly string[] = [],
): Promise<{ currentSession: string | null }> {
  const dir = sessionsRoot ?? await resolveSessionRoot(id);
  if (dir === null) throw new Error(`会话不存在: ${id}`);
  const logPath = pathOf(dir, id);
  return await withSessionMutation(dir, async () => {
    await assertNoDependents({ workspace: workspaceOfSessionsRoot(dir) ?? dir, sessionId: id }, dir);
    // 旧全局卷里没有 root 标记；同名日志还在别处时，装配根这条记录仍可能属于另一边，
    // 不能替它选边。项目根的新卷则永远只属于这一根，与 sibling 无关。
    const siblingChecks = registeredSessionRoots.filter((root) => root !== dir).map(async (root) => {
      try {
        await stat(pathOf(root, id));
        return true;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return false;
        throw error;
      }
    });
    const sharedId = (await Promise.all(siblingChecks)).includes(true);
    const metadataRepository = requireSessionMetadataFor(dir);
    // 读坏档时保持旧行为：同名 sibling 在别处时仍允许删这一根，不拿坏档把删除也锁死；
    // 非共享根照旧把坏档交给 deleteSession 的事务面 fail-loud。
    const scopedRecord = await metadataRepository.find(id).then(
      (record) => record?.workspaceScoped === true,
      () => false,
    );
    const metadata = dir === sessionsDir && sharedId && !scopedRecord ? undefined : metadataRepository;
    await deleteSession(dir, id, metadata);
    // 删除会话要连私有观测数据 / 反馈 / 裁剪附件一起清：它们都以会话 id 为锚，留着会让同 id
    // 新会话继承旧反馈（eventId 指向不存在的转录），且隐私面残留在盘上。
    // 清理失败不把已完成的删除反签成失败（与 deleteSession 的队列清理同口径），但要出声。
    await removePrivateSessionData(logPath).catch((err: unknown) => {
      console.warn("[session-delete] 私有观测数据清理失败:", err instanceof Error ? err.message : String(err));
    });
    if (!sharedId) {
      await requireFeedbackStore().removeSession(id).catch((err: unknown) => {
        console.warn("[session-delete] 反馈清理失败:", err instanceof Error ? err.message : String(err));
      });
      await requirePinStore().removeSession(id).catch((err: unknown) => {
        console.warn("[session-delete] 置顶清理失败:", err instanceof Error ? err.message : String(err));
      });
    }
    // 项目根自己的 sidecar 永远只清这一根；装配根的旧全局卷只在没有同名兄弟时清（旧行为）。
    if (dir !== sessionsDir) {
      await feedbackStoreFor(dir).removeSession(id).catch((err: unknown) => {
        console.warn("[session-delete] 项目根反馈清理失败:", err instanceof Error ? err.message : String(err));
      });
      await pinStoreFor(dir).removeSession(id).catch((err: unknown) => {
        console.warn("[session-delete] 项目根置顶清理失败:", err instanceof Error ? err.message : String(err));
      });
    }
    // 唯一归属的旧全局 metadata 记录随这条会话一起清；有 sibling 时不猜它属于谁。
    if (dir !== sessionsDir && !sharedId) {
      await requireSessionMetadata().remove(id).catch((err: unknown) => {
        console.warn("[session-delete] 旧全局 metadata 清理失败:", err instanceof Error ? err.message : String(err));
      });
    }
    try {
      const pruneDir = join(dir, "prune-attachments");
      const prefixes = [attachmentPrefixFor(id), legacyAttachmentPrefixFor(id)];
      for (const name of await readdir(pruneDir)) {
        if (prefixes.some((prefix) => name.startsWith(prefix))) await rm(join(pruneDir, name), { force: true });
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        console.warn("[session-delete] 裁剪附件清理失败:", err instanceof Error ? err.message : String(err));
      }
    }
    if (sharedId) return { currentSession: (await listSessions(dir))[0]?.id ?? null };
    const cur = await store().get();
    if (cur.currentSession !== id) return { currentSession: cur.currentSession };
    const rest = await listSessions(dir);
    const next = rest[0]?.id ?? null;
    await store().set({ currentSession: next });
    return { currentSession: next };
  });
}

/** M8 分叉 IPC 接线（v2.15）：保留前 N 轮（含）→ 新会话 `<id>-f<N>`；源会话只读、字节不变。
 *  与 CLI `--fork --from` 同口径（「轮」以 user_message 为界；`forkPointOf` 是唯一算术源，
 *  与 `forkSessionName` 同层复用——不抄第二份算术）。目标已存在 ⇒ fail-visible 不覆盖既有转录；
 *  半成品经 scrub 目录 rename 收口（forkSession 写 `<dir>/events.jsonl`，会话文件命名是 `<id>.jsonl`）。 */
export async function handleSessionFork(
  sessionId: string,
  round: number,
  unique = false,
  sessionsRoot?: string,
): Promise<{ ok: boolean; id?: string; error?: string }> {
  const dir = sessionsRoot ?? await resolveSessionRoot(sessionId);
  if (dir === null || !(await sessionExists(dir, sessionId))) return { ok: false, error: `源会话不存在：${sessionId}` };
  const workspace = workspaceOfSessionsRoot(dir) ?? dir;
  // 轮数按**可见历史**数（父前缀的轮也算），名字与 CLI `--from <轮数>` 同源。
  let view;
  try {
    view = await readSessionView({ workspace, sessionId }, dir);
  } catch (err) {
    return { ok: false, error: `读源会话失败：${err instanceof Error ? err.message : String(err)}` };
  }
  const totalRounds = view.entries.filter((entry) => entry.event.type === "user_message").length;
  if (totalRounds === 0) return { ok: false, error: "这条会话还没有任何一轮（0 条 user_message），没有可分叉的点" };
  // round = 0（desktop 扩展，对话菜单「分叉…」）：全量分叉——保留到最后一轮。
  const effective = round === 0 ? totalRounds : round;
  if (!Number.isInteger(effective) || effective < 1) return { ok: false, error: `分叉轮次非法：${String(round)}` };
  if (effective > totalRounds) return { ok: false, error: `第 ${String(effective)} 轮超出会话轮数（该会话共 ${String(totalRounds)} 轮）` };
  const baseId = forkSessionName(sessionId, effective);
  let newId = baseId;
  let suffix = 1;
  // 桌面「分叉/回放」没有名字输入口；同一父轮分叉第二次若也撞名就无路可走（真机实测：
  // 回放第二次直接报「目标会话已存在」）。unique=true 时自动加 `-2/-3…` 后缀——仍不覆盖，
  // 只是换一个唯一名字；CLI/`--from` 保持 fail-visible（默认 false）。
  if (existsSync(pathOf(dir, newId))) {
    if (!unique) return { ok: false, error: `目标会话已存在：${newId}（不覆盖既有转录）` };
    do {
      suffix += 1;
      newId = `${baseId}-${String(suffix)}`;
      if (!isValidSessionName(newId)) return { ok: false, error: `分叉出的会话名非法（多半过长）：${newId}` };
    } while (existsSync(pathOf(dir, newId)));
  }
  if (!isValidSessionName(newId)) return { ok: false, error: `分叉出的会话名非法（多半过长）：${newId}` };
  const target = pathOf(dir, newId);
  // 第十八遍「命名继承」：源已带真标题（title ≠ id，即首条消息自动命名落下的）⇒ 分叉继承
  // 「标题-f<轮数>」，与原型 .or 的分叉命名（「…-f1」）同式。sidecar 先写（目标 sidecar 撞车
  // ⇒ 整体失败、文件未动，与「已存在」同向 fail-visible）；fork 物理落位失败则回滚 sidecar
  // （对称 createSession 的 sidecar 回滚纪律）。源 sidecar 读取失败（损坏）不阻断 fork——
  // 降级为无标题分叉，比拿 fork 当人质强。
  const meta = await requireSessionMetadataForMutation(sessionId, dir);
  const srcRecord = await meta.find(sessionId).catch(() => undefined);
  const baseTitle =
    srcRecord !== undefined && srcRecord.title !== sessionId ? `${srcRecord.title}-f${String(effective)}` : null;
  const forkTitle = baseTitle === null ? null : (suffix > 1 ? `${baseTitle}-${String(suffix)}` : baseTitle);
  if (forkTitle !== null) await meta.create(newId, forkTitle);
  try {
    // 产品指针分叉的唯一创建入口（CLI 与桌面共用）：父日志只读、目标排他、依赖检查与创建同一临界区。
    const created = await createProductFork({ workspace, sessionId }, effective, { workspace, sessionId: newId }, { sessionsRoot: dir });
    if (!created.ok) {
      if (forkTitle !== null) await meta.remove(newId).catch(() => undefined);
      return { ok: false, error: created.error };
    }
  } catch (error) {
    if (forkTitle !== null) await meta.remove(newId).catch(() => undefined);
    throw error;
  }
  void target;
  return { ok: true, id: newId };
}

/** #7 文件级回滚（v2.16 IPC 接线）：把某一轮主会话在**用户真实工作区**改过的文件还原成那一轮之前的原件。
 *  原件只从 `tool_result.snapshotId`（D7 覆盖前快照）取——那是唯一结构化、且能对上"哪一轮"的源；
 *  计划与落实全在 `src/agent/file-revert.ts`（纯函数 + fs，可离线判卷），这里只做会话定位与接线。
 *  工作区取"最近一次 run 的工作区"（`getLastWorkspace`）：没有它就无法把相对路径落到盘上 ⇒ fail-visible，
 *  绝不拿一个内置靶子目录冒充用户工作区去删文件。 */
export async function handleSessionRevert(
  sessionId: string,
  round: number,
  workspaceOverride: string | null = null,
  sessionsRoot?: string,
): Promise<FileRevertResult & { ok: boolean; error?: string }> {
  const empty: FileRevertResult = { restored: [], deleted: [], manual: [], failed: [] };
  const dir = sessionsRoot ?? await resolveSessionRoot(sessionId);
  if (dir === null || !(await sessionExists(dir, sessionId))) return { ok: false, error: `会话不存在：${sessionId}`, ...empty };
  const logPath = pathOf(dir, sessionId);
  if (isSessionLogBusy(logPath)) return { ok: false, error: "该会话正在运行，先停止再回滚", ...empty };
  const workspace = workspaceOverride ?? workspaceOfSessionsRoot(dir) ?? getLastWorkspace();
  if (workspace === null) return { ok: false, error: "没有已知的工作区（本进程还没跑过 run）⇒ 无法定位要回滚的文件", ...empty };
  return await withSessionMutation(dir, async () => {
    let events: AgentEvent[];
    try {
      events = await replay(logPath);
    } catch (err) {
      return { ok: false, error: `读会话失败：${err instanceof Error ? err.message : String(err)}`, ...empty };
    }
    // 指针分叉：轮次与写回执都要在来源视图里解释（父前缀的轮也是可见轮）。
    let plan;
    const head = events[0];
    if (head !== undefined && head.type === "session_meta" && head.fork !== undefined) {
      const ws = workspaceOfSessionsRoot(dir) ?? workspace;
      const view = await readSessionView({ workspace: ws, sessionId }, dir).catch(() => null);
      plan = view === null ? planTurnRevert(events, round) : planTurnRevertView(view, round);
    } else {
      plan = planTurnRevert(events, round);
    }
    if ("error" in plan) return { ok: false, error: plan.error, ...empty };
    if (plan.entries.length === 0) {
      return { ok: false, error: `第 ${String(round)} 轮没有可回滚的文件改动（这一轮没写过盘，或改动都取不到覆盖前原件）`, ...empty };
    }
    const r = await applyTurnRevert(workspace, plan);
    // 留痕：每条真正还原/删除的文件落一条 file_restored（只写当前会话；祖先行带 source_ref）。
    // 落流失败不把已完成的回滚反签成失败——盘上的事实优先，事件面只是读数；但要出声。
    const refByPath = new Map(plan.entries.map((entry) => [entry.path, entry.sourceRef] as const));
    try {
      const log = createEventLog(logPath);
      for (const path of [...r.restored, ...r.deleted]) {
        const sourceRef = refByPath.get(path);
        await log.append({
          type: "file_restored", path,
          ...(sourceRef !== undefined ? { source_ref: sourceRef } : {}),
        } as AgentEvent);
      }
      await log.close?.();
    } catch (err) {
      console.warn("[changes] 回滚成功但落 file_restored 事件失败:", err instanceof Error ? err.message : String(err));
    }
    return { ok: true, ...r };
  });
}

// ---- 用户反馈（v2.16）：赞/踩的沉淀面（sidecar，不进事件流）----

/** 提交或撤销一条反馈。`rating:"none"` = 撤销（append-only：不删旧记录，读时取最后一条生效）。 */
export async function handleFeedbackSubmit(req: {
  sessionId: string;
  eventId: number;
  rating: FeedbackRating;
  note?: string;
  eventRef?: EventRef;
}, sessionsRoot?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const root = await requireExistingSession(req.sessionId, sessionsRoot);
    await feedbackStoreFor(root).append({
      sessionId: req.sessionId,
      eventId: req.eventId,
      rating: req.rating,
      ...(req.note !== undefined ? { note: req.note } : {}),
      ...(req.eventRef !== undefined ? { eventRef: req.eventRef } : {}),
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 某会话当前生效的反馈（界面据此点亮赞/踩）。读取与写入共用存在性判据。 */
export async function handleFeedbackList(sessionId: string, sessionsRoot?: string): Promise<ResolvedFeedback[]> {
  const root = await requireExistingSession(sessionId, sessionsRoot);
  return await feedbackStoreFor(root).listForSession(sessionId);
}

// ---- 消息置顶（2026-10-20 · 销 G6）：操作条 pin 的沉淀面（sidecar，不进事件流）----

/** 置顶或取消置顶一条消息（append-only：取消 = 追加一条 pinned:false，读时取最后一条）。 */
export async function handlePinSet(req: {
  sessionId: string;
  eventId: number;
  pinned: boolean;
  eventRef?: EventRef;
}, sessionsRoot?: string): Promise<{ ok: boolean; error?: string }> {
  try {
    const root = await requireExistingSession(req.sessionId, sessionsRoot);
    await pinStoreFor(root).append({
      sessionId: req.sessionId, eventId: req.eventId, pinned: req.pinned,
      ...(req.eventRef !== undefined ? { eventRef: req.eventRef } : {}),
    });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** 某会话当前生效的置顶锚点（界面据此点亮 pin 钮、大纲里置顶项排前）。
 *  读取与写入同一条存在性判据：显式根优先，缺省才问归属解析器。 */
export async function handlePinList(sessionId: string, sessionsRoot?: string): Promise<{ eventId: number; eventRef?: EventRef }[]> {
  const root = await requireExistingSession(sessionId, sessionsRoot);
  return await pinStoreFor(root).listForSessionWithRefs(sessionId);
}

// ---- CX-01：项目注册表 + Session-plane 组织记录 ----
// pin/archive/project assignment 只写 sidecar repository，绝不追加 AgentEvent：它们不是模型业务事实，
// 也不得让同一会话的 live 与 replay 因 UI 组织动作产生差异。

export async function handleProjectList(): Promise<ProjectRecord[]> {
  return await requireProjectRegistry().list();
}

export async function handleProjectAdd(input: AddProjectInput): Promise<ProjectRecord> {
  return await requireProjectRegistry().add(input);
}

export async function handleProjectRemove(id: string): Promise<ProjectRecord> {
  return await requireProjectRegistry().remove(id);
}

async function requireExistingSession(id: string, sessionsRoot?: string): Promise<string> {
  // 归属根由解析器给（多根面）；**存在性仍然当场查**——解析器只说"去哪儿找"，
  // 不替它说"存在"（否则解析器的一次误判就变成一次静默放行）。
  // `sessionsRoot` = 调用方已过登记根闸的显式根（同名 id 精确寻址）。
  const root = sessionsRoot ?? await resolveSessionRoot(id);
  if (root === null || !(await sessionExists(root, id))) throw new Error(`会话不存在: ${id}`);
  return root;
}

/** 会话平面组织动作的落点：显式根优先（已过登记根闸），否则问归属解析器。
 *  metadata 与 feedback/pin 一样按会话根落卷；旧全局记录只在唯一归属时搬迁，
 *  显式根同时用于存在性检查与写入定位，同 id 跨工作区不再共用一条记录。 */
export async function handleSessionSetPinned(id: string, pinned: boolean, sessionsRoot?: string): Promise<SessionMetadataRecord> {
  const root = await requireExistingSession(id, sessionsRoot);
  return await (await requireSessionMetadataForMutation(id, root)).setPinned(id, pinned);
}

export async function handleSessionSetArchived(id: string, archived: boolean, sessionsRoot?: string): Promise<SessionMetadataRecord> {
  const root = await requireExistingSession(id, sessionsRoot);
  return await (await requireSessionMetadataForMutation(id, root)).setArchived(id, archived);
}

export async function handleSessionAssignProject(id: string, projectId: string | null, sessionsRoot?: string): Promise<SessionMetadataRecord> {
  const root = await requireExistingSession(id, sessionsRoot);
  if (projectId !== null) await requireProjectRegistry().getActive(projectId);
  return await (await requireSessionMetadataForMutation(id, root)).assignProject(id, projectId);
}

// ---- v4 变更审阅（diff 窗格逐 hunk）----

/** 某文件的逐 hunk 差异。工作区取"最近一次 run 的工作区"（与 revert 同口径）——
 *  没有它就无法把相对路径落到盘上 ⇒ fail-visible。全部纪律在 src/main/change-diff.ts。 */
export async function handleChangeDiff(req: { path: string; snapshotId?: string }, workspaceOverride: string | null = null) {
  const workspace = workspaceOverride ?? getLastWorkspace();
  if (workspace === null) {
    return { ok: false as const, error: "没有已知的工作区（本进程还没跑过 run）⇒ 无法定位要审阅的文件" };
  }
  return await readChangeDiff(workspace, req.path, req.snapshotId);
}

/** v11：快照还原（检查器「撤销此文件改动」）。桌面端给定会话根时，从该根定位文件与日志。
 *
 *  成功后向该会话的事件流落一条 `file_restored`：**还原这件事此前不留任何痕迹**，
 *  而改动面（Inspector 的「改动」Tab、变更窗格、顶栏 Changes 徽标、交付卡的「改动已验证」）
 *  全部从事件流投影 ⇒ 还原之后那一行仍写着"修改"、仍提供"撤销"、徽标仍数着它，
 *  而那个改动在盘上已经不存在了。落流之后改动面才能如实反映"这一项被撤了"。 */
export async function handleSnapshotRestore(
  req: { path?: string; snapshotId?: string; sessionId?: string; eventRef?: EventRef },
  workspaceOverride: string | null = null,
  sessionsRoot?: string,
) {
  const workspace = sessionsRoot === undefined
    ? workspaceOverride ?? getLastWorkspace()
    : workspaceOfSessionsRoot(sessionsRoot);
  if (workspace === null) {
    return { ok: false as const, error: "没有已知的工作区（本进程还没跑过 run）⇒ 无法定位要还原的文件" };
  }
  const sessionId = typeof req.sessionId === "string" ? req.sessionId : "";
  if (sessionsRoot !== undefined && sessionId !== "") {
    return await withSessionMutation(sessionsRoot, async () => {
      if (!(await isSessionInRoot(sessionsRoot, sessionId))) {
        return { ok: false as const, error: `会话不存在：${sessionId}` };
      }
      return await restoreSnapshotAndRecord(req, workspace, sessionId, sessionsRoot);
    });
  }
  return await restoreSnapshotAndRecord(req, workspace, sessionId);
}

async function restoreSnapshotAndRecord(
  req: { path?: string; snapshotId?: string; eventRef?: EventRef },
  workspace: string,
  sessionId: string,
  sessionsRoot?: string,
) {
  const r = await restoreSnapshot(workspace, String(req.path ?? ""), String(req.snapshotId ?? ""));
  if (r.ok !== true) return r;
  if (sessionId !== "") {
    // 落流失败**不**把还原判成失败（文件已经改回去了）：还原的结论是盘上的事实，
    // 事件流只是改动面的读数面。读不出来时出声，不静默。
    try {
      // 落哪个日志 = 这条会话**自己的**根（多根面）：旧写法落单例根 ⇒ 项目工作区的会话
      // 那笔 file_restored 落进了**默认工作区**的日志 ⇒ ① 侧栏多出一个只含这一行的幽灵会话
      // ② 真会话里没有这次还原 ⇒ 重开会话文件又变回"已改"（还原不持久，正是这个功能要修的 bug）。
      // 解析不出根（会话不在任何已知根下）⇒ **不写**（宁可事件缺席，也不要写到别人的日志里造幽灵）。
      const root = sessionsRoot ?? await resolveSessionRoot(sessionId);
      if (root === null) {
        console.warn("[changes] 还原成功但找不到这条会话的日志根，file_restored 事件未落（改动面可能仍显示旧状态）:", sessionId);
      } else {
        const logPath = pathOf(root, sessionId);
        // 过一遍落盘脱敏面（与 loop 的 redactEventForLog 同一份 redactSecrets 逐叶子）：
        // 这条是主进程直接 append 的（不经 loop），不扫就路径可能与 tool_call.args 里的
        // 同一个路径文本不同（文件名里带密钥时，一边被掩一边没被掩）⇒ 改动面配不上，还原白落。
        await createEventLog(logPath).append(scanStreamEvent({
          type: "file_restored",
          path: String(req.path ?? ""),
          ...(req.snapshotId !== undefined ? { snapshotId: String(req.snapshotId) } : {}),
          ...(req.eventRef !== undefined && isEventRef(req.eventRef) ? { source_ref: req.eventRef } : {}),
        } as AgentEvent));
      }
    } catch (err) {
      console.warn("[changes] 还原成功但落 file_restored 事件失败（改动面可能仍显示旧状态）:", err instanceof Error ? err.message : String(err));
    }
  }
  return r;
}

// ---- v5 file 窗格（只读浏览）----

/** 列 workspace 内一层目录。工作区取"最近一次 run 的工作区"（与 revert/changeDiff 同口径）。 */
export async function handleWorkspaceListDir(relPath: string, workspaceOverride: string | null = null) {
  const workspace = workspaceOverride ?? getLastWorkspace();
  if (workspace === null) {
    return { ok: false as const, error: "没有已知的工作区（本进程还没跑过 run）⇒ 无法浏览文件" };
  }
  return await listDir(workspace, relPath);
}

/** 读 workspace 内文本文件（帽 + 二进制拒在 workspace-fs.ts）。 */
export async function handleWorkspaceReadText(relPath: string, workspaceOverride: string | null = null) {
  const workspace = workspaceOverride ?? getLastWorkspace();
  if (workspace === null) {
    return { ok: false as const, error: "没有已知的工作区（本进程还没跑过 run）⇒ 无法读取文件" };
  }
  return await readTextFile(workspace, relPath);
}
