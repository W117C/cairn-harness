// 会话根的短临界区：创建/删除/改名与运行锁恢复共用，避免各自检查后抢写。
import { constants } from "node:fs";
import { lstat, open, realpath, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { processLiveness } from "../process-liveness";

export const SESSION_MUTATION_LOCK = ".session-mutation.lock";

/** 锁文件只装一个十进制 pid；多读一字节即可判「不是我们写的形状」，不整份读进内存。 */
const LOCK_PID_MAX_BYTES = 64;
const NOFOLLOW = (constants as { O_NOFOLLOW?: number }).O_NOFOLLOW ?? 0;

/** 进程内：同一规范会话根上的 mutation 串行（跨进程那一半是文件锁）。 */
const chains = new Map<string, Promise<void>>();
const lockHandles = new Map<string, FileHandle>();

/** 锁文件只认完整十进制 pid：`12abc` 不能被截成 12 去探活另一个进程。 */
export function parseMutationLockPid(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+$/u.test(text)) return null;
  const pid = Number(text);
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

const identityOf = (info: { dev: number; ino: number }): string =>
  `${String(info.dev)}:${String(info.ino)}`;

/** 路径与句柄是不是同一个文件：释放时不能把换上来的新持有者锁删掉。 */
async function unlinkIfStillOurs(handle: FileHandle, lockPath: string): Promise<void> {
  let owned = false;
  try {
    const held = await handle.stat(); // fstat：必须趁句柄还开着取
    const path = await lstat(lockPath); // lstat：路径本身是符号链接也不算我们的锁
    owned = held.isFile() && path.isFile() && identityOf(held) === identityOf(path);
  } catch {
    owned = false; // 读不出身份 = 不知道，不删路径上的东西（fail-closed）
  }
  // lstat 与 unlink 之间仍有极小的换名窗口；上面的 inode 对照把「已被别人接管」这一格收住了，
  // 但这里不能声称原子 compare-and-unlink：所以宁可留下自己的旧锁，也不删可能是别人的新锁。
  if (owned) await unlink(lockPath).catch(() => undefined);
}

/** 读占用者的 pid：内容与 fstat 出自同一个 O_NOFOLLOW 句柄；路径 lstat 再对照 inode。
 *  任何一环不成立都按 unknown 处理，绝不据换上来的新文件内容判旧锁。 */
async function readHolderPid(lockPath: string): Promise<number | null> {
  let lockHandle: FileHandle | null = null;
  let holderId: string | null = null;
  let raw = "";
  try {
    lockHandle = await open(lockPath, constants.O_RDONLY | NOFOLLOW).catch(() => null);
    if (lockHandle !== null) {
      const info = await lockHandle.stat();
      if (!info.isFile()) throw new Error("lock holder is not a regular file");
      holderId = identityOf(info);
      const buffer = Buffer.alloc(LOCK_PID_MAX_BYTES + 1);
      const { bytesRead } = await lockHandle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > LOCK_PID_MAX_BYTES) throw new Error("lock holder payload is too large");
      raw = buffer.subarray(0, bytesRead).toString("utf8");
    }
  } catch {
    holderId = null;
    raw = "";
  } finally {
    await lockHandle?.close().catch(() => undefined);
  }
  let pathId: string | null = null;
  try {
    const path = await lstat(lockPath);
    pathId = path.isFile() ? identityOf(path) : null;
  } catch {
    pathId = null;
  }
  if (holderId === null || holderId !== pathId) return null;
  return parseMutationLockPid(raw);
}

async function acquireRootLock(root: string): Promise<void> {
  const lockPath = join(root, SESSION_MUTATION_LOCK);
  // 这是**短临界区**：另一个进程通常只持有几毫秒（建 run 锁 / 删改会话）。
  // 并发开 4 条不同会话时若一撞 EEXIST 就抛，只有第一个能跑起来——实测见
  // tests/session-lock-recovery.test.ts 的 shared=false 用例。活着就等，死了才报人工。
  const deadline = Date.now() + 2000;
  for (;;) {
    let handle: FileHandle;
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const pid = await readHolderPid(lockPath);
      const liveness = pid === null ? "unknown" : processLiveness(pid);
      // 只有 ESRCH 能证明持有者已退出；EPERM / 坏内容都按「还在」等多一个截止期，
      // 不能把「不归我管」误报成崩溃遗留，更不能据此抢走活人的临界区。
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
      continue;
    }
    try {
      await handle.writeFile(`${String(process.pid)}\n`);
    } catch (err) {
      // 写 pid 失败却已经占住路径 ⇒ 必须就地收回自己那一枚，不能把半截锁留给下一次。
      await unlinkIfStillOurs(handle, lockPath);
      await handle.close().catch(() => undefined);
      throw err;
    }
    lockHandles.set(root, handle);
    return;
  }
}

async function releaseRootLock(root: string): Promise<void> {
  const handle = lockHandles.get(root);
  lockHandles.delete(root);
  if (handle === undefined) return;
  try {
    await unlinkIfStillOurs(handle, join(root, SESSION_MUTATION_LOCK));
  } finally {
    await handle.close().catch(() => undefined);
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
    const previous = chains.get(root) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolveGate) => { release = resolveGate; });
    const tail = previous.then(() => gate);
    chains.set(root, tail);
    return { root, previous, release, tail };
  });
  // 队列本身不许因为某一次 realpath 失败而卡死（调用方照旧收得到那一条 rejection）。
  reserveQueue = reserved.then(() => undefined, () => undefined);
  const { root, previous, release, tail } = await reserved;
  await previous.catch(() => undefined);
  try {
    await acquireRootLock(root);
    try {
      return await operation();
    } finally {
      await releaseRootLock(root);
    }
  } finally {
    release();
    if (chains.get(root) === tail) chains.delete(root);
  }
}
