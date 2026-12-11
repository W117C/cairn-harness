import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventLog, replay } from "../src/events";
import { appendJournalEntry, Scheduler, type HistoryEntry, type TriggerExecutor } from "../src/main/scheduler";
import { getScheduler, handleScheduleRunNow, initScheduler, setSchedulerRuntimeDeps, stopScheduler } from "../src/main/scheduler-runtime";
import { createSession, pathOf } from "../src/main/sessions";
import { initSettingsStore } from "../src/main/settings-handlers";

const NOW = Date.parse("2026-12-06T10:00:00Z");
const TASK_ID = "01M95PKJV3G27NTD88GADC16Q6";
const CHILD = `
  import { appendFile } from "node:fs/promises";
  import { join } from "node:path";
  import { Scheduler } from ${JSON.stringify(new URL("../src/main/scheduler.ts", import.meta.url).href)};
  const [root, phase, clock] = process.argv.slice(1);
  const stop = () => process.kill(process.pid, "SIGKILL");
  const scheduler = new Scheduler({
    dataDir: root, workspace: root, sessionsDir: join(root, "sessions"), clock: () => Number(clock),
    async emitTimeline(event) {
      if (phase === "queued" && event.type === "automation_triggered") stop();
      if (phase === "completed" && event.type === "automation_completed") stop();
    },
    async runSession({ sessionId }) {
      await appendFile(join(root, "effects.txt"), sessionId + "\\n");
      if (phase === "started") stop();
      return { ok: true };
    },
  });
  const task = await scheduler.upsert({
    id: ${JSON.stringify(TASK_ID)}, name: "Crash recovery", prompt: "Append one line", schedule: { kind: "daily", time: "08:00" },
    timeZone: "UTC", catchUp: "latest", permissionTier: "workspace-write",
  });
  if (!task.ok) throw new Error(task.errors.join(", "));
  const result = await scheduler.runNow(task.value.id);
  if (!result.ok) throw new Error(result.error);
  await scheduler.whenIdle;
`;

let root: string;
let schedulers: Scheduler[];

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-schedule-recovery-"));
  schedulers = [];
});

afterEach(async () => {
  for (const scheduler of schedulers) scheduler.stop();
  await Promise.allSettled(schedulers.map((scheduler) => scheduler.whenIdle));
  await rm(root, { recursive: true, force: true });
});

function scheduler(runSession: TriggerExecutor = async ({ sessionId }) => {
  await appendFile(join(root, "effects.txt"), sessionId + "\n");
  return { ok: true };
}): Scheduler {
  const value = new Scheduler({
    dataDir: root, workspace: root, sessionsDir: join(root, "sessions"), clock: () => NOW,
    jitterMs: () => 60_000, runSession,
  });
  schedulers.push(value);
  return value;
}

async function crashAt(phase: "queued" | "started" | "completed"): Promise<void> {
  const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", CHILD, root, phase, String(NOW)], {
    stdio: ["ignore", "ignore", "pipe"], timeout: 12_000,
  });
  let stderr = "";
  child.stderr.on("data", (data) => { stderr += String(data); });
  expect(await once(child, "close"), stderr).toEqual([null, "SIGKILL"]);
}

async function occurrence(s: Scheduler): Promise<HistoryEntry> {
  const triggered = (await s.snapshot()).history.filter((row) => row.decision === "triggered");
  expect(triggered).toHaveLength(1);
  return triggered[0]!;
}

function effects(): Promise<string[]> {
  return readFile(join(root, "effects.txt"), "utf8").then((text) => text.trimEnd().split("\n"), (error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return [];
  });
}

