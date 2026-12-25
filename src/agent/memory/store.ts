// M2d 记忆两层存储（§8.1.3 定稿）：项目层 .agent/{ARCHITECTURE.md,DECISIONS.md,preferences.md,memory/}，
// 全局层 <appData>/memory/（可配：M2D_MEMORY_HOME / initMemoryHome，测试用临时目录）。
// 读写是纯 fs 语义：frontmatter 解析往返不丢字段、modified 写入落账、索引 upsert、索引硬上限写入端拒绝。
// 本模块是唯一知道记忆文件布局的地方；remember 工具与注入器都经它读写（写入口收敛 §8.1.8 第 4 条）。
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { constants } from "node:fs";
import { mkdir, open, readFile, readdir, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectAgentPath } from "../../app-data";
import { writeFileAtomic } from "../../atomic-write";
import { processLiveness } from "../../process-liveness";
import { resolveDeepest } from "../../tools/base";
import type { MemoryStat } from "./strength.js";

// ---- 布局常量（§8.1.3 定稿文件名）----
export const ROOT_FILES = {
  architecture: "ARCHITECTURE.md",
  decision: "DECISIONS.md",
  preference: "preferences.md",
} as const;
export const MEMORY_INDEX = "MEMORY.md";

/** Claude Code 四类型（§8.1.3 frontmatter 契约）。 */
export const MEMORY_TYPES = ["user", "feedback", "project", "reference"] as const;
export type MemoryType = (typeof MEMORY_TYPES)[number];

/** 索引硬上限（§8.1.5：200 行 / 25KB，Claude Code 实测阈值）。 */
export const INDEX_MAX_LINES = 200;
export const INDEX_MAX_BYTES = 25 * 1024;

// ---- 全局层目录（应用数据目录下的 memory/；可配，测试用临时目录）----
let memoryHomeOverride: string | null = null;
// Bot 隔离：作用域内 globalMemoryDir() 返回该 Bot 自己的记忆目录（优先于 env/override）。
const globalMemoryRootScope = new AsyncLocalStorage<string>();

/** electron 壳启动时注入 userData/memory；headless 用 M2D_MEMORY_HOME 或缺省家目录。 */
export function initMemoryHome(dir: string): void {
  memoryHomeOverride = dir;
}

/** 在给定记忆根目录的异步作用域内执行 fn（Bot 派发用；异步链上的所有消费者自动继承）。 */
export function runWithGlobalMemoryRoot<T>(dir: string, fn: () => T): T {
  return globalMemoryRootScope.run(dir, fn);
}

export function globalMemoryDir(): string {
  const scoped = globalMemoryRootScope.getStore();
  if (scoped !== undefined) return scoped;
  if (process.env.M2D_MEMORY_HOME) return process.env.M2D_MEMORY_HOME;
  if (memoryHomeOverride) return memoryHomeOverride;
  return join(homedir(), ".config", "cairn", "memory");
}

export function projectMemoryDir(workspace: string): string {
  return projectAgentPath(workspace, "memory");
}

/** 项目授权只覆盖该工作区的规范记忆目录，不能顺着别名写入其他作用域。 */
async function projectMemoryWritePath(workspace: string, path: string): Promise<string> {
  const root = await realpath(workspace);
  const expected = join(root, relative(resolve(workspace), path));
  if (await resolveDeepest(expected, "memory") !== expected) {
    throw new MemoryError("call_failed", "项目记忆不能通过符号链接访问: " + path);
  }
  const global = await resolveDeepest(resolve(globalMemoryDir()), "memory");
  const rel = relative(global, expected);
  if (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep)) {
    throw new MemoryError("call_failed", "项目记忆不能写入全局记忆目录");
  }
  return expected;
}

export async function projectMemoryWriteDir(workspace: string, topic?: string): Promise<string> {
  const dir = await projectMemoryWritePath(workspace, projectMemoryDir(workspace));
  await projectMemoryWritePath(workspace, projectAgentPath(workspace, "memory", MEMORY_INDEX));
  if (topic !== undefined) {
    await projectMemoryWritePath(workspace, projectAgentPath(workspace, "memory", validateTopic(topic) + ".md"));
  }
  return dir;
}

/** 根三文件路径（kind → 文件名映射 §8.1.4；仅项目层——全局层只有 memory）。 */
export function rootFilePath(workspace: string, kind: keyof typeof ROOT_FILES): string {
  return projectAgentPath(workspace, ROOT_FILES[kind]);
}

// ---- 错误分型（§8.1.4：「调用失败」与「无内容可沉淀」显式分型，mem0 main.py:963-969 教训）----
export type MemoryErrorCode =
  | "call_failed" // 参数/IO/用法错误
  | "empty_change" // 空变更 = 无内容可沉淀
  | "old_content_mismatch" // replace 精确命中失败（报错重试语义）
  | "index_overflow"; // 索引超硬上限（要求改写索引，不静默截断）

export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  constructor(code: MemoryErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

// ---- frontmatter（topic 正文契约：type + modified，可选层级/治理元信息，正文原文优先）----
export const MEMORY_TIERS = ["session", "rule", "preference", "candidate"] as const;
export type MemoryTier = (typeof MEMORY_TIERS)[number];
export const MEMORY_STATUSES = ["active", "paused", "revoked"] as const;
export type MemoryStatus = (typeof MEMORY_STATUSES)[number];

export interface TopicMeta {
  type: MemoryType;
  modified: string; // ISO8601
  tier?: MemoryTier;
  status?: MemoryStatus;
  source?: string;
  confirmedAt?: string;
  supersedes?: string;
}

function isMemoryType(v: unknown): v is MemoryType {
  return typeof v === "string" && (MEMORY_TYPES as readonly string[]).includes(v);
}

function isMemoryTier(v: unknown): v is MemoryTier {
  return typeof v === "string" && (MEMORY_TIERS as readonly string[]).includes(v);
}

function isMemoryStatus(v: unknown): v is MemoryStatus {
  return typeof v === "string" && (MEMORY_STATUSES as readonly string[]).includes(v);
}

function sanitizeHeaderValue(v: string): string {
  return v.replace(/[\r\n]+/g, " ").trim();
}

/** 解析 topic 文件：头部 --- 块取 key: value，其余为正文。无 frontmatter → 全文视为正文。 */
export function parseTopicDoc(raw: string): { meta: Partial<TopicMeta>; body: string } {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const rawMeta: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) rawMeta[kv[1]] = kv[2].trim();
  }
  const meta: Partial<TopicMeta> = {};
  if (rawMeta.type !== undefined) meta.type = rawMeta.type as MemoryType;
  if (rawMeta.modified !== undefined) meta.modified = rawMeta.modified;
  if (isMemoryTier(rawMeta.tier)) meta.tier = rawMeta.tier;
  if (isMemoryStatus(rawMeta.status)) meta.status = rawMeta.status;
  if (rawMeta.source !== undefined && rawMeta.source !== "") meta.source = rawMeta.source;
  if (rawMeta.confirmedAt !== undefined && rawMeta.confirmedAt !== "") meta.confirmedAt = rawMeta.confirmedAt;
  if (rawMeta.supersedes !== undefined && rawMeta.supersedes !== "") meta.supersedes = rawMeta.supersedes;
  return { meta, body: m[2] };
}

