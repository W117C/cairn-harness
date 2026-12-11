// 会话尾工登记表（2026-11-04 拆分自 agent-runner.ts）：
// 同 logPath 按序链接尾工任务，下一场 run 入口经 awaitSessionTailWork 让位中止旧尾工；
// bindTailAbort 将取消信号监听绑定在单次尾工生命周期上并在 settle 时解除，避免长驻 AbortSignal 累积监听器。
interface SessionTailEntry {
  chained: Promise<void>;
  abort: (reason?: unknown) => void;
}

const pendingSessionTailWork = new Map<string, SessionTailEntry>();

/** 绑定尾工专用 AbortController；外部 signal 已取消时立即透传，否则在 detach() 时移除监听。 */
export function bindTailAbort(
  signal: AbortSignal | undefined,
): { tailAbort: AbortController; detach: () => void } {
  const tailAbort = new AbortController();
  if (signal === undefined) return { tailAbort, detach: () => {} };
  if (signal.aborted) {
    tailAbort.abort(signal.reason);
    return { tailAbort, detach: () => {} };
  }
  const onAbort = (): void => {
    tailAbort.abort(signal.reason);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return {
    tailAbort,
    detach: () => {
      signal.removeEventListener("abort", onAbort);
    },
  };
}

/** 登记一场 run 的尾工；同 logPath 的多场按序链（下一场 run 入口让位的是这条链）。 */
export function registerSessionTailWork(logPath: string, task: Promise<void>, abort: (reason?: unknown) => void): void {
  const prev = pendingSessionTailWork.get(logPath);
  const chained = prev !== undefined ? prev.chained.catch(() => undefined).then(() => task) : task;
  pendingSessionTailWork.set(logPath, { chained, abort });
  void chained.catch(() => undefined).then(() => {
    if (pendingSessionTailWork.get(logPath)?.chained === chained) pendingSessionTailWork.delete(logPath);
  });
}

/** 下一场 run 动笔前调：中止同日志上未完的尾工（让位），等它 settle 再写。
 *  **绝不 reject**；120s 硬上限只是注册表被谁卡死时的保险丝。 */
export async function awaitSessionTailWork(logPath: string): Promise<void> {
  const entry = pendingSessionTailWork.get(logPath);
  if (entry === undefined) return;
  entry.abort(new Error("会话尾工让位：下一场 run 开始（未完的沉淀检查由后继轮覆盖，无损失）"));
  await settleSessionTailWork(logPath);
}

/** 被动等尾工落完（不催不中止）：判卷断言沉淀副作用前用这一口。同样绝不 reject、同样有 120s 帽。 */
export async function waitForSessionTailWork(logPath: string): Promise<void> {
  await settleSessionTailWork(logPath);
}

async function settleSessionTailWork(logPath: string): Promise<void> {
  const entry = pendingSessionTailWork.get(logPath);
  if (entry === undefined) return;
  const cap = new Promise<void>((resolve) => {
    const t = setTimeout(resolve, 120_000);
    (t as { unref?: () => void }).unref?.();
  });
  await Promise.race([entry.chained.catch(() => undefined), cap]);
}