describe("定时任务意外退出后恢复", () => {
  it("确认原进程退出且从未派发后，两个实例只能补跑同一会话一次", async () => {
    await crashAt("queued");
    const first = scheduler();
    const peer = scheduler();
    await Promise.all([first.start(), peer.start()]);
    await first.tick({ startup: true });
    const previous = await occurrence(first);
    expect(previous).toMatchObject({ state: "failed", recovery: { kind: "not-started", canResume: true } });
    expect(await effects()).toEqual([]);

    const attempts = await Promise.all([first, peer].map((s) => s.resumeOccurrence(previous.task_id, previous.occurrence_key)));
    expect(attempts.filter((attempt) => attempt.ok)).toHaveLength(1);
    await Promise.all([first.whenIdle, peer.whenIdle]);
    expect(await effects()).toEqual([previous.session_id]);
    expect(await occurrence(first)).toMatchObject({ state: "succeeded", session_id: previous.session_id });
    expect(await peer.resumeOccurrence(previous.task_id, previous.occurrence_key)).toMatchObject({ ok: false });
    expect(await effects()).toEqual([previous.session_id]);
  });

  it("执行器已写文件但没留下完成记录时，提示结果待核对且拒绝补跑", async () => {
    await crashAt("started");
    const restarted = scheduler();
    await restarted.start();
    await restarted.tick({ startup: true });
    const previous = await occurrence(restarted);
    expect(previous).toMatchObject({ state: "failed", recovery: { kind: "possibly-executed", canResume: false } });
    expect(await restarted.resumeOccurrence(previous.task_id, previous.occurrence_key)).toMatchObject({ ok: false });
    expect(await effects()).toEqual([previous.session_id]);
  });

  it("完成记录写盘后进程退出仍显示已完成", async () => {
    await crashAt("completed");
    const restarted = scheduler();
    await restarted.start();
    const previous = await occurrence(restarted);
    const events = await replay(pathOf(join(root, "sessions"), previous.session_id!));
    expect(previous.state, JSON.stringify({ previous, completion: events.find((e) => e.type === "automation_completed") })).toBe("succeeded");
    expect(previous.recovery).toBeUndefined();
    expect(await effects()).toEqual([previous.session_id]);
  });

  it("原任务的提示词被修改后，拒绝借旧触发记录运行新内容", async () => {
    await crashAt("queued");
    const restarted = scheduler();
    await restarted.start();
    const before = await occurrence(restarted);
    expect(before.recovery?.canResume).toBe(true);
    const [original] = await restarted.listLatest();
    expect((await restarted.upsert({ ...original, prompt: "Replace the instruction" })).ok).toBe(true);
    expect((await occurrence(restarted)).recovery).toEqual({ kind: "not-started", canResume: false });
    expect(await restarted.resumeOccurrence(before.task_id, before.occurrence_key)).toMatchObject({ ok: false });
    expect(await effects()).toEqual([]);
  });

  it("原会话被续写后，其他触发的完成记录不能冒充这一次的结果", async () => {
    await crashAt("queued");
    const restarted = scheduler();
    await restarted.start();
    const prior = await occurrence(restarted);
    const log = createEventLog(pathOf(join(root, "sessions"), prior.session_id!));
    await log.append({
      type: "automation_completed", automation_id: prior.task_id, task_name: "Crash recovery",
      occurrence_key: "another-occurrence", session_id: prior.session_id!, status: "succeeded",
      summary: "Another result", usage: { inputTokens: 0, outputTokens: 0 }, tool_stats: {},
    });
    await log.close?.();
    expect(await occurrence(restarted)).toMatchObject({ state: "failed", recovery: { kind: "unknown", canResume: false } });
    expect(await restarted.resumeOccurrence(prior.task_id, prior.occurrence_key)).toMatchObject({ ok: false });
    expect(await effects()).toEqual([]);
  });

  it("原执行器仍活着时，另一个实例显示运行中并拒绝接管", async () => {
    let starts!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => { starts = resolve; });
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    const original = scheduler(async () => {
      starts();
      await finished;
      return { ok: true };
    });
    try {
      const task = await original.upsert({ name: "Still running", prompt: "Continue", schedule: { kind: "daily", time: "08:00" } });
      if (!task.ok) throw new Error(task.errors.join());
      expect(await original.runNow(task.value.id)).toEqual({ ok: true });
      await Promise.race([started, original.whenIdle]);
      const peer = scheduler();
      await peer.start();
      const active = await occurrence(peer);
      expect(active.state).toBe("running");
      expect(active.recovery).toBeUndefined();
      expect((await peer.snapshot()).running).toBe(1);
      expect(await peer.resumeOccurrence(active.task_id, active.occurrence_key)).toMatchObject({ ok: false });
      expect(await effects()).toEqual([]);
    } finally {
      finish();
      await original.whenIdle;
    }
  });

  it("旧日志缺少执行凭据时保持未知，重启或手动补跑都不会执行", async () => {
    const restarted = scheduler();
    const task = await restarted.upsert({ name: "Old", prompt: "Append", schedule: { kind: "daily", time: "08:00" } });
    if (!task.ok) throw new Error(task.errors.join());
    const occurrenceKey = task.value.id + ":2026-12-06T10:00:00.000Z";
    await appendJournalEntry(restarted.journalPath, {
      task_id: task.value.id, occurrence_key: occurrenceKey, due_at: "2026-12-06T10:00:00.000Z",
      at: "2026-12-06T10:00:00.000Z", decision: "triggered",
    });
    await restarted.start();
    await restarted.tick({ startup: true });
    expect(await occurrence(restarted)).toMatchObject({ state: "failed", recovery: { kind: "unknown", canResume: false } });
    expect(await restarted.resumeOccurrence(task.value.id, occurrenceKey)).toMatchObject({ ok: false });
    expect(await effects()).toEqual([]);
  });

  it("旧日志的完整结果仍可关联到已脱敏的触发编号", async () => {
    const restarted = scheduler();
    const time = "2026-12-06T10:00:00.000Z";
    const sessionId = await createSession(join(root, "sessions"), "Old completed schedule");
    const key = `${TASK_ID}:${time}`;
    await appendJournalEntry(restarted.journalPath, {
      task_id: TASK_ID, occurrence_key: key, due_at: time, at: time, decision: "triggered", session_id: sessionId,
    });
    const log = createEventLog(pathOf(join(root, "sessions"), sessionId));
    await log.append({
      type: "automation_completed", automation_id: "01M9****", task_name: "Old",
      occurrence_key: `01M9****:${time}`, session_id: sessionId, status: "succeeded",
      summary: "Previously completed", usage: { inputTokens: 0, outputTokens: 0 }, tool_stats: {},
    });
    await log.close?.();
    await restarted.start();
    expect(await occurrence(restarted)).toMatchObject({ state: "succeeded", session_id: sessionId });
    expect(await restarted.resumeOccurrence(TASK_ID, key)).toMatchObject({ ok: false });
  });

  it("桌面宿主入口只补跑明确指定的历史记录，错误标识不会启动新任务", async () => {
    await crashAt("queued");
    initSettingsStore(join(root, "settings.json"));
    setSchedulerRuntimeDeps({
      defaultWorkspace: () => root, onEvent: () => {}, currentSession: () => null,
      async runSession(_workspace, { sessionId }) {
        await appendFile(join(root, "effects.txt"), sessionId + "\n");
        return { ok: true };
      },
    });
    initScheduler({ dataDir: root, sessionsDir: join(root, "sessions"), workspace: root, clock: () => NOW, jitterMs: () => 60_000 });
    const active = getScheduler()!;
    try {
      await active.start();
      const previous = await occurrence(active);
      expect(await handleScheduleRunNow({ taskId: previous.task_id, occurrenceKey: "wrong" })).toMatchObject({ ok: false });
      expect(await effects()).toEqual([]);
      expect(await handleScheduleRunNow({ taskId: previous.task_id, occurrenceKey: previous.occurrence_key })).toEqual({ ok: true });
      await active.whenIdle;
      expect(await effects()).toEqual([previous.session_id]);
    } finally {
      stopScheduler();
      await active.whenIdle;
    }
  });
});
