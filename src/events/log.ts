// 事件流：append-only JSONL，一事件一行。
// 本文件 = 存储引擎（常驻句柄缓存 / 半写尾行修复 / replay / forkSession）；协议面（类型 + KNOWN_TYPES）
// 住 ./types.ts。2026-10-17 从 index.ts 拆出（前 770 行是纯协议面，两张脸不再互相扰动行号）。公开面 = ./index.ts。
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, readFile, type FileHandle } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { enqueueByKey } from "../keyed-queue";
import { sameFileVersion } from "../fs-safe-read";
import { KNOWN_TYPES, type AgentEvent, type AssistantDeltaEvent } from "./types";
import { redactEventForLog } from "./redact";

// ---- A1（P0-A）：事件落盘常驻文件句柄 ----
// 旧实现 appendFile 每事件 open+write+close（实测 1,930 µs/事件）；createEventLog().append 被
// loop 对每个事件（含每个流式 token 块）调用。改为常驻 FileHandle 直写（实测 9.83 µs，196×）：
// 有界句柄缓存 + 按 path 串行解析。逐事件立即 write——**不引入用户态缓冲**，「先落 JSONL 再回调」
// 与崩溃窗口语义不变（不做微批）。
const LOG_HANDLE_MAX = 32;
interface CachedHandle {
  fh: FileHandle;
  dev: number;
  ino: number;
}
const logHandles = new Map<string, CachedHandle>();
const logWrites = new Map<string, Promise<void>>();

/** Uncertain tails beyond this limit must remain untouched. */
const TAIL_SCAN_CAP = 64 << 20;

function isEventRecord(value: unknown): value is AgentEvent {
  return value !== null && typeof value === "object" && typeof (value as { type?: unknown }).type === "string";
}

/** Find the last nonblank row's newline without consuming any of its original bytes. */
async function endOfNonblankRows(fh: FileHandle, end: number, changed: () => Error): Promise<number> {
  const limit = Math.max(0, end - TAIL_SCAN_CAP);
  let nextNewline = end;
  let cursor = end;
  while (cursor > limit) {
    const start = Math.max(limit, cursor - 64 * 1024);
    const bytes = Buffer.allocUnsafe(cursor - start);
    if ((await fh.read(bytes, 0, bytes.length, start)).bytesRead !== bytes.length) throw changed();
    let first = 0;
    // A chunk may start midway through UTF-8 whitespace. Leave the partial character for the preceding chunk.
    if (start > 0) {
      while (first < 3 && first < bytes.length && (bytes[first]! & 0xc0) === 0x80) first++;
    }
    const text = bytes.toString("utf8", first);
    const nonblank = text.trimEnd();
    const afterText = bytes.length - Buffer.byteLength(text.slice(nonblank.length));
    const newline = bytes.indexOf(0x0a, afterText);
    if (newline >= 0) nextNewline = start + newline + 1;
    if (nonblank !== "") return nextNewline;
    if (start + first === cursor) break;
    cursor = start + first;
  }
  if (cursor === 0) return 0;
  throw new Error("日志尾部空行超过可安全处理范围，原文件未修改");
}

/** Retain a complete record even when the writer died before its newline. Truncate only a
 *  malformed tail whose full byte range is known. Mid-log corruption is handled by replay. */
