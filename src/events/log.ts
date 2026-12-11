// 事件流：append-only JSONL，一事件一行。
// 本文件 = 存储引擎（常驻句柄缓存 / 半写尾行修复 / replay / forkSession）；协议面（类型 + KNOWN_TYPES）
// 住 ./types.ts。2026-10-17 从 index.ts 拆出（前 770 行是纯协议面，两张脸不再互相扰动行号）。公开面 = ./index.ts。
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { mkdir, open, readFile, type FileHandle } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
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
/** 按 path 串行化句柄解析（照抄 replayChain 写法）：并发 append 在 await 间隙不得各开一次句柄。 */
const logHandleChain = new Map<string, Promise<FileHandle>>();
const logAppendChain = new Map<string, Promise<void>>();

function serializeAppend(path: string, operation: () => Promise<void>): Promise<void> {
  const key = resolve(path);
  const previous = logAppendChain.get(key);
  const job = (previous === undefined ? Promise.resolve() : previous.catch(() => undefined)).then(operation);
  const tail = job.then(() => undefined, () => undefined);
  logAppendChain.set(key, tail);
  return job.finally(() => {
    if (logAppendChain.get(key) === tail) logAppendChain.delete(key);
  });
}

/** Uncertain tails beyond this limit must remain untouched. */
const TAIL_SCAN_CAP = 64 << 20;

export function isEventRecord(value: unknown): value is AgentEvent {
  return value !== null && typeof value === "object" && typeof (value as { type?: unknown }).type === "string";
}

/** Authorization reads accept only JSON objects with string-valued metadata patches. */
function isPlainStringRecord(value: unknown): value is Record<string, string> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null)
    && Object.values(value).every((entry) => typeof entry === "string");
}

/** Validate already-parsed events at the authorization boundary. Forgiving replay can use this
 *  to validate its surviving prefix without rejecting the malformed tail it deliberately skips. */
export function validateEventsStrict(events: readonly AgentEvent[]): void {
  for (const parsed of events) {
    if (!Object.hasOwn(KNOWN_TYPES, parsed.type)) throw new Error("日志包含未知事件类型");
    if (parsed.type === "session_meta_update") {
      const patch: unknown = parsed.patch;
      if (!isPlainStringRecord(patch)) throw new Error("日志包含非法的 session_meta_update 补丁");
    }
    if (parsed.type === "session_rewind") {
      const target: unknown = parsed.to_event_id;
      if (typeof target !== "number" || !Number.isInteger(target) || target < 1) {
        throw new Error("日志包含非法的 session_rewind 目标");
      }
    }
  }
}

/** Strict event read for authorization: only a missing file is empty history.
 * Unlike replay's crash-tolerant tail handling, every non-empty line must be a known event with
 * valid authorization-control fields. Errors are fixed so record values, content, and paths do not
 * leak through this boundary; the forgiving `isEventRecord`/`replay` contract stays unchanged. */
export async function readEventsStrict(path: string): Promise<AgentEvent[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const events: AgentEvent[] = [];
  raw.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`日志第 ${String(index + 1)} 行不是合法 JSON`);
    }
    if (!isEventRecord(parsed)) throw new Error(`日志第 ${String(index + 1)} 行不是事件记录`);
    events.push(parsed);
  });
  validateEventsStrict(events);
  return events;
}

/** Retain a complete record even when the writer died before its newline. Truncate only a
 *  malformed tail whose full byte range is known. Mid-log corruption is handled by replay. */
async function repairPartialTail(
  path: string, fh: FileHandle, isRecord: (value: unknown) => boolean,
): Promise<void> {
  const { size, mtimeMs } = await fh.stat();
  if (size === 0) return;
  const last = Buffer.allocUnsafe(1);
  const changed = () => new Error(`日志尾部读取时发生变化，原文件未修改：${path}`);
  if ((await fh.read(last, 0, 1, size - 1)).bytesRead !== 1) throw changed();
  if (last[0] === 0x0a) return; // 以换行收尾：没有半写尾行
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
  const current = await fh.stat();
  if (current.size !== size || current.mtimeMs !== mtimeMs) throw changed();
  let parsed: unknown;
  try {
    parsed = JSON.parse(tail.toString("utf8").trim());
  } catch {
    // The entire tail was read, so invalid JSON is an incomplete record.
  }
  if (isRecord(parsed)) {
    await fh.write("\n");
    console.warn(`[events] 检测到完整尾事件缺少换行：已补换行保留（${String(tail.length)} 字节，不裁剪）：${path}`);
    return;
  }
  await fh.truncate(cut);
  console.warn(
    `[events] 检测到半写尾行（上次写入未完成，多半是被硬杀在写中途）：已丢弃未成行的 ${String(tail.length)} 字节并续写：${path}`,
  );
}

