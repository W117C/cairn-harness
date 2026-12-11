// M2d 记忆两层存储（§8.1.3 定稿）：项目层 .agent/{ARCHITECTURE.md,DECISIONS.md,preferences.md,memory/}，
// 全局层 <appData>/memory/（可配：M2D_MEMORY_HOME / initMemoryHome，测试用临时目录）。
// 读写是纯 fs 语义：frontmatter 解析往返不丢字段、modified 写入落账、索引 upsert、索引硬上限写入端拒绝。
// 本模块是唯一知道记忆文件布局的地方；remember 工具与注入器都经它读写（写入口收敛 §8.1.8 第 4 条）。
import { constants, realpathSync } from "node:fs";
import { mkdir, open, readFile, readdir, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import { AsyncLocalStorage } from "node:async_hooks";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { projectAgentPath } from "../../app-data";
import { writeFileAtomic } from "../../atomic-write";
import { processLiveness } from "../../process-liveness";
import { resolveDeepest } from "../../tools/base";
import { isValidMemberId, memberMemoryDir } from "./scope";
import { WAKE_STRENGTH, type MemoryStat } from "./strength.js";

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

/** electron 壳启动时注入 userData/memory；headless 用 M2D_MEMORY_HOME 或缺省家目录。 */
export function initMemoryHome(dir: string): void {
  memoryHomeOverride = dir;
}

export function globalMemoryDir(): string {
  if (process.env.M2D_MEMORY_HOME) return process.env.M2D_MEMORY_HOME;
  if (memoryHomeOverride) return memoryHomeOverride;
  return join(homedir(), ".config", "cairn", "memory");
}

/** 工作区路径的**规范形**（只用于拼记忆目录与进程内锁键）。
 *
 *  为什么需要（2026-12-11，mem 审计）：`serializeOn` 的锁键是目录**字符串**，而记忆目录有两个生产入口，
 *  一个归一一个不归一：
 *   · `projectMemoryDir(workspace)` → `projectAgentPath(workspace, "memory")`（不 realpath）；
 *   · `projectMemoryWriteDir(workspace)` → 先 `realpath(workspace)` 再拼。
 *  工作区是软链时两者给出 `/var/.../ws/.agent/memory` 与 `/private/var/.../ws/.agent/memory` ⇒ **两把锁**
 *  ⇒ 同进程内的写不再串行。实测（30 轮并发 `writeTopic`，两种拼法各一半）：**30 轮各丢一行索引**；
 *  对照（同一字符串拼法）：0 丢。macOS 上工作区落在 /tmp、/var 下或用软链路径打开就成立，丢失是静默的。
 *
 *  只缓存**成功**的 realpath：工作区还不存在时退回 resolve，且不写缓存（否则先建目录再写会拿到旧形态）。
 *  缓存有界（256 条，满了整表清空）——键是工作区路径，一个会话里只有个位数个。 */
const WORKSPACE_CANONICAL_CACHE = new Map<string, string>();

function canonicalLockKey(dir: string): string {
  const key = resolve(dir);
  const hit = WORKSPACE_CANONICAL_CACHE.get(key);
  if (hit !== undefined) return hit;
  // 从字面路径往上找到**第一段存在的祖先**再 realpath：写入那一刻目标文件/目录可能还不存在，
  // 但对不出软链的前缀一定存在（工作区本身）。
  const tail: string[] = [];
  let probe = key;
  let resolved: string | null = null;
  for (let i = 0; i < 8; i++) {
    try {
      resolved = join(realpathSync(probe), ...tail.slice().reverse());
      break;
    } catch {
      tail.push(basename(probe));
      const parent = dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
  }
  const out = resolved ?? key;
  if (WORKSPACE_CANONICAL_CACHE.size >= 256) WORKSPACE_CANONICAL_CACHE.clear();
  WORKSPACE_CANONICAL_CACHE.set(key, out);
  return out;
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

/** Resolve a member write directory without allowing traversal or symlink redirection. */
export async function memberMemoryWriteDir(memoryHome: string, memberId: string, memoryGeneration: string): Promise<string> {
  const root = await realpath(memoryHome).catch(() => resolve(memoryHome));
  const expected = resolve(memberMemoryDir(root, memberId, memoryGeneration));
  const rel = relative(join(root, "members", memberId), expected);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) {
    throw new MemoryError("call_failed", "成员记忆目录越界");
  }
  let deepest: string;
  try {
    deepest = await resolveDeepest(expected, "memory");
  } catch {
    throw new MemoryError("call_failed", "成员记忆不能通过符号链接访问");
  }
  if (deepest !== expected) {
    throw new MemoryError("call_failed", "成员记忆不能通过符号链接访问");
  }
  return expected;
}

export interface MemoryIOOptions {
  guard?: () => Promise<void>;
  noFollow?: boolean;
  onCorrupt?: (reason: string) => void;
  // Node exposes no openat-style directory-handle-relative IO. These guards detect static
  // ancestor symlinks and revalidate around Cairn's own lifecycle lock; preventing a concurrent
  // hostile process from swapping an ancestor still requires a trusted local filesystem.
}

/** Revalidate the canonical member directory at every read/write boundary. */
export function memberMemoryGuard(memoryHome: string, memberId: string, memoryGeneration: string): () => Promise<void> {
  return async () => {
    try {
      await memberMemoryWriteDir(memoryHome, memberId, memoryGeneration);
    } catch {
      throw new MemoryContainmentError();
    }
  };
}

/** 根三文件路径（kind → 文件名映射 §8.1.4；仅项目层——全局层只有 memory）。 */
export function rootFilePath(workspace: string, kind: keyof typeof ROOT_FILES): string {
  return projectAgentPath(workspace, ROOT_FILES[kind]);
}

/** 项目层**读**路径的归属校验：与写端 `projectMemoryWritePath` 同一条判据
 *  （`resolveDeepest(expected) !== expected` ⇒ 中间有软链 ⇒ 拒）。
 *
 *  为什么读端也要（2026-12-11 实测安全问题，mem 审计）：写端从 2026-10 起就拒绝软链，读端没有对应闸。
 *  实测：把 `.agent/ARCHITECTURE.md` 做成软链指向 /tmp 下的文件 → `buildMemoryInjectionSafe` 的
 *  ARCHITECTURE 块**逐字出现该文件内容**。即被克隆/被投放的工作区可以在每一轮把用户可读的任意
 *  文件（密钥、其它项目）送进模型上下文。成员层早就做对了（`noFollow` + guard），项目层漏了。
 *
 *  抛 `MemoryContainmentError`（MemoryError 子类）：调用方可以按「这一块不可用」处理，
 *  而不要把它静默当成「没有这块」。 */
export async function assertProjectMemoryReadPath(workspace: string, path: string): Promise<void> {
  const root = await realpath(workspace);
  const expected = join(root, relative(resolve(workspace), path));
  if (await resolveDeepest(expected, "memory") !== expected) {
    throw new MemoryContainmentError();
  }
}

/** 读项目层根文件（ARCHITECTURE / PREFERENCES / DECISIONS），先过归属校验。 */
export async function readProjectRootFile(workspace: string, kind: keyof typeof ROOT_FILES): Promise<string | null> {
  const path = rootFilePath(workspace, kind);
  await assertProjectMemoryReadPath(workspace, path);
  return readOrNull(path);
}

/** 读项目层 topic 正文，先过归属校验（软链 topic 文件同样不许读进注入面）。 */
export async function readProjectTopicBody(workspace: string, dir: string, topic: string): Promise<string | null> {
  const path = join(dir, validateTopic(topic) + ".md");
  await assertProjectMemoryReadPath(workspace, path);
  const raw = await readOrNull(path);
  return raw === null ? null : parseTopicDoc(raw).body;
}

/** 读项目层 topic 正文的**宽松**版：软链那一条跳过并出声，其余照读。
 *  为什么不像 `assertProjectMemoryReadPath` 那样直接抛：一条坏 topic 吃掉整段记忆注入，
 *  是这棵树反复修过的形状（同 `recallSection` 里「读不动的那一份只丢那一份」）。 */
export async function readProjectTopicBodyGuarded(workspace: string, dir: string, topic: string): Promise<string | null> {
  try {
    return await readProjectTopicBody(workspace, dir, topic);
  } catch (err) {
    if (err instanceof MemoryContainmentError) {
      console.warn("[memory] topic " + topic + " 通过符号链接访问，已跳过（不注入）");
      return null;
    }
    throw err;
  }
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

export class MemoryContainmentError extends MemoryError {
  constructor() {
    super("call_failed", "成员私有记忆不可访问（路径、权限或文件形态不安全）");
    this.name = "MemoryContainmentError";
  }
}

/** Existing directory names reserve the case-insensitive member namespace even without a roster. */
export async function memberStorageIds(memoryHome: string): Promise<string[]> {
  const root = await realpath(memoryHome).catch(() => resolve(memoryHome));
  try {
    return (await readdir(join(root, "members"))).filter(isValidMemberId);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new MemoryContainmentError();
  }
}

async function withMemberIo<T>(opts: MemoryIOOptions, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (opts.noFollow === true && !(err instanceof MemoryError)) throw new MemoryContainmentError();
    throw err;
  }
}

// ---- frontmatter（topic 正文契约：type + modified，正文原文优先）----
export interface TopicMeta {
  type: MemoryType;
  modified: string; // ISO8601
}

/** 解析 topic 文件：头部 --- 块取 key: value，其余为正文。无 frontmatter → 全文视为正文。 */
export function parseTopicDoc(raw: string): { meta: Partial<TopicMeta>; body: string } {
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { meta: {}, body: raw };
  const meta: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim();
  }
  return { meta, body: m[2] };
}

/** 渲染 topic 文件（canonical 形态；写入时系统落账 modified）。 */
export function renderTopicDoc(meta: TopicMeta, body: string): string {
  return "---\ntype: " + meta.type + "\nmodified: " + meta.modified + "\n---\n" + body;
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
/** 按码点截断：slice(0,80) 按 UTF-16 码元切，79 个汉字 + 一个 emoji 会切出半个代理项，
 *  落进 MEMORY.md 后读回是 U+FFFD（记忆审计 N8 实测）。 */
function clipCodepoints(text: string, max: number): string {
  return Array.from(text).slice(0, max).join("");
}

export function indexLine(topic: string, type: string, modified: string, firstLine: string): string {
  const digest = clipCodepoints(firstLine.replace(/\s+/g, " ").trim(), 80);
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

/** 写路径专用的索引读取：**三态**，读失败必须抛，不许折成空串。
 *
 *  为什么单开一支（2026-12-11 实测 P0）：`readIndex` 走 `readOrNull`，而后者把 `missing` 与
 *  `error` 一起压成 null ⇒ readIndex 把 null 折成 ""。写路径随后 `upsertIndexLine("", ...)`，
 *  再把这一行**整份写回** MEMORY.md ⇒ 一次读失败就把整份索引重写成只剩当前一条。
 *  实测（确定性，单例）：写 keep1/keep2/keep3 → 索引 3 行；`chmod 000 MEMORY.md` →
 *  `writeTopic("newtopic")` **无异常返回** → 索引变 1 行，keep1/keep2/keep3 全丢，其余 topic
 *  全部变成孤儿正文（索引是唯一地图 ⇒ 注入与 RECALL 同时看不见它们）。
 *  读不到不是「没有」：`missing`（首次运行）才允许当空；`error`（权限/IO）必须 fail-closed。
 *
 *  只给**写路径**用。`checkMemoryConsistency` 这类只读体检继续用宽容版（它自己 try/catch 返回 null）。 */
async function readIndexForWrite(dir: string, opts: MemoryIOOptions = {}): Promise<string> {
  const outcome = await readOutcome(join(dir, MEMORY_INDEX), opts);
  if (outcome.kind === "ok") return outcome.text;
  if (outcome.kind === "missing") return "";
  const why = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
  throw new MemoryError("call_failed", "MEMORY.md 读取失败，拒绝在未知内容上重写索引：" + why);
}

async function readIndex(dir: string, opts: MemoryIOOptions = {}): Promise<string> {
  return (await readOrNull(join(dir, MEMORY_INDEX), opts)) ?? "";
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
// 修复前的 acquire 语义对齐本仓会话面既有口径，而不是抄 local-backend 的「活着就抛」：
//   · src/main/session-mutation-lock.ts:22-24 明写短临界区「活着就等，死了才报人工」，
//     2s 窗口内 EEXIST 轮询 10ms；记忆写段比建会话锁长，但量级仍是秒级以内的小 IO。
//   · 总等待帽复用 WAIT_TIMEOUT_DEFAULT_MS（120s，src/agent/orchestrator-join.ts:17，
//     既有常量，不在本文件新造一个数）——「等到它放锁」是跨进程唯一不丢写的解；
//     抛错 (fail-closed) 会让 desktop+CLI 同开时一方的正常写被另一方在途的写直接拒掉，
//     用户可见报错，且重试语义要调用方自己扛。
// 锁获取顺序永远固定：进程内 serializeOn 链 → 磁盘锁。反序（先盘后链）在同进程
// 并发时会真死锁（A 拿盘锁等链、B 拿链等盘锁），serializeOnDisk 的获取因此埋在链回调内部。
function delay(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)); }

/** 等待语义（见上方说明）：活人持有就轮询等到总帽；帽到仍持有 ⇒ 抛错点名锁路径。
 *  数值刻意与 WAIT_TIMEOUT_DEFAULT_MS（src/agent/orchestrator-join.ts:17，120s）同量级
 *  但**不 import 它**：且该模块的静态传递闭包达 121 个文件并回指本文件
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

export async function saveExternalRefDecision(ref: string, approved: boolean): Promise<void> {
  return await serializeOnDisk("external-refs", dirname(externalRefsPath()), async () => {
    const state = await loadExternalRefState();
    await writeFileAtomic(externalRefsPath(), JSON.stringify(withExternalRefDecision(state, ref, approved), null, 2));
  });
}

// ---- 写路径（remember 唯一写入口的底层）----

async function ensureDir(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
}

// ---- 读缓存（2026-11-19 H3，第 1330 页热路径清单）：记忆注入每请求要读 ~30 个文件
// （索引/正文/ARCH/DECISIONS/stats），而记忆文件在两次模型请求之间几乎不变。
// 键 = (mtimeMs, size)；mtime 由 tmp+rename 写路径天然刷新 ⇒ 写后自动失效，无需手动清。
// 竞态安全：stat 与 read 之间文件被原子换走 ⇒ 缓存里存的是新内容+旧 mtime，
// 下一次 stat 对不上 ⇒ miss 重读（最坏多读一次，不会陈旧命中）。有界 LRU（Map 插入序）。
interface ReadCacheEntry { mtimeMs: number; size: number; text: string }
const READ_CACHE = new Map<string, ReadCacheEntry>();
const READ_CACHE_MAX = 256;
const readCacheStats = { hits: 0, misses: 0 };
/** 判卷缝：命中/未命中计数（memory-read-cache 判卷据此钉语义：二读必命中、写后必失效）。 */
export function memoryReadCacheStats(): { hits: number; misses: number } {
  return { ...readCacheStats };
}

/** 读文件的三态结果：**缺失 ≠ 读不动**。记忆正文的读路径把两者都当「没有」，
 *  但缓存账本（memory-stats.json）必须把「读不动」报给 onCorrupt——否则一个权限坏掉
 *  的账本会永远看起来像「首启无账」，命中计数与休眠判定就这样无声丢掉。 */
type ReadOutcome = { kind: "ok"; text: string } | { kind: "missing" } | { kind: "error"; error: unknown };

async function readOutcome(path: string, opts: MemoryIOOptions = {}): Promise<ReadOutcome> {
  try {
    await opts.guard?.();
    if (opts.noFollow === true) {
      const fh = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
      try {
        const st = await fh.stat();
        if (!st.isFile()) throw new MemoryContainmentError();
        await opts.guard?.();
        const hit = READ_CACHE.get(path);
        if (hit !== undefined && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          readCacheStats.hits += 1;
          READ_CACHE.delete(path);
          READ_CACHE.set(path, hit);
          return { kind: "ok", text: hit.text };
        }
        const text = await fh.readFile("utf8");
        readCacheStats.misses += 1;
        if (READ_CACHE.size >= READ_CACHE_MAX) {
          const oldest = READ_CACHE.keys().next().value;
          if (oldest !== undefined) READ_CACHE.delete(oldest);
        }
        READ_CACHE.set(path, { mtimeMs: st.mtimeMs, size: st.size, text });
        return { kind: "ok", text };
      } finally {
        await fh.close();
      }
    }
    const st = await stat(path);
    const hit = READ_CACHE.get(path);
    if (hit !== undefined && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      readCacheStats.hits += 1;
      READ_CACHE.delete(path);
      READ_CACHE.set(path, hit);
      return { kind: "ok", text: hit.text };
    }
    const text = await readFile(path, "utf8");
    readCacheStats.misses += 1;
    if (READ_CACHE.size >= READ_CACHE_MAX) {
      const oldest = READ_CACHE.keys().next().value;
      if (oldest !== undefined) READ_CACHE.delete(oldest);
    }
    READ_CACHE.set(path, { mtimeMs: st.mtimeMs, size: st.size, text });
    return { kind: "ok", text };
  } catch (err) {
    READ_CACHE.delete(path);
    if (err instanceof MemoryContainmentError) throw err;
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return { kind: "missing" };
    if (opts.noFollow === true) throw new MemoryContainmentError();
    return { kind: "error", error: err };
  }
}

async function readOrNull(path: string, opts: MemoryIOOptions = {}): Promise<string | null> {
  const outcome = await readOutcome(path, opts);
  return outcome.kind === "ok" ? outcome.text : null;
}

/** 追加根文件（日志型：DECISIONS）。
 *  E9（审查 P2）：追加走 appendFile（O_APPEND 单写）——旧实现 read-modify-write 整文件重写，
 *  并发追加互相覆盖（后写者带着旧全文，先写者的条目被抹掉）。分隔换行只看文件末字节。 */
export async function appendRootFile(workspace: string, kind: keyof typeof ROOT_FILES, content: string): Promise<void> {
  const path = await projectMemoryWritePath(workspace, rootFilePath(workspace, kind));
  // E9 收口（审查 S2-14）：末字节探测与 appendFile 是两步，两个并发 remember（交互 run +
  // 定时 unattended run 同工作区）会读到同一个旧末字节 => 都判「无需补换行」=> 条目粘成
  // 一行，"## " 分块解析被破坏。整段按文件路径串行（与 writeTopic 按 dir 串行同口径）。
  await serializeOnDisk(canonicalLockKey(path), canonicalLockKey(dirname(path)), async () => {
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

/** 最近 N 条决策条目（注入用；条目以 "## " 行为界）。 */
export function recentDecisionEntries(raw: string, n: number): string[] {
  const blocks = raw.split(/^## /m).slice(1).map((b) => "## " + b.trimEnd());
  return blocks.slice(-n);
}

/** 索引与正文的一致性判据（纯函数，判卷直钉）：崩溃可能停在两次写之间——
 *  `writeTopic`/`appendTopic` 先写 topic 文件、再写 MEMORY.md ⇒ 中间挂掉会留下两种残迹：
 *  ① **孤儿正文**：topic 文件在、索引行不在 ⇒ 注入器的索引段看不见它，RECALL 也选不到（
 *     索引是唯一的地图），而文件白占磁盘；
 *  ② **幽灵索引**：索引行在、topic 文件不在 ⇒ 注入器与面板点进去读不到正文。
 *  `deleteTopic` 已按「先删文件后改索引」排序，所以删除方向只可能留下幽灵索引（同一支）。
 *  这里只**报告**，不写盘：调用方决定要不要修（注入路径只告警，不擅自改用户记忆）。
 *  顺序稳定（按 topic 字典序）：判卷与日志可比对，不把次序交给 readdir 的遍历顺序。 */
export interface MemoryConsistency {
  /** 索引里有、盘上没有正文的 topic。 */
  ghostIndex: string[];
  /** 盘上有正文、索引里没有行的 topic。 */
  orphanBody: string[];
}

export function memoryConsistency(indexRaw: string, bodies: readonly string[]): MemoryConsistency {
  const indexed = new Set(parseIndex(indexRaw).map((e) => e.topic));
  const onDisk = new Set(bodies);
  const ghostIndex: string[] = [];
  const orphanBody: string[] = [];
  for (const topic of indexed) if (!onDisk.has(topic)) ghostIndex.push(topic);
  for (const topic of onDisk) if (!indexed.has(topic)) orphanBody.push(topic);
  ghostIndex.sort();
  orphanBody.sort();
  return { ghostIndex, orphanBody };
}

/** 一致性体检的 IO 面：读一次索引 + 一次目录列表。任一侧读不到 ⇒ 返回 null（不判）。
 *  返回 null 与「一致」必须分开：读不到时报告空数组，等于把「没量到」读成「没问题」。 */
export async function checkMemoryConsistency(dir: string, opts: MemoryIOOptions = {}): Promise<MemoryConsistency | null> {
  try {
    const indexRaw = await readIndex(dir, opts);
    const topics = (await listTopics(dir, opts)).map((t) => t.topic);
    return memoryConsistency(indexRaw, topics);
  } catch {
    return null;
  }
}

/**
 * 崩溃残迹的确定性修复入口（巩固 pass 调用；第 1393 页台账第 3 条）。
 *
 * 边界（写进代码、钉在判卷里）：本函数只改**索引地图** MEMORY.md，topic 正文
 * 一字节不碰——不删孤儿正文（那是用户数据，删它才是「擅自改用户记忆」），只给它
 * 补索引行让它重新可见；幽灵索引行删的是地图上的死引用，同样不动领土。
 *
 * 成因与修法对称：writeTopic 先写正文后写索引、之间崩溃 ⇒ 孤儿正文（补行）；
 * deleteTopic 先删文件后改索引、之间崩溃 ⇒ 幽灵索引（删行）。注入路径
 * （inject.ts）只告警不改盘的纪律不变——判断与执行分离，执行只在巩固 pass 里发生。
 *
 * 纪律：
 * · 索引读走 fail-closed 的 readIndexForWrite（读不到就抛，绝不用宽容版 readIndex
 *   的空串去「修」出半个索引）；
 * · 删幽灵行与补孤儿行在同一次索引重写内完成（读全量 → 内存删+补 → 一次原子写），
 *   分两次写之间崩溃会扩大残迹面；
 * · 补行必须过 checkIndexLimit 硬上限——超限整段修复放弃（不写盘），由
 *   unrepaired 点名哪支没修、为什么，绝不静默截断（与写路径同一纪律）；
 * · 判定复用 memoryConsistency 的纯函数比对与 listTopics 的枚举，不新写第三份扫描；
 * · 名单都空（含被放弃的）⇒ 不写 MEMORY.md（「无变化不 touch 盘」，与巩固写账门同口径），
 *   幂等：修复跑两遍第二遍零改动。
 *
 * 只认 topic 名合规的行（isCompliantTopic）：崩溃残迹必出自 writeTopic/deleteTopic，
 * 写前校验过 topic 名；手改 MEMORY.md 塞进来的不合规行名（注入面本来就丢弃的那支）
 * 不在「崩溃残迹」范畴——不动、不当孤儿补行，只在报告的 unrepaired 里点名（见 consolidate.ts）。
 * 孤儿 topic 名不合规（手写文件）同样只点名不补行：补一行注入面也读不回的行是假修复。
 */
export interface MemoryIndexRepairReport {
  /** 本次实际删掉的幽灵索引行 topic（字典序，与 memoryConsistency 同口径）。 */
  ghostIndexRemoved: string[];
  /** 本次实际补上索引行的孤儿正文 topic（字典序）。 */
  orphanIndexed: string[];
  /** 没修的残迹点名（超上限放弃整段、或不合规名不碰），字典序。 */
  unrepaired: MemoryUnrepaired[];
}

export interface MemoryUnrepaired {
  topic: string;
  kind: "ghostIndex" | "orphanBody";
  why: string;
}

const REPAIR_UNREPAIRED_ILLEGAL_TOPIC = "topic 名不合规，非崩溃残迹（写路径必校验），不动不点删";

function repairLineTopic(line: string): string | null {
  return parseIndexLine(line)?.topic ?? null;
}

export async function repairMemoryIndex(dir: string, opts: MemoryIOOptions = {}): Promise<MemoryIndexRepairReport> {
  return await serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), () => withMemberIo(opts, async () => {
    const indexRaw = await readIndexForWrite(dir, opts);
    const entries = await listTopics(dir, opts);
    const consistency = memoryConsistency(indexRaw, entries.map((t) => t.topic));
    const byTopic = new Map(entries.map((t) => [t.topic, t]));

    const unrepaired: MemoryUnrepaired[] = [];
    const ghostToRemove = new Set<string>();
    for (const topic of consistency.ghostIndex) {
      if (!isCompliantTopic(topic)) {
        unrepaired.push({ topic, kind: "ghostIndex", why: REPAIR_UNREPAIRED_ILLEGAL_TOPIC });
        continue;
      }
      ghostToRemove.add(topic);
    }

    const orphanToAdd: TopicEntry[] = [];
    for (const topic of consistency.orphanBody) {
      const entry = byTopic.get(topic)!;
      if (!isCompliantTopic(topic)) {
        unrepaired.push({ topic, kind: "orphanBody", why: REPAIR_UNREPAIRED_ILLEGAL_TOPIC });
        continue;
      }
      orphanToAdd.push(entry);
    }

    if (ghostToRemove.size === 0 && orphanToAdd.length === 0) {
      unrepaired.sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : a.kind < b.kind ? -1 : 1));
      return { ghostIndexRemoved: [], orphanIndexed: [], unrepaired };
    }

    // 补行口径与 writeTopic 同一只尺：TopicEntry 已带 type/modified；digest 取正文
    // 首行（parseTopicDoc 的 body 首行，与 writeTopic 的 body.split("\n")[0] 同口径）。
    // modified/type 缺失的手写文件：modified 用空串照拼（与既有 indexLine 口径一致），
    // type 缺失时 TopicEntry 归一为 "unknown"（listTopics 既有口径），不新造。
    const addLines: string[] = [];
    for (const entry of orphanToAdd) {
      const raw = await readOrNull(join(dir, entry.topic + ".md"), opts);
      if (raw === null) {
        unrepaired.push({ topic: entry.topic, kind: "orphanBody", why: "正文复读不到（枚举与复读不一致），补行放弃" });
        continue;
      }
      // 与 appendTopic 同口径：「首行」= 正文里第一个非空行（renderTopicDoc 的正文
      // 常以空行开头，只取 split[0] 会补出一行空摘要 ⇒ 解析器认不出、修复假成功）。
      const firstLine = parseTopicDoc(raw).body.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "";
      addLines.push(indexLine(entry.topic, entry.type, entry.modified, firstLine));
    }

    const kept = indexRaw.split("\n").filter((line) => {
      if (line.trim().length === 0) return false;
      const topic = repairLineTopic(line);
      return topic === null || !ghostToRemove.has(topic);
    });
    const projected = [...kept, ...addLines].join("\n") + "\n";

    try {
      checkIndexLimit(projected);
    } catch {
      // 超限整段修复放弃（删+补同一次重写，拆开写会扩大残迹面）：索引一字节不动，
      // 全部点名未修，只说清哪支因为什么没修，绝不静默截断。
      for (const topic of ghostToRemove) unrepaired.push({ topic, kind: "ghostIndex", why: "索引超硬上限，整段修复放弃" });
      for (const entry of orphanToAdd) unrepaired.push({ topic: entry.topic, kind: "orphanBody", why: "索引超硬上限，整段修复放弃" });
      unrepaired.sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : a.kind < b.kind ? -1 : 1));
      return { ghostIndexRemoved: [], orphanIndexed: [], unrepaired };
    }

    await ensureDir(dir);
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected, { guard: opts.guard });
    unrepaired.sort((a, b) => (a.topic < b.topic ? -1 : a.topic > b.topic ? 1 : a.kind < b.kind ? -1 : 1));
    return {
      ghostIndexRemoved: [...ghostToRemove].sort(),
      orphanIndexed: orphanToAdd.map((t) => t.topic).sort(),
      unrepaired,
    };
  }));
}

