import { totalmem } from "node:os";
import { defineConfig } from "vitest/config";
import { ensureVitestIsolation } from "../scripts/lib/vitest-isolation";

// 隔离宿主家目录/暂存目录（与 apps/desktop/vitest.config.ts 共用同一份实现）。
ensureVitestIsolation("dsh");

const LOW_RAM_BYTES = 8.5 * 1024 ** 3;
const defaultMaxWorkers = totalmem() <= LOW_RAM_BYTES ? 2 : undefined;

// 只跑根 tests/ 下的用例；fixtures/todo-app 是独立靶子，由它目录里的 pnpm test 负责。
export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    pool: "forks",
    ...(defaultMaxWorkers !== undefined ? { maxWorkers: defaultMaxWorkers } : {}),
    // 文件级并行（vitest 缺省）。共用靶子 `fixtures/todo-app` 的三支判卷自己互斥，不再拖慢整张表：
    // gated-tools / runner-gates 会改写靶子的 src/todo.ts，replay-faces 断言整棵树逐字节不变——
    // 三支各自在 beforeAll 里拿 `tests/app-fixture-lock.ts` 的跨 worker 文件锁。
    // 实测（本机 8 核，2026-10-18 同分母全量）：串行 258.9s → 并行三跑 69.5/78.6/72.2s（约 3.6×），
    // 415 文件 / 5884 条三跑全绿；两处负载敏感的判据同轮修掉（orchestrator-hold 等两条事件、
    // evidence-typecheck 的真 tsc 预算 15s→60s）。

    /* `testTimeout` 对齐**实测**，不是放松判据（断言一条没动，改的只是"允许多久之内跑完"）。
     *
     * 为什么给：`head-cert-deps.test.ts` 有一条**真读本机 `git worktree list`** 的用例
     * （"真读现喂：…不许崩，且绝不点到自己这棵"），树一多在**有并发负载**时就会越过 vitest 缺省
     * 的 5 秒。2026-10-01 实测：单独跑绿，整表并发跑时红成 `Test timed out in 5000ms.`
     * ——那是**假红灯**，而假红灯会训练人忽略红灯（本仓第 123 页的账）。
     *
     * **这里刻意不设 `hookTimeout`**：钩子那半边（`prose-needle-scan` 的整仓扫 10.8s > 缺省 10s）
     * 已由第 291 页在**那两个重钩子**上显式声明 `HOOK_BUDGET_MS = 30_000` 解决，并配了
     * "恰好两支钩子声明了预算"的形状判卷与变异锚点。在 config 里再给一个全局默认
     * ＝同一个问题两套机制（本仓反复点名的"抄第二份迟早漂"），所以那半边不在这重复落地。 */
    testTimeout: 30_000,
  },
});