async function repairPartialTail(
  path: string, fh: FileHandle, isRecord: (value: unknown) => boolean,
): Promise<void> {
  const before = await fh.stat({ bigint: true });
  const size = Number(before.size);
  if (size === 0) return;
  const last = Buffer.allocUnsafe(Math.min(2, size));
  const changed = () => new Error(`日志尾部读取时发生变化，原文件未修改：${path}`);
  if ((await fh.read(last, 0, last.length, size - last.length)).bytesRead !== last.length) throw changed();
  if (last.at(-1) === 0x0a) {
    if (last[0] === 0x7d) return; // 正常写入以 } 和换行结尾
    const end = await endOfNonblankRows(fh, size, changed);
    if (end < size) {
      if (!sameFileVersion(before, await fh.stat({ bigint: true }))) throw changed();
      await fh.truncate(end);
      invalidateInodeReplay(before);
    }
    return;
  }
  let pos = size;
  const scanStart = Math.max(0, size - TAIL_SCAN_CAP - 1);
  const chunk = 64 * 1024;
  let cut: number | null = null;
  while (pos > scanStart) {
    const start = Math.max(scanStart, pos - chunk);
    const len = pos - start;
    const buf = Buffer.allocUnsafe(len);
    if ((await fh.read(buf, 0, len, start)).bytesRead !== len) throw changed();
    const idx = buf.lastIndexOf(0x0a);
    if (idx >= 0) {
      cut = start + idx + 1; // 指向最后一个换行符之后
      break;
    }
    pos = start;
  }
  if (cut === null && pos === 0) cut = 0;
  if (cut === null || size - cut > TAIL_SCAN_CAP) {
    throw new Error(`日志尾部超过 ${String(TAIL_SCAN_CAP >> 20)} MiB 无换行，无法安全续写，原文件未修改：${path}`);
  }
  const tail = Buffer.allocUnsafe(size - cut);
  if ((await fh.read(tail, 0, tail.length, cut)).bytesRead !== tail.length) throw changed();
  const nonblankCut = await endOfNonblankRows(fh, cut, changed);
  if (!sameFileVersion(before, await fh.stat({ bigint: true }))) throw changed();
  let parsed: unknown;
  try {
    parsed = JSON.parse(tail.toString("utf8").trim());
  } catch {
    // The entire tail was read, so invalid JSON is an incomplete record.
  }
  if (isRecord(parsed)) {
    if (nonblankCut !== cut) throw new Error(`完整尾事件之前有空行，无法安全续写，原文件未修改：${path}`);
    if ((await fh.write("\n")).bytesWritten !== 1) throw new Error(`日志尾行的换行未完整写入：${path}`);
    console.warn(`[events] 检测到完整尾事件缺少换行：已补换行保留（${String(tail.length)} 字节，不裁剪）：${path}`);
    return;
  }
  await fh.truncate(nonblankCut);
  invalidateInodeReplay(before);
  console.warn(
    `[events] 检测到半写尾行（上次写入未完成，多半是被硬杀在写中途）：已丢弃未成行的 ${String(size - nonblankCut)} 字节并续写：${path}`,
  );
}

/** 解析（必要时新建）path 的常驻句柄。inode 校验是必须的：agent-runner 会先 rm(logPath) 再
 *  createEventLog——不校验会把事件写进已 unlink 的旧 inode（静默丢数据）。 */
