import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { replay } from "../src/events";
import { getScheduler, handleAgentDecide, handleAgentRun, serveScheduler, setAppHooks, waitForSessionTailWork } from "../src/main/agent-runner";
import { BotTeamRegistry, defaultBotsRegistryPath } from "../src/main/bot-registry";
import { initSettingsStore, setSettings } from "../src/main/settings-handlers";

let root: string | undefined;
let stopScheduler: (() => void) | undefined;

afterEach(async () => {
  setAppHooks({ onAsk: undefined });
  stopScheduler?.();
  stopScheduler = undefined;
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

it("Bot 派发 run 能经 automation_create 落盘并列出任务", async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-bot-automation-"));
  const workspace = join(root, "workspace");
  const appData = join(root, "appdata");
  await mkdir(workspace, { recursive: true });
  await mkdir(appData, { recursive: true });
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("M0A_PROVIDER", "");
  vi.stubEnv("CAIRN_MODEL", "");
  vi.stubEnv("DSH_APPDATA", appData);
  vi.stubEnv("M2D_MEMORY_HOME", join(root, "memory"));
  initSettingsStore(join(root, "settings.json"));
  await setSettings({ autoMemory: false });

  const registry = new BotTeamRegistry(defaultBotsRegistryPath(appData));
  await registry.upsertBot({
    id: "sched-bot",
    name: "SchedBot",
    handle: "SchedBot",
    role: "ops",
    allowedProjects: [workspace],
    allowedTools: ["automation_create", "automation_list"],
  });

  const started = await serveScheduler({ workspace });
  stopScheduler = started.stop;

  const script = join(root, "main.jsonl");
  await writeFile(
    script,
    [
      {
        type: "tool_call",
        id: "auto-1",
        name: "automation_create",
        args: {
          name: "每日跟进",
          prompt: "检查作品进度",
          schedule: { kind: "interval", everyMinutes: 60 },
        },
      },
      { type: "assistant_message", content: "已创建定时任务。" },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
    "utf8",
  );
  vi.stubEnv("M3A_MAIN_SCRIPT", script);
  setAppHooks({ onAsk: (req) => { handleAgentDecide(req.askId, true); } });

  const logPath = join(root, "session.jsonl");
  const result = await handleAgentRun(
    { message: "@SchedBot 每天检查一次进度", mode: "full-access", requestId: "req-bot-auto-1" },
    { workspace, logPath },
  );
  await waitForSessionTailWork(logPath);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });

  const events = await replay(logPath);
  const created = events.find((e) => e.type === "tool_result" && e.callId === "auto-1");
  expect(created, JSON.stringify(events)).toMatchObject({ type: "tool_result", ok: true });
  expect(created && created.type === "tool_result" ? created.output : "").toContain("已创建定时任务");

  const listed = getScheduler()?.list() ?? [];
  expect(listed.some((task) => task.name === "每日跟进")).toBe(true);

  const disk = JSON.parse(await readFile(join(workspace, ".agent", "schedules", "automations.json"), "utf8")) as {
    tasks?: { name: string }[];
  } | { name: string }[];
  const names = Array.isArray(disk) ? disk.map((t) => t.name) : (disk.tasks ?? []).map((t) => t.name);
  expect(names).toContain("每日跟进");
});
