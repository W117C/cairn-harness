import { totalmem } from "node:os";
import { defineConfig } from "vitest/config";
import { ensureVitestIsolation } from "../../scripts/lib/vitest-isolation";

// 与根 tests/vitest.config.ts 共用同一份宿主家目录隔离实现。
ensureVitestIsolation("dsh-desktop");

const LOW_RAM_BYTES = 8.5 * 1024 ** 3;
const defaultMaxWorkers = totalmem() <= LOW_RAM_BYTES ? 2 : undefined;

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    environment: "node",
    pool: "forks",
    ...(defaultMaxWorkers !== undefined ? { maxWorkers: defaultMaxWorkers } : {}),
  },
});
