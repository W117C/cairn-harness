import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventLog, type AgentEvent } from "../src/events";
import type { ModelOutput } from "../src/providers";
import {
  Orchestrator,
  type RecoveryBaseline,
  type SpawnArgs,
  type WorkerModel,
} from "../src/agent/orchestrator";

const exec = promisify(execFile);
const REPORT = "## 结论\n已完成。\n\n## 证据路径\n- README.md:1\n\n## 风险\n- 无。\n\n## 未决问题\n- 无。";

let work = "";
let repo = "";
let logPath = "";
let orchestratorSeq = 0;

beforeEach(async () => {
  orchestratorSeq = 0;
  work = await mkdtemp(join(tmpdir(), "duplicate-read-"));
  repo = join(work, "repo");
  await mkdir(repo, { recursive: true });
  await writeFile(join(repo, "README.md"), "line1\n", "utf8");
  logPath = join(work, "events.jsonl");
  await writeFile(logPath, "", "utf8");
});

afterEach(async () => {
  await rm(work, { recursive: true, force: true }).catch(() => {});
});

function deferred(): { promise: Promise<void>; release: () => void } {
  let release = (): void => {};
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}

function gatedModel(gate: Promise<void>, starts: string[]): WorkerModel {
  const model: WorkerModel = async function* (messages) {
    starts.push(String(messages.at(-1)?.content ?? ""));
    await gate;
    yield { type: "assistant_message", content: REPORT } as ModelOutput;
  };
  model.scripted = true;
  return model;
}

function makeOrch(options: {
  workspace?: string;
  parentMode?: "read-only" | "default" | "auto";
  modelFor: (args: SpawnArgs) => WorkerModel;
  emitFailsWhen?: (event: AgentEvent) => boolean;
}): { orch: Orchestrator; events: AgentEvent[] } {
  const events: AgentEvent[] = [];
  const ownLog = join(work, "events-" + String(orchestratorSeq++) + ".jsonl");
  const orch = new Orchestrator({
    logPath: ownLog,
    workspace: options.workspace ?? repo,
    parentMode: options.parentMode ?? "auto",
    emit: async (event) => {
      events.push(event);
      if (options.emitFailsWhen?.(event) === true) throw new Error("fixture emit failure");
      await createEventLog(ownLog).append(event);
    },
    modelFor: options.modelFor,
  });
  return { orch, events };
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return predicate();
}

