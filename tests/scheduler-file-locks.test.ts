import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeAllEventLogs } from "../src/events";
import { Scheduler, appendJournalEntry, compactJournalIfLarge, loadAutomationsFile, readJournalFile, type JournalEntry } from "../src/main/scheduler";

const timing = vi.hoisted(() => ({
  afterRead: undefined as ((path: unknown, data: unknown) => Promise<void>) | undefined,
  beforeRename: undefined as ((path: unknown) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    readFile: async (...args: Parameters<typeof readFile>) => {
      const data = await fs.readFile(...args);
      await timing.afterRead?.(args[0], data);
      return data;
    },
    rename: async (...args: Parameters<typeof rename>) => {
      await timing.beforeRename?.(args[1]);
      return fs.rename(...args);
    },
  };
});

let dir: string;

afterEach(async () => {
  vi.useRealTimers();
  timing.afterRead = undefined;
  timing.beforeRename = undefined;
  await closeAllEventLogs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const at = "2026-09-12T02:00:00.000Z";
const entry = (key: string): JournalEntry => ({
  task_id: "fixture", occurrence_key: key, due_at: at, decision: "triggered", at,
});

function barrier(): { reached: Promise<void>; release: () => void } {
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { release = resolve; });
  return { reached, release };
}

it("陈旧锁的延迟回收不能抢走压缩者的新锁或抹掉并发追加", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-journal-lock-"));
  const file = join(dir, "automations-journal.jsonl");
  const lock = join(dir, "automations-journal.lock");
  // Different path keys bypass the in-process queue but address the same files.
  const alias = dir + sep + "." + sep + "automations-journal.jsonl";
  const deadPid = "1000000000";
  await writeFile(lock, deadPid);
  await writeFile(file, Array.from({ length: 10_001 }, (_, i) => JSON.stringify(entry(String(i)))).join("\n") + "\n");

  const staleRead = barrier();
  const resumeStale = barrier();
  const beforeRename = barrier();
  const resumeRename = barrier();
  const liveOwnerObserved = barrier();
  let pausedReader = false;
  timing.afterRead = async (path, data) => {
    if (path !== lock) return;
    if (String(data) === deadPid && !pausedReader) {
      pausedReader = true;
      staleRead.release();
      await resumeStale.reached;
    }
    if (String(data) === String(process.pid)) liveOwnerObserved.release();
  };
  timing.beforeRename = async (target) => {
    if (target !== file) return;
    beforeRename.release();
    await resumeRename.reached;
  };

  const append = appendJournalEntry(alias, entry("after-recovery"));
  let compact: Promise<number> | undefined;
  try {
    await Promise.race([staleRead.reached, append]);
    compact = compactJournalIfLarge(file);
    await Promise.race([beforeRename.reached, compact]);
    resumeStale.release();
    // A correct reclaimer sees the live owner. A racy one appends before rename.
    await Promise.race([liveOwnerObserved.reached, append]);
    resumeRename.release();
    await Promise.all([compact, append]);
    expect((await readJournalFile(file)).entries.at(-1)?.occurrence_key).toBe("after-recovery");
  } finally {
    resumeStale.release();
    resumeRename.release();
    await Promise.allSettled([append, compact]);
  }
});

it("调度日志续写保留没有末尾换行的已决记录", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-journal-tail-"));
  const file = join(dir, "automations-journal.jsonl");
  await writeFile(file, JSON.stringify(entry("first")));
  expect((await readJournalFile(file)).entries.map((row) => row.occurrence_key)).toEqual(["first"]);

  await appendJournalEntry(file, entry("second"));

  expect((await readJournalFile(file)).entries.map((row) => row.occurrence_key)).toEqual(["first", "second"]);
});