/** 写 topic 文件（frontmatter 系统落账 modified）+ 索引 upsert。
 *  索引硬上限在写盘前检查：投影超限 → index_overflow，topic 与索引都不写（不静默截断）。
 *  E9（审查 P2）：读索引→upsert→写索引全程按目录键串行，索引写走原子替换（tmp+rename）——
 *  旧实现索引直写，与 topic 文件可不同步、并发写互相 clobber。 */
export async function writeTopic(
  dir: string,
  topic: string,
  type: MemoryType,
  body: string,
  nowISO: string,
  opts: MemoryIOOptions = {},
): Promise<{ bytes: number }> {
  validateTopic(topic);
  return await serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), () => withMemberIo(opts, async () => {
    const firstLine = (body.split("\n")[0] ?? "").trim();
    const projected = upsertIndexLine(await readIndexForWrite(dir, opts), topic, indexLine(topic, type, nowISO, firstLine));
    checkIndexLimit(projected);
    await ensureDir(dir);
    const doc = renderTopicDoc({ type, modified: nowISO }, body);
    await writeFileAtomic(join(dir, topic + ".md"), doc, { guard: opts.guard });
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected, { guard: opts.guard });
    return { bytes: Buffer.byteLength(doc, "utf8") };
  }));
}

/** 追加一节到 topic（读-改-写**全程在锁里**）。
 *
 *  **为什么需要这一支**（2026-10-19 独立评审追出的 MEDIUM-HIGH）：`writeTopic` 拿的是**目录锁**
 *  （`serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), …)`），而追加形态的"读旧正文 → 拼新正文 → 写"原本**读在锁外**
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
  opts: MemoryIOOptions = {},
): Promise<{ bytes: number }> {
  validateTopic(topic);
  return await serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), () => withMemberIo(opts, async () => {
    const prev = await readTopicBodyForWrite(dir, topic, opts);
    const body = prev === null ? text : prev.replace(/\n+$/, "") + "\n\n" + text;
    // 摘要必须跟着 append 刷新：只取首行时，追加在尾部的新事实永远不在索引里
    //（记忆审计：最近改动窗只能救 12 条内；摘要刷新后所有 append 都可检索）。首行与新行各取
    // 40 码点，总长仍收进 indexLine 的 80 码点帽；新行与首行相同则不重复。
    const firstLine = (body.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "");
    const newLine = (text.split("\n").map((l) => l.trim()).find((l) => l !== "") ?? "");
    const digestText = newLine !== "" && newLine !== firstLine
      ? clipCodepoints(firstLine, 40) + "；" + clipCodepoints(newLine, 40)
      : firstLine;
    const projected = upsertIndexLine(await readIndexForWrite(dir, opts), topic, indexLine(topic, type, nowISO, digestText));
    checkIndexLimit(projected);
    await ensureDir(dir);
    const doc = renderTopicDoc({ type, modified: nowISO }, body);
    await writeFileAtomic(join(dir, topic + ".md"), doc, { guard: opts.guard });
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected, { guard: opts.guard });
    return { bytes: Buffer.byteLength(doc, "utf8") };
  }));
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
  return await serializeOnDisk(canonicalLockKey(path), canonicalLockKey(dirname(path)), async () => {
    const current = await readOrNull(path);
    if (current === null || current !== expected) return { matched: false, current };
    await ensureDir(dirname(path));
    await writeFileAtomic(path, content);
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
  opts: MemoryIOOptions = {},
): Promise<{ matched: boolean; current: string | null; statsWarning?: string }> {
  validateTopic(topic);
  const cas = await serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), () => withMemberIo(opts, async () => {
    const current = await readTopicBodyForWrite(dir, topic, opts);
    if (current === null || current !== expected) return { matched: false, current };
    const firstLine = (body.split("\n")[0] ?? "").trim();
    const projected = upsertIndexLine(await readIndexForWrite(dir, opts), topic, indexLine(topic, type, nowISO, firstLine));
    checkIndexLimit(projected);
    await ensureDir(dir);
    const doc = renderTopicDoc({ type, modified: nowISO }, body);
    await writeFileAtomic(join(dir, topic + ".md"), doc, { guard: opts.guard });
    await writeFileAtomic(join(dir, MEMORY_INDEX), projected, { guard: opts.guard });
    return { matched: true, current };
  }));
  if (!cas.matched) return cas;

  // 正文/索引落盘后**释放 dir 锁**再单独更新强度缓存：在 CAS 锁里调 updateStats 会重入同
  // 一把 serializeOn(dir) 锁而死锁。缓存是派生账——没有旧 stat 就不建账（新建条目的首账
  // 仍由巩固 pass 建），更新失败只告警，绝不把已经成功的正文写入改报成失败。
  let readWarning: string | undefined;
  let writeFailure: string | undefined;
  try {
    await updateStats(dir, async (stats) => {
      const prev = stats[topic];
      if (prev === undefined) return { value: undefined, next: null };
      // 改写后的正文是「刚写入」，但命中计数保留（那些命中确实发生过）。强度至少回到
      // WAKE_STRENGTH：旧缓存若已把这条判休眠，继续沿用旧强度会让新内容一出生就是休眠态。
      const strength = Math.min(1, Math.max(WAKE_STRENGTH, prev.strength));
      const next = { ...stats, [topic]: { topic, hits: prev.hits, lastRetrieved: nowISO, strength } };
      return { value: undefined, next };
    }, {
      ...opts,
      onCorrupt: (reason) => {
        readWarning = reason;
        opts.onCorrupt?.(reason);
      },
    });
  } catch (err) {
    writeFailure = err instanceof Error ? err.message : String(err);
  }
  if (readWarning !== undefined) {
    return {
      ...cas,
      statsWarning: "memory-stats.json 强度缓存读取失败，未更新缓存（" + readWarning +
        "）；正文与索引已写入，但旧缓存（强度/休眠）仍在，请运行巩固修复",
    };
  }
  if (writeFailure !== undefined) {
    return {
      ...cas,
      statsWarning: "memory-stats.json 强度缓存更新失败（" + writeFailure +
        "）；正文与索引已写入，但旧缓存（强度/休眠）仍在，请运行巩固修复",
    };
  }
  return cas;
}

/** 读 topic 正文（不含 frontmatter）。 */
/** 写路径专用的正文读取：**三态**。`null` 只表示「文件不存在」（首次创建），
 *  读失败必须抛——否则 `appendTopic` 会把「读不到旧正文」当成「没有旧正文」，
 *  把整篇正文覆盖成只有新追加那一段。
 *
 *  实测（2026-12-11 P0，确定性单例）：先写「旧正文：不可丢的三条约定」→ `chmod 000 topic.md`
 *  → `appendTopic("新增的一条")` **无异常返回** → 恢复权限后正文 = "新增的一条"，旧正文消失。
 *  成员层反而是安全的（`noFollow:true` 时 readOutcome 把任何非 ENOENT 抛成 MemoryContainmentError）
 *  —— 这恰好说明项目层该往同一个方向补。 */