describe("同一在途只读派工的收益控制", () => {
  it("同时到达只执行一次，注册后的重复才点名在途 agent", async () => {
    const gate = deferred();
    const starts: string[] = [];
    let factories = 0;
    const { orch } = makeOrch({
      modelFor: () => {
        factories++;
        return gatedModel(gate.promise, starts);
      },
    });
    const args: SpawnArgs = {
      mode: "read",
      task: "检查 README 的第一行",
      context: { files: ["README.md"] },
      resources: ["README.md"],
    };

    const [first, second] = await Promise.all([
      orch.spawn(args, { callId: "same-a" }),
      orch.spawn(args, { callId: "same-b" }),
    ]);
    const accepted = [first, second].filter((result) => result.ok);
    const rejected = [first, second].filter((result) => !result.ok);
    expect(accepted).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    const agentId = (JSON.parse(accepted[0]!.output) as { agent_id: string }).agent_id;
    expect(rejected[0]!.output).toContain("正在审批或准备中");
    expect(rejected[0]!.output).not.toContain("agent_id=");
    expect(factories, "被拒的重复派工不得创建模型，也不得双重计费").toBe(1);
    expect(await waitFor(() => starts.length === 1)).toBe(true);

    const registeredDuplicate = await orch.spawn(args, { callId: "same-c" });
    expect(registeredDuplicate.ok).toBe(false);
    expect(registeredDuplicate.output).toContain("已在执行");
    expect(registeredDuplicate.output).toContain(agentId);

    gate.release();
    await orch.waitAll(10_000);
    expect(factories).toBe(1);
  });

  it("准备失败会立即释放占位，同一请求随后可重新派发", async () => {
    const gate = deferred();
    const starts: string[] = [];
    let failSpawnEvent = true;
    const { orch } = makeOrch({
      modelFor: () => gatedModel(gate.promise, starts),
      emitFailsWhen: (event) => {
        if (failSpawnEvent && event.type === "agent_spawned") {
          failSpawnEvent = false;
          return true;
        }
        return false;
      },
    });
    const args: SpawnArgs = {
      mode: "read",
      task: "准备失败后重试",
      context: { files: ["README.md"] },
      resources: ["README.md"],
    };

    const failed = await orch.spawn(args, { callId: "prepare-fail" });
    expect(failed.ok).toBe(false);
    expect(failed.output).toContain("事件落流失败");
    const retry = await orch.spawn(args, { callId: "prepare-retry" });
    expect(retry.ok, retry.output).toBe(true);
    expect(await waitFor(() => starts.length === 1)).toBe(true);

    gate.release();
    await orch.waitAll(10_000);
  });

  it("原任务结束后，同一请求可以重做", async () => {
    const gates = [deferred(), deferred()];
    const starts: string[] = [];
    let factories = 0;
    const { orch } = makeOrch({
      modelFor: () => gatedModel(gates[factories++]!.promise, starts),
    });
    const args: SpawnArgs = {
      mode: "read",
      task: "检查 README",
      context: { files: ["README.md"] },
      resources: ["README.md"],
    };

    const first = await orch.spawn(args, { callId: "before-a" });
    expect(first.ok).toBe(true);
    expect(await waitFor(() => starts.length === 1)).toBe(true);
    const duplicate = await orch.spawn(args, { callId: "before-b" });
    expect(duplicate.ok).toBe(false);

    gates[0]!.release();
    await orch.waitAll(10_000);
    const redo = await orch.spawn(args, { callId: "after-done" });
    expect(redo.ok, redo.output).toBe(true);
    expect(await waitFor(() => starts.length === 2)).toBe(true);
    gates[1]!.release();
    await orch.waitAll(10_000);
    expect(factories).toBe(2);
  });

  it("显式依赖在途时仍延迟排队，前环完成后同任务按依赖触发", async () => {
    const gate = deferred();
    const starts: string[] = [];
    let factories = 0;
    const { orch, events } = makeOrch({
      modelFor: () => {
        factories++;
        return gatedModel(gate.promise, starts);
      },
    });
    const args: SpawnArgs = {
      mode: "read",
      task: "共享咨询",
      context: { files: ["README.md"] },
      resources: ["README.md"],
    };

    const first = await orch.spawn(args, { callId: "dep-a" });
    const agentId = (JSON.parse(first.output) as { agent_id: string }).agent_id;
    const dependent = await orch.spawn({ ...args, depends_on: [agentId] }, { callId: "dep-b" });
    expect(JSON.parse(dependent.output)).toMatchObject({ deferred: true, depends_on: [agentId] });
    expect(factories).toBe(1);

    gate.release();
    expect(await waitFor(() =>
      events.filter((event) => event.type === "agent_spawned").length === 2,
    )).toBe(true);
    await orch.waitAll(10_000);
    expect(factories).toBe(2);
  });

  it.each([
    ["上下文", { context: { files: ["src/other.ts"] } }],
    ["作用域", { resources: ["src/**"] }],
    ["阶段", { role: "review" }],
    ["权限", { tier: "default" }],
  ] satisfies Array<[string, Partial<SpawnArgs>]>)("显式%s不同 ⇒ 不是无收益重复", async (_label, changed) => {
    const gate = deferred();
    const starts: string[] = [];
    let factories = 0;
    const { orch } = makeOrch({
      modelFor: () => {
        factories++;
        return gatedModel(gate.promise, starts);
      },
    });
    const base: SpawnArgs = {
      mode: "read",
      task: "检查 README",
      context: { files: ["README.md"] },
      resources: ["README.md"],
      tier: "read-only",
    };

    const first = await orch.spawn(base, { callId: "base-" + _label });
    const independent = await orch.spawn({ ...base, ...changed }, { callId: "changed-" + _label });
    expect(first.ok, first.output).toBe(true);
    expect(independent.ok, independent.output).toBe(true);
    expect(factories).toBe(2);
    expect(await waitFor(() => starts.length === 2)).toBe(true);

    gate.release();
    await orch.waitAll(10_000);
  });

  it("不同会话实例互不共享在途去重状态", async () => {
    const gate = deferred();
    const starts: string[] = [];
    const a = makeOrch({ modelFor: () => gatedModel(gate.promise, starts) });
    const b = makeOrch({ modelFor: () => gatedModel(gate.promise, starts) });
    const args: SpawnArgs = { mode: "read", task: "检查 README", resources: ["README.md"] };

    const [left, right] = await Promise.all([
      a.orch.spawn(args, { callId: "user-a" }),
      b.orch.spawn(args, { callId: "user-b" }),
    ]);
    expect(left.ok, left.output).toBe(true);
    expect(right.ok, right.output).toBe(true);
    expect(await waitFor(() => starts.length === 2)).toBe(true);

    gate.release();
    await Promise.all([a.orch.waitAll(10_000), b.orch.waitAll(10_000)]);
  });

  it("显式 race 多路独立采样不被去重", async () => {
    const gate = deferred();
    const starts: string[] = [];
    let factories = 0;
    const { orch, events } = makeOrch({
      modelFor: () => {
        factories++;
        return gatedModel(gate.promise, starts);
      },
    });

    const race = orch.spawnRace("独立采样同一问题", 2, () => false, { callId: "race" });
    expect(await waitFor(() => starts.length === 2)).toBe(true);
    expect(factories).toBe(2);
    expect(events.filter((event) => event.type === "agent_spawned")).toHaveLength(2);
    orch.cancelAll();
    gate.release();
    await race;
    await orch.waitAll(10_000);
  });

  it("恢复重试即使参数相同也不被当成重复派工", async () => {
    const gate = deferred();
    const starts: string[] = [];
    const { orch } = makeOrch({ modelFor: () => gatedModel(gate.promise, starts) });
    const args: SpawnArgs = { mode: "read", task: "恢复后重试", context: { files: ["README.md"] } };
    const recovery: RecoveryBaseline = {};

    const first = await orch.spawn(args, { callId: "retry-a" });
    const retry = await orch.spawn(args, { callId: "retry-b", recovery });
    expect(first.ok, first.output).toBe(true);
    expect(retry.ok, retry.output).toBe(true);
    expect(await waitFor(() => starts.length === 2)).toBe(true);

    gate.release();
    await orch.waitAll(10_000);
  });

  it("相同写任务仍按写侧租约与 worktree 规则独立派发", async () => {
    const g = (...args: string[]): Promise<{ stdout: string }> => exec("git", args, { cwd: repo });
    await g("init");
    await g("config", "user.email", "{{EMAIL_duplicate_read}}");
    await g("config", "user.name", "Duplicate Read Test");
    await g("add", ".");
    await g("commit", "-m", "init");

    const gate = deferred();
    const starts: string[] = [];
    const { orch } = makeOrch({ modelFor: () => gatedModel(gate.promise, starts) });
    const args: SpawnArgs = { mode: "write", task: "修改 README", context: { files: ["README.md"] } };

    const first = await orch.spawn(args, { callId: "write-a" });
    const second = await orch.spawn(args, { callId: "write-b" });
    expect(first.ok, first.output).toBe(true);
    expect(second.ok, second.output).toBe(true);
    expect(await waitFor(() => starts.length === 2)).toBe(true);

    gate.release();
    await orch.waitAll(15_000);
  });
});
