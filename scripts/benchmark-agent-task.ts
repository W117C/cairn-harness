// Run from the project root with node --import tsx scripts/benchmark-agent-task.ts.
// Calls the production request handler and substitutes deterministic responses for live model traffic.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, ToolResultEvent } from "../src/events";

const scenarios = {
  short: { history: 0, reads: 3 },
  routine: { history: 35, reads: 20 },
  long: { history: 850, reads: 36 },
};
const selected = process.argv.slice(2).filter((argument) => argument !== "--once");
for (const name of selected) {
  if (!Object.hasOwn(scenarios, name)) throw new Error(`Unknown scenario ${name}`);
}
const runs = process.argv.includes("--once") ? 1 : 7;
const message = "逐项读取任务所需的配置文件，汇总记录。";
const text = "timestamp: 2026-01-10T12:36:21Z, verification=ok, 设备配置稳定\n".repeat(42);
const summary = [
  "## Objective", "- 逐项核对配置。", "## Important Details", "- 以已记录的配置为准。", "## Work State",
  "### Completed", "- 已读取旧配置。", "### Active", "- 读取新一批文件。", "### Blocked", "- 暂无。",
  "## Next Move", "- 继续当前读文件任务。", "## Relevant Files", "- config-0.txt",
].join("\n");
const callId = (index: number): string => `cairn-bench-read-${index}`;
const median = (samples: number[]): number => +[...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!.toFixed(3);

function historyOf(rounds: number): string {
  const events: AgentEvent[] = [];
  for (let i = 0; i < rounds; i++) {
    const id = `prior-${i}`;
    events.push(
      { type: "user_message", content: `核对旧配置 ${i}` },
      { type: "tool_call", id, name: "read_file", args: { path: `old-config-${i}.txt` } },
      { type: "tool_result", callId: id, ok: true, output: `旧配置 ${i}\n${text}` },
      { type: "assistant_message", content: "已读取并记录。" },
    );
  }
  return events.map((event) => JSON.stringify(event) + "\n").join("");
}

function modelResponse(index: number, reads: number): Response {
  const read = index < reads;
  const delta = read ? { tool_calls: [{ index: 0, id: callId(index), type: "function", function: {
    name: "read_file", arguments: JSON.stringify({ path: `config-${index}.txt` }),
  } }] } : { content: "配置已核对。" };
  const frame = { id: `response-${index}`, choices: [{ delta, finish_reason: read ? "tool_calls" : "stop" }],
    usage: { prompt_tokens: 1300 + index * 75, completion_tokens: read ? 32 : 10 } };
  return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
}

const root = await mkdtemp(join(tmpdir(), "cairn-task-latency-"));
const workspace = join(root, "workspace");
const sessions = join(workspace, ".agent", "sessions");
const nativeFetch = globalThis.fetch;
let closeLogs = async (): Promise<void> => {};
try {
  Object.assign(process.env, {
    M0A_PROVIDER: "", CAIRN_MODEL: "", OPENAI_API_KEY: "offline-benchmark-only",
    DSH_APPDATA: join(root, "appdata"), CAIRN_EVOLVE_HOME: join(root, "evolve"), M2D_MEMORY_HOME: join(root, "memory"),
    M2E_FOREIGN_SOURCES: "off", M2E_USER_PLUGINS: join(root, "plugins"), M2E_LOOSE_SKILLS: join(root, "loose-skills"),
    CAIRN_LSP_HOME: join(root, "lsp"), PI_SCRATCH_DIR: join(root, "solpi"),
  });
  const { handleAgentRun, waitForSessionTailWork } = await import("../src/main/agent-runner");
  const { initSettingsStore, setSettings } = await import("../src/main/settings-handlers");
  const { closeAllEventLogs, replay } = await import("../src/events");
  const { initSessionsDir } = await import("../src/main/session-handlers");
  const { createSession, pathOf } = await import("../src/main/sessions");
  closeLogs = closeAllEventLogs;
  await mkdir(sessions, { recursive: true });
  for (let i = 0; i < scenarios.long.reads; i++) {
    await writeFile(join(workspace, `config-${i}.txt`), `real local config #${i}\n${text.slice(0, 600)}`);
  }
  initSettingsStore(join(root, "settings.json"));
  initSessionsDir(sessions);
  await setSettings({ provider: "openai", model: "openai-strong", autoMemory: false, impactAnalysis: false });

  for (const [name, { history, reads }] of Object.entries(scenarios)) {
    if (selected.length > 0 && !selected.includes(name)) continue;
    const seeded = historyOf(history);
    const samples: number[] = [];
    const firstRequests: number[] = [];
    const betweenRequests: number[] = [];
    const summaryCalls: number[] = [];
    let digest: string | undefined;
    for (let run = -1; run < runs; run++) {
      const id = `${name}-${run + 1}`;
      await createSession(sessions, id);
      const logPath = pathOf(sessions, id);
      await appendFile(logPath, seeded);
      let requests = 0;
      let summaries = 0;
      let previousRequest: number | undefined;
      const start = performance.now();
      globalThis.fetch = async (input, init) => {
        assert.match(String(input), /^https:\/\/api\.openai\.com\//);
        if (String(init?.body).includes('"stream":false')) {
          summaries++;
          return Response.json({ id: "summary", choices: [{ message: { content: summary }, finish_reason: "stop" }],
            usage: { prompt_tokens: 2400, completion_tokens: 230 } });
        }
        const now = performance.now();
        if (run >= 0) {
          if (previousRequest === undefined) firstRequests.push(now - start);
          else betweenRequests.push(now - previousRequest);
        }
        previousRequest = now;
        assert.ok(requests <= reads, "unexpected extra model request");
        return modelResponse(requests++, reads);
      };
      const result = await handleAgentRun({ message, mode: "read-only", workspace, sessionId: id, model: "openai-strong" }, { workspace, logPath });
      await waitForSessionTailWork(logPath);
      const elapsed = performance.now() - start;
      assert.ok(result.ok, JSON.stringify(result));
      assert.equal(requests, reads + 1);
      const events = await replay(logPath);
      const results = events.filter((event): event is ToolResultEvent =>
        event.type === "tool_result" && event.callId.startsWith("cairn-bench-read-"));
      assert.equal(results.length, reads);
      for (const [index, event] of results.entries()) {
        assert.equal(event.callId, callId(index));
        assert.ok(event.ok && event.output.includes(`real local config #${index}`));
      }
      const final = events.flatMap((event) => event.type === "assistant_delta" && event.callId === `response-${reads}` ? [event.text] : []).join("");
      assert.equal(final, "配置已核对。");
      const observed = createHash("sha256").update(JSON.stringify([results.map((event) => [event.callId, event.output]), final])).digest("hex");
      if (digest !== undefined) assert.equal(observed, digest, "task output changed between samples");
      digest = observed;
      if (run >= 0) {
        samples.push(elapsed);
        summaryCalls.push(summaries);
      }
    }
    console.log("BENCH " + JSON.stringify({ name, history, reads, samples: runs, medianMs: median(samples),
      firstRequestMedianMs: median(firstRequests), betweenRequestsMedianMs: median(betweenRequests),
      samplesMs: samples.map((sample) => +sample.toFixed(3)), summaryCalls, digest: digest?.slice(0, 16), seededBytes: Buffer.byteLength(seeded) }));
  }
} finally {
  globalThis.fetch = nativeFetch;
  await closeLogs();
  await rm(root, { recursive: true, force: true });
}