/** 解析（必要时新建）path 的常驻句柄。inode 校验是必须的：agent-runner 会先 rm(logPath) 再
 *  createEventLog——不校验会把事件写进已 unlink 的旧 inode（静默丢数据）。 */
async function resolveHandleInner(path: string, isRecord: (value: unknown) => boolean): Promise<FileHandle> {
  const cached = logHandles.get(path);
  // Open first, then compare the handle's identity with the cache. This removes
  // the path-stat/use window and refuses a final-component symlink.
  const fh = await open(
    path,
    constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0),
    0o600,
  );
  const st = await fh.stat();
  if (cached && st.dev === cached.dev && st.ino === cached.ino) {
    await fh.close();
    return cached.fh;
  }
  if (cached) {
    // 旧 inode 已被 unlink/替换：关掉旧句柄（忽略错误）并从缓存删除
    logHandles.delete(path);
    await cached.fh.close().catch(() => undefined);
  }
  let current;
  try {
    await repairPartialTail(path, fh, isRecord);
    current = await fh.stat();
  } catch (error) {
    await fh.close().catch(() => undefined);
    throw error;
  }
  if (logHandles.size >= LOG_HANDLE_MAX) {
    // 有界：淘汰最早插入的一条并关闭其句柄（照抄 replayCache 的淘汰写法；Map 插入序即 LRU-ish，
    // 不做访问序更新，保持简单）。
    const oldest = logHandles.keys().next().value;
    if (oldest !== undefined) {
      const old = logHandles.get(oldest);
      logHandles.delete(oldest);
      if (old) await old.fh.close().catch(() => undefined);
    }
  }
  logHandles.set(path, { fh, dev: current.dev, ino: current.ino });
  return fh;
}

/** 串行化入口（照抄 replayIncremental）：同一 path 的解析按到达顺序执行，跑完即回收链（有界）。
 *  scheduler journal 共用缓存与修复流程，但用自己的行校验避免把已决记录误判为半写。 */
export async function resolveHandle(path: string, isRecord: (value: unknown) => boolean = isEventRecord): Promise<FileHandle> {
  const prev = logHandleChain.get(path);
  const job = (prev === undefined ? Promise.resolve() : prev.catch(() => undefined)).then(() =>
    resolveHandleInner(path, isRecord),
  );
  logHandleChain.set(path, job);
  try {
    return await job;
  } finally {
    if (logHandleChain.get(path) === job) logHandleChain.delete(path); // 无并发即回收（有界）
  }
}

export interface EventAppendOptions {
  signal?: AbortSignal;
}

export interface EventLog {
  /** 追加一个事件到日志末尾；只追加，永不改写已有内容。 */
  append(event: AgentEvent, options?: EventAppendOptions): Promise<void>;
  /** A1：关闭本实例常驻句柄（可选）。退出路径由 closeAllEventLogs 统一收；单实例可显式回收。 */
  close?(): Promise<void>;
}

async function writeFull(fh: FileHandle, data: string, signal?: AbortSignal): Promise<void> {
  const buffer = Buffer.from(data);
  let offset = 0;
  while (offset < buffer.length) {
    signal?.throwIfAborted();
    const { bytesWritten } = await fh.write(buffer, offset, buffer.length - offset);
    if (!Number.isInteger(bytesWritten) || bytesWritten <= 0 || bytesWritten > buffer.length - offset) {
      throw new Error("事件日志写入没有进展");
    }
    offset += bytesWritten;
  }
}