async function resolveHandleInner(path: string, isRecord: (value: unknown) => boolean): Promise<FileHandle> {
  // Open first, then compare the handle's identity with the cache. This removes
  // the path-stat/use window and refuses a final-component symlink.
  const fh = await open(
    path,
    constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  try {
    const { dev, ino } = await fh.stat();
    const cached = logHandles.get(path);
    if (cached?.dev === dev && cached.ino === ino) {
      await fh.close();
      return logHandles.get(path) === cached ? cached.fh : resolveHandleInner(path, isRecord);
    }
    if (cached !== undefined) {
      logHandles.delete(path);
      await cached.fh.close().catch(() => undefined);
    }
    await repairPartialTail(path, fh, isRecord);
    if (logHandles.size >= LOG_HANDLE_MAX) {
      const oldest = logHandles.entries().next().value;
      if (oldest !== undefined) {
        logHandles.delete(oldest[0]);
        void oldest[1].fh.close().catch(() => undefined);
      }
    }
    logHandles.set(path, { fh, dev, ino });
    return fh;
  } catch (error) {
    await fh.close().catch(() => undefined);
    throw error;
  }
}

export function resolveHandle(path: string, isRecord: (value: unknown) => boolean = isEventRecord): Promise<FileHandle> {
  return enqueueByKey(logWrites, path, () => resolveHandleInner(path, isRecord));
}

/** Queue writes through confirmation so the next append can repair an incomplete row first. */
export function appendLogLine(
  path: string,
  line: () => string,
  isRecord: (value: unknown) => boolean,
  handle: FileHandle | null = null,
): Promise<FileHandle> {
  return enqueueByKey(logWrites, path, async () => {
    while (handle === null || logHandles.get(path)?.fh !== handle) handle = await resolveHandleInner(path, isRecord);
    const bytes = Buffer.from(line(), "utf8");
    const { bytesWritten } = await handle.write(bytes);
    if (bytesWritten !== bytes.length) {
      if (logHandles.get(path)?.fh === handle) await invalidateEventLogHandle(path);
      throw new Error(`日志未完整写入（${bytesWritten}/${bytes.length} 字节）：${path}`);
    }
    return handle;
  });
}

export interface EventLog {
  /** 追加一个事件到日志末尾；只追加，永不改写已有内容。 */
  append(event: AgentEvent): Promise<void>;
  /** A1：关闭本实例常驻句柄（可选）。退出路径由 closeAllEventLogs 统一收；单实例可显式回收。 */
  close?(): Promise<void>;
}

/** 创建绑定到日志路径的事件流。 */
export function createEventLog(path: string): EventLog {
  // 同一个实例可绕过重复打开，失效时由 appendLogLine 获取当前句柄。
  let cur: FileHandle | null = null;
  return {
    async append(event) {
      if (!event || typeof event.type !== "string" || !Object.hasOwn(KNOWN_TYPES, event.type)) {
        throw new Error(`未知事件类型: ${JSON.stringify((event as { type?: unknown })?.type)}`);
      }
      // A8（审查）：轻量 payload 校验——{"type":"tool_result"} 缺 output 会一路流进
      // serializeConversation 并在压缩时抛错；写入口 fail-loud 比读路径深处的类型错误可诊断得多。
      if (event.type === "tool_result" && typeof (event as { output?: unknown }).output !== "string") {
        throw new Error("tool_result 事件缺 output 字符串（写入被拒）");
      }
      if (
        (event.type === "user_message" || event.type === "assistant_message") &&
        typeof (event as { content?: unknown }).content !== "string"
      ) {
        throw new Error(event.type + " 事件缺 content 字符串（写入被拒）");
      }
      cur = await appendLogLine(path, () => {
        // 时间戳同时用于实时推送与日志，脱敏只应用于落盘记录。
        const holder = event as { ts?: number };
        if (holder.ts === undefined) holder.ts = Date.now();
        return JSON.stringify(redactEventForLog(event)) + "\n";
      }, isEventRecord, cur);
    },
    async close() {
      // 关闭本实例对应 path 的缓存句柄（仅当缓存中仍是本实例解析的那个）。不在 append 后自动关闭。
      if (cur === null) return;
      const cached = logHandles.get(path);
      if (cached && cached.fh === cur) {
        logHandles.delete(path);
        await cur.close().catch(() => undefined);
      }
      cur = null;
    },
  };
}

/** X2：查询某 path 当前是否已有常驻句柄（供调用方决定是否需要先建父目录——本机实测
 *  `mkdir(recursive)` ≈ 2.1ms/次，是 10k 级 append 的主成本，已解析过就必须跳过）。 */
export function hasEventLogHandle(path: string): boolean {
  return logHandles.has(path);
}

/** X2：显式失效某个 path 的常驻句柄（从缓存删除并 close，错误一律吞掉）。**幂等**（不存在时无操作）。
 *  用途：同路径文件被**覆盖写**（如 journal 的 read→rename 收敛）后，缓存句柄仍指向旧 inode，
 *  后续写入会静默丢失——必须显式失效，让下次写入重新 resolve 到新 inode。
 *  实例侧的 cur 引用会在下次 append 的核对中自然失配（cur !== 缓存当前句柄）→ 自动重新解析。
 *  ⚠️ 这是**显式契约，不是补丁**：当前 `resolveHandleInner` 的 inode 校验已能兜住 rename 覆盖
 *  （旧句柄 ino ≠ 新文件 ino → 自动关旧开新），保留本函数是为了**不依赖该隐式行为**，并在将来
 *  journal 路径也引入实例级句柄记忆化（如 X1 的 cur 快路径，会绕过 inode 校验）时仍然安全——
 *  **不要因为它看起来冗余就删掉**。 */
export async function invalidateEventLogHandle(path: string): Promise<void> {
  const cached = logHandles.get(path);
  if (cached === undefined) return;
  logHandles.delete(path);
  await cached.fh.close().catch(() => undefined);
}

/** A1：退出路径统一关闭全部常驻句柄（错误一律吞掉——退出路径不能抛）。 */
export async function closeAllEventLogs(): Promise<void> {
  const handles = [...logHandles.values()];
  logHandles.clear();
  for (const h of handles) await h.fh.close().catch(() => undefined);
}

/** 两条入口共用的「非尾部坏行」判据与文案：replay 与 replayIncremental 必须给同一个裁决——
 *  否则同一份损坏文件在全量入口炸、在增量入口静默产出错位投影（id=行号契约只在一条入口成立）。 */
class DamagedLogPrefix extends Error {}

function midBadLineError(path: string, midBad: number[]): Error {
  return new DamagedLogPrefix(
    `会话日志有 ${String(midBad.length)} 条非尾部坏行（首在第 ${String(midBad[0])} 行）：跳过会使事件 id 与 1-based 行号错位，` +
      `血缘/分支/压缩 id 全部失准，请修复该文件或从备份恢复: ${path}`,
  );
}

function parseLogRows(path: string, raw: string, previous?: ReplayCacheEntry) {
  const events: AgentEvent[] = [];
  const bad: number[] = [];
  let lastGood = 0;
  const lines = raw.split("\n");
  const count = raw === "" || raw.endsWith("\n") ? lines.length - 1 : lines.length;
  const start = previous?.line ?? 0;
  for (let i = 0; i < count; i++) {
    const text = lines[i].trim();
    const line = start + i + 1;
    const event = text === "" ? null : parseReplayLine(text);
    if (event === null) {
      bad.push(line);
    } else {
      events.push(event);
      lastGood = line;
    }
  }
  const oldTail = previous?.tailBad ?? [];
  const midBad = [...(events.length ? oldTail : []), ...bad.filter((line) => line < lastGood)];
  if (midBad.length > 0) throw midBadLineError(path, midBad);
  return { events, line: start + count, badCount: bad.length, tailBad: events.length ? bad : [...oldTail, ...bad] };
}

/** 重放：按写入顺序读回全部事件。untilEventId 给定时只重放到该事件点（含）。
 * 事件 id = 1-based 行号（append-only 保证永不漂移），即「事件点」。
 * A1（审查）：逐行容错——崩溃/并发写把尾行写成半行不再炸掉整会话（旧实现一行坏 = 所有
 * replay 调用点连锁失败 = 会话永久不可打开）。
 * 容错边界（审查 S1-4 修正）：只容忍**损坏后缀**（最后一个有效事件之后的坏行）。中段坏行
 * 不得跳过——「id = 1-based 行号」是跨文件契约（origin.source_event_ids、untilEventId、
 * compaction 的 compressed_event_ids、prune、promote 的 events[id-1] 全按此取事件），
 * 跳一行会让其后所有 id 静默错位一格：promote 取到错误的源消息、fork/回滚落错事件点。
 * 那种文件真已损坏，显式失败比静默错数据安全（与 agent-loop「不猜」的口径一致）。 */
export async function replay(path: string, untilEventId?: string): Promise<AgentEvent[]> {
  return replayText(path, await readFile(path, "utf8"), untilEventId);
}

/** Read the events and their evidence digest from the same bytes. */
export async function replayWithHash(path: string): Promise<ReplaySnapshot & { sha256: string }> {
  const { bytes, rows, unchanged } = await readLogSnapshot(path);
  return { events: rows.events, sha256: createHash("sha256").update(bytes).digest("hex"), unchanged };
}

function readLogRows(path: string, raw: string): ReturnType<typeof parseLogRows> {
  const rows = parseLogRows(path, raw);
  if (rows.badCount > 0) console.warn(`[events] replay 跳过尾部 ${String(rows.badCount)} 条坏行（降级容错）: ${path}`);
  return rows;
}

function replayText(path: string, raw: string, untilEventId?: string): AgentEvent[] {
  const { events } = readLogRows(path, raw);
  if (untilEventId === undefined) return events;
  const n = Number(untilEventId);
  if (!Number.isInteger(n) || n < 1 || n > events.length) {
    throw new Error(`无效 untilEventId: ${JSON.stringify(untilEventId)}（会话共 ${events.length} 条事件）`);
  }
  return events.slice(0, n);
}

export interface ReplayByteBudget { remaining: number }

export class ReplayBudgetExceeded extends Error {
  constructor() { super("会话历史超过剩余搜索字节预算"); }
}

/** Finish a complete file within a shared budget. Appends after stat belong to the next read. */
export async function replayWithinBudget(path: string, budget: ReplayByteBudget): Promise<AgentEvent[]> {
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(`会话日志不是普通文件：${path}`);
    if (info.size > budget.remaining) throw new ReplayBudgetExceeded();
    const buffer = Buffer.allocUnsafe(info.size);
    let read = 0;
    while (read < buffer.length) {
      const { bytesRead } = await file.read(buffer, read, buffer.length - read, read);
      if (bytesRead === 0) break;
      read += bytesRead;
      budget.remaining -= bytesRead;
    }
    return replayText(path, buffer.toString("utf8", 0, read));
  } finally {
    await file.close();
  }
}