async function readTopicBodyForWrite(dir: string, topic: string, opts: MemoryIOOptions = {}): Promise<string | null> {
  const outcome = await readOutcome(join(dir, validateTopic(topic) + ".md"), opts);
  if (outcome.kind === "ok") return parseTopicDoc(outcome.text).body;
  if (outcome.kind === "missing") return null;
  const why = outcome.error instanceof Error ? outcome.error.message : String(outcome.error);
  throw new MemoryError("call_failed", topic + ".md 读取失败，拒绝在未知正文上追加/替换：" + why);
}

export async function readTopicBody(dir: string, topic: string, opts: MemoryIOOptions = {}): Promise<string | null> {
  const raw = await readOrNull(join(dir, validateTopic(topic) + ".md"), opts);
  if (raw === null) return null;
  return parseTopicDoc(raw).body;
}

// ---- 列举（记忆面板 / getState 快照；只读）----
export interface TopicEntry {
  topic: string;
  type: string;
  modified: string;
  bytes: number;
}

export async function listTopics(dir: string, opts: MemoryIOOptions = {}): Promise<TopicEntry[]> {
  let names: string[];
  try {
    await opts.guard?.();
    names = opts.noFollow === true
      ? (await readdir(dir, { withFileTypes: true })).map((entry) => {
          if (entry.name.endsWith(".md") && entry.isSymbolicLink()) throw new MemoryContainmentError();
          return entry.name;
        }).filter((name) => name.endsWith(".md") && name !== MEMORY_INDEX)
      : await readdir(dir);
  } catch (err) {
    if (err instanceof MemoryContainmentError) throw err;
    return [];
  }
  const out: TopicEntry[] = [];
  for (const name of names) {
    if (!name.endsWith(".md") || name === MEMORY_INDEX) continue;
    const raw = await readOrNull(join(dir, name), opts);
    if (raw === null) continue;
    const { meta } = parseTopicDoc(raw);
    out.push({
      topic: name.slice(0, -3),
      type: meta.type ?? "unknown",
      modified: meta.modified ?? "",
      bytes: Buffer.byteLength(raw, "utf8"),
    });
  }
  return out.sort((a, b) => a.topic.localeCompare(b.topic));
}

