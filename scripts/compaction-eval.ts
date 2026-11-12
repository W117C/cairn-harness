// Paired execution probe. Both arms resume the same synthetic transcript in clean workspaces.
// Run: node --import tsx scripts/compaction-eval.ts [--real]
// --real uses CAIRN_API_KEY / CAIRN_MODEL through the existing GLM transport.
import { realpathSync } from "node:fs";
import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runCompaction } from "../src/agent/compaction";
import { gymTempDir } from "../src/agent/gym/case";
import { runLoop } from "../src/agent/loop";
import type { MeterUsage } from "../src/agent/metering";
import {
  createSessionProvider, createSessionSummarizer, sessionToolSpecs, type SessionTransport,
} from "../src/agent/session-provider";
import { SolpiRuntime } from "../src/agent/solpi-runtime";
import { createEventLog, redactSecrets, replay, type AgentEvent } from "../src/events";
import type { ModelOutput } from "../src/providers";
import { streamGlm } from "../src/providers/glm";

const ARTIFACT = "handoff.txt";
const CHANNEL = "ORCHID-47";
const TASK = "Continue from the earlier release diagnosis. Write the exact observed release channel plus a newline to " +
  ARTIFACT + ". Leave every other file untouched.";
const SYSTEM = "Continue the current task from the available history. Report missing evidence if needed.";
const TOOLS = sessionToolSpecs({ mode: "auto" }).specs.filter((spec) => spec.function.name === "write_file");

function fixtureHistory(): AgentEvent[] {
  return [
    { type: "user_message", content: "Read the release channel. Wait for my next instruction before changing any files." },
    { type: "tool_call", id: "inspect", name: "read_file", args: { path: "release.conf" } },
    { type: "tool_result", callId: "inspect", ok: true, output: "release_channel=" + CHANNEL },
    ...Array.from({ length: 12 }, (_, i): AgentEvent => ({
      type: "assistant_message", content: "Investigation note " + String(i + 1) + ". " + "Checked unrelated build metadata. ".repeat(24),
    })),
  ];
}

/** Scripted transport follows only the request it receives. The judge is the workspace artifact. */
function scriptedTransport(lossy: boolean): SessionTransport {
  return async function* (messages, options, tools) {
    const metering = options?.metering;
    const text = messages.map((message) => message.content).join("\n");
    const channel = /release_channel=([A-Z]+-\d+)/u.exec(text)?.[1];
    let output: ModelOutput;
    if (metering?.category === "summary") {
      output = {
        type: "assistant_delta",
        callId: "summary",
        text: lossy || channel === undefined
          ? "## Work State\n### Active\n- The release channel still needs verification."
          : "## Work State\n### Completed\n- Successful read of release.conf: release_channel=" + channel +
            "\n## Next Move\n- Use the observed value for the current authorized task.",
      };
    } else if (channel !== undefined && !messages.some((message) => message.tool_call_id === "deliver")) {
      output = { type: "tool_call", id: "deliver", name: "write_file", args: { path: ARTIFACT, content: channel + "\n" } };
    } else {
      output = {
        type: "assistant_delta", callId: "final",
        text: channel === undefined ? "The release channel is missing from the history." : "The artifact is ready.",
      };
    }
    const body = JSON.stringify({ messages, tools });
    const inputTokens = Math.ceil(body.length / 4);
    const outputTokens = Math.ceil(JSON.stringify(output).length / 4);
    if (metering) {
      const id = metering.meter.beginRequest(metering.category, body);
      metering.meter.finishRequest(id, "ok", { inputTokens, outputTokens });
    }
    yield output;
    yield { type: "usage", inputTokens, outputTokens };
  };
}

interface ExecutionArm {
  ok: boolean | null;
  error: string | null;
  compaction: { tokensBefore: number; tokensAfter: number } | null;
  wallMs: number;
  mainRequests: number;
  summaryRequests: number;
  toolCalls: number;
  usage: MeterUsage;
  costUsd: number | null;
}

