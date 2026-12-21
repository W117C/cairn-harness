import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 统一隔离测试期的宿主家目录与暂存目录，避免测试读写用户真实 ~/.cairn-harness、~/.claude、
 * ~/.config/cairn 等目录或受宿主机残留影响。在 Vitest 配置模块加载阶段执行（worker fork 之前），
 * 故对全部 pool 生效。
 */
export function ensureVitestIsolation(prefix: string): void {
  const dirs: Array<[key: string, suffix: string]> = [
    ["PI_SCRATCH_DIR", "pi-scratch"],
    ["M7_IMPACT_TAGS_DIR", "impact-tags"],
    ["CAIRN_EVOLVE_HOME", "evolve-home"],
    ["CAIRN_LSP_HOME", "lsp-runtime-home"],
    ["M2D_MEMORY_HOME", "memory-home"],
    ["DSH_APPDATA", "appdata-home"],
  ];
  for (const [key, suffix] of dirs) {
    if (!process.env[key]) process.env[key] = join(tmpdir(), `${prefix}-${suffix}`);
    mkdirSync(process.env[key]!, { recursive: true });
  }
  if (!process.env.M2E_FOREIGN_SOURCES) process.env.M2E_FOREIGN_SOURCES = "off";
}
