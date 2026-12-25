import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { pendingClarifyOf } from "../src/agent/run-state";
import { replay } from "../src/events";
import { handleAgentRun, handleClarifySubmit } from "../src/main/agent-runner";
import { PRODUCT_SYSTEM } from "../src/main/product-prompt";
import { initSettingsStore, setSettings } from "../src/main/settings-handlers";
import { TOOLS } from "../src/tools";

let root: string | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

it("含糊需求可走 clarify 工具，产品提示要求先问", () => {
  expect(PRODUCT_SYSTEM).toContain("ask 1-4 focused questions first");
  expect(TOOLS.clarify.name).toBe("clarify");
});

it("产品装配路径上 clarify_requested 会挂起，提交后 pending 收口", async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-product-clarify-"));
  const workspace = join(root, "workspace");
  await mkdir(workspace, { recursive: true });
  vi.stubEnv("HOME", root);
  vi.stubEnv("DSH_APPDATA", join(root, "appdata"));
  vi.stubEnv("M2D_MEMORY_HOME", join(root, "memory"));
  initSettingsStore(join(root, "settings.json"));
  await setSettings({ autoMemory: false });

  const script = join(root, "clarify.jsonl");
  await writeFile(
    script,
    [
      {
        type: "tool_call",
        id: "q-1",
        name: "clarify",
        args: { questions: [{ question: "页面给谁看？", options: [{ label: "自己" }, { label: "客户" }] }] },
      },
      { type: "assistant_message", content: "按你的选择继续做。" },
    ].map((row) => JSON.stringify(row)).join("\n") + "\n",
    "utf8",
  );
  vi.stubEnv("M3A_MAIN_SCRIPT", script);

  const logPath = join(root, "session.jsonl");
  const answers = { "页面给谁看？": "自己" };
  const run = handleAgentRun(
    { message: "请先澄清再做页面", mode: "auto", requestId: "req-clarify-1" },
    {
      workspace,
      logPath,
      onEvent: (e) => {
        if (e.type === "clarify_requested") {
          queueMicrotask(() => {
            expect(handleClarifySubmit(e.callId, answers)).toBe(true);
          });
        }
      },
    },
  );
  const result = await run;
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  const events = await replay(logPath);
  expect(events.some((e) => e.type === "clarify_requested" && e.callId === "q-1")).toBe(true);
  expect(pendingClarifyOf(events)).toBeNull();
  const answered = events.find((e) => e.type === "tool_result" && e.callId === "q-1");
  expect(answered).toMatchObject({ type: "tool_result", ok: true });
  expect(answered && answered.type === "tool_result" ? answered.output : "").toContain("自己");
});
