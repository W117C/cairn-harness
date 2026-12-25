import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { initSettingsStore, setSettings, setSettingsHostDeps } from "../src/main/settings-handlers";
import { runLoop } from "../src/agent/loop";
import { runWithPlanScope, type PermissionMode } from "../src/permissions";
import type { AgentEvent } from "../src/events";

describe("权限档修改立即生效", () => {
  const dirs: string[] = [];
  afterEach(() => {
    setSettingsHostDeps({
      resolveProviderKind: async () => "demo",
      onScheduleCapChange: () => {},
      onKeepAwakeChange: () => {},
    });
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("setSettings({ mode }) 立即触发宿主热更新回调", async () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-live-mode-"));
    dirs.push(dir);
    initSettingsStore(join(dir, "settings.json"));
    const onModeChange = vi.fn();
    setSettingsHostDeps({
      resolveProviderKind: async () => "demo",
      onScheduleCapChange: () => {},
      onKeepAwakeChange: () => {},
      onModeChange,
    });
    await setSettings({ mode: "auto" });
    await setSettings({ mode: "read-only" });
    expect(onModeChange.mock.calls).toEqual([["auto"], ["read-only"]]);
  });

  it("runLoop 每次工具调用前现读 liveMode，切入 full-access 当场绕过方案门", async () => {
    let live: PermissionMode = "auto";
    let step = 0;
    const events: AgentEvent[] = [];
    const writeRun = vi.fn(async () => ({ ok: true, output: "wrote" }));
    await runWithPlanScope(() => runLoop({
      workspace: tmpdir(),
      userMessage: "write twice",
      mode: "auto",
      liveMode: () => live,
      interactive: true,
      maxSteps: 5,
      events: { append: async (e) => { events.push(e); } },
      tools: {
        write_file: { name: "write_file", run: writeRun },
      },
      provider: {
        async next() {
          step += 1;
          if (step === 1) {
            return {
              type: "tool_call" as const,
              id: "c1",
              name: "write_file",
              args: { path: "a.txt", content: "1" },
            };
          }
          if (step === 2) {
            live = "full-access";
            return {
              type: "tool_call" as const,
              id: "c2",
              name: "write_file",
              args: { path: "a.txt", content: "2" },
            };
          }
          if (step === 3) {
            return { type: "assistant_message" as const, content: "done" };
          }
          return null;
        },
      },
    }), true);
    const results = events.filter((e): e is Extract<AgentEvent, { type: "tool_result" }> => e.type === "tool_result");
    expect(results).toHaveLength(2);
    expect(results[0]?.ok).toBe(false);
    expect(results[0]?.blockedBy).toBe("permission");
    expect(results[1]?.ok).toBe(true);
    expect(writeRun).toHaveBeenCalledTimes(1);
  });
});
