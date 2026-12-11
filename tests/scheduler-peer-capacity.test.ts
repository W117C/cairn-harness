import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readJournalFile, Scheduler, type SchedulerDeps } from "../src/main/scheduler";

const NOW = Date.parse("2026-12-07T10:00:00Z");
const PEER = `
  import { appendFile } from "node:fs/promises";
  import { join } from "node:path";
  import { Scheduler } from ${JSON.stringify(new URL("../src/main/scheduler.ts", import.meta.url).href)};
  const [root, taskId, time, cap] = process.argv.slice(1);
  const finished = new Promise(resolve => process.once("message", resolve));
  const scheduler = new Scheduler({
    dataDir: root, workspace: root, sessionsDir: join(root, "sessions"), clock: () => Number(time), getCap: () => Number(cap),
    async runSession() {
      await appendFile(join(root, "effects.txt"), "peer\\n");
      process.send("running");
      await finished;
      return { ok: true };
    },
  });
  const result = await scheduler.runNow(taskId);
  if (!result.ok) throw new Error(result.error);
  await scheduler.whenIdle;
  process.disconnect();
`;

let root: string;
let now: number;
let schedulers: Scheduler[];
let peers: Map<ChildProcess, Promise<unknown[]>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-peer-capacity-"));
  now = NOW;
  schedulers = [];
  peers = new Map();
});

afterEach(async () => {
  for (const scheduler of schedulers) scheduler.stop();
  for (const child of peers.keys()) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  await Promise.allSettled([...peers.values(), ...schedulers.map((s) => s.whenIdle)]);
  await rm(root, { recursive: true, force: true });
});

function local(cap: number, opts: Partial<SchedulerDeps> = {}): Scheduler {
  const scheduler = new Scheduler({
    dataDir: root, workspace: root, sessionsDir: join(root, "sessions"), clock: () => now,
    getCap: () => cap, jitterMs: () => 60_000,
    async runSession() {
      await appendFile(join(root, "effects.txt"), "local\n");
      return { ok: true };
    },
    ...opts,
  });
  schedulers.push(scheduler);
  return scheduler;
}

async function create(scheduler: Scheduler, name: string, overlap: "skip" | "bufferOne" = "skip"): Promise<string> {
  const saved = await scheduler.upsert({
    name, prompt: "Append once to the temporary fixture", timeZone: "UTC", catchUp: "skip",
    schedule: { kind: "daily", time: "23:00" }, overlap,
  });
  if (!saved.ok) throw new Error(saved.errors.join());
  return saved.value.id;
}

async function launchPeer(taskId: string, cap: number): Promise<{ finish: (crash?: boolean) => Promise<void> }> {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", PEER, root, taskId, String(now), String(cap)], {
    stdio: ["ignore", "ignore", "pipe", "ipc"], timeout: 15_000,
  });
  const closed = once(child, "close");
  peers.set(child, closed);
  let stderr = "";
  child.stderr?.on("data", (data) => { stderr += String(data); });
  await Promise.race([
    once(child, "message").then(([message]) => expect(message).toBe("running")),
    closed.then(([code, signal]) => { throw new Error(`Peer exited before running: ${String(code)} ${String(signal)} ${stderr}`); }),
  ]);
  return {
    async finish(crash = false) {
      if (crash) child.kill("SIGKILL");
      else child.send("finish");
      expect(await closed, stderr).toEqual(crash ? [null, "SIGKILL"] : [0, null]);
    },
  };
}

async function effects(): Promise<string[]> {
  return (await readFile(join(root, "effects.txt"), "utf8")).trimEnd().split("\n");
}

