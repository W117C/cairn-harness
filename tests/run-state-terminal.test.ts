// docs/run-state-machine.md §5 的接线验收：runAgent 收束时写主会话终态 agent_status，
// 且 runStateOf 能把落盘后的日志读成 ended(success)。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runStateOf } from "../src/agent/run-state";

afterEach(() => { vi.unstubAllEnvs(); });

describe("runAgent 收束写主会话终态记录（§5）", () => {
  it("正常收束 → 末条是 agent_status done（无 agent_id），runStateOf → ended(success)", async () => {
    vi.resetModules();
    const dir = await mkdtemp(join(tmpdir(), "run-state-terminal-"));
    const workspace = join(dir, "workspace");
    await mkdir(workspace);
    const scriptPath = join(dir, "script.jsonl");
    await writeFile(scriptPath, [
      { type: "assistant_message", content: "done" },
    ].map((event) => JSON.stringify(event)).join("\n"), "utf8");
    vi.stubEnv("M1C_AUTONOMY_SCRIPT", scriptPath);
    vi.stubEnv("M0A_PROVIDER", "demo");
    vi.stubEnv("DSH_APPDATA", join(dir, "appdata"));
    vi.stubEnv("M2D_MEMORY_HOME", join(dir, "memory"));
    vi.stubEnv("M2E_USER_PLUGINS", join(dir, "plugins"));
    vi.stubEnv("M2E_LOOSE_SKILLS", join(dir, "skills"));

    try {
      const { runAgent } = await import("../src/main/agent-runner");
      const { initSettingsStore, setSettings } = await import("../src/main/settings-handlers");
      initSettingsStore(join(dir, "settings.json"));
      await setSettings({ autoMemory: false, autoVerify: false, subagentTools: false });
      const logPath = join(dir, "session.jsonl");
      const events = await runAgent({ workspace, logPath, message: "hi", mode: "default" });

      const terminal = events.filter((e) => e.type === "agent_status" && (e as { agent_id?: string }).agent_id === undefined);
      expect(terminal).toHaveLength(1);
      expect(terminal[0]).toMatchObject({ type: "agent_status", status: "done" });
      expect(runStateOf(events)).toMatchObject({ phase: "ended", outcome: "success", runId: "run:1" });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