/** 创建绑定到日志路径的事件流。 */
export function createEventLog(path: string): EventLog {
  // A1 + X1：按实例缓存句柄引用 `cur`，但**每次 append 都核对它是否仍是缓存里的当前句柄**
  // （1 次 Map.get + 1 次指针比较，纳秒级，不引入 await）。有界缓存（LOG_HANDLE_MAX=32）淘汰、
  // 或 rm 重建 / invalidateEventLogHandle 显式失效后，cur 与缓存失配 → 自动重新 resolve，
  // 避免 write 到已关闭句柄（ERR_FILE_HANDLE_CLOSED）。真实触发路径：长会话里 32+ 个 sidechat/
  // 会话 path 会把主 run 的句柄挤出缓存并 close。
  let cur: FileHandle | null = null;
  return {
    async append(event, options) {
      options?.signal?.throwIfAborted();
      return serializeAppend(path, async () => {
        options?.signal?.throwIfAborted();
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
      // 校验全部通过后才解析句柄并 write（校验必须在 write 之前）。
      const cached = logHandles.get(path);
      if (cur === null || cached === undefined || cached.fh !== cur) cur = await resolveHandle(path);
      // 时钟戳盖在**落盘这一处**，不让每个生产者自己记得：`ts?: number` 曾声明在十个事件类型上，
      // 而真语料里 282 条 tool_call 一条都没带 ⇒ 工具耗时、轮耗时、「模型时间 vs 工具时间」占比
      // 在盘上全都不可测（可选字段当默认行为，等于没有行为）。producer 自带的值原样保留
      // （automation 那批本来就自己盖，覆盖会把它们的语义洗掉）。
      // **盖在事件本身上，不另造一份只存在于盘上的副本**：`ipc:check` 的「丢弃内存态 → 重放等价」
      // 与 `schedule-check` 的「append→replay 逐字无损」两条老不变量都要求 live 与盘同一个式子；
      // 副本让那两条恒红（2026-09-24 实测：ipc:check / schedule-check J1 J2 三门同时红，
      // 而单测面用 stripTs 各自绕过了它——同一件事在五个测试文件里各抄一份归一化，就是这种漏口的形状）。
      const holder = event as { ts?: number };
      if (holder.ts === undefined) holder.ts = Date.now();
      // **落盘面自己擦**（2026-10-19 重构）：脱敏是持久化边界的职责，不是 loop 的。
      // 旧形状把脱敏藏在 loop 的 `events.append` 里 ⇒ ① 任何不经过 loop 的新出口都可能把明文
      // 写进盘；② 安全扫描面失明（扫描读的是已脱敏的事件，密钥模式一条都不命中）。
      // 现在：内存流是**原件**（扫描面要真内容），**写进盘的那一份**是脱敏副本。
      // 盖戳仍在**原件**上（上面那行）⇒ live 与盘同式那条老不变量不破。
      // 回滚基线必须取在尾修复之后；取在 append 前会把刚补回来的完整尾事件一起截掉。
      // 回滚基线**只在确实可能回滚时取**（2026-12-10 实测动因）。abort 回滚只发生在
      // `options.signal` 那一支，而主路径（loop 的 `opts.events.append(event)`）从不传 signal
      // ⇒ 无 signal 时每次 append 白付一次 fstat：stat+write 实测中位数 18.18µs、write-only 8.47µs，
      // stat 占 53%；按 61,649 事件真实会话推算约 0.6s 纯空转（这是推的，按实测的 stat 差值乘出来的）。
      // 取在尾修复之后这条不变——只在拿基线时才读一次。
      const checkpoint = options?.signal !== undefined ? (await cur.stat()).size : 0;
      options?.signal?.throwIfAborted();
      try {
        await writeFull(cur, JSON.stringify(redactEventForLog(event)) + "\n", options?.signal);
      } finally {
        if (options?.signal?.aborted) {
          const current = await cur.stat();
          if (current.size > checkpoint) await cur.truncate(checkpoint);
        }
      }
      options?.signal?.throwIfAborted();
      });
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
function midBadLineError(path: string, midBad: number[]): Error {
  return new Error(
    `会话日志有 ${String(midBad.length)} 条非尾部坏行（首在第 ${String(midBad[0])} 行）：跳过会使事件 id 与 1-based 行号错位，` +
      `血缘/分支/压缩 id 全部失准，请修复该文件或从备份恢复: ${path}`,
  );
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
interface ReplaySnapshot {
  events: AgentEvent[];
  badTailLines: string[];
}

async function replaySnapshot(path: string, untilEventId?: string): Promise<ReplaySnapshot> {
  const raw = await readFile(path, "utf8");
  const events: AgentEvent[] = [];
  const badLines: number[] = []; // 坏行的 1-based 行号
  let lastGoodLine = 0;
  const lines = raw.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    if (!t) continue; // 容忍文件末尾空行
    let parsed: unknown;
    try {
      parsed = JSON.parse(t);
    } catch {
      badLines.push(i + 1); // 半写行/坏行：先记下，按位置决定容忍还是判坏
      continue;
    }
    if (!isEventRecord(parsed)) {
      badLines.push(i + 1); // 合法 JSON 但非事件对象（null / 123 / 数组）：同样按位置判定
      continue;
    }
    lastGoodLine = i + 1;
    events.push(parsed);
  }
  const midBad = badLines.filter((l) => l < lastGoodLine);
  if (midBad.length > 0) throw midBadLineError(path, midBad);
  if (badLines.length > 0) console.warn(`[events] replay 跳过尾部 ${String(badLines.length)} 条坏行（降级容错）: ${path}`);
  let visible = events;
  if (untilEventId !== undefined) {
    const n = Number(untilEventId);
    if (!Number.isInteger(n) || n < 1 || n > events.length) {
      throw new Error(`无效 untilEventId: ${JSON.stringify(untilEventId)}（会话共 ${events.length} 条事件）`);
    }
    visible = events.slice(0, n);
  }
  return { events: visible, badTailLines: badLines.map((line) => lines[line - 1].trim()) };
}

export async function replay(path: string, untilEventId?: string): Promise<AgentEvent[]> {
  return (await replaySnapshot(path, untilEventId)).events;
}

export interface AuthorizationReplaySnapshot {
  events: AgentEvent[];
  unresolvedTail: boolean;
}

/** Authorization keeps replay's non-JSON tail tolerance, but an object-shaped bad suffix may be
 * a truncated control record and must not be interpreted as proof of anonymous ownership. */
export async function replayForAuthorization(path: string): Promise<AuthorizationReplaySnapshot> {
  const snapshot = await replaySnapshot(path);
  return {
    events: snapshot.events,
    unresolvedTail: snapshot.badTailLines.some((line) => line.startsWith("{")),
  };
}

// ---- A5（审查根因 5）：增量重放——session-provider/sidechat 每轮全量读盘 → 只解析追加段 ----
// 会话 JSONL append-only：按 ((dev, ino), 完整行字节偏移) 缓存已解析事件数组，每轮只读尾部新行。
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
/** dev + ino = 文件身份（inode 复用 / 跨设备重建都能识别，只比 ino 会认错文件）；
 *  offset = 已消费的**完整行字节偏移**（= 最后一个 0x0a 之后，尾段不消费）；
 *  line = 已消费的完整行数（下一批第 i 行的绝对行号 = line + i + 1）；
 *  tailBad = 已跳过、当批仍在尾部的坏行行号（其后一旦出现新事件即转为非尾部 → 抛）；
 *  tail = 末尾未换行的那一段原文（**不入缓存本体**，见 eventsWithTail）。 */
interface ReplayCacheEntry {
  dev: number;
  ino: number;
  offset: number;
  events: AgentEvent[];
  line: number;
  tailBad: number[];
  tail: string;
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

/** 唯一的一处行切分：按 **0x0a 字节边界**扫完整行。两个入口都必须走这里。
 *
 *  为什么不是「整块 decode → split('\n') → `Buffer.byteLength(rawLine,'utf8')` 重算偏移」：
 *  那条路把字节偏移建在**decode 之后**的字符串长度上，而 decode 是有损的——非法 UTF-8 字节
 *  被替换成 U+FFFD（编码 3 字节），重算出的 consumed 比真实字节多 ⇒ `cached.offset` 漂到
 *  下一行中间 ⇒ 下一批读到半行 ⇒ 一条**完全合法的**事件被静默吞掉（生产形态：断电/硬杀
 *  把一行写成中间截断、或坏掉一个扇区，只要该行其余字节仍能被 JSON.parse 接受就既不告警
 *  也不触发任何裁决）。见 tests/events-byte-boundary.test.ts。
 *
 *  0x0a 绝不会落在多字节序列内部，所以按字节找换行得到的行边界**永远**精确——
 *  也因此不需要关心某一次 read 是否正好停在多字节序列中间。
 *
 *  @param startLine    本批第 1 个完整行的绝对行号 - 1（= 已消费的完整行数）
 *  @param priorTailBad 上一批留在尾部的坏行行号；本批一旦出现有效事件就已离开尾部 ⇒ 必炸
 *  @returns consumed = **最后一个 0x0a 之后的字节偏移**（尾段不消费：它可能是一条完整记录，
 *           由调用方交给 eventsWithTail 裁决）；done = 本批消费的完整行数（含空行/坏行，
 *           它们同样占行号）；midBad = 只按**完整行**算出的中段坏行（尾段的追加见
 *           adjudicateTail）。 */
function scanCompletedLines(
  buf: Buffer,
  startLine: number,
  priorTailBad: readonly number[],
): { fresh: AgentEvent[]; bad: number[]; consumed: number; done: number; midBad: number[] } {
  const fresh: AgentEvent[] = [];
  const bad: number[] = [];
  let lastGood = 0;
  let done = 0;
  let pos = 0;
  for (;;) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break; // 剩下的都是尾段（未换行）：不消费
    const rawLine = buf.subarray(pos, nl).toString("utf8");
    pos = nl + 1;
    done++;
    const t = rawLine.trim();
    if (!t) continue;
    const abs = startLine + done;
    const e = parseReplayLine(t);
    if (e) { lastGood = abs; fresh.push(e); } else bad.push(abs);
  }
  return {
    fresh,
    bad,
    consumed: pos,
    done,
    midBad: [...(fresh.length > 0 ? priorTailBad : []), ...bad.filter((l) => l < lastGood)],
  };
}

/** 读到读满或 EOF 为止。单次 readSync 会短读（信号/内存压力/文件在读的过程中被截断都会），
 *  而 `Buffer.allocUnsafe` 里**没读到的尾部是未初始化的堆内存**——按整个 buffer 去 decode
 *  等于把垃圾字节当成日志内容，甚至能在垃圾里扫出 0x0a 把偏移推到 EOF 之外。
 *  内存在这里一次分配、按 totalRead 收窄，不做二次拷贝。 */
function readRangeSync(fd: number, offset: number, len: number): Buffer {
  if (len <= 0) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(len);
  let total = 0;
  while (total < len) {
    const n = readSync(fd, buf, total, len - total, offset + total);
    if (n === 0) break; // EOF：文件在读的过程中被截断
    total += n;
  }
  return total === len ? buf : buf.subarray(0, total);
}

/** 尾段裁决（两个入口共用这一份，否则同一份文件会得到两份历史）：
 *
 *  末尾未换行的那一段**可能是一条完整记录**（`repairPartialTail` 认它为「完整尾事件缺少
 *  换行」⇒ 保留、只补换行），也可能是半写尾行。
 *   * 完整记录 ⇒ 它是**最末有效事件** ⇒ 本批所有坏行、以及上一批留在尾部的坏行，都已经
 *     离开尾部 ⇒ 与 `replay()` 同判必炸（promotedMid 就是要补进 midBad 的行号）；
 *   * 半写尾行 ⇒ 仍在尾部 ⇒ 可容，并就地补进 `bad`（只用于告警计数，不进 tailBad——
 *     它还没成行，等补上换行时由增量路径按绝对行号重新记一次）；
 *   * 空尾（文件精确落在换行边界）⇒ 无新增裁决。
 *
 *  完整行的裁决已由 scanCompletedLines 做完，所以这里只返回**增量**结论。 */
function adjudicateTail(args: {
  tailText: string;
  /** 尾段的绝对行号 = 起始行号 + 本批完整行数 + 1。 */
  tailLineNo: number;
  /** 本批完整行的坏行绝对行号；坏尾行就地追加。 */
  bad: number[];
  priorTailBad: readonly number[];
}): { tailIsBad: boolean; promotedMid: number[] } {
  const text = args.tailText.trim();
  if (text === "") return { tailIsBad: false, promotedMid: [] };
  if (parseReplayLine(text) === null) {
    args.bad.push(args.tailLineNo);
    return { tailIsBad: true, promotedMid: [] };
  }
  return {
    tailIsBad: false,
    promotedMid: [...args.priorTailBad, ...args.bad.filter((l) => l < args.tailLineNo)],
  };
}

/** 两处 midBad 的合流：scanCompletedLines 报的是完整行的，adjudicateTail 报的是尾段
 *  额外推翻的，两者天然重叠（完整坏行 ≤ 尾段行号）⇒ 去重，别让「N 条非尾部坏行」虚高。 */
function mergeMidBad(a: readonly number[], b: readonly number[]): number[] {
  return b.length === 0 ? [...a] : [...new Set([...a, ...b])];
}

/** 缓存里的「完整行事件」＋「末尾未换行的那条（若是完整记录）」＝ 与 `replay()` 同形的历史。
 *
 *  末尾那段**不入缓存本体**：它随时可能被写方补上换行（或长成另一条），
 *  每次读都从字节重新派生 ⇒ 补上换行后它变成一条完整行时自然**只算一次**。
 *  半写尾行（解不开）不产出事件——它由 `replay()` 当成尾坏行容忍，两入口同判。 */
function eventsWithTail(entry: ReplayCacheEntry): AgentEvent[] {
  const out = entry.events.slice();
  const t = entry.tail.trim();
  if (t !== "") {
    const e = parseReplayLine(t);
    if (e !== null) out.push(e);
  }
  return out;
}

/** B8 同型（审查 S1-2）：共享缓存的「读尾部 + push + offset 推进」在 await 间隙会被并发
 *  消费方各推一次（主会话 assemble 与 sidechat 读主会话投影可同时在飞）=> 该轮投影重复事件、
 *  offset 越界。按 path 维护在途 Promise 链串行化，且每次交出副本，缓存本体不外泄。 */
const replayChain = new Map<string, Promise<AgentEvent[]>>();

export async function replayIncremental(path: string): Promise<AgentEvent[]> {
  const prev = replayChain.get(path);
  const job = (prev === undefined ? Promise.resolve() : prev.catch(() => undefined)).then(() => replayIncrementalInner(path));
  replayChain.set(path, job);
  try {
    return await job;
  } finally {
    if (replayChain.get(path) === job) replayChain.delete(path); // 无并发即回收（有界）
  }
}

async function replayIncrementalInner(path: string): Promise<AgentEvent[]> {
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ELOOP") throw new Error(`会话日志是软链，拒绝跟随: ${path}`);
    if (code !== "ENOENT") throw err;
    replayCache.delete(path); // 会话文件被清理：缓存同步失效
    return [];
  }
  try {
    const st = fstatSync(fd);
    const cached = replayCache.get(path);
    if (!cached || cached.dev !== st.dev || cached.ino !== st.ino || cached.offset > st.size) {
      // 首访 / 文件被重建（dev 或 inode 变化：inode 会被复用，所以身份看 (dev, ino) 两元组）
      // 或被截断 → 从同一个句柄全量解析并重建缓存
      const chunks: Buffer[] = [];
      const buf = Buffer.allocUnsafe(64 * 1024);
      for (;;) {
        const bytesRead = readSync(fd, buf, 0, buf.length, null);
        if (bytesRead === 0) break;
        chunks.push(Buffer.from(buf.subarray(0, bytesRead)));
      }
      // 拼成**一个** Buffer 再扫：行边界只在字节层判定一次（跨 chunk 的多字节序列与换行不再分家）。
      const rawBuf = chunks.length === 1 && chunks[0] !== undefined ? chunks[0] : Buffer.concat(chunks);
      const scan = scanCompletedLines(rawBuf, 0, []);
      // 末尾未换行的那一段：**可能是一条完整记录**（`repairPartialTail` 认它为「完整尾事件缺少
      //  换行」⇒ 保留、只补换行），也可能是半写尾行。全量入口 `replay()` 按「最后一行」处理它；
      //  增量入口此前把这一段直接丢掉 ⇒ **同一份文件两个入口给出两份历史**：
      //  主会话装配（src/agent/session-provider.ts）与旁路问答（src/agent/sidechat.ts）走增量，
      //  压缩面（src/main/compact-and-report.ts）走全量 ⇒ 模型少看最后一条，摘除集却按全量算。
      //  这里对齐全量：完整的收进来（但**不入缓存本体**，见 eventsWithTail），不完整的算尾坏行。
      const tailText = rawBuf.subarray(scan.consumed).toString("utf8");
      const tailLineNo = scan.done + 1;
      const tail = adjudicateTail({ tailText, tailLineNo, bad: scan.bad, priorTailBad: [] });
      const midBad = mergeMidBad(scan.midBad, tail.promotedMid);
      if (midBad.length > 0) throw midBadLineError(path, midBad);
      if (scan.bad.length > 0) console.warn(`[events] replayIncremental 跳过尾部 ${String(scan.bad.length)} 条坏行（降级容错）: ${path}`);
      if (replayCache.size >= REPLAY_CACHE_MAX) {
        const oldest = replayCache.keys().next().value;
        if (oldest !== undefined) replayCache.delete(oldest);
      }
      // 尾坏行**不进 tailBad**：它还没成行。等它补上换行时增量路径会按绝对行号重新记它一次
      // （重复记会让「N 条非尾部坏行」的数字虚高一格）。
      const entry: ReplayCacheEntry = {
        dev: st.dev,
        ino: st.ino,
        offset: scan.consumed,
        events: scan.fresh,
        line: scan.done,
        tailBad: tail.tailIsBad ? scan.bad.filter((l) => l !== tailLineNo) : scan.bad,
        tail: tailText,
      };
      replayCache.set(path, entry);
      return eventsWithTail(entry);
    }
    // 增量：只读上次偏移之后的完整行（半写尾行留待完整落盘——不推进偏移、不重复解析）
    const len = st.size - cached.offset;
    if (len <= 0) return eventsWithTail(cached);
    // 切片可能停在多字节序列中间（也可能短读）：无害——行边界只按 0x0a 判，
    // 最坏情况只是尾段多出一个 U+FFFD，绝不会让 consumed 漂移。
    const slice = readRangeSync(fd, cached.offset, len);
    const scan = scanCompletedLines(slice, cached.line, cached.tailBad);
    // 本批末尾未换行的那一段：同全量分支的裁决（完整记录 ⇒ 收；半写 ⇒ 尾坏行）。
    // 尾段的绝对行号 = 已消费完整行数 + 本批完整行数 + 1。
    const tailText = slice.subarray(scan.consumed).toString("utf8");
    const tailLineNo = cached.line + scan.done + 1;
    // 跨批裁决：上一批留下的尾坏，只要本批出现新事件就已离开尾部 ⇒ 与 replay 同判必炸。
    const tail = adjudicateTail({ tailText, tailLineNo, bad: scan.bad, priorTailBad: cached.tailBad });
    const midBad = mergeMidBad(scan.midBad, tail.promotedMid);
    if (midBad.length > 0) throw midBadLineError(path, midBad);
    if (scan.bad.length > 0) console.warn(`[events] replayIncremental 跳过尾部 ${String(scan.bad.length)} 条坏行（降级容错）: ${path}`);
    cached.events.push(...scan.fresh);
    cached.offset += scan.consumed;
    cached.line += scan.done;
    // 尾坏行还没成行 ⇒ 不进 tailBad（补上换行时由增量路径按绝对行号记一次）。
    const badComplete = tail.tailIsBad ? scan.bad.filter((l) => l !== tailLineNo) : scan.bad;
    cached.tailBad = scan.fresh.length > 0 ? [...badComplete] : [...cached.tailBad, ...badComplete];
    cached.tail = tailText;
    return eventsWithTail(cached);
  } finally {
    closeSync(fd);
  }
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
