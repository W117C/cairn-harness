// 跨进程记忆写锁的判卷面（P0：desktop + CLI 同开时静默丢一半索引行）。
//
// 修复前的实测量级是「26/50」——两个进程各写 25 条，最终索引里只剩一半左右。
// 判据不是「有没有锁文件」，而是**索引行数是否等于两进程写入总数**：锁可能拿到了
// 但覆盖仍然发生（读在锁外就会这样），所以只能从数据面数。
//
// 这个测试的价值在于**它能失败**：把 serializeOnDisk 换回 serializeOn（去掉磁盘锁），
// 本测试必须在两个进程真并发的机器上转红。只跑单进程的版本永远绿，是假测试。
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { MEMORY_INDEX, listTopics } from "../src/agent/memory/store";

const execFileAsync = promisify(execFile);
const ROOT = process.cwd();
const CHILD = join(ROOT, "tests", "helpers", "memory-writer-child.ts");

/** 每进程写多少条。两边合计 40 条，修复前约丢一半。 */
const PER_PROCESS = 20;

type ChildResult = { code: number; out: string; err: string };

async function runChild(dir: string, prefix: string, startAt: number): Promise<ChildResult> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ["--import", "tsx", CHILD, dir, prefix, String(PER_PROCESS), String(startAt)],
      // cwd 留在仓库根：子进程用 `--import tsx`，tsx 只在仓库的 node_modules 里。
      { cwd: ROOT, encoding: "utf8", timeout: 120_000 },
    );
    return { code: 0, out: stdout, err: stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string; message?: string };
    return {
      code: typeof e.code === "number" ? e.code : 1,
      out: e.stdout ?? "",
      err: (e.stderr ?? "") + (e.message ?? ""),
    };
  }
}

describe("记忆写入跨进程锁（serializeOnDisk）", () => {
  let dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true }).catch(() => undefined);
    dirs = [];
  });

  it("两个进程并发写同一目录：索引行数 = 两进程写入总数（一条都不丢）", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-memlock-"));
    dirs.push(dir);

    // 对齐起跑时刻：给子进程 600ms 的启动余量，两个都在同一毫秒开始写。
    const startAt = Date.now() + 600;
    const [a, b] = await Promise.all([
      runChild(dir, "alpha", startAt),
      runChild(dir, "beta", startAt),
    ]);

    // 子进程本身失败时，下面数行数会得到 0，报错信息必须能指向子进程。
    expect({ code: a.code, err: a.err.slice(0, 400) }).toEqual({ code: 0, err: "" });
    expect({ code: b.code, err: b.err.slice(0, 400) }).toEqual({ code: 0, err: "" });

    const topics = await listTopics(dir);
    const names = new Set(topics.map((t) => t.topic));

    // 主判据：40 个 topic 全在。
    expect(names.size).toBe(PER_PROCESS * 2);

    // 次判据：索引文件里的条目行数同样 40（topic 文件在但索引行丢，就是那种
    // 「注入器与面板看不见」的静默丢失，单看 topic 文件数抓不到）。
    const index = await readFile(join(dir, MEMORY_INDEX), "utf8");
    const entryLines = index.split("\n").filter((line) => /^\s*[-*]\s/.test(line));
    expect(entryLines.length).toBe(PER_PROCESS * 2);
  }, 180_000);

  it("锁释放后目录里不留 .memory-write.lock（残锁会挡住下一次写入）", async () => {
    const dir = await mkdtemp(join(tmpdir(), "dsh-memlock-"));
    dirs.push(dir);

    const result = await runChild(dir, "gamma", Date.now() - 1000);
    expect(result.code).toBe(0);

    const left = await listTopics(dir);
    expect(left.length).toBe(PER_PROCESS);
    // 锁目录不以 .md 结尾 ⇒ 不会被 listTopics 当 topic，但它必须已经删掉。
    await expect(
      readFile(join(dir, ".memory-write.lock", "owner.json"), "utf8"),
    ).rejects.toThrow();
  }, 60_000);
});