export async function readTextOrNull(path: string, opts: MemoryIOOptions = {}): Promise<string | null> {
  return readOrNull(path, opts);
}

/** 删除 topic（用户经记忆面板的专属删除权；模型无删除操作）。返回是否确有文件被删。 */
export async function deleteTopic(dir: string, topic: string, opts: MemoryIOOptions = {}): Promise<boolean> {
  validateTopic(topic);
  const path = join(dir, topic + ".md");
  // 审查 S2-11：必须与 writeTopic 同锁（dir 键）串行，索引走 tmp+rename。旧实现不在锁内
  // 且直写：并发 writeTopic 刚 rename 的新索引会被这里的旧全文覆盖（topic 文件在、
  // MEMORY.md 行丢 = 注入器与面板看不见），直写还可能被读到半截索引。
  const removed = await serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), () => withMemberIo(opts, async () => {
    try {
      await unlink(path);
    } catch {
      return false;
    }
    const cur = await readIndexForWrite(dir, opts);
    const kept = cur.split("\n").filter((l) => l.trim().length > 0 && !l.startsWith("- " + topic + " ·"));
    await writeFileAtomic(join(dir, MEMORY_INDEX), kept.length > 0 ? kept.join("\n") + "\n" : "", { guard: opts.guard });
    return true;
  }));
  // 统计账跟着删：否则同名 topic 重建会继承旧 dormant/strength，新内容直接不可召回
  //（审计复现：deleteTopic → 同名重建，索引不显示、RECALL=[]）。锁已释放，别在 serializeOn 里嵌套。
  if (removed) {
    try {
      await updateStats(dir, async (stats) => {
        if (!(topic in stats)) return { value: undefined, next: null };
        const next = { ...stats };
        delete next[topic];
        return { value: undefined, next };
      }, opts);
    } catch (err) {
      console.warn("[memory] 删除 topic 后清统计账失败（不影响删除）:", err instanceof Error ? err.message : String(err));
    }
  }
  return removed;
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
  opts: MemoryIOOptions = {},
): Promise<Record<string, MemoryStat>> {
  const outcome = await readOutcome(join(dir, MEMORY_STATS_FILE), opts);
  if (outcome.kind === "missing") return {}; // 首启无账：正常静默
  if (outcome.kind === "error") {
    onCorrupt("强度账本读取失败，已按空账继续（命中计数丢失，强度回到缺省；记忆正文不受影响）：" +
      join(dir, MEMORY_STATS_FILE) + "：" + (outcome.error instanceof Error ? outcome.error.message : String(outcome.error)));
    return {};
  }
  const raw = outcome.text;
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
    return out;
  } catch (err) {
    onCorrupt("强度账本损坏，已按空账继续（命中计数丢失，强度回到缺省；记忆正文不受影响）：" + join(dir, MEMORY_STATS_FILE) + "：" + (err instanceof Error ? err.message : String(err)));
    return {};
  }
}