describe("共用同一调度目录的实例", () => {
  it.each([
    { cap: 1, sameTask: false, reason: "concurrency-cap", crash: false },
    { cap: 4, sameTask: true, reason: "overlap", crash: true },
  ])("其他进程占用 $reason 后拒绝执行，原进程结束后恢复放行", async ({ cap, sameTask, reason, crash }) => {
    const current = local(cap);
    const firstId = await create(current, "Peer job");
    const nextId = sameTask ? firstId : await create(current, "Local job");
    const peer = await launchPeer(firstId, cap);
    now += 1_000;
    expect(await current.runNow(nextId)).toEqual({ ok: false, error: `触发被闸拒绝: ${reason}` });
    await current.whenIdle;
    expect(await effects()).toEqual(["peer"]);
    await peer.finish(crash);
    now += 1_000;
    expect(await current.runNow(nextId)).toEqual({ ok: true });
    await current.whenIdle;
    expect(await effects()).toEqual(["peer", "local"]);
  });

  it("另一个进程结束后补发最新一拍，临时准入锁冲突不会丢掉补发", async () => {
    const current = local(4);
    const id = await create(current, "Latest pending job", "bufferOne");
    const peer = await launchPeer(id, 4);
    await current.start();
    now += 1_000;
    expect(await current.runNow(id)).toMatchObject({ ok: false, error: expect.stringContaining("buffered") });
    now += 1_000;
    expect(await current.runNow(id)).toMatchObject({ ok: false, error: expect.stringContaining("buffered") });
    const latest = new Date(now).toISOString();
    await current.tick({ startup: true });
    expect(await effects()).toEqual(["peer"]);
    await peer.finish();

    const lock = join(root, "automations.lock");
    await writeFile(lock, String(process.pid), { flag: "wx" });
    try {
      await current.tick();
      expect(await effects()).toEqual(["peer"]);
    } finally {
      await rm(lock);
    }
    await current.tick();
    await current.whenIdle;
    expect(await effects()).toEqual(["peer", "local"]);
    const { entries } = await readJournalFile(current.journalPath);
    expect(entries.filter((entry) => entry.occurrence_key.endsWith("#b"))).toEqual([
      expect.objectContaining({ decision: "triggered", due_at: latest }),
    ]);
  });

  it("两个实例都曾缓存时，先轮询的实例也不能补发较早的一拍", async () => {
    const earlier = local(4);
    const later = local(4);
    const id = await create(earlier, "One pending occurrence", "bufferOne");
    const peer = await launchPeer(id, 4);
    now += 1_000;
    expect(await earlier.runNow(id)).toMatchObject({ ok: false, error: expect.stringContaining("buffered") });
    now += 1_000;
    expect(await later.runNow(id)).toMatchObject({ ok: false, error: expect.stringContaining("buffered") });
    const mostRecent = new Date(now).toISOString();
    await peer.finish();

    await earlier.tick({ startup: true });
    await earlier.whenIdle;
    expect(await effects()).toEqual(["peer"]);
    await later.tick({ startup: true });
    await later.whenIdle;
    expect(await effects()).toEqual(["peer", "local"]);
    const { entries } = await readJournalFile(later.journalPath);
    expect(entries.filter((entry) => entry.occurrence_key.endsWith("#b"))).toEqual([
      expect.objectContaining({ decision: "triggered", due_at: mostRecent }),
    ]);
  });

  it("其他进程仍在运行定时任务时，闲时队列继续等待", async () => {
    const current = local(4, { isAgentBusy: () => false });
    const id = await create(current, "Busy peer");
    const peer = await launchPeer(id, 4);
    await current.start();
    expect(await current.enqueueIdleTask({ name: "Idle", prompt: "Run when quiet", permissionTier: "read-only" })).toEqual({ ok: true });
    await current.tick({ startup: true });
    expect((await current.idleTaskSnapshot()).tasks[0]?.status).toBe("queued");
    expect(await effects()).toEqual(["peer"]);
    await peer.finish();
    await current.tick();
    await current.whenIdle;
    expect(await effects()).toEqual(["peer", "local"]);
    expect((await current.idleTaskSnapshot()).tasks[0]?.status).toBe("succeeded");
  });

  it("超时已记账但执行器尚未退出时仍占用名额", async () => {
    let finish!: () => void;
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const first = local(1, {
      runTimeoutMs: 400, settlesWithinMs: 60,
      async runSession() {
        await appendFile(join(root, "effects.txt"), "pending-stop\n");
        await finished;
        return { ok: true };
      },
    });
    const second = local(1);
    try {
      const firstId = await create(first, "Pending cancellation");
      const otherId = await create(second, "Must wait");
      expect(await first.runNow(firstId)).toEqual({ ok: true });
      await first.whenIdle;
      const timedOut = await first.snapshot();
      expect(timedOut.history[0]).toMatchObject({ state: "failed", reason: "timeout" });
      expect(timedOut.running).toBe(1);
      expect(await effects()).toEqual(["pending-stop"]);
      now += 1_000;
      expect(await second.runNow(otherId)).toEqual({ ok: false, error: "触发被闸拒绝: concurrency-cap" });
      finish();
      await vi.waitFor(async () => expect((await first.snapshot()).running).toBe(0));
      now += 1_000;
      await vi.waitFor(async () => expect(await second.runNow(otherId)).toEqual({ ok: true }));
      await second.whenIdle;
      expect(await effects()).toEqual(["pending-stop", "local"]);
    } finally {
      finish();
    }
  });
});
