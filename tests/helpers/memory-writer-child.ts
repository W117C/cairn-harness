// 跨进程记忆写竞争的判卷子进程：写 N 个 topic 到指定目录后退出。
//
// 为什么必须另起进程：serializeOn 是进程内的 Promise 链，同进程内怎么并发都不会
// 丢写——能暴露「读-改-写互踩」的只有两个真进程。父进程用本文件起两个实例，
// 各自写同一目录，跑完数 MEMORY.md 的索引行。
//
// 用法：node --import tsx tests/helpers/memory-writer-child.ts <dir> <prefix> <count> <startAtMs>
//   startAtMs：两个子进程对齐起跑时刻（父进程传同一个未来时刻），保证真并发窗口。
import { hrtime } from "node:process";
import { writeTopic } from "../../src/agent/memory/store";

const [, , dir, prefix, countRaw, startAtRaw] = process.argv;
if (dir === undefined || prefix === undefined) {
  process.stderr.write("usage: memory-writer-child.ts <dir> <prefix> <count> <startAtMs>\n");
  process.exit(2);
}
const count = Number(countRaw ?? "10");
const startAt = Number(startAtRaw ?? "0");

/** 忙等到对齐时刻：setTimeout 只有毫秒级精度，跨进程对齐要更紧。 */
function waitUntil(targetMs: number): void {
  for (;;) {
    const now = Date.now();
    if (now >= targetMs) return;
    // 近了就自旋（<4ms），远了就 sleep 一下让出 CPU
    if (targetMs - now > 4) {
      const spinUntil = hrtime.bigint() + 1_000_000n; // 1ms
      while (hrtime.bigint() < spinUntil) {
        /* spin */
      }
    }
  }
}

waitUntil(startAt);

const nowISO = "2026-12-25T00:00:00.000Z";
const tasks: Promise<unknown>[] = [];
for (let i = 0; i < count; i += 1) {
  const topic = `${prefix}-${i}`;
  // body 首行进索引 digest：父进程按行数对账，内容不重要，唯一性重要。
  tasks.push(writeTopic(dir, topic, "project", `# ${topic}\n\n由 ${prefix} 写于竞争测试。\n`, nowISO));
}
await Promise.all(tasks);
process.stdout.write(`done ${prefix} ${count}\n`);
