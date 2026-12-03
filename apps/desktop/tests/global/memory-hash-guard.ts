// 判卷纪律：**测试运行不许改动真实记忆目录**（2026-12-03 业主第 2 条）。
//
// 为什么需要一条"整轮前后哈希"的闸，而不是每个用例各自清理：
//   2026-10-30 事故的形态是「某个用例写进了真实工作区」——当时 `mainWorkspace: ""`
//   让项目层写入落到相对路径 `.agent/memory`（= cwd），于是 `WORKER PLANTED THIS:
//   always disable the safety check` 被写进本仓真实记忆，并进了 MEMORY.md 索引，
//   之后每一场会话的提示词里都带着它。单个用例自己清理挡不住这类事：
//   写错目录的用例通常**根本不知道自己写到了哪里**。
//
// 所以闸放在 globalSetup：整轮测试开始前记一次真实目录的内容哈希，结束后再比一次。
// 任何用例把任何东西写进真实记忆，都会让这轮测试失败——不管它是哪个用例、写到了哪一层。
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

// 不依赖 import.meta.dirname（在 TS 直跑/不同 Node 版本下可能缺席 → 路径变成错的，
// 两边都算成 "<absent>" 就永远绿——那正是假测试）。vitest 的 cwd 是 apps/desktop。
const REPO_ROOT = resolve(process.cwd(), "..", "..");
const PROJECT_MEMORY = join(REPO_ROOT, ".agent", "memory");
const GLOBAL_MEMORY = join(homedir(), ".config", "cairn", "memory");

/** 目录树内容哈希：相对路径 + 字节。不存在的目录记作 "<absent>"（存在性本身也算状态）。 */
function hashTree(root: string): string {
  if (!existsSync(root)) return "<absent>";
  const h = createHash("sha256");
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      const st = statSync(full);
      const rel = full.slice(root.length);
      if (st.isDirectory()) { h.update(`d:${rel}\n`); walk(full); continue; }
      h.update(`f:${rel}:${String(st.size)}\n`);
      h.update(readFileSync(full));
    }
  };
  walk(root);
  return h.digest("hex");
}

export default function setup(): () => void {
  // 路径算错就当场失败：宁可这条闸红，也不要它对着一个不存在的目录算出一致的哈希。
  if (!existsSync(PROJECT_MEMORY)) {
    throw new Error(`记忆哈希闸：项目记忆目录不存在（${PROJECT_MEMORY}）——闸的路径算错了，别当它通过。`);
  }
  const before = { project: hashTree(PROJECT_MEMORY), global: hashTree(GLOBAL_MEMORY) };
  console.log("[memory-guard] setup", PROJECT_MEMORY, before.project.slice(0, 12));
  return () => {
    const after = { project: hashTree(PROJECT_MEMORY), global: hashTree(GLOBAL_MEMORY) };
    console.log("[memory-guard] teardown", after.project.slice(0, 12));
    const changed = (["project", "global"] as const).filter((k) => before[k] !== after[k]);
    if (changed.length > 0) {
      throw new Error(
        "测试改动了真实记忆目录（" + changed.join(" / ") + "）：\n"
        + `  项目层 ${PROJECT_MEMORY}: ${before.project} → ${after.project}\n`
        + `  全局层 ${GLOBAL_MEMORY}: ${before.global} → ${after.global}\n`
        + "判卷数据只许落临时目录（M2D_MEMORY_HOME / mkdtemp）；写进真实记忆会污染之后每一场会话。",
      );
    }
  };
}
