import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectGoal } from "../src/agent/goal";
import { WorkerMergeReview } from "../src/agent/worker-merge";
import { createWorktree, worktreePathFor } from "../src/agent/worktree";
import type { WorkerHandle } from "../src/agent/orchestrator";
import { createEventLog, replay, type AgentEvent } from "../src/events";
import {
  awaitSessionTailWork, handleAgentRun, handleGoalSet, initSessionsDir, initSettingsStore, setSettings,
} from "../src/main/agent-runner";

const faults = vi.hoisted(() => ({ beforeRename: undefined as ((path: unknown) => void) | undefined }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async rename(...args: Parameters<typeof fs.rename>) {
      faults.beforeRename?.(args[1]);
      return fs.rename(...args);
    },
  };
});

const sessionId = "version-proof";
const acceptance = { commands: ["grep -qx good value.txt"] };
let root = "";
let workspace = "";
let sessions = "";
let logPath = "";
let scriptPath = "";

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: workspace, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function script(...rows: Array<AgentEvent | { type: "round_end" }>): Promise<void> {
  await writeFile(scriptPath, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

async function run(over: Parameters<typeof handleAgentRun>[1] = {}, ok = true): Promise<AgentEvent[]> {
  const result = await handleAgentRun(
    { sessionId, message: "按原目标检查", mode: "full-access" },
    { workspace, logPath, trustedRepo: true, planRequired: false, verifyDeclaration: acceptance, ...over },
  );
  expect(result.ok, JSON.stringify(result)).toBe(ok);
  await awaitSessionTailWork(logPath);
  return replay(logPath);
}

function expectPaused(events: AgentEvent[], reason: string): void {
  expect(events.filter((row) => row.type === "goal_paused")).toEqual([
    expect.objectContaining({ reason: expect.stringContaining(reason) }),
  ]);
  expect(events.filter((row) => row.type === "user_message" && row.origin?.kind === "goal")).toHaveLength(0);
}

async function passVerification(): Promise<AgentEvent[]> {
  await script({ type: "tool_call", id: "verify-initial", name: "verify", args: {} });
  const events = await run();
  expect(events).toContainEqual(expect.objectContaining({
    type: "verify_result", callId: "verify-initial", ok: true, source: "task",
  }));
  return events;
}

async function setGoal(maxTurns?: number): Promise<void> {
  expect((await handleGoalSet({ sessionId, sessionsRoot: sessions, objective: "保证验收通过", maxTurns })).ok).toBe(true);
}

async function quietRun(over: Parameters<typeof handleAgentRun>[1] = {}): Promise<AgentEvent[]> {
  await script({ type: "assistant_message", content: "看完了。" });
  return run(over);
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "goal-verification-version-")));
  workspace = join(root, "repo");
  sessions = join(root, "sessions");
  logPath = join(sessions, sessionId + ".jsonl");
  scriptPath = join(root, "model.jsonl");
  await mkdir(workspace);
  await mkdir(sessions);
  vi.stubEnv("M3A_MAIN_SCRIPT", scriptPath);
  vi.stubEnv("DSH_APPDATA", join(root, "appdata"));
  initSettingsStore(join(root, "settings.json"));
  await setSettings({ provider: "demo", autoMemory: false, impactAnalysis: false });
  initSessionsDir(sessions);
  await writeFile(join(workspace, ".gitignore"), ".agents/\n");
  await writeFile(join(workspace, "value.txt"), "good\n");
  await writeFile(join(workspace, "update.cjs"), 'require("node:fs").writeFileSync("value.txt", "bad\\n"); process.exitCode = 7;');
  git("init", "-q", "-b", "main");
  git("config", "--local", "user.name", "Cairn Test");
  git("config", "--local", "user.email", "test@example.invalid");
  git("add", "-A");
  git("commit", "-qm", "Test baseline");
  await setGoal();
});

afterEach(async () => {
  faults.beforeRename = undefined;
  vi.unstubAllEnvs();
  if (root !== "") await rm(root, { recursive: true, force: true });
});

