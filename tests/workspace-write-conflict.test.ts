import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apply_patch } from "../src/tools/apply_patch";
import { edit_file } from "../src/tools/edit_file";
import { write_file } from "../src/tools/write_file";

const hooks = vi.hoisted(() => ({
  afterMkdir: undefined as ((path: unknown) => Promise<void>) | undefined,
  beforeRename: undefined as ((target: unknown) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async mkdir(...args: Parameters<typeof fs.mkdir>) {
      const result = await fs.mkdir(...args);
      await hooks.afterMkdir?.(args[0]);
      return result;
    },
    async rename(...args: Parameters<typeof fs.rename>) {
      await hooks.beforeRename?.(args[1]);
      return fs.rename(...args);
    },
  };
});

const CONFLICT = /文件在编辑期间已变化/;
const ORIGINAL = "first: old\nsecond: old\n";
let root = "";
let workspace = "";

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "cairn-workspace-write-test-")));
  workspace = join(root, "workspace");
  await mkdir(workspace);
});

afterEach(async () => {
  hooks.afterMkdir = undefined;
  hooks.beforeRename = undefined;
  if (root !== "") await rm(root, { recursive: true, force: true });
});

function update(path: string, original: string, changed: string): string {
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${original}\n+${changed}\n`;
}

function afterBaseline(change: () => Promise<void>): void {
  hooks.afterMkdir = async (path) => {
    if (path !== workspace) return;
    hooks.afterMkdir = undefined;
    await change();
  };
}

describe("工作区写入版本核对", () => {
  it.each(["edit_file", "write_file"] as const)("%s 保存前保留外部已写入的新内容", async (tool) => {
    const path = join(workspace, "shared.txt");
    await writeFile(path, ORIGINAL);
    const external = ORIGINAL.replace("second: old", "second: new");
    afterBaseline(() => writeFile(path, external));
    const result = tool === "edit_file"
      ? edit_file.run({ path: "shared.txt", old_string: "first: old", new_string: "first: A" }, { workspace })
      : write_file.run({ path: "shared.txt", content: "prepared overwrite\n" }, { workspace });
    await expect(result).rejects.toThrow(CONFLICT);
    expect(await readFile(path, "utf8")).toBe(external);
  });

  it.each(["write_file", "apply_patch"] as const)("%s 新建时保留刚出现的同名文件", async (tool) => {
    const path = join(workspace, "new.txt");
    afterBaseline(() => writeFile(path, "created by another session\n"));
    const result = tool === "write_file"
      ? write_file.run({ path: "new.txt", content: "draft\n" }, { workspace })
      : apply_patch.run({
          patch: "diff --git a/new.txt b/new.txt\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+draft\n",
        }, { workspace });
    await expect(result).rejects.toThrow(CONFLICT);
    expect(await readFile(path, "utf8")).toBe("created by another session\n");
  });

  it("多文件补丁发现过期文件时，保留整批目标原状", async () => {
    const first = join(workspace, "a.txt");
    const second = join(workspace, "b.txt");
    await writeFile(first, "original A\n");
    await writeFile(second, "original B\n");
    afterBaseline(() => writeFile(second, "external B\n"));
    const result = apply_patch.run({
      patch: update("a.txt", "original A", "patch A") + update("b.txt", "original B", "patch B"),
    }, { workspace, snapshot: false });
    await expect(result).rejects.toThrow(CONFLICT);
    expect(await readFile(first, "utf8")).toBe("original A\n");
    expect(await readFile(second, "utf8")).toBe("external B\n");
  });

  it("真实目录和目录软链下的同一个文件使用同一把锁", async () => {
    const directory = join(workspace, "real");
    const file = join(directory, "shared.txt");
    await mkdir(directory);
    await symlink("real", join(workspace, "alias"));
    await writeFile(file, ORIGINAL);
    let reachedPublish!: () => void;
    const firstAtPublish = new Promise<void>((resolve) => { reachedPublish = resolve; });
    let releaseFirst!: () => void;
    const mayPublish = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let publishes = 0;
    hooks.beforeRename = async (target) => {
      if (basename(String(target)) !== "shared.txt") return;
      if (++publishes === 1) {
        reachedPublish();
        await mayPublish;
      } else {
        releaseFirst();
      }
    };
    const first = edit_file.run({ path: "real/shared.txt", old_string: "first: old", new_string: "first: A" }, { workspace, snapshot: false });
    await Promise.race([first, firstAtPublish]);
    let reachedBaseline!: () => void;
    const secondAtBaseline = new Promise<void>((resolve) => { reachedBaseline = resolve; });
    hooks.afterMkdir = async () => { reachedBaseline(); };
    const second = edit_file.run({ path: "alias/shared.txt", old_string: "second: old", new_string: "second: B" }, { workspace, snapshot: false });
    const outcomes = Promise.allSettled([first, second]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([secondAtBaseline, second]);
      // The second edit already holds old content. Give it a chance to reach
      // publication before releasing the first, if its lock is a different one.
      timer = setTimeout(releaseFirst, 450);
      const [winner, loser] = await outcomes;
      expect(winner.status).toBe("fulfilled");
      expect(loser).toMatchObject({ status: "rejected", reason: { message: expect.stringMatching(CONFLICT) } });
      expect(publishes).toBe(1);
      expect(await readFile(file, "utf8")).toBe("first: A\nsecond: old\n");
    } finally {
      clearTimeout(timer);
      releaseFirst();
      await outcomes;
    }
  });

  it("补丁按真实目录识别同一目标的重复段，并在写入前拒绝", async () => {
    const directory = join(workspace, "real");
    const file = join(directory, "shared.txt");
    await mkdir(directory);
    await symlink("real", join(workspace, "alias"));
    await writeFile(file, "original\n");
    let publishes = 0;
    hooks.beforeRename = async () => { publishes++; };
    await expect(apply_patch.run({
      patch: update("real/shared.txt", "original", "patch A") + update("alias/shared.txt", "original", "patch B"),
    }, { workspace, snapshot: false })).rejects.toThrow(/同一真实文件/);
    expect(publishes).toBe(0);
    expect(await readFile(file, "utf8")).toBe("original\n");
  });

  it("补丁写到一半出错时，回滚保留之后的外部保存", async () => {
    const first = join(workspace, "a.txt");
    const second = join(workspace, "b.txt");
    await writeFile(first, "original A\n");
    await writeFile(second, "original B\n");
    hooks.beforeRename = async (target) => {
      if (target !== second) return;
      hooks.beforeRename = undefined;
      expect(await readFile(first, "utf8")).toBe("patch A\n");
      await writeFile(first, "external A\n");
      throw new Error("write failed after the first file");
    };
    const result = apply_patch.run({
      patch: update("a.txt", "original A", "patch A") + update("b.txt", "original B", "patch B"),
    }, { workspace, snapshot: false });
    await expect(result).rejects.toThrow(/a\.txt.*保留/);
    expect(await readFile(first, "utf8")).toBe("external A\n");
    expect(await readFile(second, "utf8")).toBe("original B\n");
  });
});

it("两个正式会话从同一旧版本出发时，仅一个保存成功，另一条重读后可补上", async () => {
  const file = join(workspace, "shared.txt");
  const sessions = join(root, "sessions");
  const peerPath = join(root, "writer.mjs");
  await mkdir(sessions);
  await writeFile(file, ORIGINAL);
  await writeFile(peerPath, `
    import fs from "node:fs/promises";
    import { syncBuiltinESMExports } from "node:module";
    import { join } from "node:path";
    import { pathToFileURL } from "node:url";
    const [root, side] = process.argv.slice(2);
    const workspace = join(root, "workspace");
    const sessionId = "edit-" + side;
    const sessions = join(root, "sessions");
    const logPath = join(sessions, sessionId + ".jsonl");
    const model = join(root, sessionId + ".jsonl");
    process.env.M3A_MAIN_SCRIPT = model;
    await fs.writeFile(model, JSON.stringify({
      type: "tool_call", id: sessionId, name: "edit_file", args: {
        path: "shared.txt",
        old_string: side === "A" ? "first: old" : "second: old",
        new_string: side === "A" ? "first: A" : "second: B"
      }
    }) + "\\n");
    let armed = false;
    const mkdir = fs.mkdir;
    const go = new Promise(resolve => process.once("message", resolve));
    fs.mkdir = async (...args) => {
      const result = await mkdir(...args);
      if (armed && args[0] === workspace) {
        armed = false;
        process.send({ kind: "baseline" });
        await go;
      }
      return result;
    };
    syncBuiltinESMExports();
    const runner = await import(pathToFileURL(join(process.cwd(), "src/main/agent-runner.ts")));
    const { replay } = await import(pathToFileURL(join(process.cwd(), "src/events/index.ts")));
    runner.initSettingsStore(join(root, "settings-" + side + ".json"));
    await runner.setSettings({ provider: "demo", autoMemory: false, impactAnalysis: false });
    runner.initSessionsDir(sessions);
    const response = await runner.handleAgentRun({ sessionId, message: "只改指定一行", mode: "full-access" }, {
      workspace, logPath, autoVerify: false, automationTools: false, planRequired: false,
      onEvent(e) { if (e.type === "tool_call" && e.id === sessionId) armed = true; }
    });
    if (!response.ok) throw new Error(JSON.stringify(response));
    await runner.awaitSessionTailWork(logPath);
    const receipt = (await replay(logPath)).find(e => e.type === "tool_result" && e.callId === sessionId);
    process.send({ kind: "receipt", receipt });
    process.disconnect();
  `);
  type PeerMessage = { kind: "baseline" } | { kind: "receipt"; receipt: { ok: boolean; output: string } };
  const peers = ["A", "B"].map((side) => {
    const child = fork(peerPath, [root, side], {
      execArgv: ["--import", "tsx"],
      env: { ...process.env, DSH_APPDATA: join(root, "app-" + side) },
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    const messages: PeerMessage[] = [];
    child.on("message", (message: PeerMessage) => messages.push(message));
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const closed = once(child, "close");
    const waitFor = async (kind: PeerMessage["kind"]) => {
      const until = Date.now() + 12_000;
      while (Date.now() < until) {
        const message = messages.find((entry) => entry.kind === kind);
        if (message) return message;
        if (child.exitCode !== null || child.signalCode !== null) break;
        await delay(10);
      }
      throw new Error(`会话 ${side} 未写出 ${kind}：${stderr}`);
    };
    return { side, child, closed, waitFor };
  });
  try {
    await Promise.all(peers.map((peer) => peer.waitFor("baseline")));
    peers.forEach((peer) => peer.child.send("save"));
    const receipts = await Promise.all(peers.map((peer) => peer.waitFor("receipt")));
    expect(receipts.every((entry) => entry.kind === "receipt")).toBe(true);
    const winners = receipts.flatMap((entry, index) => entry.kind === "receipt" && entry.receipt.ok ? [index] : []);
    expect(winners).toHaveLength(1);
    const winner = winners[0]!;
    const loser = 1 - winner;
    expect(receipts[loser]).toMatchObject({ receipt: { ok: false, output: expect.stringMatching(CONFLICT) } });
    const side = peers[winner]!.side;
    expect(await readFile(file, "utf8")).toBe(side === "A" ? "first: A\nsecond: old\n" : "first: old\nsecond: B\n");
    const retried = await edit_file.run({
      path: "shared.txt",
      old_string: side === "A" ? "second: old" : "first: old",
      new_string: side === "A" ? "second: B" : "first: A",
    }, { workspace });
    expect(retried.ok).toBe(true);
    expect(await readFile(file, "utf8")).toBe("first: A\nsecond: B\n");
  } finally {
    for (const { child } of peers) if (child.exitCode === null && child.signalCode === null) child.kill();
    await Promise.all(peers.map((peer) => peer.closed));
  }
});
