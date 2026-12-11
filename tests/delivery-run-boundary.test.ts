import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DELIVERY_GUARD_CALL_ID } from "../src/agent/delivery-guard";
import { replay, type AgentEvent } from "../src/events";
import { handlePlanDecide, initSettingsStore, runAgent } from "../src/main/agent-runner";

let workspace = "";
afterEach(async () => {
  vi.unstubAllEnvs();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

const plan = {
  goal: "创建文件",
  files: [{ path: "deliverable.txt", action: "create", summary: "记录结果" }],
} as const;

async function setup(script: unknown[]) {
  workspace = await mkdtemp(join(tmpdir(), "cairn-delivery-run-"));
  const scriptPath = join(workspace, "script.jsonl");
  await writeFile(scriptPath, script.map((row) => JSON.stringify(row) + "\n").join(""));
  vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
  initSettingsStore(join(workspace, "settings.json"));
  return { workspace, logPath: join(workspace, "events.jsonl"), sessionId: "test", mode: "auto" as const };
}

it("本轮尚未开始时，不给旧方案补记交付失败", async () => {
  const input = await setup([{ type: "assistant_message", content: "收到" }]);
  const prior: AgentEvent[] = [
    { type: "user_message", content: "创建文件" },
    { type: "plan_proposed", callId: "old-plan", plan: { ...plan, files: [...plan.files] } },
    { type: "plan_approved", callId: "old-plan", approved: true },
  ];
  await writeFile(input.logPath, prior.map((event) => JSON.stringify(event) + "\n").join(""));
  await expect(runAgent({
    ...input, message: "新任务",
    onAppend(event) {
      if (event.type === "user_message") throw new Error("interrupted before task start");
    },
  })).rejects.toThrow("interrupted before task start");
  expect((await replay(input.logPath)).filter((event) => event.type === "tool_result" && event.callId === DELIVERY_GUARD_CALL_ID))
    .toHaveLength(0);
});

it("本轮方案批准后中断时，仍记录未完成的交付", async () => {
  const input = await setup([{ type: "tool_call", id: "current-plan", name: "propose_plan", args: plan }]);
  let approval: Promise<boolean> | undefined;
  await expect(runAgent({
    ...input, message: "创建文件",
    onEvent(event) {
      if (event.type === "plan_proposed") approval = handlePlanDecide(true, event.callId);
    },
    onAppend(event) {
      if (event.type === "tool_result" && event.callId === "current-plan") throw new Error("interrupted after approval");
    },
  })).rejects.toThrow("interrupted after approval");
  expect(await approval).toBe(true);
  const events = await replay(input.logPath);
  expect(events.filter((event) => event.type === "tool_result" && event.callId === DELIVERY_GUARD_CALL_ID))
    .toEqual([expect.objectContaining({ ok: false, output: expect.stringContaining("deliverable.txt") })]);
});