describe("自动完成前验证当前文件和验收命令", () => {
  it("同一版本和命令仍可沿用，验收记录携带两个指纹", async () => {
    const initial = await passVerification();
    expect(initial).toContainEqual(expect.objectContaining({
      type: "verify_result", ok: true, versionEvidence: {
        kind: "bound", workspaceRevision: expect.any(String), configFingerprint: expect.any(String),
      },
    }));
    const unchanged = await quietRun();
    expect(projectGoal(unchanged)?.paused).toBeNull();
    expect(unchanged.some((row) => row.type === "user_message" && row.origin?.kind === "goal")).toBe(false);
    expect(unchanged.filter((row) => row.type === "verify_result")).toHaveLength(1);
  });

  it("人工编辑已跟踪文件后，旧的通过记录不能完成下一轮", async () => {
    await passVerification();
    await writeFile(join(workspace, "value.txt"), "bad\n");
    expectPaused(await quietRun(), "工作区文件已变化");
  });

  it("未跟踪的新文件也属于验收版本", async () => {
    await passVerification();
    await writeFile(join(workspace, "new-source.txt"), "new\n");
    expectPaused(await quietRun(), "工作区文件已变化");
  });

  it("只改任务声明的验收命令，也需要新证据", async () => {
    await passVerification();
    expectPaused(await quietRun({ verifyDeclaration: { commands: ["grep -qx other value.txt"] } }), "验收命令已变化");
  });

  it("命令已写入再报错，回执保留变更风险并停止复用旧验收", async () => {
    await passVerification();
    await script(
      { type: "tool_call", id: "partial-write", name: "run_shell", args: { command: "node update.cjs" } },
      { type: "assistant_message", content: "命令返回错误。" },
    );
    const events = await run({ autoVerify: false });
    expect(await readFile(join(workspace, "value.txt"), "utf8")).toBe("bad\n");
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_result", callId: "partial-write", ok: false, exitCode: 7, workspaceEffect: "possible",
    }));
    expectPaused(events, "工作区文件已变化");
  });

  it("开启自动验收时，部分写入后报错会实际复验新文件", async () => {
    await setGoal(1);
    await passVerification();
    await script(
      { type: "tool_call", id: "partial-write", name: "run_shell", args: { command: "node update.cjs" } },
      { type: "assistant_message", content: "命令返回错误。" },
    );
    const events = await run({ autoVerify: true });
    expect(events).toContainEqual(expect.objectContaining({
      type: "verify_result", auto: true, ok: false, source: "task",
    }));
    expect(events).toContainEqual(expect.objectContaining({ type: "goal_stopped", evidence: "failed" }));
  });

  it.each([true, false])("补丁只在回滚不完整时触发自动复验（回滚失败 %s）", async (rollbackFails) => {
    const first = join(workspace, "value.txt");
    const second = join(workspace, "other.txt");
    await writeFile(second, "original\n");
    await setGoal(1);
    await passVerification();
    let attemptedSecond = false;
    faults.beforeRename = (target) => {
      if (target === second) {
        attemptedSecond = true;
        throw new Error("second save failed");
      }
      if (rollbackFails && attemptedSecond && target === first) throw new Error("rollback save failed");
    };
    await script(
      { type: "tool_call", id: "patch", name: "apply_patch", args: { patch: [
        "diff --git a/value.txt b/value.txt", "--- a/value.txt", "+++ b/value.txt", "@@ -1 +1 @@", "-good", "+bad",
        "diff --git a/other.txt b/other.txt", "--- a/other.txt", "+++ b/other.txt", "@@ -1 +1 @@", "-original", "+replacement", "",
      ].join("\n") } },
      { type: "assistant_message", content: "补丁返回错误。" },
    );
    const events = await run({ autoVerify: true });
    const receipt = events.find((event) => event.type === "tool_result" && event.callId === "patch");
    expect(attemptedSecond, JSON.stringify(receipt)).toBe(true);
    expect(await readFile(first, "utf8")).toBe(rollbackFails ? "bad\n" : "good\n");
    expect(await readFile(second, "utf8")).toBe("original\n");
    expect(receipt).toMatchObject({ ok: false });
    if (rollbackFails) expect(receipt).toHaveProperty("workspaceEffect", "possible");
    else expect(receipt).not.toHaveProperty("workspaceEffect");
    expect(events.filter((event) => event.type === "verify_result" && event.auto === true)).toEqual(rollbackFails
      ? [expect.objectContaining({ ok: false, source: "task" })]
      : []);
  });

  it("失败的命令实际没改文件时，仍可复用同版本的验收", async () => {
    await passVerification();
    await script(
      { type: "tool_call", id: "no-write", name: "run_shell", args: { command: "node -e 'process.exitCode = 7'" } },
      { type: "assistant_message", content: "命令返回错误。" },
    );
    const events = await run({ autoVerify: true });
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_result", callId: "no-write", exitCode: 7, workspaceEffect: "possible",
    }));
    expect(projectGoal(events)?.paused).toBeNull();
    expect(events.some((row) => row.type === "user_message" && row.origin?.kind === "goal")).toBe(false);
    expect(events.filter((row) => row.type === "verify_result")).toHaveLength(1);
  });

  it("通过的验收命令如果自己修改了项目，不能证明最后版本", async () => {
    await script({ type: "tool_call", id: "verify-mutating", name: "verify", args: {} });
    const events = await run({ verifyDeclaration: { commands: ["echo changed > value.txt"] } });
    expect(events).toContainEqual(expect.objectContaining({
      type: "verify_result", callId: "verify-mutating", ok: true,
      versionEvidence: { kind: "unavailable", reason: "验收执行期间工作区文件发生变化" },
    }));
    expectPaused(events, "验收执行期间工作区文件发生变化");
  });

  it("非 Git 工作区可运行验收，但严格验收不会用它自动通过", async () => {
    const plain = join(root, "plain");
    await mkdir(plain);
    await script(
      { type: "tool_call", id: "plain-write", name: "write_file", args: { path: "value.txt", content: "good\n" } },
      { type: "tool_call", id: "plain-verify", name: "verify", args: {} },
    );
    const events = await run({ workspace: plain, quality: true, autoVerify: false }, false);
    expect(events).toContainEqual(expect.objectContaining({
      type: "verify_result", callId: "plain-verify", ok: true,
      versionEvidence: { kind: "unavailable", reason: expect.stringContaining("Git 项目根") },
    }));
    expect(events).toContainEqual(expect.objectContaining({
      type: "error", message: expect.stringContaining("quality gate: 无法确认当前 Git 项目根"),
    }));
  });

  it("真实合并更新主工作区，子助手署名的回执也能使旧结果失效", async () => {
    await passVerification();
    const agentId = "version-worker";
    const task = "改变验收输入";
    const checkout = await createWorktree(workspace, agentId, task);
    await writeFile(join(worktreePathFor(workspace, agentId), "value.txt"), "bad\n");
    const owners = new Set([agentId]);
    const log = createEventLog(logPath);
    const merge = new WorkerMergeReview({
      opts: { workspace, emit: (row) => log.append(row) },
      safeMode: "off",
      workers: new Map([[agentId, {
        ...checkout, agentId, task, mode: "write", terminalResolved: true, spawnCallId: "merge-probe",
      // Only the merge path uses this fixture; no worker loop is started.
      } as unknown as WorkerHandle]]),
      diffVersions: new Map(),
      hasMergeOwner: (id) => owners.has(id),
      dropMergeOwner: (id) => { owners.delete(id); },
      registerMergeOwner: (id) => { owners.add(id); },
      markAgentOwner: () => {},
      runWorker: async () => {},
      releaseWorkerMemory: () => {},
      rootSignal: new AbortController().signal,
    });
    expect(await merge.mergeWorker(agentId)).toMatchObject({ ok: true });
    expect(await readFile(join(workspace, "value.txt"), "utf8")).toBe("bad\n");
    const events = await quietRun();
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool_result", agent_id: agentId, callId: "merge-probe", ok: true, workspaceEffect: "parent-changed",
    }));
    expectPaused(events, "工作区文件已变化");
  });

  it("历史通过记录没有版本字段，仍能重放但不能自动完成", async () => {
    await createEventLog(logPath).append({
      type: "verify_result", callId: "legacy", ok: true, attempt: 1, maxAttempts: 3, results: [],
    });
    expectPaused(await quietRun(), "没有可复用的验收版本");
  });
});
