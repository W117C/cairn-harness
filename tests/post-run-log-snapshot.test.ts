import { createHash } from "node:crypto";
import { appendFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeAllEventLogs, replay } from "../src/events";
import { replayWithHash } from "../src/events/log";
import "../src/main/agent-runner";
import { loadEpisodes } from "../src/main/evolve/episode-store";
import { goalNextTurn } from "../src/main/goal-handlers";
import { emitPostRunReadings } from "../src/main/post-run-readings";

const pending = vi.hoisted(() => ({
  append: undefined as { path: string; line: string } | undefined,
}));

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args);
      const next = pending.append;
      if (next !== undefined && args[0] === next.path) {
        const read = handle.readFile.bind(handle);
        Object.defineProperty(handle, "readFile", {
          async value() {
            const bytes = await read();
            pending.append = undefined;
            await fs.appendFile(next.path, next.line);
            return bytes;
          },
        });
      }
      return handle;
    },
  };
});

let workspace: string;
afterEach(async () => {
  pending.append = undefined;
  await closeAllEventLogs();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

it("收尾读数后设置的目标会被续跑判定重新读到", async () => {
  workspace = await mkdtemp(join(tmpdir(), "cairn-post-run-later-goal-"));
  const logPath = join(workspace, "session.jsonl");
  await writeFile(logPath, JSON.stringify({ type: "assistant_message", content: "报告已整理" }) + "\n");
  const snapshot = await replayWithHash(logPath);
  expect(await snapshot.unchanged(logPath)).toBe(true);

  await appendFile(logPath, JSON.stringify({
    type: "goal_set", objective: "核对报告里的数值", max_turns: 1, max_usd: 0,
  }) + "\n");
  expect(await snapshot.unchanged(logPath)).toBe(false);
  const next = await goalNextTurn({ logPath, workspace, aborted: () => false, runModel: { kind: "demo" }, snapshot });
  expect(next).toBeNull();
  expect((await replay(logPath)).map((event) => event.type)).toEqual(["assistant_message", "goal_set", "goal_stopped"]);
});

it("会话尾部同时追加内容时，收尾证据的摘要仍对应刚读到的事件", async () => {
  workspace = await mkdtemp(join(tmpdir(), "cairn-post-run-snapshot-"));
  const path = join(workspace, "session.jsonl");
  const snapshot = [
    { type: "user_message", content: "读取本地配置" },
    { type: "assistant_message", content: "已核对配置" },
  ].map((event) => JSON.stringify(event) + "\n").join("");
  await writeFile(path, snapshot);
  pending.append = {
    path, line: JSON.stringify({ type: "user_message", content: "这是后来到达的消息" }) + "\n",
  };

  await emitPostRunReadings({ logPath: path, workspace, sessionId: "snapshot" });
  const { episodes } = await loadEpisodes(workspace);
  expect(pending.append).toBeUndefined();
  expect(episodes).toHaveLength(1);
  expect(episodes[0]?.run).toMatchObject({
    endEventId: 2,
    logSha256: createHash("sha256").update(snapshot).digest("hex"),
  });
});