// ---- A5（审查根因 5）：增量重放——session-provider/sidechat 每轮全量读盘 → 只解析追加段 ----
// 会话 JSONL append-only：按 (ino, 完整行字节偏移) 缓存已解析事件数组，每轮只读尾部新行。
// 坏行裁决与 replay 同一条（共用 midBadLineError）：**尾坏可容、非尾坏必炸**，且「当时在尾部」
// 不是永久豁免——崩溃留下的半行会被下一次 append 粘成一条完整的坏行，此后再追加就成了中段坏行；
// 那时 replay 会抛，增量若继续静默跳过，缓存下标就与 1-based 行号错位（正是 S1-4 要防的）。
// 投影本身仍是每轮全量（O(n)），增量折叠需处理 compaction 失效语义——收口留位第三批。
// （2026-11-19 对抗复核后**维持不接**，理由从此写死在这：主会话接增量折叠要同时过三道深语义坑——
//  ① replayIncremental 刻意每次交副本（B8：并发消费方在 await 间隙各推一次 ⇒ 身份必须隔离），
//    而增量折叠器的 invalidation 认**数组身份**，副本 ⇒ 每轮照样重建，白接；
//  ② 分叉会话走 projectSessionContext 的 view 路，投影器不覆盖；
//  ③ prune replacements 每请求重算，投影器的 replacements 是构造期冻结量。
// 三坑合计 = 每请求省几十 ms 换并发隔离与叉路正确性两处风险，负期望。等真有长会话实测数据再立案。）
const replayCache = new Map<string, ReplayCacheEntry>();
function invalidateInodeReplay(version: BigIntStats): void {
  for (const [path, entry] of replayCache) {
    if (entry.version.dev === version.dev && entry.version.ino === version.ino) replayCache.delete(path);
  }
}

