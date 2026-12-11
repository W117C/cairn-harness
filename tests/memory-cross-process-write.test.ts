// 跨进程写锁判卷（第 1393 页台账第 1 条，P0 数据丢失）。
//
// 反证背景：`serializeOn` 是纯进程内 Map 链 ⇒ desktop 与 CLI 两进程同开时各写各的
// 索引，读-改-写互踩，静默丢一半。修复前实测（本判卷写好后先跑红的那一拍）：
// 两进程各 writeTopic 25 个不同 topic ⇒ 期望 50 行、实际 26 行（b 全 25 + a 残 1），两边 exit 0。
//
// 本文件四条：
//   ① 双进程各写 25 个不同 topic ⇒ 索引 50 行（主判卷：无失败支路可走时只剩「等」这一条路，
//      因为两进程须轮流拿到同一把盘锁）
//   ② 双进程各 append 同一 topic 25 次 ⇒ 50 段（append 的读-改-写整段跨进程串行）
//   ③ 同进程重入：持锁段里嵌套调同一写入口 ⇒ 不等自己、不死锁（AsyncLocalStorage 重入计数）
//   ④ 崩溃回收：盘上留一只死 pid 的锁目录（owner.json 已落）⇒ 下一次写自动回收；
//      以及只有空锁目录、owner.json 缺失（mkdir 成功、写 owner 前崩溃的窗口）⇒ 短等重试读
//      owner 后仍无 ⇒ 按目录 mtime 超宽限回收，不许永远等下去（判卷要它不挂、不抛）
//
// 子进程形态跟 tests/session-lock-recovery.test.ts 同一族：fork + execArgv tsx + IPC。
// 临时目录经 mkdtemp 走 os.tmpdir；目录拼法：canonical 后的同一字符串传给两个子进程
// （本条只测跨进程面，软链双拼法是第 1398 页已修的同进程面，不在这里重测）。
import { describe, expect, it } from "vitest";
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { updateStats, writeTopic } from "../src/agent/memory/store";
const STORE_URL = new URL("../src/agent/memory/store.ts", import.meta.url).href;

/** 每进程写数：25 是审计原值；若实测逼近锁等待帽（120s）要降并在此注明。 */
const PER_PROC = 25;

function indexLines(dir: string): number {
  const raw = readFileSync(join(dir, "MEMORY.md"), "utf8");
  return raw.split("\n").filter((l) => l.trim().length > 0).length;
}

interface Worker {
  child: ChildProcess;
  started: Promise<boolean>;
  result: Promise<{ ok: boolean; error?: string }>;
  closed: Promise<void>;
}