/** 落账（与 writeTopic 同一把 dir 锁 + 原子替换；schema 恒 version 1）。 */
export async function writeStats(dir: string, entries: Record<string, MemoryStat>, opts: MemoryIOOptions = {}): Promise<void> {
  return await serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), () => withMemberIo(opts, async () => {
    const file: MemoryStatsFile = { version: 1, entries };
    await writeFileAtomic(join(dir, MEMORY_STATS_FILE), JSON.stringify(file, null, 2), { guard: opts.guard });
  }));
}

/** 锁内的读-改-写（命中落账与巩固共用这一支）：整段在 dir 锁里，读到的账与写回的账之间
 *  不会有并发更新被夹掉——分头「readStats → 改 → writeStats」的话，两笔并发落账会互相
 *  覆盖（后写者带着旧账，先写者的命中丢失），与 appendTopic 当年那个漏口同构。
 *  mutate 返回 `next === null` ⇒ 一个字节都不写（纯读会话不 touch 盘）。 */
export async function updateStats<T>(
  dir: string,
  mutate: (stats: Record<string, MemoryStat>) => Promise<{ value: T; next: Record<string, MemoryStat> | null }>,
  opts: MemoryIOOptions = {},
): Promise<T> {
  return await serializeOnDisk(canonicalLockKey(dir), canonicalLockKey(dir), () => withMemberIo(opts, async () => {
    const stats = await readStats(dir, opts.onCorrupt, opts);
    const { value, next } = await mutate(stats);
    if (next !== null) {
      const file: MemoryStatsFile = { version: 1, entries: next };
      await writeFileAtomic(join(dir, MEMORY_STATS_FILE), JSON.stringify(file, null, 2), { guard: opts.guard });
    }
    return value;
  }));
}
