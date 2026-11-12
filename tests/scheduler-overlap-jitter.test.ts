import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { automationToolSpecs } from "../src/agent/automation-surface";
import { occurrenceKeyOf, Scheduler, type JournalEntry, type SchedulerDeps, type TriggerExecutor } from "../src/main/scheduler";

const CREATED = "2026-09-11T00:00:00.000Z";
const START = Date.parse("2026-09-12T02:00:00Z");
const INTERVAL = 5 * 60_000;
let dir: string;
const schedulers: Scheduler[] = [];
const drainExecutors: Array<() => void> = [];

beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "sched-overlap-")); });
afterEach(async () => {
  for (const scheduler of schedulers) scheduler.stop();
  for (const drain of drainExecutors.splice(0)) drain();
  await Promise.all(schedulers.splice(0).map((scheduler) => scheduler.whenIdle));
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

function makeScheduler(over: Partial<SchedulerDeps> = {}) {
  let now = START;
  const s = new Scheduler({
    dataDir: join(dir, "data"),
    sessionsDir: join(dir, "sessions"),
    workspace: dir,
    clock: () => now,
    jitterMs: () => 0,
    ...over,
  });
  schedulers.push(s);
  return { s, setNow: (ms: number) => { now = START + ms; } };
}

function pausedExecutor() {
  const releases: Array<() => void> = [];
  let draining = false;
  const runSession = vi.fn<TriggerExecutor>(() => new Promise((resolve) => {
    const release = () => resolve({ ok: true });
    if (draining) release();
    else releases.push(release);
  }));
  drainExecutors.push(() => {
    draining = true;
    for (const release of releases) release();
  });
  return { runSession, releases };
}

const base = (over: Record<string, unknown> = {}) => ({
  name: "scheduler-test",
  prompt: "p",
  schedule: { kind: "interval", everyMinutes: 5 },
  catchUp: "latest",
  createdAt: CREATED,
  ...over,
});

async function create(s: Scheduler, over?: Record<string, unknown>) {
  const result = await s.upsert(base(over));
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.value;
}

async function readJournal(s: Scheduler): Promise<JournalEntry[]> {
  const raw = await readFile(s.journalPath, "utf8");
  return raw.trim().split("\n").map((line) => JSON.parse(line) as JournalEntry);
}

it("创建和更新定时任务的模型规格公开触发策略", () => {
  for (const name of ["automation_create", "automation_update"]) {
    const spec = automationToolSpecs().find((entry) => entry.function.name === name);
    expect(spec?.function.parameters.properties).toMatchObject({
      maxConcurrent: { type: "integer" },
      jitterSec: { type: "integer" },
      overlap: { type: "string" },
    });
  }
});

describe("per-automation 并发帽", () => {
  it("并发保存独立任务的触发策略不会覆盖另一笔保存", async () => {
    const { s } = makeScheduler();
    const [first, second] = await Promise.all([
      create(s, { name: "capped", maxConcurrent: 2 }),
      create(s, { name: "jittered", jitterSec: 2 }),
    ]);
    expect(s.list().map((item) => item.id)).toEqual([first.id, second.id]);
  });

  it("maxConcurrent=2：同任务第二位放行，第三位 overlap", async () => {
    const { runSession } = pausedExecutor();
    const { s, setNow } = makeScheduler({ getCap: () => 8, runSession });
    const { id } = await create(s, { maxConcurrent: 2 });
    expect(await s.runNow(id)).toEqual({ ok: true });
    setNow(1000);
    expect(await s.runNow(id)).toEqual({ ok: true });
    setNow(2000);
    expect(await s.runNow(id)).toEqual({ ok: false, error: "触发被闸拒绝: overlap" });
    expect(s.inflightCount).toBe(2);
    const other = await create(s, { name: "another-task" });
    expect(await s.runNow(other.id)).toEqual({ ok: true });
  });

  it("缺省保持旧重叠闸：同任务第二位即 overlap", async () => {
    const { runSession } = pausedExecutor();
    const { s, setNow } = makeScheduler({ getCap: () => 8, runSession });
    const { id } = await create(s);
    expect(await s.runNow(id)).toEqual({ ok: true });
    setNow(1000);
    expect(await s.runNow(id)).toEqual({ ok: false, error: "触发被闸拒绝: overlap" });
  });

  it("maxConcurrent 拒绝 0、9 和非整数", async () => {
    const { s } = makeScheduler();
    for (const bad of [0, 9, 1.5]) {
      const result = await s.upsert(base({ maxConcurrent: bad }));
      expect(result.ok ? [] : result.errors.join()).toContain("maxConcurrent");
    }
  });
});

describe("BufferOne 重叠策略", () => {
  it("全局帽与任务帽都满时仍缓存，释放后以 #b 补发", async () => {
    const { runSession, releases } = pausedExecutor();
    const { s, setNow } = makeScheduler({ getCap: () => 1, runSession });
    const { id } = await create(s, { overlap: "bufferOne" });
    expect(await s.runNow(id)).toEqual({ ok: true });
    setNow(1000);
    expect(await s.runNow(id)).toEqual({ ok: false, error: "触发被闸拒绝: buffered" });
    const key = occurrenceKeyOf(id, new Date(START + 1000));
    expect(await readJournal(s)).toContainEqual(expect.objectContaining({
      occurrence_key: key, decision: "skipped", reason: "buffered",
    }));
    await vi.waitFor(() => expect(runSession).toHaveBeenCalledTimes(1));
    releases[0]();
    await vi.waitFor(() => expect(runSession).toHaveBeenCalledTimes(2));
    expect(await readJournal(s)).toContainEqual(expect.objectContaining({
      occurrence_key: key + "#b", decision: "triggered",
    }));
  });

  it("只补发最新一拍，补发执行期间可再缓存下一拍", async () => {
    const { runSession, releases } = pausedExecutor();
    const { s, setNow } = makeScheduler({ getCap: () => 8, runSession });
    const { id } = await create(s, { overlap: "bufferOne" });
    expect(await s.runNow(id)).toEqual({ ok: true });
    for (const elapsed of [1000, 2000]) {
      setNow(elapsed);
      expect(await s.runNow(id)).toEqual({ ok: false, error: "触发被闸拒绝: buffered" });
    }
    await vi.waitFor(() => expect(runSession).toHaveBeenCalledTimes(1));
    releases[0]();
    await vi.waitFor(() => expect(runSession).toHaveBeenCalledTimes(2));
    expect((await readJournal(s)).filter((entry) => entry.occurrence_key.endsWith("#b"))
      .map((entry) => entry.occurrence_key)).toEqual([occurrenceKeyOf(id, new Date(START + 2000)) + "#b"]);
    setNow(3000);
    expect(await s.runNow(id)).toEqual({ ok: false, error: "触发被闸拒绝: buffered" });
  });

  it("停机后正在执行的任务收尾时不补发缓存", async () => {
    const { runSession, releases } = pausedExecutor();
    const { s, setNow } = makeScheduler({ getCap: () => 8, runSession });
    const { id } = await create(s, { overlap: "bufferOne" });
    expect(await s.runNow(id)).toEqual({ ok: true });
    setNow(1000);
    expect(await s.runNow(id)).toEqual({ ok: false, error: "触发被闸拒绝: buffered" });
    await vi.waitFor(() => expect(runSession).toHaveBeenCalledTimes(1));
    s.stop();
    releases[0]();
    await s.whenIdle;
    expect((await readJournal(s)).filter((entry) => entry.occurrence_key.endsWith("#b"))).toEqual([]);
  });

  it("拒绝未知 overlap 策略", async () => {
    const { s } = makeScheduler();
    const result = await s.upsert(base({ overlap: "queueAll" }));
    expect(result.ok ? [] : result.errors.join()).toContain("overlap");
  });
});

describe("触发抖动 jitterSec", () => {
  it("调度触发延迟准入，手动触发立即准入", async () => {
    const { runSession } = pausedExecutor();
    const { s, setNow } = makeScheduler({ getCap: () => 8, runSession, jitterRand: () => 0.5 });
    const { id } = await create(s, { maxConcurrent: 3, jitterSec: 2 });
    await s.tick({ startup: true });
    expect(s.inflightCount).toBe(1);
    setNow(1000);
    expect(await s.runNow(id)).toEqual({ ok: true });
    expect(s.inflightCount).toBe(2);
    setNow(INTERVAL);
    const start = Date.now();
    await s.tick();
    expect(s.inflightCount).toBe(2);
    await vi.waitFor(() => expect(s.inflightCount).toBe(3), { timeout: 3000 });
    expect(Date.now() - start).toBeGreaterThanOrEqual(900);
  });

  it("同一拍等待时，重复 tick 不重新计算抖动", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const jitterRand = vi.fn(() => 0.5);
    const { s, setNow } = makeScheduler({ jitterRand });
    await create(s, { catchUp: "skip", jitterSec: 2 });
    await s.tick({ startup: true });
    setNow(INTERVAL);
    await s.tick();
    await s.tick();
    expect(jitterRand).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("抖动窗口从到期时间算，晚到的 tick 当场准入", async () => {
    const { runSession } = pausedExecutor();
    const { s, setNow } = makeScheduler({ runSession, jitterRand: () => 0.5 });
    await create(s, { catchUp: "skip", jitterSec: 2 });
    await s.tick({ startup: true });
    setNow(INTERVAL + 2000);
    expect((await s.tick()).triggered).toBe(1);
    expect(s.inflightCount).toBe(1);
  });

  it.each(["stop", "disable", "remove"] as const)("%s 时取消等待中的触发", async (action) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { s, setNow } = makeScheduler({ jitterRand: () => 0.5 });
    const definition = await create(s, { catchUp: "skip", jitterSec: 2 });
    await s.tick({ startup: true });
    setNow(INTERVAL);
    await s.tick();
    expect(vi.getTimerCount()).toBe(1);
    if (action === "stop") s.stop();
    else if (action === "disable") expect((await s.upsert({ ...definition, enabled: false })).ok).toBe(true);
    else expect((await s.remove(definition.id)).ok).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("jitterSec 接受 600，拒绝 601、负数和非整数", async () => {
    const { s } = makeScheduler();
    expect((await s.upsert(base({ jitterSec: 600 }))).ok).toBe(true);
    for (const bad of [601, -1, 1.5]) {
      const result = await s.upsert(base({ jitterSec: bad }));
      expect(result.ok ? [] : result.errors.join()).toContain("jitterSec");
    }
  });
});
