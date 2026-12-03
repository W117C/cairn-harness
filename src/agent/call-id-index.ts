import { open, stat } from "node:fs/promises";

/** H3-P2（审查 B-8）：spawn 血缘定位的增量索引——旧实现每次 spawn 全量读日志逐行 parse。
 *  会话 JSONL append-only：按 (logPath → 字节偏移/已扫行号/callId→行号) 增量解析新尾部。
 *  行号语义与全量版逐位一致：空行/坏行照常占行号，未完整落盘的尾行留待下次（字节偏移只推进完整行）。 */
const callIdIndexCache = new Map<string, { dev: number; ino: number; offset: number; lines: number; index: Map<string, number> }>();
/** P2-2（审查）：callId 索引缓存容量帽——旧实现只增不减（每条会话日志一项）。淘汰后下次访问重扫
 *  该日志（与 events replayCache 同语义，可接受）。 */
const CALL_ID_INDEX_CACHE_MAX = 32;

/** B8（审查）：共享可变缓存（offset/lines 增量推进）在 await 间隙会被并发 spawn 交错读写，
 *  同一尾部被两路各推进一次 → 行号翻倍。按 logPath 维护在途 Promise 串行队列。 */
const callIdIndexChain = new Map<string, Promise<void>>();

async function advanceCallIdIndex(logPath: string, st: { dev: number; ino: number; size: number }): Promise<void> {
  let c = callIdIndexCache.get(logPath);
  if (!c || c.dev !== st.dev || c.ino !== st.ino || c.offset > st.size) {
    // 首访 / 文件被重建（同路径 rm 后新建，dev/inode 变化）/ 被截断 → 全量重扫
    // （来源：antigravity worktree optimize_kernel_core 脏 diff。dev+ino 双键：跨挂载点/跨设备
    // 复用同 inode 时仅凭 ino 会认不出文件重建，设备号一并比对才抓得住。）
    c = { dev: st.dev, ino: st.ino, offset: 0, lines: 0, index: new Map() };
    // P2-2（审查）：有界——照抄 events replayCache 的淘汰写法（删最早插入的一条）。
    if (callIdIndexCache.size >= CALL_ID_INDEX_CACHE_MAX) {
      const oldest = callIdIndexCache.keys().next().value;
      if (oldest !== undefined) callIdIndexCache.delete(oldest);
    }
    callIdIndexCache.set(logPath, c);
  }
  if (c.offset >= st.size) return;
  const fh = await open(logPath, "r");
  try {
    const len = st.size - c.offset;
    const buf = Buffer.allocUnsafe(len);
    // 短读循环：fh.read 不保证一次填满（来源：antigravity worktree optimize_kernel_core 脏 diff）
    let totalRead = 0;
    while (totalRead < len) {
      const { bytesRead } = await fh.read(buf, totalRead, len - totalRead, c.offset + totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    const slice = totalRead === len ? buf : buf.subarray(0, totalRead);
    // 按 0x0a 字节边界扫完整行（同来源）：换行字节绝不落在多字节 UTF-8 序列内部，
    // 按字节找而非先 toString 再重算字节数，invalid UTF-8 被 U+FFFD 替换时偏移不会漂移。
    let pos = 0;
    let lineNo = c.lines;
    while (pos < slice.length) {
      const nl = slice.indexOf(0x0a, pos);
      if (nl < 0) break; // 未以 \n 结尾的半行不计入（append-only 写整行）
      lineNo++;
      const t = slice.subarray(pos, nl).toString("utf8").trim();
      pos = nl + 1;
      if (t === "") continue;
      try {
        const e = JSON.parse(t) as { type?: string; id?: string };
        if (e.type === "tool_call" && typeof e.id === "string") c.index.set(e.id, lineNo);
      } catch {
        /* 坏行跳过（照常占行号） */
      }
    }
    c.offset += pos;
    c.lines = lineNo;
  } finally {
    await fh.close();
  }
}

export async function findToolCallEventId(logPath: string, callId: string): Promise<number> {
  const st = await stat(logPath).catch(() => null);
  if (!st) return 0;
  const prev = callIdIndexChain.get(logPath) ?? Promise.resolve();
  const job = prev.catch(() => {}).then(() => advanceCallIdIndex(logPath, st));
  callIdIndexChain.set(logPath, job);
  try {
    await job;
  } finally {
    if (callIdIndexChain.get(logPath) === job) callIdIndexChain.delete(logPath); // 无并发即回收（有界）
  }
  const c = callIdIndexCache.get(logPath);
  return c ? (c.index.get(callId) ?? 0) : 0;
}