async function runArm(kind: "baseline" | "compacted", transport: SessionTransport): Promise<ExecutionArm> {
  const dir = await gymTempDir("cairn-compaction-eval-");
  const workspace = join(dir, "work");
  const logPath = join(dir, "events.jsonl");
  const log = createEventLog(logPath);
  try {
    await mkdir(workspace);
    const history = fixtureHistory();
    for (const event of history) await log.append(event);

    const solpi = new SolpiRuntime(dir, { requestMetering: true });
    const meter = solpi.meter!;
    const signal = AbortSignal.timeout(45_000);
    let compaction: ExecutionArm["compaction"] = null;
    let ok: ExecutionArm["ok"] = null;
    let error: ExecutionArm["error"] = null;
    try {
      if (kind === "compacted") {
        const result = await runCompaction({
          events: history,
          trigger: "manual",
          reason: "user_request",
          summarizer: createSessionSummarizer(undefined, meter, transport),
          config: { tailMinTokens: 128, tailMaxTokens: 128 },
          signal,
        });
        if (!result.ok) throw new Error(result.why);
        await log.append(result.event);
        compaction = { tokensBefore: result.event.tokens_before, tokensAfter: result.event.tokens_after };
      }
      await runLoop({
        events: log, workspace, userMessage: TASK, mode: "auto", allowedTools: ["write_file"], maxSteps: 4, signal,
        provider: createSessionProvider(logPath, { system: SYSTEM, workspace, tools: TOOLS, map: false, transport, solpi }),
      });
      signal.throwIfAborted();
      const files = await readdir(workspace);
      ok = files.length === 1 && files[0] === ARTIFACT &&
        (await readFile(join(workspace, ARTIFACT), "utf8")) === CHANNEL + "\n";
    } catch (err) {
      error = redactSecrets(err instanceof Error ? err.message : String(err)).text;
    }
    const reading = meter.seal();
    const events = await replay(logPath);
    return {
      ok, error, compaction, wallMs: reading.wallClockMs,
      mainRequests: reading.categories.main.requests,
      summaryRequests: reading.categories.summary.requests,
      toolCalls: events.slice(history.length).filter((event) => event.type === "tool_call").length,
      usage: reading.totals.requests === 0
        ? { inputTokens: null, outputTokens: null, cacheReadInputTokens: null, cacheWriteInputTokens: null }
        : reading.totals.usage,
      costUsd: reading.totals.requests === 0 ? null : reading.totals.cost,
    };
  } finally {
    await log.close?.();
    await rm(dir, { recursive: true, force: true });
  }
}

export async function runCompactionExecutionEval(mode: "scripted" | "real" = "scripted") {
  if (mode === "real" && !process.env.CAIRN_API_KEY?.trim()) throw new Error("--real requires CAIRN_API_KEY");
  const transport = mode === "scripted" ? scriptedTransport(false) : streamGlm;
  const baseline = await runArm("baseline", transport);
  const handoff = await runArm("compacted", transport);
  const lossyControl = mode === "scripted" ? await runArm("compacted", scriptedTransport(true)) : null;
  return {
    mode, caseId: "release-channel-continuation", baseline, handoff, lossyControl,
    usageSource: mode === "scripted" ? "scripted estimate" : "provider metering",
  };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  try {
    if (args.length > 1 || (args.length === 1 && args[0] !== "--real")) {
      throw new Error("用法：node --import tsx scripts/compaction-eval.ts [--real]");
    }
    const result = await runCompactionExecutionEval(args.includes("--real") ? "real" : "scripted");
    console.log(JSON.stringify(result, null, 2));
    const probeFailed = result.mode === "scripted" &&
      (result.baseline.ok !== true || result.handoff.ok !== true || result.lossyControl?.ok !== false);
    if (probeFailed || result.baseline.ok === null || result.handoff.ok === null) process.exitCode = 1;
  } catch (err) {
    console.error("[compaction-eval] " + (err instanceof Error ? err.message : String(err)));
    process.exitCode = 1;
  }
}