it("准入锁延迟回收不能让两个实例决定同一次触发", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-admission-lock-"));
  const file = join(dir, "automations-journal.jsonl");
  const lock = join(dir, "automations.lock");
  const deps = {
    dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir,
    clock: () => Date.parse(at), jitterMs: () => 600_000,
    runSession: async () => ({ ok: true }),
  };
  const first = new Scheduler(deps);
  const second = new Scheduler(deps);
  const staleRead = barrier();
  const resumeStale = barrier();
  const journalRead = barrier();
  const resumeJournal = barrier();
  let firstRun: Promise<{ ok: boolean }> | undefined;
  let secondRun: Promise<{ ok: boolean }> | undefined;
  try {
    const task = await first.upsert({
      name: "并发触发", prompt: "读取变更",
      schedule: { kind: "daily", time: "09:30" }, timeZone: "Asia/Shanghai",
      permissionTier: "read-only",
    });
    if (!task.ok) throw new Error(task.errors.join());
    await writeFile(file, "");
    await second.start();

    const deadPid = "1000000000";
    await writeFile(lock, deadPid);
    let pausedStale = false;
    let pausedJournal = false;
    timing.afterRead = async (path, data) => {
      if (path === lock && String(data) === deadPid && !pausedStale) {
        pausedStale = true;
        staleRead.release();
        await resumeStale.reached;
      }
      if (path === file && !pausedJournal) {
        pausedJournal = true;
        journalRead.release();
        await resumeJournal.reached;
      }
    };
    secondRun = second.runNow(task.value.id);
    await Promise.race([staleRead.reached, secondRun]);
    firstRun = first.runNow(task.value.id);
    await Promise.race([journalRead.reached, firstRun]);
    resumeStale.release();
    const delayed = await secondRun;
    resumeJournal.release();
    expect((await firstRun).ok).toBe(true);
    expect(delayed.ok).toBe(false);
    expect((await readJournalFile(file)).entries).toHaveLength(1);
  } finally {
    resumeStale.release();
    resumeJournal.release();
    await Promise.allSettled([firstRun, secondRun]);
    await Promise.all([first.whenIdle, second.whenIdle]);
    first.stop();
    second.stop();
  }
});

const definition = (name: string) => ({
  name, prompt: "读临时项目", schedule: { kind: "interval", everyMinutes: 5 }, timeZone: "UTC",
  createdAt: at,
});

it("两个实例保存不同任务时，已报告成功的任务都留在盘上", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-definition-write-"));
  const deps = { dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir };
  const first = new Scheduler(deps);
  const second = new Scheduler(deps);
  const firstStaged = barrier();
  const publishFirst = barrier();
  timing.beforeRename = async (path) => {
    if (path !== first.definitionsPath) return;
    timing.beforeRename = undefined;
    firstStaged.release();
    await publishFirst.reached;
  };
  const leftSave = first.upsert(definition("甲"));
  try {
    await Promise.race([firstStaged.reached, leftSave]);
    const right = await second.upsert(definition("乙"));
    publishFirst.release();
    const left = await leftSave;
    expect(left.ok).toBe(true);
    const expected = right.ok ? ["乙", "甲"].sort() : ["甲"];
    expect((await loadAutomationsFile(first.definitionsPath)).tasks.map((task) => task.name).sort()).toEqual(expected);
    if (!right.ok) {
      expect(right.errors.join()).toContain("重试");
      expect((await second.upsert(definition("乙"))).ok).toBe(true);
    }
    expect((await loadAutomationsFile(first.definitionsPath)).tasks).toHaveLength(2);
  } finally {
    publishFirst.release();
    await Promise.allSettled([leftSave]);
  }
});

it("任务保存报错时，磁盘仍是最后一份成功的清单", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-definition-save-failure-"));
  const scheduler = new Scheduler({ dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir });
  expect((await scheduler.upsert(definition("已保存任务"))).ok).toBe(true);
  timing.beforeRename = async (path) => {
    if (path === scheduler.definitionsPath) throw new Error("injected definition rename failure");
  };
  await expect(scheduler.upsert(definition("保存失败任务"))).rejects.toThrow("injected definition rename failure");
  expect((await loadAutomationsFile(scheduler.definitionsPath)).tasks.map((task) => task.name)).toEqual(["已保存任务"]);
  expect(scheduler.list().map((task) => task.name)).toEqual(["已保存任务"]);
});

