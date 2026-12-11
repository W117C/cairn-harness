import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { closeAllEventLogs, createEventLog, replay } from "../src/events";
import { awaitSessionTailWork, initSessionsDir, initSettingsStore, makeScheduledExecutor, setSettings } from "../src/main/agent-runner";
import { Scheduler } from "../src/main/scheduler";
import { createSession, pathOf } from "../src/main/sessions";

it("真实定时执行器把对话写入任务刚建的会话，而不是默认根的同名会话", async () => {
  const root = await mkdtemp(join(tmpdir(), "cairn-scheduled-session-root-"));
  const workspace = join(root, "scheduled");
  const sessions = join(workspace, ".agent", "sessions");
  const unrelated = join(root, "default", ".agent", "sessions");
  const name = "路由回归";
  const title = `${name} · 2026-12-07 10:00`;
  const logPath = pathOf(sessions, title);
  const defaultPath = pathOf(unrelated, title);
  const scheduler = new Scheduler({
    dataDir: join(workspace, ".agent", "schedules"), sessionsDir: sessions, workspace,
    clock: () => Date.parse("2026-12-07T10:00:00Z"), runSession: makeScheduledExecutor(workspace),
  });
  try {
    await mkdir(workspace, { recursive: true });
    await createSession(unrelated, title);
    const untouched = createEventLog(defaultPath);
    await untouched.append({ type: "user_message", content: "另一个工作区的原始会话" });
    await untouched.close?.();
    const before = await readFile(defaultPath, "utf8");

    const script = join(root, "model.jsonl");
    await writeFile(script, JSON.stringify({ type: "assistant_message", content: "已完成定时任务" }) + "\n");
    vi.stubEnv("DSH_APPDATA", join(root, "appdata"));
    vi.stubEnv("M3A_MAIN_SCRIPT", script);
    initSettingsStore(join(root, "settings.json"));
    await setSettings({ provider: "demo", autoMemory: false, impactAnalysis: false });
    initSessionsDir(unrelated);

    const task = await scheduler.upsert({ name, prompt: "定时会话专属提示", timeZone: "UTC", schedule: { kind: "daily", time: "09:00" } });
    if (!task.ok) throw new Error(task.errors.join());
    expect(await scheduler.runNow(task.value.id)).toEqual({ ok: true });
    await scheduler.whenIdle;
    await Promise.all([awaitSessionTailWork(logPath), awaitSessionTailWork(defaultPath)]);

    expect(await readFile(defaultPath, "utf8")).toBe(before);
    expect(await replay(logPath)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "user_message", content: expect.stringContaining("定时会话专属提示") }),
      expect.objectContaining({ type: "assistant_message", content: "已完成定时任务" }),
      expect.objectContaining({ type: "automation_completed", status: "succeeded" }),
    ]));
  } finally {
    scheduler.stop();
    await scheduler.whenIdle;
    await Promise.all([awaitSessionTailWork(logPath), awaitSessionTailWork(defaultPath)]);
    await closeAllEventLogs();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
