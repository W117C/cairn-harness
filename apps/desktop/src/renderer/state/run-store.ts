// 一轮 run 的**唯一**状态源（2026-12-07 第一批 b）。
//
// 动因：此前「这一轮在不在跑」被五份内存态各说各话——
//   runningSet / draining / runGen / lastDeltaAt / stoppedIds。
// 它们各自处理「起跑、收束、旧清理清掉新状态、正文静默、用户停止」，但没有**身份**：
// 谁也不知道「这个 running 旗对应哪一轮」。于是主进程侧一次迟到的收束、一次切走会话、
// 一次换渲染层实例，就能让旗永远挂在界面上（转圈不停）。
//
// 现在每轮 run 有一个 runId（主进程发，事件与响应都带），状态机只认三件事：
//   begin(key, runId)      —— 这一轮开始了
//   finish(key, runId)     —— 这一轮结束了（runId 不匹配 = 旧轮的迟到终态，忽略）
//   reconcile(key, ...)    —— 打开会话时用主进程真值对齐（换实例/漏事件的自愈口）
// 其余字段（startedAt / lastActivityAt / stopped / draining）都是这条记录的属性，
// 不是另外的真相。旧形状的只读视图（runningSet/stoppedIds/...）由本文件派生，供调用点迁移。
//
// 纯逻辑、无 React、无 IPC：判卷直接喂 key 与时间。

export type RunEndStatus = "done" | "failed" | "cancelled" | "denied" | "stalled";

export interface RunRecord {
  /** 本轮身份。null = 渲染层先起跑、主进程的 runId 还没回来（响应到达后 adopt）。 */
  runId: string | null;
  running: boolean;
  /** 收束链（含排队消息的顺序派发）在跑；与「这一轮」分开：它可能比 run 早收一拍。 */
  draining: boolean;
  /** 用户点过停止（界面显示「已停止」）。下一次 begin 会清掉。 */
  stopped: boolean;
  startedAt: number | null;
  /** 最后一次看到该会话 live 事件的时间（delta/工具/任何事件）；watchdog 的唯一判据。 */
  lastActivityAt: number | null;
  status: "idle" | "running" | "done" | "failed" | "cancelled" | "denied" | "stalled";
  /** 真派活代号：每次 begin +1（陈旧旗自愈的同拍竞态守卫要用它）。 */
  gen: number;
}

export interface RunReconcileInput {
  running: boolean;
  runId?: string | null;
  startedAt?: number;
}

export interface RunStore {
  begin(key: string, input?: { runId?: string | null; startedAt?: number }): void;
  adoptRunId(key: string, runId: string): void;
  finish(key: string, runId: string | null, status: RunEndStatus): boolean;
  reconcile(key: string, input: RunReconcileInput): boolean;
  noteActivity(key: string, at?: number): void;
  markStopped(key: string): void;
  clearStopped(key: string): void;
  setDraining(key: string, on: boolean): void;
  isRunning(key: string): boolean;
  isDraining(key: string): boolean;
  isStopped(key: string): boolean;
  startedAt(key: string): number | undefined;
  lastActivity(key: string): number | undefined;
  runIdOf(key: string): string | null;
  statusOf(key: string): RunRecord["status"];
  genOf(key: string): number;
  recordOf(key: string): Readonly<RunRecord> | undefined;
  recordCount(): number;
  /** watchdog：在跑、但超过 idleMs 没有任何活动（含起点未知的老记录不算——不猜）。 */
  staleKeys(now: number, idleMs: number): string[];
  /** 兼容只读视图：run-queue / run-readings / sessions 等旧调用点按原形状读。 */
  readonly runningSet: { readonly current: ReadonlySet<string> };
  readonly stoppedIds: ReadonlySet<string>;
  readonly runStartBySession: { readonly current: ReadonlyMap<string, number> };
  readonly lastDeltaAt: { readonly current: ReadonlyMap<string, number> };
}

/** 看门狗的静默阈值（毫秒）：主会话的事件流里 tool_call/tool_result/delta 都算活动，
 *  5 分钟一条都没有 = 要么进程死了，要么推送丢了——两种情况界面都不该继续转。
 *  常量放这里而不是 hook 里：判卷直接调 staleKeys(now, RUN_STALE_MS)。
 */
const IDLE: RunRecord = {
  runId: null,
  running: false,
  draining: false,
  stopped: false,
  startedAt: null,
  lastActivityAt: null,
  status: "idle",
  gen: 0,
};

export const RUN_STALE_MS = 5 * 60_000;

