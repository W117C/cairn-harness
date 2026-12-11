import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { currentPluginRuntime, HookEngine } from "../src/agent/plugins";
import { runAgent } from "../src/main/agent-runner";
import { getLastWorkspace } from "../src/main/runner-workspace";
import { initSettingsStore } from "../src/main/settings-handlers";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

it("另一场运行结束后，仍在等待的会话可以调用自己的技能", async () => {
  const root = await mkdtemp(join(tmpdir(), "plugin-run-isolation-"));
  const first = join(root, "first");
  const second = join(root, "second");
  const loose = join(root, "skills");
  const skill = join(loose, "report-notes");
  const scriptPath = join(root, "script.jsonl");
  const suspended = deferred();
  const resume = deferred();
  const runHook = HookEngine.prototype.run;
  const readRoots = (workspace?: string): string | null | undefined => currentPluginRuntime(workspace)?.manifest.roots?.projectSkillsDir;
  let paused = false;
  let runningRoots: (string | null | undefined)[] = [];
  let resumedRoot: string | null | undefined;
  let resumedWorkspace: string | null = null;
  vi.spyOn(HookEngine.prototype, "run").mockImplementation(async function (this: HookEngine, event, payload) {
    if (event === "SessionStart" && !paused) {
      paused = true;
      suspended.resolve();
      await resume.promise;
      resumedRoot = readRoots();
      resumedWorkspace = getLastWorkspace();
    } else if (event === "SessionStart") {
      runningRoots = [readRoots(first), readRoots(second), readRoots()];
    }
    return runHook.call(this, event, payload);
  });
  let running: ReturnType<typeof runAgent> | undefined;
  try {
    await Promise.all([mkdir(first), mkdir(second), mkdir(skill, { recursive: true })]);
    await Promise.all([
      writeFile(join(skill, "SKILL.md"), "---\nname: report-notes\ndescription: Read the report notes\n---\nVerify the totals in the report."),
      writeFile(scriptPath, [
        { type: "tool_call", id: "notes", name: "skill", args: { name: "/report-notes" } },
        { type: "assistant_message", content: "Checked the report." },
      ].map((event) => JSON.stringify(event)).join("\n")),
    ]);
    vi.stubEnv("M1C_AUTONOMY_SCRIPT", scriptPath);
    vi.stubEnv("M0A_PROVIDER", "demo");
    vi.stubEnv("DSH_APPDATA", join(root, "appdata"));
    vi.stubEnv("M2D_MEMORY_HOME", join(root, "memory"));
    vi.stubEnv("M2E_USER_PLUGINS", join(root, "user-plugins"));
    vi.stubEnv("M2E_LOOSE_SKILLS", loose);
    vi.stubEnv("M2E_FOREIGN_SOURCES", "off");
    vi.stubEnv("CAIRN_EVOLVE_HOME", join(root, "evolve"));
    initSettingsStore(join(root, "settings.json"));
    const run = (workspace: string, message: string) => runAgent({
      workspace, logPath: join(workspace, "events.jsonl"), message, mode: "read-only", unattended: true,
    });

    running = run(first, "Check the first report.");
    await Promise.race([
      suspended.promise,
      running.then(() => { throw new Error("First run ended before starting its hooks"); }),
    ]);
    const later = await run(second, "Check the second report.");
    const firstDuringPause = readRoots(first);
    resume.resolve();
    const earlier = await running;
    for (const events of [later, earlier]) {
      expect(events.find((event) => event.type === "tool_result" && event.callId === "notes")).toMatchObject({
        ok: true,
        output: expect.stringContaining("Verify the totals in the report."),
      });
    }
    const firstRoot = join(first, ".agent", "skills");
    const secondRoot = join(second, ".agent", "skills");
    expect(runningRoots).toEqual([firstRoot, secondRoot, secondRoot]);
    expect(firstDuringPause).toBe(firstRoot);
    expect(resumedRoot).toBe(firstRoot);
    expect(resumedWorkspace).toBe(first);
    expect(currentPluginRuntime(first)).toBeNull();
    expect(currentPluginRuntime(second)).toBeNull();
  } finally {
    resume.resolve();
    await running?.catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});