/** 起一个真子进程，IPC 收 "go" 后按 mode 跑写循环，跑完 send 回执并等 "release" 再断开退出。 */
function startWorker(root: string, dir: string, tag: string, mode: "write" | "append"): Worker {
  const script = join(root, `worker-${tag}-${mode}.mjs`);
  writeFileSync(script, `
    import { writeTopic, appendTopic } from ${JSON.stringify(STORE_URL)};
    const [memDir, tag, mode] = process.argv.slice(2);
    let done = false;
    process.on("message", async (message) => {
      if (message === "go") {
        try {
          for (let i = 0; i < ${PER_PROC}; i++) {
            if (mode === "write") {
              await writeTopic(memDir, tag + "-" + i, "project", "正文 " + tag + " " + i, "2026-12-01T00:00:00.000Z");
            } else {
              await appendTopic(memDir, "shared", "project", "段 " + tag + "-" + i, "2026-12-01T00:00:00.000Z");
            }
          }
          done = true;
          process.send({ kind: "result", ok: true });
        } catch (error) {
          process.send({ kind: "result", ok: false, error: error.message });
        }
      } else if (message === "release") {
        process.disconnect();
      }
    });
    process.send({ kind: "ready" });
  `);
  const child = fork(script, [dir, tag, mode], { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let ready!: (v: boolean) => void;
  let report!: (v: { ok: boolean; error?: string }) => void;
  const started = new Promise<boolean>((r) => { ready = r; });
  const result = new Promise<{ ok: boolean; error?: string }>((r) => { report = r; });
  child.on("message", (m: { kind?: string; ok?: boolean; error?: string }) => {
    if (m.kind === "ready") ready(true);
    else if (m.kind === "result") report({ ok: m.ok === true, ...(m.error !== undefined ? { error: m.error } : {}) });
  });
  child.on("error", (err) => { ready(false); report({ ok: false, error: String(err) }); });
  const closed = new Promise<void>((r) => child.on("close", () => { ready(false); report({ ok: false, error: "closed early" }); r(); }));
  return { child, started, result, closed };
}

async function runPair(mode: "write" | "append"): Promise<{ root: string; dir: string; results: { ok: boolean; error?: string }[] }> {
  const root = mkdtempSync(join(tmpdir(), "mem-xproc-"));
  const dir = join(root, "memory");
  mkdirSync(dir, { recursive: true });
  const workers = [startWorker(root, dir, "a", mode), startWorker(root, dir, "b", mode)];
  try {
    expect(await Promise.all(workers.map((w) => w.started)), "两个子进程都要先报到").toEqual([true, true]);
    for (const w of workers) w.child.send("go");
    const results = await Promise.all(workers.map((w) => w.result));
    return { root, dir, results };
  } finally {
    for (const w of workers) if (w.child.connected) w.child.send("release");
    await Promise.all(workers.map((w) => w.closed));
  }
}

describe("记忆跨进程写锁（第 1393 页第 1 条）", () => {
  it("双进程各 writeTopic 25 个不同 topic ⇒ 索引 50 行、两边 exit 0", { timeout: 60_000 }, async () => {
    const { root, dir, results } = await runPair("write");
    try {
      expect(results.map((r) => r.ok), results.map((r) => r.error ?? "").join(" | ")).toEqual([true, true]);
      expect(indexLines(dir), "跨进程同写索引被互踩丢行（旧代码实测 26/50）").toBe(PER_PROC * 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("双进程各 append 同一 topic 25 次 ⇒ 50 段全在", { timeout: 60_000 }, async () => {
    const { root, dir, results } = await runPair("append");
    try {
      expect(results.map((r) => r.ok), results.map((r) => r.error ?? "").join(" | ")).toEqual([true, true]);
      const body = readFileSync(join(dir, "shared.md"), "utf8");
      const segs = body.split("\n").filter((l) => l.startsWith("段 ")).length;
      expect(segs, "跨进程 append 的读-改-写互踩丢段（旧代码实测 31/50）").toBe(PER_PROC * 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("同进程重入：持锁段内嵌套调同一写入口 ⇒ 不等自己（不死锁、不超时）", { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mem-reenter-"));
    const dir = join(root, "memory");
    mkdirSync(dir, { recursive: true });
    try {
      // updateStats 的 mutate 回调在 dir 锁内段执行；在里面嵌套调 writeTopic（同一把
      // dir 锁）是现有纪律明禁的形状（store.ts:735「在 CAS 锁里调 updateStats 会
      // 重入同一把 serializeOn(dir) 锁而死锁」）。新磁盘锁若无重入判定，同进程嵌套
      // 会自己等自己的总超时然后误报超时——这里钉死：嵌套写必须直接进重入通道完成，
      // 且两条索引都在。
      await updateStats(dir, async () => {
        await writeTopic(dir, "nested", "project", "嵌套写", "2026-12-01T00:00:00.000Z");
        return { value: undefined, next: null };
      });
      await writeTopic(dir, "after", "project", "嵌套之后", "2026-12-01T00:00:00.000Z");
      expect(indexLines(dir), "嵌套写与外层写都应在盘上").toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("崩溃回收：死 pid 的残锁与缺 owner 的空锁目录，下一次写都能自己收拾", { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "mem-crash-"));
    const dir = join(root, "memory");
    mkdirSync(dir, { recursive: true });
    try {
      // ① owner.json 在、pid 已死（2^31-1 在本机不存在该进程）
      const deadLock = join(dir, ".memory-write.lock");
      mkdirSync(deadLock, { recursive: true });
      writeFileSync(join(deadLock, "owner.json"), JSON.stringify({ pid: 2_147_483_647, at: Date.now() }));
      await writeTopic(dir, "after-dead", "project", "回收后写", "2026-12-01T00:00:00.000Z");
      expect(existsSync(join(dir, "after-dead.md")), "死 owner 的残锁没回收 ⇒ 写进不去").toBe(true);
      expect(existsSync(join(dir, ".memory-write.lock")), "写完锁目录应已释放").toBe(false);

      // ② 只有空锁目录（mkdir 成功、writeFile owner 未落就崩）：等不到 owner 时按宽限回收
      mkdirSync(deadLock, { recursive: true });
      await writeTopic(dir, "after-empty", "project", "空锁回收后写", "2026-12-01T00:00:00.000Z");
      expect(existsSync(join(dir, "after-empty.md")), "缺 owner 的残锁没回收 ⇒ 写进不去（或挂死）").toBe(true);
      expect(indexLines(dir)).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
