// 会话根的短临界区：创建/删除/改名与运行锁恢复共用，避免各自检查后抢写。
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { processLiveness } from "../process-liveness";
import { enqueueByKey } from "../keyed-queue";
import { parseProcessLockPid, releaseLockFile, tryCreateLockFile } from "./lock-file";

export const SESSION_MUTATION_LOCK = ".session-mutation.lock";

/** 进程内：同一规范会话根上的 mutation 串行（跨进程那一半是文件锁）。 */
const chains = new Map<string, Promise<void>>();

export { parseProcessLockPid as parseMutationLockPid };

async function readLockPid(lockPath: string): Promise<number | null> {
  // Read the record and identity from the same handle. A replaced lock has an unknown owner.
  const file = await open(lockPath, "r").catch(() => null);
  if (file === null) return null;
  try {
    const opened = await file.stat();
    const raw = await file.readFile("utf8");
    const named = await stat(lockPath);
    return opened.dev === named.dev && opened.ino === named.ino ? parseProcessLockPid(raw) : null;
  } catch {
    return null;
  } finally {
    await file.close().catch(() => undefined);
  }
}

async function acquireRootLock(lockPath: string): Promise<FileHandle> {
  // 这是**短临界区**：另一个进程通常只持有几毫秒（建 run 锁 / 删改会话）。
  // 并发开 4 条不同会话时若一撞 EEXIST 就抛，只有第一个能跑起来——实测见
  // tests/session-lock-recovery.test.ts 的 shared=false 用例。活着就等，死了才报人工。
  const deadline = Date.now() + 2000;
  for (;;) {
    const handle = await tryCreateLockFile(lockPath, `${String(process.pid)}\n`);
    if (handle !== null) return handle;
    const pid = await readLockPid(lockPath);
    const liveness = processLiveness(pid);
    if (liveness === "dead") {
      throw new Error(`会话根的锁是崩溃遗留的，需人工确认后删除：${lockPath}`);
    }
    if (Date.now() >= deadline) {
      throw new Error(
        liveness === "alive"
          ? `会话根正被另一个进程占用（pid ${String(pid)}）：${lockPath}`
          : `会话根正被另一个进程占用：${lockPath}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** 「算键 + 入链」这一步的队列：链键要等 `realpath`，而两次 `realpath` 的**回程顺序不受调用顺序保证**
 *  （2026-10-22 实测：`tests/session-reference-repository.test.ts` 的「进程内串行」3 次里红 1 次——
 *  旧实现先 `await realpath` 再读 `chains`，回程颠倒时后来的调用先入链，串行就此失守）。
 *  队列是在调用那一刻**同步**挂上去的，所以入链顺序 = 调用顺序，与文件系统回程快慢无关。 */
let reserveQueue: Promise<void> = Promise.resolve();

/** 在会话根的临界区里执行 `operation`：进程内串行 + 跨进程文件锁。 */
export async function withSessionMutation<T>(sessionsRoot: string, operation: () => Promise<T>): Promise<T> {
  const reserved = reserveQueue.then(async () => {
    const root = await realpath(sessionsRoot);
    const finished = enqueueByKey(chains, root, async () => {
      const path = join(root, SESSION_MUTATION_LOCK);
      const handle = await acquireRootLock(path);
      try {
        return await operation();
      } finally {
        await releaseLockFile(path, handle);
      }
    });
    return { finished };
  });
  // 队列本身不许因为某一次 realpath 失败而卡死（调用方照旧收得到那一条 rejection）。
  reserveQueue = reserved.then(() => undefined, () => undefined);
  return (await reserved).finished;
}