export function createRunStore(): RunStore {
  const records = new Map<string, RunRecord>();
  // 视图缓存：每次变更失效重建。调用点按 Set/Map 读时不会多份真相——
  // 它们是 records 的投影，不是第二个存储。
  let runningCache: ReadonlySet<string> | null = null;
  let stoppedCache: ReadonlySet<string> | null = null;
  let startedCache: ReadonlyMap<string, number> | null = null;
  let deltaCache: ReadonlyMap<string, number> | null = null;
  const invalidate = (): void => {
    runningCache = null;
    stoppedCache = null;
    startedCache = null;
    deltaCache = null;
  };
  const get = (key: string): RunRecord => records.get(key) ?? IDLE;

  const store: RunStore = {
    begin(key, input = {}) {
      const prev = get(key);
      records.set(key, {
        runId: input.runId ?? prev.runId ?? null,
        running: true,
        draining: prev.draining,
        stopped: false,
        startedAt: input.startedAt ?? Date.now(),
        lastActivityAt: input.startedAt ?? Date.now(),
        status: "running",
        gen: prev.gen + 1,
      });
      invalidate();
    },
    adoptRunId(key, runId) {
      const prev = get(key);
      if (!prev.running || prev.runId !== null || runId === "") return;
      records.set(key, { ...prev, runId });
      invalidate();
    },
    finish(key, runId, status) {
      const prev = records.get(key);
      if (prev === undefined || !prev.running) return false;
      // 身份校验就是旧的 runGen 代际检查：迟到的旧轮终态不能摘掉新一轮的旗。
      if (runId !== null && prev.runId !== null && runId !== prev.runId) return false;
      records.set(key, {
        ...prev,
        running: false,
        stopped: status === "cancelled",
        status,
      });
      invalidate();
      return true;
    },
    reconcile(key, input) {
      const prev = get(key);
      if (input.running) {
        const sameRun = prev.running && (input.runId === undefined || input.runId === null || prev.runId === input.runId);
        if (sameRun) {
          // 真在跑且身份一致：只补起点（换实例后秒表要接着真值算），不动其它字段。
          if (input.startedAt !== undefined && prev.startedAt === null) {
            records.set(key, { ...prev, startedAt: input.startedAt, lastActivityAt: prev.lastActivityAt ?? input.startedAt });
            invalidate();
            return true;
          }
          return false;
        }
        store.begin(key, { runId: input.runId ?? null, ...(input.startedAt !== undefined ? { startedAt: input.startedAt } : {}) });
        return true;
      }
      if (!prev.running) return false;
      // 主进程说不在跑：收旗，但**不冒充成败**（status 回到 idle，own outcome 记账不动）。
      records.set(key, { ...prev, running: false, stopped: false, status: "idle" });
      invalidate();
      return true;
    },
    noteActivity(key, at = Date.now()) {
      const prev = records.get(key);
      if (prev === undefined) {
        records.set(key, { ...IDLE, lastActivityAt: at });
        invalidate();
        return;
      }
      records.set(key, { ...prev, lastActivityAt: at });
      invalidate();
    },
    markStopped(key) {
      const prev = get(key);
      records.set(key, { ...prev, stopped: true });
      invalidate();
    },
    clearStopped(key) {
      const prev = get(key);
      if (!prev.stopped) return;
      records.set(key, { ...prev, stopped: false });
      invalidate();
    },
    setDraining(key, on) {
      const prev = get(key);
      if (prev.draining === on) return;
      records.set(key, { ...prev, draining: on });
      invalidate();
    },
    isRunning(key) {
      return get(key).running;
    },
    isDraining(key) {
      return get(key).draining;
    },
    isStopped(key) {
      return get(key).stopped;
    },
    startedAt(key) {
      return get(key).startedAt ?? undefined;
    },
    lastActivity(key) {
      return get(key).lastActivityAt ?? undefined;
    },
    runIdOf(key) {
      return get(key).runId;
    },
    statusOf(key) {
      return get(key).status;
    },
    genOf(key) {
      return get(key).gen;
    },
    recordOf(key) {
      return records.get(key);
    },
    recordCount() {
      return records.size;
    },
    staleKeys(now, idleMs) {
      const out: string[] = [];
      for (const [key, rec] of records) {
        if (!rec.running) continue;
        const since = rec.lastActivityAt ?? rec.startedAt;
        // 起点与活动时间都未知（外部置位的记录）：不猜，交给 openSession 对账。
        if (since === null) continue;
        if (now - since > idleMs) out.push(key);
      }
      return out;
    },
    get runningSet() {
      runningCache ??= new Set([...records].filter(([, r]) => r.running).map(([k]) => k));
      return { current: runningCache };
    },
    get stoppedIds() {
      stoppedCache ??= new Set([...records].filter(([, r]) => r.stopped).map(([k]) => k));
      return stoppedCache;
    },
    get runStartBySession() {
      startedCache ??= new Map(
        [...records].filter(([, r]) => r.startedAt !== null).map(([k, r]) => [k, r.startedAt!] as const),
      );
      return { current: startedCache };
    },
    get lastDeltaAt() {
      deltaCache ??= new Map(
        [...records].filter(([, r]) => r.lastActivityAt !== null).map(([k, r]) => [k, r.lastActivityAt!] as const),
      );
      return { current: deltaCache };
    },
  };
  return store;
}
