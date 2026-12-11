// 会话列表存储（§10.1 三区 shell 左栏）：会话目录扫描，JSONL 即会话——
// sessionsRoot() 下每个 *.jsonl 文件 = 一个会话，文件名 = 会话名。
// 新建/切换/重命名/删除；删除当前会话回退到最近一个（mtime 降序）。
// electron-free（root 由调用方传入：app 用 userData，验收脚本用临时目录），可 headless 单测。
import { mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { Stats } from "node:fs";
import { basename, join, dirname } from "node:path";
import type { AgentEvent } from "../events";
import { createEventLog, invalidateEventLogHandle, replay } from "../events";
import { tmpPathFor, writeFileAtomic } from "../atomic-write";
import { readFilePrefix } from "../fs-safe-read";
import { parseRunAttachment, type RunAttachmentReference } from "./run-attachments";
import type { SessionMetadataRecord, SessionMetadataRepository } from "./session-metadata";
import { isSessionLogBusy, markSessionMutating, unmarkSessionMutating } from "./session-liveness";
import { sessionRunLockHeld } from "./session-lock";
import { attachmentPrefixFor, legacyAttachmentPrefixFor } from "../agent/prune";
import { sessionPreferencesPath } from "./session-preferences";
import { isRecord } from "../is-record";
import { MAX_SESSION_ID_LENGTH } from "./session-id";

/** 文件事实始终来自 JSONL；sidecar 字段只在确有 metadata 时合并，老会话不会被伪造成默认记录。 */
export interface SessionInfo extends Partial<SessionMetadataRecord> {
  /** 会话名 = 文件名（去 .jsonl 后缀）。 */
  id: string;
  mtimeMs: number;
  /** JSONL 行数（投影事件数 = 行数，验收口径）。 */
  lines: number;
  /** M4a：定时会话徽标投影（首行 session_meta.origin="scheduled"，§12.2.6）。缺省 = 交互会话。 */
  origin?: "scheduled";
  automationId?: string;
  automationName?: string;
}

/** 首行 session_meta 的投影面（列表要的两件事都在第一行，无需碰文件体）。 */
interface HeadMeta {
  parentSessionId?: string | null;
  /** 定时徽标：判定与成形**只在一处**（SessionInfo 的 origin/automation* 由它整体摊平）。
   *  原先 listSessions 里还抄着第二份「origin === "scheduled" ⇒ 同三个字段」，两处任一改动就分叉，
   *  而判据看不出第一份被动过——那份副本的存在正是变异锚点当场抓出来的。 */
  badge?: { origin: "scheduled"; automationId?: string; automationName?: string };
}

/** 首行读取的探针与上限：1KB 一次读不到换行就续读，最多 64KB（超限视作无 meta）。 */
const HEAD_PROBE_BYTES = 1024;
const HEAD_MAX_BYTES = 64 * 1024;

/** 只读首行（旧实现固定 1024 字节：首行超过它就 JSON.parse 失败 ⇒ 徽标/父归属静默丢失）。
 *  逐段找 0x0A：换行字节不可能出现在 UTF-8 多字节序列内部，按字节找是安全的，
 *  拼齐一段再解码也就不存在截断半个字符的问题。读不到/坏首行 = null。 */
async function readHeadLine(p: string): Promise<string | null> {
  let fh;
  try {
    fh = await open(p, "r");
  } catch {
    return null;
  }
  try {
    const chunks: Buffer[] = [];
    let got = 0;
    while (got < HEAD_MAX_BYTES) {
      const buf = Buffer.alloc(Math.min(HEAD_PROBE_BYTES, HEAD_MAX_BYTES - got));
      const { bytesRead } = await fh.read(buf, 0, buf.length, got);
      if (bytesRead === 0) break;
      const chunk = buf.subarray(0, bytesRead);
      const nl = chunk.indexOf(0x0a);
      if (nl >= 0) {
        chunks.push(chunk.subarray(0, nl));
        return Buffer.concat(chunks, got + nl).toString("utf8");
      }
      chunks.push(chunk);
      got += bytesRead;
    }
    if (got === 0) return null;
    return Buffer.concat(chunks, got).toString("utf8"); // 无换行的整份就一行
  } catch {
    return null;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** 会话根目录里的 UI sidecar（feedback / pins）与事件同用 `.jsonl` 扩展名：若按文件名扫描，
 *  一次「置顶/点赞」就会在侧栏长出一个叫 `pins` / `feedback` 的假会话（2026-10-20 真机复现）。
 *  判定看**首行形状**而不是文件名：用户完全可以把会话命名成 `pins`，那一行的 type 是事件名。 */
export function isSessionSidecarRecord(r: Record<string, unknown>): boolean {
  return typeof r["type"] !== "string" && typeof r["sessionId"] === "string" && typeof r["eventId"] === "number";
}

async function readHeadMeta(p: string): Promise<HeadMeta | null> {
  const line = await readHeadLine(p);
  return line === null ? null : projectHeadLine(line);
}

function projectHeadLine(firstLine: string): HeadMeta | null {
  let meta: {
    type?: string; origin?: string;
    automation_id?: string; automation_name?: string; parent_session_id?: string;
  };
  try {
    meta = JSON.parse(firstLine) as typeof meta;
  } catch {
    return null; // 半写/坏首行
  }
  if (!meta || meta.type !== "session_meta") return null;
  return {
    parentSessionId: typeof meta.parent_session_id === "string" ? meta.parent_session_id : null,
    ...(meta.origin === "scheduled"
      ? {
          badge: {
            origin: "scheduled" as const,
            ...(typeof meta.automation_id === "string" ? { automationId: meta.automation_id } : {}),
            ...(typeof meta.automation_name === "string" ? { automationName: meta.automation_name } : {}),
          },
        }
      : {}),
  };
}

// Keep the read offset in disk bytes, including damaged UTF-8 and incomplete final lines.
type LineCountStat = Pick<Stats, "ino" | "size"> & Partial<Pick<Stats, "dev" | "mtimeMs" | "ctimeMs">>;
interface LineCountEntry {
  version: LineCountStat;
  offset: number;
  closed: number;
  lines: number;
  tail: Buffer;
}
const lineCounts = new Map<string, LineCountEntry>();
const LINE_COUNT_MAX = 64; // 与 replayCache 同族：有界，满了按插入序淘汰
const TAIL_KEEP_MAX = 4096; // 尾段超过这个长度就不缓存它（下次从上个换行重读，宁多扫一次）

function nonEmptyLine(bytes: Buffer, start: number, end: number): boolean {
  for (let at = start; at < end; at++) {
    const byte = bytes[at]!;
    if (byte === 0x20 || (byte >= 0x09 && byte <= 0x0d)) continue;
    return byte < 0x80 || bytes.toString("utf8", at, end).trim().length > 0;
  }
  return false;
}

function foldLines(chunk: Buffer, stat: LineCountStat, previous?: LineCountEntry): LineCountEntry {
  const bytes = previous?.tail.length ? Buffer.concat([previous.tail, chunk]) : chunk;
  let closed = previous?.closed ?? 0;
  let start = 0;
  for (let end = bytes.indexOf(0x0a); end !== -1; end = bytes.indexOf(0x0a, start)) {
    if (nonEmptyLine(bytes, start, end)) closed++;
    start = end + 1;
  }
  const size = (previous?.offset ?? 0) + chunk.length;
  const tail = bytes.subarray(start);
  const keepTail = tail.length <= TAIL_KEEP_MAX;
  return {
    version: { ino: stat.ino, dev: stat.dev, size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs },
    offset: keepTail ? size : size - tail.length,
    closed,
    lines: closed + Number(nonEmptyLine(bytes, start, bytes.length)),
    tail: keepTail ? Buffer.from(tail) : Buffer.alloc(0),
  };
}

function rememberLineCount(p: string, entry: LineCountEntry): void {
  if (lineCounts.size >= LINE_COUNT_MAX && !lineCounts.has(p)) {
    const oldest = lineCounts.keys().next().value;
    if (oldest !== undefined) lineCounts.delete(oldest);
  }
  lineCounts.set(p, entry);
}

/** 一个会话文件的行数：未变则复用，长大只读追加段，首次/换 inode/被截断才整份扫。
 *  `st` 是调用方**先前**取的 stat；冷读可能读到其后追加的字节 ⇒ 水位按实际读到的字节数记，
 *  不能按 stat.size 夹回去（否则下一次增量会把同一段再加一遍）。 */
export async function countSessionLines(p: string, st: LineCountStat): Promise<number> {
  const cached = lineCounts.get(p);
  if (cached && cached.version.ino === st.ino && cached.version.dev === st.dev) {
    const version = cached.version;
    if (version.size === st.size && version.mtimeMs === st.mtimeMs && version.ctimeMs === st.ctimeMs) return cached.lines;
    if (version.size < st.size) {
      const fh = await open(p, "r");
      try {
        const actual = await fh.stat();
        if (actual.ino === st.ino && (st.dev === undefined || actual.dev === st.dev) && actual.size >= st.size) {
          const bytes = await readFilePrefix(fh, Buffer.allocUnsafe(st.size - cached.offset), cached.offset);
          const entry = foldLines(bytes, st, cached);
          rememberLineCount(p, entry);
          return entry.lines;
        }
      } finally {
        await fh.close().catch(() => undefined);
      }
    }
  }
  const entry = foldLines(await readFile(p), st);
  rememberLineCount(p, entry);
  return entry.lines;
}

/** 会话根目录里与事件同用 `.jsonl` 的 UI sidecar 名（不含扩展名）：它们**永远不是会话**。
 *  名单只收真的会撞扩展名的两枚——`projects.json` / `session-metadata.json` 与 `<id>.jsonl` 不冲突。 */
export const RESERVED_SESSION_IDS: readonly string[] = ["pins", "feedback"];
export const isReservedSessionId = (id: string): boolean => RESERVED_SESSION_IDS.includes(id);

function sessionHeadRecord(head: string): Record<string, unknown> | null {
  try {
    const raw = JSON.parse(head) as unknown;
    return isRecord(raw) ? raw : null;
  } catch {
    return null;
  }
}

function classifySessionHead(name: string, head: string | null): { isSession: boolean; hasFork: boolean } {
  if (head === null) return { isSession: true, hasFork: false };
  const event = sessionHeadRecord(head);
  const id = name.endsWith(".jsonl") ? name.slice(0, -".jsonl".length) : name;
  return {
    isSession: typeof event?.type === "string" || (!isReservedSessionId(id) && (event === null || !isSessionSidecarRecord(event))),
    hasFork: event?.type === "session_meta" && event.fork !== undefined,
  };
}

/** 目录扫描共用的会话判定（唯一一份）：sidecar 形状 ⇒ 不是会话；
 *  **保留名且首行证明不了是事件** ⇒ 也不是（pins/feedback 首行坏掉时实测会被列成会话）。
 *  用户真把会话命名成 pins（首行是事件）仍算会话——文件名不作主判据。 */
export function sessionFileIsSession(name: string, head: string | null): boolean {
  return classifySessionHead(name, head).isSession;
}

/** 会话 id 的**路径安全**问题（null = 合法）：读写既有会话只要求这一层。
 *  保留名不在此列——老档案里真有叫 pins 的会话时，读/续跑仍要能走。 */
export function sessionIdProblem(name: string): string | null {
  if (typeof name !== "string" || name.length === 0) return "会话名不能为空";
  if (name.length > MAX_SESSION_ID_LENGTH) return `会话名最长 ${String(MAX_SESSION_ID_LENGTH)} 字`;
  if (name.trim() !== name) return "会话名首尾不能有空白";
  if (/[/\\\u0000-\u001f.]/.test(name)) return "会话名不得含 / \\ . 或控制字符";
  return null;
}

/** 会话名合法性（读写/寻址）：可打印、无路径分隔符、不为点、长度 1–80。 */
export function isValidSessionName(name: string): boolean {
  return typeof name === "string" && sessionIdProblem(name) === null;
}

/** 创建一个**新名字**时的问题（null = 可用）：在路径安全之上再拒 UI sidecar 保留名——
 *  与 pins.jsonl / feedback.jsonl 同名会把两类数据写进同一个文件。 */
export function sessionNameProblem(name: string): string | null {
  const base = sessionIdProblem(name);
  if (base !== null) return base;
  if (isReservedSessionId(name)) return `「${name}」是 UI sidecar 的保留名，换一个`;
  return null;
}

/** 目录里一条路径是不是会话日志（读首行按上面那份唯一判定）。 */
export async function isSessionLogAt(path: string): Promise<boolean> {
  return (await readSessionLogHead(path)).isSession;
}

export async function readSessionLogHead(path: string): Promise<{ isSession: boolean; hasFork: boolean }> {
  return classifySessionHead(basename(path), await readHeadLine(path));
}

function sessionPath(root: string, id: string): string {
  if (!isValidSessionName(id)) throw new Error(`非法会话名: ${JSON.stringify(id)}`);
  return join(root, id + ".jsonl");
}

/** 发送队列 sidecar：未执行的用户消息不是 agent 业务事件，不写进 JSONL；独立原子 JSON
 *  随会话文件同生命周期（rename/delete 跟随），重启后由 main 读回、显式恢复发送。 */
export interface SessionQueueEntry {
  text: string;
  attachments: RunAttachmentReference[];
}

interface SessionQueueState {
  version: 1;
  items: SessionQueueEntry[];
}

const SESSION_QUEUE_VERSION = 1 as const;
const SESSION_QUEUE_MAX_ITEMS = 100;
const SESSION_QUEUE_MAX_TEXT = 100_000;
const SESSION_QUEUE_MAX_TOTAL_TEXT = 1_000_000;
const SESSION_QUEUE_MAX_ATTACHMENTS = 32;

export class SessionQueueCorruptError extends Error {
  constructor(filePath: string, reason: string) {
    // 与元数据侧同口径：拒因与出路同屏（这句会原样进「发送队列读取/保存失败」错误条）。
    super(`发送队列损坏，已拒绝覆盖: ${filePath} (${reason})——修好或删除该文件后重试`);
    this.name = "SessionQueueCorruptError";
  }
}

function queuePath(root: string, id: string): string {
  return sessionPath(root, id).replace(/\.jsonl$/, ".queue.json");
}

function validateSessionQueueEntry(raw: unknown, index: number): SessionQueueEntry {
  if (!isRecord(raw)) throw new Error(`发送队列第 ${String(index + 1)} 条不是对象`);
  const unknown = Object.keys(raw).filter((key) => key !== "text" && key !== "attachments");
  if (unknown.length > 0) throw new Error(`发送队列第 ${String(index + 1)} 条未知字段: ${unknown.join(", ")}`);
  if (typeof raw.text !== "string" || raw.text.trim() === "" || raw.text.length > SESSION_QUEUE_MAX_TEXT) {
    throw new Error(`发送队列第 ${String(index + 1)} 条 text 非法（非空且 ≤${String(SESSION_QUEUE_MAX_TEXT)} 字符）`);
  }
  if (!Array.isArray(raw.attachments) || raw.attachments.length > SESSION_QUEUE_MAX_ATTACHMENTS) {
    throw new Error(`发送队列第 ${String(index + 1)} 条 attachments 非法（数组且 ≤${String(SESSION_QUEUE_MAX_ATTACHMENTS)} 条）`);
  }
  const attachments: RunAttachmentReference[] = [];
  for (const rawAttachment of raw.attachments) {
    const parsed = parseRunAttachment(rawAttachment);
    if (!parsed.ok) throw new Error(`发送队列第 ${String(index + 1)} 条 attachments: ${parsed.error}`);
    attachments.push(parsed.value);
  }
  return { text: raw.text, attachments };
}

function validateSessionQueueItems(raw: unknown): SessionQueueEntry[] {
  if (!Array.isArray(raw) || raw.length > SESSION_QUEUE_MAX_ITEMS) {
    throw new Error(`发送队列条目非法（数组且 ≤${String(SESSION_QUEUE_MAX_ITEMS)} 条）`);
  }
  const items = raw.map((entry, index) => validateSessionQueueEntry(entry, index));
  const total = items.reduce((n, item) => n + item.text.length, 0);
  if (total > SESSION_QUEUE_MAX_TOTAL_TEXT) {
    throw new Error(`发送队列总文本过长（≤${String(SESSION_QUEUE_MAX_TOTAL_TEXT)} 字符）`);
  }
  return items;
}

function validateSessionQueueState(raw: unknown): SessionQueueState {
  if (!isRecord(raw) || raw.version !== SESSION_QUEUE_VERSION || !Object.prototype.hasOwnProperty.call(raw, "items")) {
    throw new Error("根对象/version/items 结构非法");
  }
  return { version: SESSION_QUEUE_VERSION, items: validateSessionQueueItems(raw.items) };
}

/** 读发送队列；缺文件 = 空队列。损坏或非法结构 fail-visible，绝不静默清空。 */
export async function readSessionQueue(root: string, id: string): Promise<SessionQueueEntry[]> {
  const p = queuePath(root, id);
  let text: string;
  try {
    text = await readFile(p, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    throw new SessionQueueCorruptError(p, error instanceof Error ? error.message : String(error));
  }
  try {
    return validateSessionQueueState(raw).items;
  } catch (error) {
    throw new SessionQueueCorruptError(p, error instanceof Error ? error.message : String(error));
  }
}

/** 原子写发送队列；空数组删文件，避免空 sidecar 长期留在目录里。
 *  **覆盖前先读旧档**：坏档不许被静默抹掉——读路径 fail-closed，写路径同口径
 *  （否则「已拒绝覆盖」这半句就是假话：下一次入队会把用户还能手工抢救的内容盖掉）。 */
export async function writeSessionQueue(root: string, id: string, entries: readonly SessionQueueEntry[]): Promise<void> {
  const items = validateSessionQueueItems(entries);
  const p = queuePath(root, id);
  let prev: string | null = null;
  try {
    prev = await readFile(p, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (prev !== null) {
    try {
      validateSessionQueueState(JSON.parse(prev) as unknown);
    } catch (error) {
      throw new SessionQueueCorruptError(p, error instanceof Error ? error.message : String(error));
    }
  }
  if (items.length === 0) {
    await rm(p, { force: true });
    return;
  }
  const state: SessionQueueState = { version: SESSION_QUEUE_VERSION, items };
  await writeFileAtomic(p, JSON.stringify(state, null, 2) + "\n");
}

/** 重命名会话时同步迁移队列 sidecar；源不存在 = false（幂等），目标冲突显式拒绝。 */
async function moveSessionSidecar(from: string, to: string, conflict: string): Promise<boolean> {
  const sourceExists = await stat(from).then(() => true, (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  });
  if (!sourceExists) return false;
  const targetExists = await stat(to).then(() => true, (error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  });
  if (targetExists) throw new Error(conflict);
  await rename(from, to);
  return true;
}

/** 未创建的根是空目录；权限、路径类型和 IO 故障必须交回调用方，不能伪装成零会话。 */
async function readSessionDirectory(root: string): Promise<string[]> {
  try {
    return await readdir(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** 扫描会话目录：mtime 降序（最近在上），行数 = 非空行数。
 *  metadataById 只做已存在 sidecar 的合并；缺失键不会补造 pinned/archived/projectId/时间。 */
export async function listSessions(
  root: string,
  metadataById?: ReadonlyMap<string, SessionMetadataRecord>,
): Promise<SessionInfo[]> {
  const names = await readSessionDirectory(root);
  const out: SessionInfo[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const id = name.slice(0, -".jsonl".length);
    const p = join(root, name);
    try {
      const st = await stat(p);
      if (!st.isFile()) continue;
      // 先读首行再数行：sidecar 在这里就被挡掉，不会为一个假会话把整份 pins/feedback 读一遍。
      const head = await readHeadLine(p);
      if (!sessionFileIsSession(name, head)) continue;
      const lines = await countSessionLines(p, st); // 未变即复用计数，不再整份读文件体
      const meta = head === null ? null : projectHeadLine(head); // 只读首行（旧实现在此之上还要整份 readFile 数行）
      const organization = metadataById?.get(id);
      out.push({
        id,
        mtimeMs: st.mtimeMs,
        lines,
        ...(meta?.badge ?? {}), // 徽标整体摊平：判定与字段成形都在 projectHeadLine，这里不再重判一遍
        ...(organization
          ? {
              title: organization.title,
              pinned: organization.pinned,
              archived: organization.archived,
              ...(organization.projectId !== undefined ? { projectId: organization.projectId } : {}),
              ...(organization.model !== undefined ? { model: organization.model } : {}),
              ...(organization.thinking !== undefined ? { thinking: organization.thinking } : {}),
              ...(organization.viewedAt !== undefined ? { viewedAt: organization.viewedAt } : {}),
              ...(organization.archivedAt !== undefined ? { archivedAt: organization.archivedAt } : {}),
              ...(organization.idleSince !== undefined ? { idleSince: organization.idleSince } : {}),
              ...(organization.resumeAttempts !== undefined ? { resumeAttempts: organization.resumeAttempts } : {}),
              createdAt: organization.createdAt,
              updatedAt: organization.updatedAt,
            }
          : {}),
      });
    } catch {
      // 竞态删除/不可读：跳过，不出现在列表
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** 东亚宽字符近似（CJK/韩文/全角记 2 格；其余 1 格）——只为标题截断配额，不追求 Unicode 全表。 */
function isWideChar(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe4f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

/** 首条消息 → 会话短标题（第十八遍，业主 21.50.54「对话命名也需要改」；纯函数可判卷）。
 *  规则：取首条非空行 → 剥 markdown 头/引用/列表前缀 → 空白压单格 → 显示宽超预算（CJK 记 2）
 *  即截断加「…」。全空（纯附件/纯换行）⇒ null——调用方保留时间戳名，不硬编凑。 */
export function deriveSessionTitle(message: string, maxWidth = 32): string | null {
  const firstLine = message.split(/\r?\n/).find((line) => line.trim() !== "");
  if (firstLine === undefined) return null;
  const cleaned = firstLine
    .replace(/^[\s>]+/, "") // 前导空白与引用符号
    .replace(/^#{1,6}\s+/, "") // markdown 标题
    .replace(/^[-*+]\s+/, "") // 无序列表
    .replace(/^\d+[.)]\s+/, "") // 有序列表
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned === "") return null;
  let width = 0;
  let out = "";
  for (const ch of cleaned) {
    const w = isWideChar(ch) ? 2 : 1;
    if (width + w > maxWidth) return out + "…";
    out += ch;
    width += w;
  }
  return out;
}

/** 会话根 → 工作区：CLI 与桌面都把根放在 `<workspace>/.agent/sessions`（同一形态）。
 *  只给「多根归属已经由解析器确定」的调用方用——拿任意临时目录来推工作区不是本函数的承诺。 */
export function workspaceOfSessionsRoot(root: string): string | null {
  const agent = dirname(root);
  if (basename(root) !== "sessions" || basename(agent) !== ".agent") return null;
  const workspace = dirname(agent);
  return workspace === agent ? null : workspace;
}

/** 新建会话；撞名时加序号。初始化失败时撤销本次创建的日志。 */
export async function createSession(
  root: string,
  name?: string,
  metadata?: { create(id: string, title: string): Promise<unknown> },
): Promise<string> {
  const base = name?.trim() || `会话 ${new Date().toLocaleString("sv-SE").replace(/[T]/g, " ").slice(0, 16)}`;
  if (sessionNameProblem(base) !== null) throw new Error(`非法会话名: ${JSON.stringify(name)}（${sessionNameProblem(base) ?? "未知原因"}）`);
  await mkdir(root, { recursive: true });
  // 独占创建（O_EXCL）把「查重 + 建文件」合成一个原子步：旧实现 stat 后 writeFile，
  // 两个并发调用（双击新建 / 编辑入口与发送入口同秒）会都看到 ENOENT、都写同一个文件，
  // 随后第二个的 metadata 回滚 rm 掉第一个刚建好的会话（实测 5/5）。
  let id = base;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  for (let attempt = 2; ; attempt += 1) {
    try {
      handle = await open(join(root, id + ".jsonl"), "wx");
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      id = `${base} (${String(attempt)})`;
    }
  }
  const file = join(root, id + ".jsonl");
  await handle.close(); // 空文件：JSONL 即会话，0 行 = 空投影
  // 新会话不许继承上一个同名会话的待发队列：JSONL 被外部删掉（CLI/手工/崩溃半写）而
  // sidecar 留在盘上时，同名字会被 createSession 复用 ⇒ 别人的待发消息会变成新会话的第一句。
  // 队列属于那条已被删掉的会话，不随名字传承——这里显式清掉，不留孤儿也不让它易主。
  await rm(queuePath(root, id), { force: true }).catch(() => undefined);
  if (metadata) {
    try {
      await metadata.create(id, id);
    } catch (error) {
      await rm(file, { force: true }).catch(() => undefined);
      throw error;
    }
  }
  return id;
}

/** 读取会话事件（重放投影）。 */
export function readSessionEvents(root: string, id: string): Promise<AgentEvent[]> {
  return replay(sessionPath(root, id));
}

/** 会话文件路径（runAgent 会话模式的 logPath）。 */
export function pathOf(root: string, id: string): string {
  return sessionPath(root, id);
}

/** 重命名：文件重命名（内容逐字不变，重放无损）；sidecar 跟随迁移，失败则回滚文件名。 */
export async function renameSession(
  root: string,
  oldId: string,
  newName: string,
  metadata?: Pick<SessionMetadataRepository, "rename">,
): Promise<string> {
  const from = sessionPath(root, oldId);
  // 重命名与运行中的 append 抢同一个 inode：句柄跟着旧文件走，新路径会缺一段事件。
  // 同删除：跨进程的持有者只能从会话锁文件看出来。
  if (isSessionLogBusy(from) || await sessionRunLockHeld(from)) {
    throw new Error(`会话正在运行，先停止再重命名: ${oldId}`);
  }
  markSessionMutating(from);
  try {
    return await renameSessionUnlocked(root, oldId, newName, metadata);
  } finally {
    unmarkSessionMutating(from);
  }
}

async function renameSessionUnlocked(
  root: string,
  oldId: string,
  newName: string,
  metadata?: Pick<SessionMetadataRepository, "rename">,
): Promise<string> {
  if (sessionNameProblem(newName) !== null) throw new Error(`非法会话名: ${JSON.stringify(newName)}（${sessionNameProblem(newName) ?? "未知原因"}）`);
  const from = sessionPath(root, oldId);
  const to = sessionPath(root, newName);
  await stat(from); // 不存在 → 抛错（fail loud）
  try {
    await stat(to);
    throw new Error(`目标会话名已存在: ${newName}`);
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith("目标会话名已存在")) {
      // 目标不存在 = 期望路径；其余错误（含 stat ENOENT）继续
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    } else {
      throw err;
    }
  }
  await invalidateEventLogHandle(from).catch(() => undefined);
  await rename(from, to);
  // 没有活着的持有者才走到这里：旧路径上的残留锁是崩溃遗留，随改名清掉（新名从干净状态开始）。
  await rm(`${from}.lock`, { force: true }).catch(() => undefined);
  const movedSidecars: { from: string; to: string }[] = [];
  try {
    for (const sidecar of [
      { from: queuePath(root, oldId), to: queuePath(root, newName), label: "队列" },
      { from: sessionPreferencesPath(from), to: sessionPreferencesPath(to), label: "偏好" },
    ]) {
      if (await moveSessionSidecar(sidecar.from, sidecar.to, `目标会话${sidecar.label}已存在: ${newName}`)) movedSidecars.push(sidecar);
    }
    if (metadata) await metadata.rename(oldId, newName, newName);
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const sidecar of movedSidecars.reverse()) {
      try {
        await moveSessionSidecar(sidecar.to, sidecar.from, `回滚目标 sidecar 已存在: ${oldId}`);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    try {
      await rename(to, from);
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors], `重命名会话失败且回滚不完整: ${oldId}`);
    }
    throw error;
  }
  // 裁剪附件按会话 id 命名：不随重命名迁移的话，之后删除新 id 只清新前缀，旧文件永久残留。
  try {
    const pruneDir = join(root, "prune-attachments");
    const fromPrefixes = [attachmentPrefixFor(oldId), legacyAttachmentPrefixFor(oldId)];
    const toPrefix = attachmentPrefixFor(newName);
    for (const name of await readdir(pruneDir)) {
      const fromPrefix = fromPrefixes.find((prefix) => name.startsWith(prefix));
      if (fromPrefix !== undefined) {
        await rename(join(pruneDir, name), join(pruneDir, toPrefix + name.slice(fromPrefix.length)));
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      console.warn("[sessions] 裁剪附件随重命名迁移失败:", err instanceof Error ? err.message : String(err));
    }
  }
  return newName;
}

/** 硬删除：只触及 sessions root 内已校验的单个 JSONL；metadata 一并清理，任一步失败都回滚暂存文件。 */
export async function deleteSession(
  root: string,
  id: string,
  metadata?: Pick<SessionMetadataRepository, "find" | "remove" | "restore">,
): Promise<void> {
  const source = sessionPath(root, id);
  // 运行中的会话有常驻写句柄：unlink 后 append 会写进已删除的 inode，事件静默消失。
  // 本进程的运行表只看得见自己；**另一个进程（CLI / 另一个窗口的主进程）**要看会话锁文件。
  if (isSessionLogBusy(source) || await sessionRunLockHeld(source)) {
    throw new Error(`会话正在运行，先停止再删除: ${id}`);
  }
  markSessionMutating(source);
  try {
    await deleteSessionUnlocked(root, id, metadata);
  } finally {
    unmarkSessionMutating(source);
  }
}

async function deleteSessionUnlocked(
  root: string,
  id: string,
  metadata?: Pick<SessionMetadataRepository, "find" | "remove" | "restore">,
): Promise<void> {
  const source = sessionPath(root, id);
  // 走到这里说明没有活着的持有者：任何残留锁都是崩溃遗留，随会话一起清掉。
  await rm(`${source}.lock`, { force: true }).catch(() => undefined);
  const staged = tmpPathFor(source);
  const stagedSidecars: { source: string; staged: string }[] = [];
  await invalidateEventLogHandle(source).catch(() => undefined);
  await rename(source, staged); // 先原子移出列表；清理失败可原名恢复
  try {
    for (const sidecarSource of [queuePath(root, id), sessionPreferencesPath(source)]) {
      const sidecarStaged = tmpPathFor(sidecarSource);
      try {
        await rename(sidecarSource, sidecarStaged);
        stagedSidecars.push({ source: sidecarSource, staged: sidecarStaged });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    for (const sidecar of [...stagedSidecars].reverse()) {
      try { await rename(sidecar.staged, sidecar.source); } catch (rollbackError) { rollbackErrors.push(rollbackError); }
    }
    try { await rename(staged, source); } catch (rollbackError) { rollbackErrors.push(rollbackError); }
    if (rollbackErrors.length > 0) throw new AggregateError([error, ...rollbackErrors], `删除会话失败且回滚不完整: ${id}`);
    throw error;
  }
  let record: SessionMetadataRecord | undefined;
  try {
    record = metadata ? await metadata.find(id) : undefined;
    if (record && metadata) await metadata.remove(id);
    await rm(staged, { force: false });
  } catch (error) {
    const rollbackErrors: unknown[] = [];
    if (record && metadata) {
      try {
        await metadata.restore(record);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    try {
      await rename(staged, source);
    } catch (rollbackError) {
      rollbackErrors.push(rollbackError);
    }
    for (const sidecar of [...stagedSidecars].reverse()) {
      try {
        await rename(sidecar.staged, sidecar.source);
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError);
      }
    }
    if (rollbackErrors.length > 0) {
      throw new AggregateError([error, ...rollbackErrors], `删除会话失败且回滚不完整: ${id}`);
    }
    throw error;
  }
  // JSONL 已确认删除后，sidecar 暂存文件是纯清理面；失败不把已完成的删除反签成失败。
  for (const sidecar of stagedSidecars) await rm(sidecar.staged, { force: true }).catch(() => undefined);
}

/** 空会话文件存在性检查。 */
export async function sessionExists(root: string, id: string): Promise<boolean> {
  try {
    await stat(sessionPath(root, id));
    return true;
  } catch {
    return false;
  }
}

/** 这个文件是不是**真会话日志**（不是 pins/feedback 这类 UI sidecar）。
 *  只读首行；空文件按会话算（新建后还没有事件）。 */
async function isSessionFile(path: string): Promise<boolean> {
  return await isSessionLogAt(path);
}

/** 精确到单个 id 的真会话检查（不需要扫整目录）：sessionLog 这类只读一条日志的通道用。
 *  比 sessionExists 多挡一层 sidecar——pins/feedback 与事件同为 .jsonl。 */
export async function isSessionInRoot(root: string, id: string): Promise<boolean> {
  if (isReservedSessionId(id)) return false;
  if (!(await sessionExists(root, id))) return false;
  return await isSessionFile(sessionPath(root, id));
}

/** 只做「会话 id 清单」的轻量扫描（2026-10-21 评审修）：只 stat + 读首行，
 *  **不整份读文件数行**。用量账本/日志查看只关心有哪些真会话，不需要 listSessions 的全量投影；
 *  侧栏的 icon/line 数仍走 listSessions。 */
export async function listSessionIds(root: string): Promise<string[]> {
  const names = await readSessionDirectory(root);
  const out: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const p = join(root, name);
    try {
      if (!(await stat(p)).isFile()) continue;
      if (!(await isSessionFile(p))) continue;
      out.push(name.slice(0, -".jsonl".length));
    } catch { /* 单个文件读不了：跳过；调用方的 skipped 面会按读取失败另行计数 */ }
  }
  return out;
}

// ---- M2f：sidechat 会话（独立 JSONL 文件组）----
// 主会话仍是 sessionsRoot/<id>.jsonl；sidechat 落在 sessionsRoot/sidechats/<id>/events.jsonl
// —— 每个 sidechat 一个目录（文件组），主会话列表扫描只看 *.jsonl 故不受污染。
// 首行 session_meta{kind:"sidechat", parent_session_id} 即会话类型标记。

export const SIDECHAT_DIR = "sidechats";

export function sidechatRoot(root: string): string {
  return join(root, SIDECHAT_DIR);
}

export function sidechatDir(root: string, id: string): string {
  if (!isValidSessionName(id)) throw new Error(`非法 sidechat 名: ${JSON.stringify(id)}`);
  return join(sidechatRoot(root), id);
}

/** sidechat 的事件文件（独立 JSONL）。 */
export function sidechatEventsPath(root: string, id: string): string {
  return join(sidechatDir(root, id), "events.jsonl");
}

/** 新建 sidechat 会话：建目录 + 空 events.jsonl + 首行 session_meta（kind/parent）。 */
export async function createSidechatSession(root: string, parentSessionId: string, name?: string): Promise<string> {
  const base = name?.trim() || `sidechat ${new Date().toLocaleString("sv-SE").replace(/[T]/g, " ").slice(0, 16)}`;
  if (!isValidSessionName(base)) throw new Error(`非法 sidechat 名: ${JSON.stringify(name)}`);
  let id = base;
  for (let i = 2; ; i++) {
    try {
      await stat(sidechatDir(root, id));
      id = `${base} (${String(i)})`;
    } catch {
      break;
    }
  }
  await mkdir(sidechatDir(root, id), { recursive: true });
  await writeFile(sidechatEventsPath(root, id), "", "utf8");
  await createEventLog(sidechatEventsPath(root, id)).append({
    type: "session_meta",
    kind: "sidechat",
    parent_session_id: parentSessionId,
  });
  return id;
}

export interface SidechatInfo {
  id: string;
  parentId: string | null;
  mtimeMs: number;
  /** 非空 JSONL 行数（与 SessionInfo.lines 同口径。旧实现报的是「解析成功的事件数」，
   *  两者只在文件含空行/坏行时分叉）。 */
  lines: number;
}

/** 扫描 sidechat 会话（可按父会话过滤）；mtime 降序。 */
export async function listSidechatSessions(root: string, parentId?: string): Promise<SidechatInfo[]> {
  let names: string[] = [];
  try {
    names = await readdir(sidechatRoot(root));
  } catch {
    return [];
  }
  const out: SidechatInfo[] = [];
  for (const name of names) {
    try {
      const st = await stat(join(sidechatRoot(root), name));
      if (!st.isDirectory()) continue;
      const p = sidechatEventsPath(root, name);
      // 父归属就在首行 session_meta ⇒ 只读头即可过滤。旧实现为了同一件事把**每个** sidechat 全量
      // 重放解析，再丢掉不匹配的那些——过滤条件越窄，白读的越多。
      const parent = (await readHeadMeta(p))?.parentSessionId ?? null;
      if (parentId !== undefined && parent !== parentId) continue;
      const lines = await countSessionLines(p, await stat(p));
      out.push({ id: name, parentId: parent, mtimeMs: st.mtimeMs, lines });
    } catch {
      // 竞态/不可读：跳过，不出现在列表
      // ⚠️ 一处口径变化（随之而来的取舍）：旧实现在这里 catch 的是 replay 的「中段坏行」抛错，
      //  ⇒ 那种 sidechat 从列表里**静默消失**；现在它照样列出（行数是真的），打开时仍由
      // readSidechatEvents 显式失败。列表可见但打不开，比凭空少一条更容易被发现了去查。
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** sidechat 事件（重放）。 */
export function readSidechatEvents(root: string, id: string): Promise<AgentEvent[]> {
  return replay(sidechatEventsPath(root, id));
}