/** 渲染 topic 文件（canonical 形态；写入时系统落账 modified；可选元信息仅在非空时写入以保向后兼容）。 */
export function renderTopicDoc(meta: TopicMeta, body: string): string {
  const lines = [
    "type: " + meta.type,
    "modified: " + meta.modified,
  ];
  if (meta.tier !== undefined) lines.push("tier: " + meta.tier);
  if (meta.status !== undefined) lines.push("status: " + meta.status);
  if (meta.source !== undefined && meta.source.trim() !== "") lines.push("source: " + sanitizeHeaderValue(meta.source));
  if (meta.confirmedAt !== undefined && meta.confirmedAt.trim() !== "") lines.push("confirmedAt: " + sanitizeHeaderValue(meta.confirmedAt));
  if (meta.supersedes !== undefined && meta.supersedes.trim() !== "") lines.push("supersedes: " + sanitizeHeaderValue(meta.supersedes));
  return "---\n" + lines.join("\n") + "\n---\n" + body;
}

/** frontmatter 往返：parse(render(x)) 逐字段一致（单测断言不丢字段）。 */
export function topicDocRoundtrip(meta: TopicMeta, body: string): { meta: Partial<TopicMeta>; body: string } {
  return parseTopicDoc(renderTopicDoc(meta, body));
}

// ---- topic 校验（文件名信任边界：拒绝路径穿越/绝对路径/非法字符）----
/** topic 名的规矩**只有这一支**：`validateTopic` 抛之前问的就是它。
 *  注入器要「跳过读不动的那一份，而不是让整段注入抛」，靠的是同一个谓词——
 *  在那边再抄一遍正则就是本仓反复判死的第二个事实源。 */
export const TOPIC_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u;

export function isCompliantTopic(topic: string): boolean {
  return typeof topic === "string" && TOPIC_NAME.test(topic);
}

export function validateTopic(topic: string): string {
  if (!isCompliantTopic(topic)) {
    throw new MemoryError("call_failed", "remember: topic 必须是 1-64 位字母/数字/连字符/下划线（不含路径分隔符），收到: " + JSON.stringify(topic));
  }
  return topic;
}

// ---- 索引（MEMORY.md 一行一条；upsert 按 topic 键；摘要只允许出现在索引行）----
export function indexLine(topic: string, type: string, modified: string, firstLine: string): string {
  const digest = firstLine.replace(/\s+/g, " ").trim().slice(0, 80);
  return "- " + topic + " · " + type + " · " + modified + " · " + digest;
}

export function checkIndexLimit(projected: string): void {
  const lines = projected.split("\n").filter((l) => l.trim().length > 0).length;
  const bytes = Buffer.byteLength(projected, "utf8");
  if (lines > INDEX_MAX_LINES || bytes > INDEX_MAX_BYTES) {
    throw new MemoryError(
      "index_overflow",
      "remember: MEMORY.md 索引超硬上限（" + lines + " 行 / " + bytes + " 字节，上限 " + INDEX_MAX_LINES + " 行 / " + INDEX_MAX_BYTES + " 字节）——写入端拒绝，请改写索引：缩短/合并条目、把内容下沉到 topic 正文",
    );
  }
}

/** upsert 一条索引行（同 topic 旧行替换，新行落尾部）；返回投影后的索引全文。 */
export function upsertIndexLine(current: string, topic: string, line: string): string {
  const kept = current
    .split("\n")
    .filter((l) => l.trim().length > 0 && !l.startsWith("- " + topic + " ·"));
  kept.push(line);
  return kept.join("\n") + "\n";
}

/** 解析一条索引行回四元组（与 `indexLine` 同一份格式的**读侧**，单一事实源）。
 *  digest 是最后一段、允许自身含「·」；行不是 `- topic · type · modified · digest` 形状 → null。
 *  M7 检索（retrieval.ts）吃它当词面语料，注入侧吃它做休眠行过滤——两边都不自己再写一份切分。 */
export interface IndexEntry {
  topic: string;
  type: string;
  modified: string;
  digest: string;
}

export function parseIndexLine(line: string): IndexEntry | null {
  const m = line.match(/^- (\S{1,64}) · (\S+) · (\S+) · (.+)$/u);
  if (m === null) return null;
  return { topic: m[1]!, type: m[2]!, modified: m[3]!, digest: m[4]! };
}

/** 把整份 MEMORY.md 解析成条目列表（只收认得出的行；认不出的行留给注入面原文照印，不在这里丢）。 */
export function parseIndex(raw: string): IndexEntry[] {
  const out: IndexEntry[] = [];
  for (const line of raw.split("\n")) {
    const e = parseIndexLine(line);
    if (e !== null) out.push(e);
  }
  return out;
}

async function readIndex(dir: string): Promise<string> {
  return (await readOrNull(join(dir, MEMORY_INDEX))) ?? "";
}

// ---- 外部引用审批状态（§8.1.8 第 3 条：@path 工作区外 → 首次批准，拒绝则停用）----
export interface ExternalRefState {
  approved: string[];
  declined: string[];
}

function externalRefsPath(): string {
  return join(globalMemoryDir(), "external-refs.json");
}

/** 读取；文件缺失 = 首启无历史（正常静默）；文件存在但损坏/畸形 = 审批决议无痕蒸发
 *  （批准过的 @path 全部回到未批准、拒绝记录也丢失），必须经 onCorrupt 显式告警并继续
 *  按空态走——空态 = 无一批准，方向 fail-closed。
 *  先例：`src/routing/bandit.ts` 的 `loadBanditState`（同一族，P2 审查修过）。 */
export async function loadExternalRefState(
  onCorrupt: (reason: string) => void = (reason) => console.warn("[memory] " + reason),
): Promise<ExternalRefState> {
  const path = externalRefsPath();
  try {
    const raw = JSON.parse(await readFile(path, "utf8")) as Partial<ExternalRefState>;
    if (!Array.isArray(raw.approved) || !Array.isArray(raw.declined)) {
      throw new Error("approved/declined 字段不是数组");
    }
    // 读侧归一：旧实现只追加不撤销，盘上可能已有同一引用同时出现在两集里。
    // 方向取 fail-closed（拒绝优先）——正常流程只会先批后拒；清理后注入器不会再把
    // 用户后说的「不」当成已批准。重复项一并去掉。
    const declined = [...new Set(raw.declined)];
    const declinedSet = new Set(declined);
    const approved = [...new Set(raw.approved)].filter((r) => !declinedSet.has(r));
    return { approved, declined };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
      onCorrupt("外部引用审批状态损坏，已按空态继续（决议记录丢失，需重新确认）：" + path + "：" + (err instanceof Error ? err.message : String(err)));
    }
    return { approved: [], declined: [] };
  }
}

/** 审批决议落账（approved/declined 二选一入集）；拒绝 = 该引用此后停用（不再询问）。
 *  E9（审查 P2）：read-modify-write 全程按全局键串行 + 唯一 tmp 名——旧实现固定 .tmp 并发
 *  clobber、并发决议互相覆盖。 */