/** line = 已消费的完整行数（下一批第 i 行的绝对行号 = line + i + 1）；
 *  tailBad = 已跳过、当批仍在尾部的坏行行号（其后一旦出现新事件即转为非尾部 → 抛）。 */
interface ReplayCacheEntry {
  version: BigIntStats;
  offset: number;
  events: AgentEvent[];
  line: number;
  tailBad: number[];
  toolCalls: Map<string, number>;
}
const REPLAY_CACHE_MAX = 32;

function parseReplayLine(t: string): AgentEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(t);
  } catch {
    return null;
  }
  return isEventRecord(parsed) ? parsed : null;
}

/** B8 同型（审查 S1-2）：共享缓存的「读尾部 + push + offset 推进」在 await 间隙会被并发
 *  消费方各推一次（主会话 assemble 与 sidechat 读主会话投影可同时在飞）=> 该轮投影重复事件、
 *  offset 越界。按 path 维护在途 Promise 链串行化，且每次交出副本，缓存本体不外泄。 */
const replayChain = new Map<string, Promise<void>>();

function rememberReplay(path: string, entry: ReplayCacheEntry): void {
  if (!replayCache.has(path) && replayCache.size >= REPLAY_CACHE_MAX) {
    const oldest = replayCache.keys().next().value;
    if (oldest !== undefined) replayCache.delete(oldest);
  }
  replayCache.set(path, entry);
}

