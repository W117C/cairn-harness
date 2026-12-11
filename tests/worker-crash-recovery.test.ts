import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEventLog, replay, type AgentEvent, type AgentSpawnedEvent } from "../src/events";
import { applyCrashRecovery, handleSessionOpen } from "../src/main/session-handlers";
import { sessionRunLockHeld } from "../src/main/session-lock";
import { initSettingsStore } from "../src/main/settings-handlers";
import { localExecutorIdentity } from "../src/process-identity";

const sessionId = "worker-recovery";
let root: string;
let logPath: string;
let peerPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-worker-recovery-"));
  await mkdir(join(root, "sessions"));
  logPath = join(root, "sessions", sessionId + ".jsonl");
  peerPath = join(root, "peer.mjs");
  initSettingsStore(join(root, "settings.json"));
  await writeFile(peerPath, `
    import { Orchestrator } from ${JSON.stringify(new URL("../src/agent/orchestrator.ts", import.meta.url).href)};
    import { createEventLog } from ${JSON.stringify(new URL("../src/events/index.ts", import.meta.url).href)};
    import { applyCrashRecovery } from ${JSON.stringify(new URL("../src/main/session-handlers.ts", import.meta.url).href)};
    import { acquireSessionRunLock } from ${JSON.stringify(new URL("../src/main/session-lock.ts", import.meta.url).href)};
    const [role, workspace, logPath] = process.argv.slice(2);
    setTimeout(() => process.exit(2), 20000).unref();
    if (role === "reader") {
      process.once("message", async () => {
        process.send({ kind: "recovered", ids: await applyCrashRecovery(logPath) });
        process.disconnect();
      });
      process.send({ kind: "ready" });
    } else {
      const acquired = await acquireSessionRunLock(logPath);
      if (!acquired.ok) throw new Error(acquired.error);
      const log = createEventLog(logPath);
      let finish;
      const waiting = new Promise(resolve => { finish = resolve; });
      const model = async function* () {
        await waiting;
        yield { type: "assistant_message", content: "只读调研完成。" };
      };
      model.scripted = true;
      const orchestrator = new Orchestrator({ workspace, logPath, parentMode: "default",
        modelFor: () => model, emit: event => log.append(event) });
      const spawned = await orchestrator.spawn({ task: "只读调研", mode: "read" }, { callId: "probe" });
      if (!spawned.ok) throw new Error(spawned.output);
      if (role === "background") await acquired.lock.release();
      process.once("message", async (command) => {
        if (command === "crash") process.exit(23);
        finish();
        await orchestrator.waitAll();
        await log.close();
        await acquired.lock.release();
        process.disconnect();
      });
      process.send({ kind: "ready" });
    }
  `);
});

const peers = new Set<ReturnType<typeof startPeer>>();

afterEach(async () => {
  await Promise.all([...peers].map(async (peer) => {
    if (peer.child.exitCode === null && peer.child.signalCode === null) peer.child.kill();
    await peer.closed;
  }));
  peers.clear();
  if (root) await rm(root, { recursive: true, force: true });
});

function startPeer(role: "reader" | "foreground" | "background") {
  const child = fork(peerPath, [role, root, logPath], { execArgv: ["--import", "tsx"], stdio: ["ignore", "ignore", "pipe", "ipc"] });
  const closed = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
  const messages: Array<{ kind: string; ids?: string[] }> = [];
  child.on("message", (message: { kind: string; ids?: string[] }) => messages.push(message));
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
  const waitFor = async (kind: string) => {
    const until = Date.now() + 12_000;
    while (Date.now() < until) {
      const message = messages.find((entry) => entry.kind === kind);
      if (message !== undefined) return message;
      if (child.exitCode !== null || child.signalCode !== null) break;
      await delay(10);
    }
    throw new Error(`子进程没有发送 ${kind}：${stderr}`);
  };
  const peer = { child, closed, waitFor };
  peers.add(peer);
  return peer;
}

const workerResults = (events: readonly AgentEvent[]) => events.filter((event) => event.type === "agent_result");
const workerSpawn = (events: readonly AgentEvent[]) => events.find((event) => event.type === "agent_spawned");