const writeChains = new Map<string, Promise<unknown>>();
function serializeOn<T>(key: string, job: () => Promise<T>): Promise<T> {
  const prev = writeChains.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(job);
  writeChains.set(key, next);
  void next.then(
    () => {
      if (writeChains.get(key) === next) writeChains.delete(key); // 无并发即回收（有界）
    },
    () => {},
  );
  return next;
}

// ---- 跨进程磁盘锁（第 1393 页台账第 1 条，P0）：serializeOn 只串进程内，
// desktop + CLI 同开时两进程各写各的索引、读-改-写互踩，静默丢一半（实测 26/50）。
// acquire 语义对齐本仓会话面既有口径，而不是托 local-backend 的「活着就抛」：
//   · src/main/session-mutation-lock.ts:22-24 明写短临界区「活着就等，死了才报人工」，
//     2s 窗口内 EEXIST 轮询 10ms；记忆写段比建会话锁长，但量级仍是秒级以内的小 IO。
//   · 总等待帽复用 WAIT_TIMEOUT_DEFAULT_MS（120s，src/agent/orchestrator-join.ts:18，
//     既有常量，不在本文件新造一个数）——「等到它放锁」是跨进程唯一不丢写的解；
//     抛错 (fail-closed) 会让 desktop+CLI 同开时一方的正常写被另一方在途的写直接拒掉，
//     用户可见报错，且重试语义要调用方自己扛。
// 锁获取顺序永远固定：进程内 serializeOn 链 → 磁盘锁。反序（先盘后链）在同进程
// 并发时会真死锁（A 拿盘锁等链、B 拿链等盘锁），serializeOnDisk 的获取因此埋在链回调内部。
function delay(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** 等待语义（见上方说明）：活人持有就轮询等到总帽；帽到仍持有 ⇒ 抛错点名锁路径。
 *  数值刻意与 WAIT_TIMEOUT_DEFAULT_MS（src/agent/orchestrator-join.ts:18，120s）同量级
 *  但**不 import 它**：该模块的静态传递闭包达 121 个文件并回指本文件
 *  （orchestrator-join → … → store），store 又是热路径上的底层模块
 *  （agent-runner 壳启动即加载）——引它等于让记忆面启动就拉整条编排链，还新造
 *  一条循环依赖（实测 memory-check 在 tool-specs 初始化期 TDZ 崩）。同量级写死并
 *  注释出处，是这里唯一的干净解；改帽先改两处并互引。 */
export const MEMORY_DISK_LOCK_WAIT_MS = 120_000;
/** owner 缺失（mkdir 成功、writeFile 未落就崩溃）的重试读窗口：短于整帽，
 *  窗口内反复读 owner，仍读不到任何 pid 才按目录 mtime 超宽限回收（判据见 acquire）。 */
const DISK_LOCK_OWNER_GRACE_MS = 2_000;
/** 轮询间隔：与 session-mutation-lock.ts 的 10ms 同量级。 */
const DISK_LOCK_POLL_MS = 10;

const diskHeld = new AsyncLocalStorage<Map<string, number>>();

function diskLockPathFor(lockKey: string): string {
  return join(lockKey, ".memory-write.lock");
}

/** owner.json 读：任何读不到/坏 JSON 都回 {}（pid 缺席 ⇒ unknown）。 */
async function readDiskLockOwner(lockPath: string): Promise<{ pid?: unknown; at?: unknown }> {
  try {
    const raw = JSON.parse(await readFile(join(lockPath, "owner.json"), "utf8")) as { pid?: unknown; at?: unknown };
    return raw !== null && typeof raw === "object" ? raw : {};
  } catch { return {}; }
}

/** 是否可回收残锁：owner pid 已死（processLiveness 三态：只有 ESRCH 判 dead），
 *  或 owner 持续缺失且锁目录 mtime 已超过宽限（持有者写 owner 前崩溃的窗口）。
 *  活人 / EPERM / unknown 一律不可回收——回收活人的临界区等于没锁。 */
async function diskLockReclaimable(lockPath: string, ownerSeenAtMs: number | null): Promise<boolean> {
  const owner = await readDiskLockOwner(lockPath);
  if (processLiveness(owner.pid) === "dead") return true;
  if (typeof owner.pid === "number") return false; // 活着（含 EPERM）：不抢
  // pid 缺席：先短等重试读 owner（持有者刚 mkdir、还没来得及 writeFile 时这里迎头读到空）
  if (ownerSeenAtMs === null) return false;
  if (Date.now() - ownerSeenAtMs < DISK_LOCK_OWNER_GRACE_MS) return false;
  // 宽限已过仍无 owner：看目录 mtime 兜底（stat 读不到则不回收，继续等到总帽抛错）
  try {
    const st = await stat(lockPath);
    return Date.now() - st.mtimeMs >= DISK_LOCK_OWNER_GRACE_MS;
  } catch { return false; }
}

/** 拿盘锁：mkdir 争锁 + owner.json 记 pid（local-backend.ts:84-99 同形状）；
 *  活人持有 ⇒ 轮询等（总帽 MEMORY_DISK_LOCK_WAIT_MS）；死 owner / 缺 owner 超宽限 ⇒
 *  回收后重试。拿到锁返回释放函数（只删自己写的那一份，owner.json 内容比对防误删）。 */
async function acquireDiskLock(lockKey: string): Promise<() => Promise<void>> {
  const lockPath = diskLockPathFor(lockKey);
  const deadline = Date.now() + MEMORY_DISK_LOCK_WAIT_MS;
  let firstSeenMissingOwnerAt: number | null = null;
  for (;;) {
    // 锁目录的父级就是被锁对象（记忆目录 / 根文件所在目录），先 ensured 再 mkdir 争锁
    await mkdir(dirname(lockPath), { recursive: true }).catch(() => undefined);
    try {
      await mkdir(lockPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const owner = await readDiskLockOwner(lockPath);
      const pidKnown = typeof owner.pid === "number";
      if (!pidKnown && firstSeenMissingOwnerAt === null) firstSeenMissingOwnerAt = Date.now();
      if (await diskLockReclaimable(lockPath, firstSeenMissingOwnerAt)) {
        await rm(lockPath, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        throw new MemoryError("call_failed", "记忆写入锁正被另一个进程占用（pid " +
          (pidKnown ? String(owner.pid) : "未知") + "）：" + lockPath + "；等它写完再试，或检查该进程是否已卡死");
      }
      await delay(DISK_LOCK_POLL_MS);
      continue;
    }
    const body = JSON.stringify({ pid: process.pid, at: Date.now() }) + "\n";
    await writeFile(join(lockPath, "owner.json"), body, { mode: 0o600 });
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      // 只删自己写的那一份：被回收后重建的锁 owner 内容已不同，不能误删别人的临界区
      const current = await readFile(join(lockPath, "owner.json"), "utf8").catch(() => null);
      if (current === body) await rm(lockPath, { recursive: true, force: true });
    };
  }
}

/** 在进程内串行链里再叠一把跨进程磁盘锁：顺序永远是
 *  「进程内链排队 → 进链后拿磁盘锁 → job → 放磁盘锁 → 出链回收」。
 *  磁盘锁的获取必须在链内（writeChains 的回收同属链尾删除，同一临界段），
 *  否则链外抢盘锁时同进程另一个 job 已进链、等盘锁，双死。
 *  同进程重入（持锁段里嵌套调同一写入口）：查 AsyncLocalStorage 的持有计数，
 *  有 ⇒ 直接在重入通道里跑 job（不二次 mkdir、不等自己）；无 ⇒ 正常拿锁并登记。
 *  owner.json 的 pid 字段也能识别同进程（pid 相同），但它在锁目录里、读它有竞态
 *  窗口（对方刚 mkdir 还没写 owner 时读到空）；ALS 在本进程内同步可信，与
 *  src/main/agent-runner.ts / src/permissions/plan-state.ts 的既有 ALS 用法一致。
 *
 *  锁落盘位置（粒度逐键对应）：目录锁锁「记忆目录」本身——锁目录建在被锁目录里
 *  （记忆目录下的 .memory-write.lock/ 目录）；文件锁（根三文件）锁「文件所在目录」——
 *  同一个锁目录名建在该目录里。过滤依据（已核 listTopics，store.ts 列举段）：
 *  它只收以 .md 结尾且不是 MEMORY_INDEX 的条目（非 noFollow 分支 readdir 后逐项
 *  按 .md 后缀过滤；noFollow 分支 withFileTypes 同样只收 .md 条目，且目录项
 *  在 `readOrNull` 处也读不到正文返回 null）。锁目录不以 `.md` 结尾 ⇒ 永远不会
 *  被当 topic；锁目录里只放 owner.json，同样不进枚举面。 */
async function serializeOnDisk<T>(chainKey: string, lockKey: string, job: () => Promise<T>): Promise<T> {
  // 同进程重入快路（必须在进链之前判）：已在持锁段内（ALS 有计数）⇒ 同一把磁盘锁
  // 已在自己手里，嵌套的 job 直接跑，不二次 mkdir、也不进 writeChains——进链会把
  // 嵌套 job 排到外层 job 之后，外层正等着这个嵌套返回值 ⇒ 自死锁（判卷实测挂死）。
  // 反序仍是铁律：从未持锁的调用永远先进程内链、再磁盘锁；重入只是跳过两层都已
  // 持有的等待，不是反序获取。
  const heldOuter = diskHeld.getStore();
  if ((heldOuter?.get(lockKey) ?? 0) > 0) {
    heldOuter!.set(lockKey, heldOuter!.get(lockKey)! + 1);
    try { return await job(); }
    finally { heldOuter!.set(lockKey, heldOuter!.get(lockKey)! - 1); }
  }
  return await serializeOn(chainKey, async () => {
    const release = await acquireDiskLock(lockKey);
    const next = new Map(heldOuter ?? []);
    next.set(lockKey, (next.get(lockKey) ?? 0) + 1);
    try {
      return await diskHeld.run(next, job);
    } finally {
      await release();
    }
  });
}

/** 一条决议是**互斥**的：后一次决议撤销前一次，同一引用不许同时出现在两集里。
 *  旧实现只往对应集合追加、不撤销另一边 ⇒ 先批后拒时 `approved` 与 `declined` 并存，
 *  而注入器先看 `approved` ⇒ 用户后说的「不」被静默忽略（数据面还留下两条相反记录）。
 *  纯函数：调用方拿旧状态，返回新状态，方便判卷与突变锚点单独钉这一格。 */
export function withExternalRefDecision(state: ExternalRefState, ref: string, approved: boolean): ExternalRefState {
  const approvedList = state.approved.filter((r) => r !== ref);
  const declinedList = state.declined.filter((r) => r !== ref);
  if (approved) approvedList.push(ref);
  else declinedList.push(ref);
  return { approved: approvedList, declined: declinedList };
}

// ---- 进程内只读缓存（stat 指纹 + 写代际双保险；写/CAS 路径一律直读磁盘）----
interface FileStatSig {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
}
interface CachedTextEntry {
  sig: FileStatSig;
  version: number;
  text: string;
}
interface CachedTopicEntry {
  sig: FileStatSig;
  version: number;
  entry: TopicEntry;
  meta: Partial<TopicMeta>;
  body: string;
}
interface CachedStatsEntry {
  sig: FileStatSig;
  version: number;
  stats: Record<string, MemoryStat>;
}

const TEXT_CACHE_MAX_ENTRIES = 128;
const TEXT_CACHE_MAX_BYTES = 256 * 1024;
const TOPIC_CACHE_MAX_ENTRIES = 512;
const TOPIC_CACHE_MAX_BYTES = 256 * 1024;
const STATS_CACHE_MAX_ENTRIES = 64;

/** 每次经本模块落盘/删除都递增：即使同一毫秒、同字节数覆写（或 macOS `/var`↔`/private/var` 别名）也不会命中旧缓存。 */
let mutationVersion = 0;
function bumpMutationVersion(): void {
  mutationVersion += 1;
}

const textFileCache = new Map<string, CachedTextEntry>();
const topicFileCache = new Map<string, CachedTopicEntry>();
const statsFileCache = new Map<string, CachedStatsEntry>();

function sigMatches(a: FileStatSig, b: FileStatSig): boolean {
  return a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.size === b.size && a.ino === b.ino;
}

function setBoundedCache<V>(map: Map<string, V>, key: string, value: V, maxEntries: number): void {
  map.delete(key);
  if (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function cloneStatsMap(src: Record<string, MemoryStat>): Record<string, MemoryStat> {
  const out: Record<string, MemoryStat> = {};
  for (const [topic, s] of Object.entries(src)) out[topic] = { ...s };
  return out;
}

async function statRegularFile(absPath: string): Promise<FileStatSig | null> {
  try {
    const st = await stat(absPath);
    if (!st.isFile()) return null;
    return { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino };
  } catch {
    return null;
  }
}

async function readCachedText(path: string): Promise<string | null> {
  const key = resolve(path);
  const v = mutationVersion;
  const sig = await statRegularFile(key);
  if (sig === null) {
    textFileCache.delete(key);
    return null;
  }
  const cached = textFileCache.get(key);
  if (cached !== undefined && cached.version === v && sigMatches(cached.sig, sig)) {
    textFileCache.delete(key);
    textFileCache.set(key, cached);
    return cached.text;
  }
  const text = await readOrNull(key);
  if (text === null) {
    textFileCache.delete(key);
    return null;
  }
  if (v === mutationVersion && sig.size <= TEXT_CACHE_MAX_BYTES) {
    setBoundedCache(textFileCache, key, { sig, version: v, text }, TEXT_CACHE_MAX_ENTRIES);
  } else {
    textFileCache.delete(key);
  }
  return text;
}

async function readCachedTopic(path: string, topic: string): Promise<CachedTopicEntry | null> {
  const key = resolve(path);
  const v = mutationVersion;
  const sig = await statRegularFile(key);
  if (sig === null) {
    topicFileCache.delete(key);
    return null;
  }
  const cached = topicFileCache.get(key);
  if (cached !== undefined && cached.version === v && sigMatches(cached.sig, sig) && cached.entry.topic === topic) {
    topicFileCache.delete(key);
    topicFileCache.set(key, cached);
    return cached;
  }
  const raw = await readOrNull(key);
  if (raw === null) {
    topicFileCache.delete(key);
    return null;
  }
  const { meta, body } = parseTopicDoc(raw);
  const entry: TopicEntry = {
    topic,
    type: meta.type ?? "unknown",
    modified: meta.modified ?? "",
    bytes: Buffer.byteLength(raw, "utf8"),
    ...(meta.tier !== undefined ? { tier: meta.tier } : {}),
    ...(meta.status !== undefined ? { status: meta.status } : {}),
    ...(meta.source !== undefined ? { source: meta.source } : {}),
    ...(meta.confirmedAt !== undefined ? { confirmedAt: meta.confirmedAt } : {}),
    ...(meta.supersedes !== undefined ? { supersedes: meta.supersedes } : {}),
  };
  const next: CachedTopicEntry = { sig, version: v, entry, meta, body };
  if (v === mutationVersion && sig.size <= TOPIC_CACHE_MAX_BYTES) {
    setBoundedCache(topicFileCache, key, next, TOPIC_CACHE_MAX_ENTRIES);
  } else {
    topicFileCache.delete(key);
  }
  return next;
}

export async function saveExternalRefDecision(ref: string, approved: boolean): Promise<void> {
  return await serializeOnDisk("external-refs", dirname(externalRefsPath()), async () => {
    const state = await loadExternalRefState();
    await writeFileAtomic(externalRefsPath(), JSON.stringify(withExternalRefDecision(state, ref, approved), null, 2));
    bumpMutationVersion();
  });
}

// ---- 写路径（remember 唯一写入口的底层）----

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

async function readOrNull(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

/** 追加根文件（日志型：DECISIONS）。
 *  E9（审查 P2）：追加走 appendFile（O_APPEND 单写）——旧实现 read-modify-write 整文件重写，
 *  并发追加互相覆盖（后写者带着旧全文，先写者的条目被抹掉）。分隔换行只看文件末字节。 */
export async function appendRootFile(workspace: string, kind: keyof typeof ROOT_FILES, content: string): Promise<void> {
  const path = await projectMemoryWritePath(workspace, rootFilePath(workspace, kind));
  // E9 收口（审查 S2-14）：末字节探测与 appendFile 是两步，两个并发 remember（交互 run +
  // 定时 unattended run 同工作区）会读到同一个旧末字节 => 都判「无需补换行」=> 条目粘成
  // 一行，"## " 分块解析被破坏。整段按文件路径串行（与 writeTopic 按 dir 串行同口径）。
  await serializeOnDisk(path, dirname(path), async () => {
    await ensureDir(dirname(path));
    const fh = await open(
      path,
      constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      let prefix = "";
      const st = await fh.stat();
      if (st.size > 0) {
        const buf = Buffer.alloc(1);
        await fh.read(buf, 0, 1, st.size - 1);
        if (buf[0] !== 0x0a) prefix = "\n";
      }
      await fh.writeFile(prefix + content, "utf8");
      bumpMutationVersion();
    } finally {
      await fh.close();
    }
  });
}

/* 整写根文件的**无条件**版本已被删除（2026-10-19）：
 * 它与 appendRootFile 抢同一个文件时**不拿锁**，整写那一份会把追加那笔静默盖掉，
 * 而两边都回执"已写入"。现在只有一条写路：`replaceRootFileIfMatches`（读-判-写整段在锁里，
 * 判据过期就拒），并发追加与替换**两笔都在**——替换要么被拒（内容已变），要么排在追加之后。 */


/** DECISIONS 追加一个决策条目（追加式日志；修订 = 新条目「取代 <旧条引用>」，旧条保留）。 */
export async function appendDecisionEntry(workspace: string, content: string, nowISO: string): Promise<void> {
  await appendRootFile(workspace, "decision", "## " + nowISO + "\n" + content.trim() + "\n");
}

const ROOT_META_COMMENT_RE = /^<!--\s*memory-meta:\s*([^\n]*?)\s*-->\n?/gm;

export function parseRootFileMeta(raw: string): { status?: MemoryStatus; source?: string; confirmedAt?: string; supersedes?: string } {
  const m = raw.match(/<!--\s*memory-meta:\s*([^\n]*?)\s*-->/);
  if (!m) return {};
  const out: { status?: MemoryStatus; source?: string; confirmedAt?: string; supersedes?: string } = {};
  for (const token of m[1]!.split(/\s+/)) {
    const eq = token.indexOf("=");
    if (eq <= 0) continue;
    const k = token.slice(0, eq);
    const v = token.slice(eq + 1);
    if (k === "status" && isMemoryStatus(v)) out.status = v;
    else if (k === "source" && v !== "") out.source = v;
    else if (k === "confirmedAt" && v !== "") out.confirmedAt = v;
    else if (k === "supersedes" && v !== "") out.supersedes = v;
  }
  return out;
}

export function stripRootMetaComments(raw: string): string {
  return raw.replace(ROOT_META_COMMENT_RE, "");
}

export interface DecisionBlock {
  index: number;
  heading: string;
  body: string;
  raw: string;
  status: MemoryStatus | "superseded";
  supersedes: number[];
}

export function parseDecisionBlocks(raw: string): DecisionBlock[] {
  const parts = raw.split(/^## /m).slice(1);
  const blocks: DecisionBlock[] = parts.map((chunk, index) => {
    const trimmed = chunk.trimEnd();
    const nl = trimmed.indexOf("\n");
    const heading = nl === -1 ? trimmed : trimmed.slice(0, nl);
    const body = nl === -1 ? "" : trimmed.slice(nl + 1);
    let status: MemoryStatus | "superseded" = "active";
    if (/\bstatus:(paused)\b/i.test(heading) || /\[PAUSED\]/i.test(heading)) status = "paused";
    else if (/\bstatus:(revoked)\b/i.test(heading) || /\[REVOKED\]/i.test(heading)) status = "revoked";
    else if (/\bstatus:(superseded)\b/i.test(heading) || /\[SUPERSEDED\]/i.test(heading)) status = "superseded";
    const supersedes: number[] = [];
    const supMatch = heading.match(/\bsupersedes:([^\]\s|]+)/);
    if (supMatch) {
      for (const item of supMatch[1]!.split(",")) {
        const idxMatch = item.match(/^idx:(\d+)$/);
        if (idxMatch) supersedes.push(Number(idxMatch[1]));
      }
    }
    return { index, heading, body, raw: "## " + trimmed, status, supersedes };
  });
  const supersededSet = new Set<number>();
  for (const b of blocks) {
    if (b.status === "paused" || b.status === "revoked") continue;
    for (const idx of b.supersedes) supersededSet.add(idx);
  }
  for (const b of blocks) {
    if (supersededSet.has(b.index) && b.status === "active") b.status = "superseded";
  }
  return blocks;
}

/** 最近 N 条决策条目（注入用；条目以 "## " 行为界）。 */
export function recentDecisionEntries(raw: string, n: number): string[] {
  const blocks = raw.split(/^## /m).slice(1).map((b) => "## " + b.trimEnd());
  return blocks.slice(-n);
}

/** 最近 N 条有效（非暂停/非撤销/未被取代）决策条目。 */
export function activeDecisionEntries(raw: string, n: number): string[] {
  return parseDecisionBlocks(raw)
    .filter((b) => b.status === "active")
    .map((b) => b.raw)
    .slice(-n);
}

/** 覆盖/取代根文件（architecture / preference）：原子覆写为权威规则并记录元信息头。 */
export async function overrideRootFile(
  workspace: string,
  kind: "architecture" | "preference",
  content: string,
  nowISO: string,
): Promise<{ superseded: string | null }> {
  const path = await projectMemoryWritePath(workspace, rootFilePath(workspace, kind));
  return await serializeOnDisk(path, dirname(path), async () => {
    const current = await readOrNull(path);
    const prevText = current ? stripRootMetaComments(current).trim() : "";
    const supersededHash = prevText
      ? createHash("sha256").update(prevText, "utf8").digest("hex").slice(0, 12)
      : null;
    const metaHeader =
      "<!-- memory-meta: status=active source=user_override confirmedAt=" +
      nowISO +
      (supersededHash !== null ? " supersedes=" + supersededHash : "") +
      " -->\n";
    await ensureDir(dirname(path));
    await writeFileAtomic(path, metaHeader + content.trimEnd() + "\n");
    bumpMutationVersion();
    return { superseded: supersededHash };
  });
}

/** DECISIONS 显式覆盖条目：追加结构化 [OVERRIDE | status:active | source:user_override] 并标记被取代的旧条目。 */
export async function appendDecisionOverride(
  workspace: string,
  content: string,
  nowISO: string,
  oldContent: string,
): Promise<{ supersededIndices: number[] }> {
  const path = await projectMemoryWritePath(workspace, rootFilePath(workspace, "decision"));
  return await serializeOnDisk(path, dirname(path), async () => {
    await ensureDir(dirname(path));
    const current = (await readOrNull(path)) ?? "";
    const target = oldContent.trim();
    if (target === "") {
      throw new MemoryError("call_failed", "remember: decision override 的 old_content 不能为空");
    }
    const active = parseDecisionBlocks(current).filter((b) => b.status === "active");
    const hits = active.filter((b) => b.body.trim() === target);
    if (hits.length === 0) {
      throw new MemoryError("old_content_mismatch", "remember: old_content 未精确匹配任何有效决策正文（decision override 报错重试语义）");
    }
    if (hits.length > 1) {
      throw new MemoryError(
        "old_content_mismatch",
        "remember: old_content 匹配到多条有效决策（idx:" + hits.map((b) => String(b.index)).join(",idx:") + "），无法唯一取代；请先处理重复条目后重试",
      );
    }
    const matched = hits.map((b) => b.index);
    const supPart = " | supersedes:idx:" + String(matched[0]!);
    const entry = "## " + nowISO + " [OVERRIDE | status:active | source:user_override" + supPart + "]\n" + content.trim() + "\n";
    const fh = await open(
      path,
      constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
    try {
      let prefix = "";
      const st = await fh.stat();
      if (st.size > 0) {
        const buf = Buffer.alloc(1);
        await fh.read(buf, 0, 1, st.size - 1);
        if (buf[0] !== 0x0a) prefix = "\n";
      }
      await fh.writeFile(prefix + entry, "utf8");
      bumpMutationVersion();
    } finally {
      await fh.close();
    }
    return { supersededIndices: matched };
  });
}

/** 写 topic 文件（frontmatter 系统落账 modified）+ 索引 upsert。
 *  索引硬上限在写盘前检查：投影超限 → index_overflow，topic 与索引都不写（不静默截断）。
 *  E9（审查 P2）：读索引→upsert→写索引全程按目录键串行，索引写走原子替换（tmp+rename）——
 *  旧实现索引直写，与 topic 文件可不同步、并发写互相 clobber。 */
export type TopicExtraMeta = Partial<Omit<TopicMeta, "type" | "modified">>;

function mergeExtraMeta(
  prev: Partial<TopicMeta> | undefined,
  extra: TopicExtraMeta | undefined,
): TopicExtraMeta {
  const out: TopicExtraMeta = {};
  const tier = extra?.tier ?? prev?.tier;
  const status = extra?.status ?? prev?.status;
  const source = extra?.source ?? prev?.source;
  const confirmedAt = extra?.confirmedAt ?? prev?.confirmedAt;
  const supersedes = extra?.supersedes ?? prev?.supersedes;
  if (tier !== undefined) out.tier = tier;
  if (status !== undefined) out.status = status;
  if (source !== undefined) out.source = source;
  if (confirmedAt !== undefined) out.confirmedAt = confirmedAt;
  if (supersedes !== undefined) out.supersedes = supersedes;
  return out;
}

export async function writeTopic(
  dir: string,
  topic: string,
  type: MemoryType,
  body: string,
  nowISO: string,
  extraMeta?: TopicExtraMeta,
): Promise<{ bytes: number }> {
  validateTopic(topic);
  return await serializeOnDisk(dir, dir, async () => {
    const firstLine = (body.split("\n")[0] ?? "").trim();
    const projected = upsertIndexLine(await readIndex(dir), topic, indexLine(topic, type, nowISO, firstLine));
    checkIndexLimit(projected);
    await ensureDir(dir);
    const doc = renderTopicDoc({ type, modified: nowISO, ...mergeExtraMeta(undefined, extraMeta) }, body);
    await writeFileAtomic(join(dir, topic + ".md"), doc);
    bumpMutationVersion();
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected);
    bumpMutationVersion();
    return { bytes: Buffer.byteLength(doc, "utf8") };
  });
}

/** 追加一节到 topic（读-改-写**全程在锁里**）。
 *
 *  **为什么需要这一支**（2026-10-19 独立评审追出的 MEDIUM-HIGH）：`writeTopic` 拿的是**目录锁**
 *  （`serializeOn(dir, …)`），而追加形态的"读旧正文 → 拼新正文 → 写"原本**读在锁外**
 *  （`remember.ts` 先 `readTopicBody` 再 `writeTopic`）⇒ 两个并发追加都读到同一份旧正文，
 *  第二个写把第一个**整个盖掉**（两笔都回执"已写入"）。实测：并发追加 FROM-A / FROM-B ⇒
 *  盘上只剩 FROM-B。`writeTopic` 的锁只护住了"写"那一段，护不住"读-改-写"这一整段。
 *
 *  形状：把读-改-写搬进 store，由**持有锁的那一层**做（调用方不该知道有锁这件事——
 *  抄第二份锁/第二份读改写就是新的漏口）。`writeTopic` 的索引 upsert 也在同一把锁里，
 *  追加与索引不会不同步。 */
export async function appendTopic(
  dir: string,
  topic: string,
  type: MemoryType,
  text: string,
  nowISO: string,
  extraMeta?: TopicExtraMeta,
): Promise<{ bytes: number }> {
  validateTopic(topic);
  return await serializeOnDisk(dir, dir, async () => {
    const prevRaw = await readOrNull(join(dir, topic + ".md"));
    const prevDoc = prevRaw === null ? null : parseTopicDoc(prevRaw);
    const prev = prevDoc?.body ?? null;
    const body = prev === null ? text : prev.replace(/\n+$/, "") + "\n\n" + text;
    const firstLine = (body.split("\n")[0] ?? "").trim();
    const projected = upsertIndexLine(await readIndex(dir), topic, indexLine(topic, type, nowISO, firstLine));
    checkIndexLimit(projected);
    await ensureDir(dir);
    const doc = renderTopicDoc({ type, modified: nowISO, ...mergeExtraMeta(prevDoc?.meta, extraMeta) }, body);
    await writeFileAtomic(join(dir, topic + ".md"), doc);
    bumpMutationVersion();
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected);
    bumpMutationVersion();
    return { bytes: Buffer.byteLength(doc, "utf8") };
  });
}

/** 根三文件的**比较-替换**（CAS）：`expected` 必须逐字等于当前内容才改写。
 *
 *  **为什么 CAS 必须整段在锁里**（2026-10-19 独立评审追出的 MEDIUM-HIGH）：
 *  旧形状是"先读出来比一比、隔一会儿再整写"——判据与写**不在同一段临界区**⇒ 并发追加夹在
 *  中间时，CAS 判据已经过期（它比的是追加之前的内容），追加那笔被静默盖掉，
 *  而它回执的是"已写入"。实测：并发 `appendRootFile` + `replaceRootFile` ⇒ 盘上只剩整写那份。
 *  ⇒ 读、判、写三步放进**同一把路径锁**（与 appendRootFile 同一把），CAS 才是 CAS。
 *
 *  返回 `matched=false` 时**一个字节都没写**（由调用方报 old_content_mismatch）。 */
export async function replaceRootFileIfMatches(
  workspace: string,
  kind: keyof typeof ROOT_FILES,
  expected: string,
  content: string,
): Promise<{ matched: boolean; current: string | null }> {
  const path = await projectMemoryWritePath(workspace, rootFilePath(workspace, kind));
  return await serializeOnDisk(path, dirname(path), async () => {
    const current = await readOrNull(path);
    if (current === null || current !== expected) return { matched: false, current };
    await ensureDir(dirname(path));
    await writeFileAtomic(path, content);
    bumpMutationVersion();
    return { matched: true, current };
  });
}

/** topic 的**比较-替换**（CAS）：同上，锁键是**目录**（索引 upsert 要在同一段里）。
 *  索引与 topic 文件不同步是另一类坏（同 E9 的旧账），所以这里不另开一把锁。 */
export async function replaceTopicIfMatches(
  dir: string,
  topic: string,
  type: MemoryType,
  expected: string,
  body: string,
  nowISO: string,
  extraMeta?: TopicExtraMeta,
): Promise<{ matched: boolean; current: string | null }> {
  validateTopic(topic);
  return await serializeOnDisk(dir, dir, async () => {
    const current = await readTopicBody(dir, topic);
    if (current === null || current !== expected) return { matched: false, current };
    const prevRaw = await readOrNull(join(dir, topic + ".md"));
    const prevMeta = prevRaw === null ? undefined : parseTopicDoc(prevRaw).meta;
    const firstLine = (body.split("\n")[0] ?? "").trim();
    const projected = upsertIndexLine(await readIndex(dir), topic, indexLine(topic, type, nowISO, firstLine));
    checkIndexLimit(projected);
    await ensureDir(dir);
    const doc = renderTopicDoc({ type, modified: nowISO, ...mergeExtraMeta(prevMeta, extraMeta) }, body);
    await writeFileAtomic(join(dir, topic + ".md"), doc);
    bumpMutationVersion();
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected);
    bumpMutationVersion();
    return { matched: true, current };
  });
}

/** 显式覆盖/取代 topic（无需 old_content；记录 source=user_override、confirmedAt、status=active、supersedes）。 */
export async function overrideTopic(
  dir: string,
  topic: string,
  type: MemoryType,
  body: string,
  nowISO: string,
  extraMeta?: TopicExtraMeta,
): Promise<{ bytes: number; superseded: string | null }> {
  validateTopic(topic);
  return await serializeOnDisk(dir, dir, async () => {
    const prevRaw = await readOrNull(join(dir, topic + ".md"));
    const prevBody = prevRaw === null ? null : parseTopicDoc(prevRaw).body.replace(/\s+/gu, " ").trim().slice(0, 120);
    const supersedes = extraMeta?.supersedes ?? (prevBody !== null && prevBody !== "" ? prevBody : undefined);
    const meta: TopicMeta = {
      type,
      modified: nowISO,
      tier: extraMeta?.tier ?? (type === "user" ? "preference" : "rule"),
      status: extraMeta?.status ?? "active",
      source: extraMeta?.source ?? "user_override",
      confirmedAt: extraMeta?.confirmedAt ?? nowISO,
      ...(supersedes !== undefined ? { supersedes } : {}),
    };
    const firstLine = (body.split("\n")[0] ?? "").trim();
    const projected = upsertIndexLine(await readIndex(dir), topic, indexLine(topic, type, nowISO, firstLine));
    checkIndexLimit(projected);
    await ensureDir(dir);
    const doc = renderTopicDoc(meta, body);
    await writeFileAtomic(join(dir, topic + ".md"), doc);
    bumpMutationVersion();
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected);
    bumpMutationVersion();
    return { bytes: Buffer.byteLength(doc, "utf8"), superseded: supersedes ?? null };
  });
}

/** 读 topic 正文（不含 frontmatter）。 */
export async function readTopicBody(dir: string, topic: string): Promise<string | null> {
  const safe = validateTopic(topic);
  const cached = await readCachedTopic(join(dir, safe + ".md"), safe);
  return cached === null ? null : cached.body;
}

/** 读 topic 元信息（frontmatter）。 */
export async function readTopicMeta(dir: string, topic: string): Promise<Partial<TopicMeta> | null> {
  const safe = validateTopic(topic);
  const cached = await readCachedTopic(join(dir, safe + ".md"), safe);
  return cached === null ? null : { ...cached.meta };
}

/** 设置 topic 状态（active / paused / revoked；目录锁内原子更新，保留正文与索引）。 */
export async function setTopicStatus(dir: string, topic: string, status: MemoryStatus): Promise<boolean> {
  validateTopic(topic);
  return await serializeOnDisk(dir, dir, async () => {
    const path = join(dir, topic + ".md");
    const raw = await readOrNull(path);
    if (raw === null) return false;
    const { meta, body } = parseTopicDoc(raw);
    const type: MemoryType = isMemoryType(meta.type) ? meta.type : "project";
    const modified = new Date().toISOString();
    const doc = renderTopicDoc(
      {
        type,
        modified,
        ...(meta.tier !== undefined ? { tier: meta.tier } : {}),
        status,
        ...(meta.source !== undefined ? { source: meta.source } : {}),
        ...(meta.confirmedAt !== undefined ? { confirmedAt: meta.confirmedAt } : {}),
        ...(meta.supersedes !== undefined ? { supersedes: meta.supersedes } : {}),
      },
      body,
    );
    await writeFileAtomic(path, doc);
    bumpMutationVersion();
    return true;
  });
}

// ---- 列举（记忆面板 / getState 快照；只读）----
export interface TopicEntry {
  topic: string;
  type: string;
  modified: string;
  bytes: number;
  tier?: MemoryTier;
  status?: MemoryStatus;
  source?: string;
  confirmedAt?: string;
  supersedes?: string;
}

/** 列举 topic 元信息并同步返回已解析正文（供注入器同轮复用，避免重复 stat/读盘）。 */
export async function loadTopicsWithBodies(dir: string): Promise<{ topics: TopicEntry[]; bodies: Map<string, string> }> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { topics: [], bodies: new Map() };
  }
  const mdNames = names.filter((name) => name.endsWith(".md") && name !== MEMORY_INDEX);
  const out: TopicEntry[] = [];
  const bodies = new Map<string, string>();
  const BATCH_SIZE = 24;
  for (let i = 0; i < mdNames.length; i += BATCH_SIZE) {
    const batch = mdNames.slice(i, i + BATCH_SIZE);
    const items = await Promise.all(
      batch.map(async (name): Promise<CachedTopicEntry | null> => {
        return await readCachedTopic(join(dir, name), name.slice(0, -3));
      }),
    );
    for (const item of items) {
      if (item === null) continue;
      out.push({ ...item.entry });
      bodies.set(item.entry.topic, item.body);
    }
  }
  out.sort((a, b) => a.topic.localeCompare(b.topic));
  return { topics: out, bodies };
}

export async function listTopics(dir: string): Promise<TopicEntry[]> {
  return (await loadTopicsWithBodies(dir)).topics;
}

export async function readTextOrNull(path: string): Promise<string | null> {
  return readCachedText(path);
}

/** 删除 topic（用户经记忆面板的专属删除权；模型无删除操作）。返回是否确有文件被删。 */
export async function deleteTopic(dir: string, topic: string): Promise<boolean> {
  validateTopic(topic);
  const path = join(dir, topic + ".md");
  // 审查 S2-11：必须与 writeTopic 同锁（dir 键）串行，索引走 tmp+rename。旧实现不在锁内
  // 且直写：并发 writeTopic 刚 rename 的新索引会被这里的旧全文覆盖（topic 文件在、
  // MEMORY.md 行丢 = 注入器与面板看不见），直写还可能被读到半截索引。
  return await serializeOnDisk(dir, dir, async () => {
    try {
      await unlink(path);
      bumpMutationVersion();
    } catch {
      return false;
    }
    const cur = await readIndex(dir);
    const kept = cur.split("\n").filter((l) => l.trim().length > 0 && !l.startsWith("- " + topic + " ·"));
    await writeFileAtomic(join(dir, MEMORY_INDEX), kept.length > 0 ? kept.join("\n") + "\n" : "");
    bumpMutationVersion();
    return true;
  });
}

// ---- M7 强度账本（memory-stats.json；算术在 strength.ts，这里只有布局与 IO）----
// 与索引/正文不同，这份文件是**harness 自己的缓存**，不是用户可见资产（记忆面板不列它）：
// · 坏了 → 按空账继续（强度全是缺省值 = 行为回到「无强度模型」，不会更坏）——所以走
//   onCorrupt 告警 + 空态，而不是像 index 那样抛 ECORRUPT；
// · 与 topic 写入**松耦合**：writeTopic 不动它（新条目首次命中或首次巩固时建账），
//   已删 topic 的陈账在巩固 pass 里清（有界：entries 数 ≤ 2× 现存 topic 数）。
export const MEMORY_STATS_FILE = "memory-stats.json";

export interface MemoryStatsFile {
  version: 1;
  entries: Record<string, MemoryStat>;
}

export async function readStats(
  dir: string,
  onCorrupt: (reason: string) => void = (reason) => console.warn("[memory] " + reason),
): Promise<Record<string, MemoryStat>> {
  const filePath = join(dir, MEMORY_STATS_FILE);
  const key = resolve(filePath);
  const v = mutationVersion;
  const sig = await statRegularFile(key);
  if (sig === null) {
    statsFileCache.delete(key);
    return {}; // 首启无账：正常静默
  }
  const cached = statsFileCache.get(key);
  if (cached !== undefined && cached.version === v && sigMatches(cached.sig, sig)) {
    statsFileCache.delete(key);
    statsFileCache.set(key, cached);
    return cloneStatsMap(cached.stats);
  }
  let raw: string | null;
  try {
    raw = await readFile(key, "utf8");
  } catch {
    statsFileCache.delete(key);
    return {}; // 首启无账：正常静默
  }
  try {
    const parsed = JSON.parse(raw) as Partial<MemoryStatsFile>;
    if (parsed === null || typeof parsed !== "object" || parsed.version !== 1 || typeof parsed.entries !== "object" || parsed.entries === null || Array.isArray(parsed.entries)) {
      throw new Error("version/entries 字段形状不对");
    }
    const out: Record<string, MemoryStat> = {};
    for (const [topic, s] of Object.entries(parsed.entries)) {
      if (typeof s?.hits === "number" && typeof s.lastRetrieved === "string" && typeof s.strength === "number") {
        out[topic] = { topic, hits: s.hits, lastRetrieved: s.lastRetrieved, strength: s.strength, ...(s.dormant === true ? { dormant: true } : {}) };
      }
    }
    if (v === mutationVersion && sig.size <= TEXT_CACHE_MAX_BYTES) {
      setBoundedCache(statsFileCache, key, { sig, version: v, stats: cloneStatsMap(out) }, STATS_CACHE_MAX_ENTRIES);
    } else {
      statsFileCache.delete(key);
    }
    return out;
  } catch (err) {
    statsFileCache.delete(key);
    onCorrupt("强度账本损坏，已按空账继续（命中计数丢失，强度回到缺省；记忆正文不受影响）：" + filePath + "：" + (err instanceof Error ? err.message : String(err)));
    return {};
  }
}

/** 落账（与 writeTopic 同一把 dir 锁 + 原子替换；schema 恒 version 1）。 */
export async function writeStats(dir: string, entries: Record<string, MemoryStat>): Promise<void> {
  return await serializeOnDisk(dir, dir, async () => {
    const file: MemoryStatsFile = { version: 1, entries };
    await writeFileAtomic(join(dir, MEMORY_STATS_FILE), JSON.stringify(file, null, 2));
    bumpMutationVersion();
  });
}

/** 锁内的读-改-写（命中落账与巩固共用这一支）：整段在 dir 锁里，读到的账与写回的账之间
 *  不会有并发更新被夹掉——分头「readStats → 改 → writeStats」的话，两笔并发落账会互相
 *  覆盖（后写者带着旧账，先写者的命中丢失），与 appendTopic 当年那个漏口同构。
 *  mutate 返回 `next === null` ⇒ 一个字节都不写（纯读会话不 touch 盘）。 */
export async function updateStats<T>(
  dir: string,
  mutate: (stats: Record<string, MemoryStat>) => Promise<{ value: T; next: Record<string, MemoryStat> | null }>,
): Promise<T> {
  return await serializeOnDisk(dir, dir, async () => {
    const stats = await readStats(dir);
    const { value, next } = await mutate(stats);
    if (next !== null) {
      const file: MemoryStatsFile = { version: 1, entries: next };
      await writeFileAtomic(join(dir, MEMORY_STATS_FILE), JSON.stringify(file, null, 2));
      bumpMutationVersion();
    }
    return value;
  });
}