function cacheLogRows(
  path: string, version: BigIntStats, offset: number,
  rows: ReturnType<typeof parseLogRows>, previous?: ReplayCacheEntry,
): ReplayCacheEntry {
  const events = previous?.events ?? rows.events;
  const toolCalls = previous?.toolCalls ?? new Map<string, number>();
  const lineBefore = previous?.line ?? 0;
  rows.events.forEach((event, i) => {
    if (event.type === "tool_call" && typeof event.id === "string") toolCalls.set(event.id, lineBefore + i + 1);
    if (previous !== undefined) events.push(event);
  });
  const entry = { version, offset, events, line: rows.line, tailBad: rows.tailBad, toolCalls };
  rememberReplay(path, entry);
  return entry;
}

export interface ReplaySnapshot {
  events: AgentEvent[];
  unchanged(path: string): Promise<boolean>;
}

export type RunStartLog = ReplaySnapshot;

async function readLogSnapshot(path: string, rejectSymlink = false) {
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (rejectSymlink ? (constants.O_NOFOLLOW ?? 0) : 0);
  const file = await open(path, flags);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile()) throw new Error(`会话日志不是普通文件：${path}`);
    const bytes = await file.readFile();
    const after = await file.stat({ bigint: true });
    const rows = readLogRows(path, bytes.toString("utf8"));
    const stable = before.size === BigInt(bytes.length) && sameFileVersion(before, after);
    return {
      bytes, rows, version: stable ? after : null,
      async unchanged(candidate: string): Promise<boolean> {
        if (candidate !== path || !stable || rows.badCount > 0) return false;
        const current = await lstat(path, { bigint: true }).catch(() => null);
        return current !== null && sameFileVersion(after, current);
      },
    };
  } finally {
    await file.close();
  }
}

/** Read fresh disk state and seed incremental replay with the same complete prefix. */
export function replayAtRunStart(path: string): Promise<RunStartLog> {
  return enqueueByKey(replayChain, path, async () => {
    replayCache.delete(path);
    const { bytes, rows, version, unchanged } = await readLogSnapshot(path, true);
    if (version !== null && (bytes.length === 0 || bytes.at(-1) === 0x0a)) {
      cacheLogRows(path, version, bytes.length, rows);
    }
    return { events: rows.events.slice(), unchanged };
  });
}

export function replayIncremental(path: string): Promise<AgentEvent[]> {
  return enqueueByKey(replayChain, path, async () => readReplayCache(path)?.events.slice() ?? []);
}