describe("只在执行进程已退出时恢复本地子助手", () => {
  it.each(["foreground", "background"] as const)("另一进程打开会话时保留仍在运行的子助手 (%s)", async (role) => {
    const writer = startPeer(role);
    await writer.waitFor("ready");
    expect(await sessionRunLockHeld(logPath)).toBe(role === "foreground");
    const { events } = await handleSessionOpen(sessionId, join(root, "sessions"));
    expect(workerSpawn(events)).toMatchObject({
      type: "agent_spawned", local_executor: { pid: writer.child.pid, startedAt: expect.any(Number) },
    });
    expect(workerResults(events)).toEqual([]);
    writer.child.send("finish");
    expect((await writer.closed)[0]).toBe(0);
    expect(workerResults(await replay(logPath))).toMatchObject([{ status: "done" }]);
  });

  it("进程已退出时，两个进程同时打开也只写一次恢复结果", async () => {
    const writer = startPeer("foreground");
    const readers = [startPeer("reader"), startPeer("reader")];
    await Promise.all([writer, ...readers].map((peer) => peer.waitFor("ready")));
    writer.child.send("crash");
    expect((await writer.closed)[0]).toBe(23);
    const spawned = workerSpawn(await replay(logPath))!;
    for (const reader of readers) reader.child.send("go");
    const recovered = await Promise.all(readers.map((reader) => reader.waitFor("recovered")));
    expect(recovered.flatMap((event) => event.ids ?? [])).toEqual([spawned.agent_id]);
    const events = await replay(logPath);
    expect(workerResults(events)).toMatchObject([{
      agent_id: spawned.agent_id, status: "failed", reason: "interrupted",
      artifacts: { respawn: { mode: "read", task: "只读调研" } },
    }]);
    expect(events.filter((event) => event.type === "agent_status" && event.reason === "interrupted")).toHaveLength(1);
    expect(await applyCrashRecovery(logPath)).toEqual([]);
  });

  it("恢复记录只写了状态时，下次补齐原来的重派信息", async () => {
    const writer = startPeer("background");
    await writer.waitFor("ready");
    writer.child.send("crash");
    expect((await writer.closed)[0]).toBe(23);
    const spawned = workerSpawn(await replay(logPath))!;
    await createEventLog(logPath).append({
      type: "agent_status", agent_id: spawned.agent_id, status: "failed", reason: "interrupted",
    });
    expect(await applyCrashRecovery(logPath)).toEqual([spawned.agent_id]);
    const events = await replay(logPath);
    expect(events.filter((event) => event.type === "agent_status" && event.reason === "interrupted")).toHaveLength(1);
    expect(workerResults(events)).toMatchObject([{ artifacts: { respawn: { task: "只读调研" } } }]);
  });

  it("没有进程身份的旧记录仍可打开，保留未知结果", async () => {
    const legacy: AgentSpawnedEvent = {
      type: "agent_spawned", agent_id: "legacy", parent_event_id: 1, mode: "read",
      task: "旧任务", max_turns: 3, permission_mode: "default",
    };
    await createEventLog(logPath).append(legacy);
    const { events } = await handleSessionOpen(sessionId, join(root, "sessions"));
    expect(events).toEqual([legacy]);
  });

  it("同号新进程不能替原进程证明在运行，外机或不完整身份保留未知", async () => {
    const executor = await localExecutorIdentity();
    if (executor === null) throw new Error("当前系统取不到测试所需的本机执行进程身份");
    const log = createEventLog(logPath);
    const base: AgentSpawnedEvent = {
      type: "agent_spawned", agent_id: "reused", parent_event_id: 1, mode: "read",
      task: "只读调研", max_turns: 3, permission_mode: "default",
    };
    await log.append({ ...base, local_executor: { ...executor, startedAt: executor.startedAt - 60_000 } });
    await log.append({ ...base, agent_id: "foreign", local_executor: { ...executor, pid: 2_147_483_647, hostId: "0".repeat(64) } });
    await log.append({ ...base, agent_id: "incomplete", local_executor: { ...executor, pid: 2_147_483_647, startedAt: 0 } });
    expect(await applyCrashRecovery(logPath)).toEqual(["reused"]);
    expect(workerResults(await replay(logPath))).toMatchObject([{ agent_id: "reused", reason: "interrupted" }]);
  });
});