it("等待确认期间被另外一个实例更新的任务不会被旧表单覆盖", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-stale-approved-definition-"));
  const deps = { dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir };
  const first = new Scheduler(deps);
  const second = new Scheduler(deps);
  const saved = await first.upsert(definition("待确认任务"));
  if (!saved.ok) throw new Error(saved.errors.join());
  const [expected] = await first.listLatest();
  expect((await second.upsert({ ...saved.value, enabled: false })).ok).toBe(true);
  expect(await first.upsert({ ...saved.value, prompt: "修改旧版本" }, { expected }))
    .toMatchObject({ ok: false, errors: [expect.stringContaining("已被修改")] });
  expect(await first.listLatest()).toMatchObject([{ enabled: false, prompt: saved.value.prompt }]);
});

it("另一个实例已经删除任务后，旧实例的立即运行也会拒绝", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-removed-definition-"));
  const runSession = vi.fn(async () => ({ ok: true }));
  const deps = {
    dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir,
    clock: () => Date.parse(at), jitterMs: () => 600_000, runSession,
  };
  const first = new Scheduler(deps);
  const second = new Scheduler(deps);
  try {
    const saved = await first.upsert(definition("已删除任务"));
    if (!saved.ok) throw new Error(saved.errors.join());
    await second.start();
    expect((await first.remove(saved.value.id)).ok).toBe(true);
    expect((await second.runNow(saved.value.id)).ok).toBe(false);
    await second.whenIdle;
    expect(runSession).not.toHaveBeenCalled();
    expect((await second.snapshot()).tasks).toEqual([]);
  } finally {
    first.stop();
    second.stop();
    await Promise.allSettled([first.whenIdle, second.whenIdle]);
  }
});

it("旧实例的下一拍采用磁盘上的停用选择", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-disabled-definition-"));
  let now = Date.parse(at);
  const runSession = vi.fn(async () => ({ ok: true }));
  const deps = {
    dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir,
    clock: () => now, jitterMs: () => 600_000, runSession,
  };
  const first = new Scheduler(deps);
  const second = new Scheduler(deps);
  try {
    const saved = await first.upsert(definition("停用任务"));
    if (!saved.ok) throw new Error(saved.errors.join());
    await second.start();
    await second.tick({ startup: true, now });
    expect((await first.upsert({ ...saved.value, enabled: false })).ok).toBe(true);
    now += 5 * 60_000;
    expect(await second.tick({ now })).toMatchObject({ triggered: 0, catchup: 0 });
    await second.whenIdle;
    expect(runSession).not.toHaveBeenCalled();
    expect((await second.snapshot()).tasks).toMatchObject([{ id: saved.value.id, enabled: false }]);
  } finally {
    first.stop();
    second.stop();
    await Promise.allSettled([first.whenIdle, second.whenIdle]);
  }
});

it("已经排队的补发在另一实例停用任务后失效", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-cancelled-buffer-"));
  let now = Date.parse(at);
  const running = barrier();
  const runSession = vi.fn(async () => {
    await running.reached;
    return { ok: true };
  });
  const deps = {
    dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir,
    clock: () => now, jitterMs: () => 600_000, runSession,
  };
  const first = new Scheduler(deps);
  const second = new Scheduler(deps);
  try {
    const saved = await first.upsert({ ...definition("待补发任务"), overlap: "bufferOne" });
    if (!saved.ok) throw new Error(saved.errors.join());
    await second.start();
    expect((await second.runNow(saved.value.id)).ok).toBe(true);
    now += 5 * 60_000;
    expect(await second.runNow(saved.value.id)).toMatchObject({ ok: false, error: expect.stringContaining("buffered") });
    expect((await first.upsert({ ...saved.value, enabled: false })).ok).toBe(true);
    running.release();
    await second.whenIdle;
    await second.whenIdle;
    expect(runSession).toHaveBeenCalledTimes(1);
  } finally {
    running.release();
    first.stop();
    second.stop();
    await Promise.allSettled([first.whenIdle, second.whenIdle]);
  }
});