function readReplayCache(path: string, followSymbolic = false): ReplayCacheEntry | null {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (followSymbolic ? 0 : (constants.O_NOFOLLOW ?? 0)));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP" && !followSymbolic) throw new Error(`会话日志是软链，拒绝跟随: ${path}`);
    if (code !== "ENOENT") throw err;
    replayCache.delete(path); // 会话文件被清理：缓存同步失效
    return null;
  }
  try {
    const st = fstatSync(fd, { bigint: true });
    const known = replayCache.get(path);
    const size = Number(st.size);
    // A growing log is normally an append. An equal-sized or shorter file
    // whose version changed must be parsed again, even on the same inode.
    const cached = known?.version.dev === st.dev && known.version.ino === st.ino && known.offset <= size &&
      (st.size > known.version.size || sameFileVersion(known.version, st)) ? known : undefined;
    const start = cached?.offset ?? 0;
    let bytes: Buffer;
    if (cached === undefined) {
      bytes = readFileSync(fd);
    } else {
      const length = size - start;
      if (length === 0) return cached;
      const buffer = Buffer.allocUnsafe(length);
      bytes = buffer.subarray(0, readSync(fd, buffer, 0, length, start));
    }
    // Advance only past complete lines, using disk bytes even when UTF-8 decoding replaces a character.
    const consumed = bytes.lastIndexOf(0x0a) + 1;
    if (consumed === 0 && cached !== undefined) {
      cached.version = st;
      return cached;
    }
    const rows = parseLogRows(path, bytes.toString("utf8", 0, consumed), cached);
    if (rows.badCount > 0) console.warn(`[events] replayIncremental 跳过尾部 ${String(rows.badCount)} 条坏行（降级容错）: ${path}`);
    return cacheLogRows(path, st, start + consumed, rows, cached);
  } finally {
    closeSync(fd);
  }
}

/** Locate the most recent complete tool call using the physical line number. */
export function findToolCallEventId(path: string, callId: string): Promise<number> {
  return enqueueByKey(replayChain, path, async () => {
    try {
      return readReplayCache(path, true)?.toolCalls.get(callId) ?? 0;
    } catch (error) {
      if (!(error instanceof DamagedLogPrefix)) throw error;
      // Legacy tool lookup can count damaged rows without constructing a conversation.
      const bytes = await readFile(path);
      const end = bytes.lastIndexOf(0x0a);
      if (end < 0) return 0;
      const lines = bytes.toString("utf8", 0, end).split("\n");
      for (let i = lines.length - 1; i >= 0; i--) {
        const row = parseReplayLine(lines[i]!.trim());
        if (row?.type === "tool_call" && row.id === callId) return i + 1;
      }
      return 0;
    }
  });
}

/** 流式渲染的合成基底：同一轮回复的增量片段按序拼回完整文本。 */
export function mergeAssistantDeltas(deltas: AssistantDeltaEvent[], callId?: string): string {
  return deltas
    .filter((d) => callId === undefined || d.callId === callId)
    .map((d) => d.text)
    .join("");
}

export interface ForkResult {
  /** 新会话目录。 */
  sessionDir: string;
  /** 新会话事件文件路径。 */
  eventsPath: string;
  /** 新会话事件条数 = N + 1（session_meta）。 */
  count: number;
}

/** 会话分支：从事件点 eventId 派生新会话目录。
 * 内容 = 原会话前 N 条（含该事件点）+ 一条 session_meta{branch_of: 原会话路径}。
 * 原会话文件只读，字节不变；新文件从空日志 append-only 写出。 */
export async function forkSession(sessionPath: string, eventId: string, targetDir?: string): Promise<ForkResult> {
  const all = await replay(sessionPath);
  const n = Number(eventId);
  if (!Number.isInteger(n) || n < 1 || n > all.length) {
    throw new Error(`无效 eventId: ${JSON.stringify(eventId)}（会话共 ${all.length} 条事件）`);
  }
  const dir = targetDir ?? join(dirname(sessionPath), `${basename(sessionPath, ".jsonl")}-fork-${Date.now()}`);
  const eventsPath = join(dir, "events.jsonl");
  await mkdir(dir, { recursive: true });
  const log = createEventLog(eventsPath);
  for (const e of all.slice(0, n)) await log.append(e);
  await log.append({ type: "session_meta", branch_of: sessionPath });
  return { sessionDir: dir, eventsPath, count: n + 1 };
}
