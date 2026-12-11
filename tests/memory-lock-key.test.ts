// 进程内写串的锁键必须归一（2026-12-11，mem 审计）。
//
// `serializeOn` 的键是目录**字符串**，而记忆目录有两个生产入口，一个归一一个不归一：
//   · `projectMemoryDir(workspace)` → 不 realpath；
//   · `projectMemoryWriteDir(workspace)` → 先 realpath(workspace) 再拼。
// 工作区是软链时两者给出 /var/... 与 /private/var/... ⇒ **两把锁** ⇒ 同进程内的写不再串行。
// 实测（30 轮并发 writeTopic，两种拼法交替）：旧写法丢 14 行索引，归一后 0 丢。
//
// 注：这里刻意**不**改 projectMemoryDir 的返回值 —— 第一版那么做当场打破了
// projectMemoryWritePath 的拼写假设（它算 relative(resolve(workspace), path)，要求同形态），
// 实测抛 EACCES 且路径拼成 /private/private。所以只归一锁键。
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectMemoryDir, projectMemoryWriteDir, writeTopic } from "../src/agent/memory/store";

describe("记忆写串：两种路径拼法必须共用同一把锁", () => {
  it("软链工作区下，两种拼法交替并发写 ⇒ 索引一行不少", async () => {
    const base = mkdtempSync(join(tmpdir(), "mem-lockkey-"));
    const ws = join(base, "ws");
    const link = join(base, "link");
    try {
      mkdirSync(ws, { recursive: true });
      symlinkSync(ws, link);
      // 前提：两条入口给出的**目录字符串确实不同**（否则这条判卷是空转）
      const viaLink = projectMemoryDir(link);
      const viaWrite = await projectMemoryWriteDir(ws);
      expect(viaLink, "构造前提：两种拼法必须真的不同，否则测不到锁键").not.toBe(viaWrite);

      const N = 30;
      const jobs: Promise<unknown>[] = [];
      for (let i = 0; i < N; i++) {
        const dir = i % 2 === 0 ? projectMemoryDir(link) : await projectMemoryWriteDir(ws);
        jobs.push(writeTopic(dir, "t" + String(i), "project", "正文 " + String(i), "2026-12-01T00:00:00.000Z"));
      }
      await Promise.all(jobs);

      const lines = readFileSync(join(viaLink, "MEMORY.md"), "utf8").split("\n").filter(Boolean);
      expect(lines.length, "索引行被并发写丢了（两种拼法拿到了两把锁）").toBe(N);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