it("停止调度时取消尚未到点的延迟触发", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  dir = await mkdtemp(join(tmpdir(), "scheduler-stop-delayed-"));
  let now = Date.parse(at);
  const runSession = vi.fn(async () => ({ ok: true }));
  const scheduler = new Scheduler({
    dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir,
    clock: () => now, jitterMs: () => 600_000, jitterRand: () => 0.5, runSession,
  });
  try {
    const saved = await scheduler.upsert({ ...definition("延迟任务"), jitterSec: 2, catchUp: "skip" });
    expect(saved.ok).toBe(true);
    await scheduler.start();
    await scheduler.tick({ startup: true });
    now += 5 * 60_000;
    expect((await scheduler.tick()).triggered).toBe(0);
    expect(vi.getTimerCount()).toBe(3);
    scheduler.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(2000);
    await scheduler.whenIdle;
    expect(runSession).not.toHaveBeenCalled();
    expect((await readJournalFile(scheduler.journalPath)).entries.filter((row) => row.decision === "triggered")).toEqual([]);
  } finally {
    scheduler.stop();
    await scheduler.whenIdle;
  }
});

it.each(["session", "journal"] as const)("调度未开始时的 %s 写入故障不会吃掉本次触发", async (failure) => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-unstarted-failure-"));
  const sessions = join(dir, "sessions");
  const runSession = vi.fn(async () => ({ ok: true }));
  const scheduler = new Scheduler({ dataDir: dir, sessionsDir: sessions, workspace: dir, clock: () => Date.parse(at), runSession });
  const saved = await scheduler.upsert(definition("可重试任务"));
  if (!saved.ok) throw new Error(saved.errors.join());
  if (failure === "session") await writeFile(sessions, "session root unavailable");
  else await mkdir(scheduler.journalPath);
  await expect(scheduler.runNow(saved.value.id)).rejects.toThrow();
  expect(runSession).not.toHaveBeenCalled();
  if (failure === "session") {
    expect((await readJournalFile(scheduler.journalPath)).entries).toEqual([]);
    await unlink(sessions);
  } else {
    expect(await readdir(sessions).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    })).toEqual([]);
    await rmdir(scheduler.journalPath);
  }
  expect(await scheduler.runNow(saved.value.id)).toEqual({ ok: true });
  await scheduler.whenIdle;
  expect(runSession).toHaveBeenCalledTimes(1);
  expect((await readJournalFile(scheduler.journalPath)).entries).toMatchObject([{
    task_id: saved.value.id, decision: "triggered", session_id: expect.any(String),
  }]);
});

it("任务启动记录无法提交时不调用执行器，即使触发已经入账", async () => {
  dir = await mkdtemp(join(tmpdir(), "scheduler-start-record-failure-"));
  const runSession = vi.fn(async () => ({ ok: true }));
  const scheduler = new Scheduler({
    dataDir: dir, sessionsDir: join(dir, "sessions"), workspace: dir, clock: () => Date.parse(at), runSession,
    async emitTimeline(event) {
      if (event.type !== "automation_triggered") return;
      timing.beforeRename = async (target) => {
        if (String(target).startsWith(join(dir, "automation-execution") + sep)) throw new Error("start record IO failed");
      };
    },
  });
  const saved = await scheduler.upsert(definition("启动记录失败"));
  if (!saved.ok) throw new Error(saved.errors.join());
  expect(await scheduler.runNow(saved.value.id)).toEqual({ ok: true });
  await scheduler.whenIdle;
  expect(runSession).not.toHaveBeenCalled();
  expect((await scheduler.snapshot()).history).toEqual([expect.objectContaining({
    task_id: saved.value.id, decision: "triggered", state: "failed", reason: expect.stringContaining("任务未开始"),
  })]);
});
