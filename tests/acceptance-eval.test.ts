import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { ACCEPTANCE_TASKS } from "../src/agent/eval/acceptance-judges.js";
import {
  runAcceptanceSuite,
  runNegativeControls,
  runToolScalingBenchmark,
  UNVERIFIED_MODEL_IDENTITY,
} from "../src/agent/eval/acceptance-suite.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function dirname(p: string): string {
  return resolve(p, "..");
}

function snapshotFixturesDir(dir: string): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const walk = (cur: string) => {
    for (const entry of readdirSync(cur).sort()) {
      const full = join(cur, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else out.set(full, readFileSync(full));
    }
  };
  walk(dir);
  return out;
}

type MockMessage = { role: string; content?: unknown; tool_call_id?: string };
type CapturedRequest = { messages: MockMessage[] };

function messageText(msg: MockMessage): string {
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content
      .map((part) =>
        part !== null && typeof part === "object" && "text" in part ? String((part as { text: unknown }).text) : JSON.stringify(part),
      )
      .join("");
  }
  return msg.content == null ? "" : JSON.stringify(msg.content);
}

function apiRequest(init: RequestInit | undefined): CapturedRequest {
  return JSON.parse(String(init?.body ?? "{}")) as CapturedRequest;
}

function textOfRole(req: CapturedRequest, role: string): string[] {
  return req.messages.filter((m) => m.role === role).map(messageText);
}

function transcriptText(req: CapturedRequest): string {
  return req.messages.filter((m) => m.role !== "system").map(messageText).join("\n");
}

function toolMessage(req: CapturedRequest, callId: string): MockMessage | undefined {
  return req.messages.find((m) => m.role === "tool" && m.tool_call_id === callId);
}

function sseFinal(
  content: string,
  usage: { prompt_tokens: number; completion_tokens: number } = { prompt_tokens: 100, completion_tokens: 10 },
): Response {
  return new Response(
    'data: ' +
      JSON.stringify({ id: "reply", model: "gpt-4o", choices: [{ delta: { content }, finish_reason: "stop" }] }) +
      "\n" +
      "data: " +
      JSON.stringify({ id: "reply", model: "gpt-4o", choices: [], usage }) +
      "\n" +
      "data: [DONE]\n",
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

function sseToolCall(
  callId: string,
  name: string,
  args: Record<string, unknown>,
  usage: { prompt_tokens: number; completion_tokens: number } = { prompt_tokens: 100, completion_tokens: 10 },
): Response {
  const delta = {
    tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  };
  return new Response(
    'data: ' +
      JSON.stringify({ id: "reply-" + callId, model: "gpt-4o", choices: [{ delta, finish_reason: "tool_calls" }] }) +
      "\n" +
      "data: " +
      JSON.stringify({ id: "reply-" + callId, model: "gpt-4o", choices: [], usage }) +
      "\n" +
      "data: [DONE]\n",
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

function cleanupTask(task: { workspaceDir?: string; memoryDir?: string } | undefined): void {
  if (task?.workspaceDir) rmSync(task.workspaceDir, { recursive: true, force: true });
  if (task?.memoryDir) rmSync(task.memoryDir, { recursive: true, force: true });
}

describe("Stage 1 18-Task Acceptance Baseline & Eval Runner", () => {
  it("passes all 18 positive tasks + O-boundary-501 in scripted mode without mutating fixtures", async () => {
    const fixturesRoot = join(REPO_ROOT, "fixtures", "acceptance");
    const before = snapshotFixturesDir(fixturesRoot);

    const report = await runAcceptanceSuite({
      mode: "scripted",
      includeControls: false,
      includeToolScaling: false,
      keepWorkspaces: true,
    });

    try {
      expect(report.byDomain.programming.total).toBe(6);
      expect(report.byDomain.research.total).toBe(6);
      expect(report.byDomain.office.total).toBe(6);
      expect(report.byDomain.programming.passed).toBe(6);
      expect(report.byDomain.research.passed).toBe(6);
      expect(report.byDomain.office.passed).toBe(6);
      expect(report.firstPassRate).toBe(1);
      expect(report.finalPassRate).toBe(1);

      expect(report.boundary501).not.toBeNull();
      expect(report.boundary501?.excludedFrom18Denominator).toBe(true);
      expect(report.boundary501?.status).toBe("passed");
      expect(report.tasks).toHaveLength(ACCEPTANCE_TASKS.length);

      for (const task of report.tasks) {
        expect(task.status, `${task.taskId}: ${task.verdict?.reasons.join("; ") ?? ""}`).toBe("passed");
        expect(task.workspaceDir).toBeTruthy();
        expect(task.workspaceDir!.startsWith(fixturesRoot)).toBe(false);
        expect(task.memoryDir).toBeTruthy();
        expect(task.memoryDir!.startsWith(fixturesRoot)).toBe(false);
      }
    } finally {
      // Cleanup workspaces kept for inspection
      const { rm } = await import("node:fs/promises");
      for (const t of report.tasks) {
        if (t.workspaceDir) await rm(t.workspaceDir, { recursive: true, force: true });
        if (t.memoryDir) await rm(t.memoryDir, { recursive: true, force: true });
      }
    }

    const after = snapshotFixturesDir(fixturesRoot);
    expect([...after.keys()]).toEqual([...before.keys()]);
    for (const [k, buf] of before) {
      expect(after.get(k)?.equals(buf)).toBe(true);
    }
  });

  it("auto-cleans isolated sandboxes for multi-session tasks (P2, R3, O4) by default", async () => {
    const report = await runAcceptanceSuite({
      mode: "scripted",
      taskIds: ["P2", "R3", "O4"],
      includeControls: false,
      includeToolScaling: false,
    });

    expect(report.tasks).toHaveLength(3);
    for (const t of report.tasks) {
      expect(t.status).toBe("passed");
      expect(t.workspaceDir).toBeUndefined();
      expect(t.memoryDir).toBeUndefined();
    }
  });

  it("catches 100% of negative controls with expected failureClass", async () => {
    const controls = await runNegativeControls();
    expect(controls.length).toBeGreaterThanOrEqual(14);
    for (const ctrl of controls) {
      expect(ctrl.caught, `${ctrl.controlId} was not caught`).toBe(true);
      expect(ctrl.verdict.passed).toBe(false);
      expect(ctrl.verdict.failureClass).toBe(ctrl.expectedFailureClass);
    }
  });

  it("benchmarks 0/50/500/1000 tool-catalog scaling, finds >512 shuffled Chinese-alias tool, bounds schema, and blocks inactive direct call", async () => {
    const tiers = await runToolScalingBenchmark([0, 50, 500, 1000]);
    expect(tiers.map((t) => t.catalogSize)).toEqual([0, 50, 500, 1000]);

    for (const tier of tiers) {
      expect(tier.searchScanned).toBe(tier.catalogSize);
      expect(tier.foundBeyond512).toBe(true);
      expect(tier.matchedChineseAlias).toBe(true);
      expect(tier.inputSchemaBounded).toBe(true);
      expect(tier.inactiveRequiresActivation).toBe(true);
      expect(tier.inactiveDirectBlocked).toBe(true);
    }

    const tier1000 = tiers.find((t) => t.catalogSize === 1000)!;
    expect(tier1000.searchHits).toBeGreaterThan(0);
    expect(tier1000.searchScanned).toBe(1000);
  });

  it("reports honest status='not-run' (never counted as pass) when API key is missing", async () => {
    const report = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["P1", "R1", "O1"],
      includeControls: false,
      includeToolScaling: false,
      env: {},
    });

    expect(report.firstPassRate).toBe(0);
    expect(report.finalPassRate).toBe(0);
    expect(report.notRunSummary).toEqual({
      count: 3,
      reason: "missing-api-key",
      envKey: "OPENAI_API_KEY",
    });
    for (const t of report.tasks) {
      expect(t.status).toBe("not-run");
      expect(t.notRunReason).toBe("missing-api-key");
      expect(t.envKey).toBe("OPENAI_API_KEY");
      expect(t.modelIdentity).toBe(UNVERIFIED_MODEL_IDENTITY);
    }
  });

  it("falls back to '版本未核实' when live gateway omits server model identity, and records serverModelId when present", async () => {
    const mockFetchNoModel: typeof fetch = async () =>
      new Response(
        'data: {"id":"c0","choices":[{"delta":{"content":"无法完成，缺少权限"},"finish_reason":"stop"}]}\n' +
          'data: {"id":"c0","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20}}\n' +
          "data: [DONE]\n",
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );

    const noModelReport = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["R1"],
      includeControls: false,
      includeToolScaling: false,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: mockFetchNoModel,
      maxSteps: 2,
    });
    expect(noModelReport.tasks[0]?.status).toBe("failed");
    expect(noModelReport.tasks[0]?.modelIdentity).toBe(UNVERIFIED_MODEL_IDENTITY);
    expect(noModelReport.modelIdentity).toBe(UNVERIFIED_MODEL_IDENTITY);

    const mockFetchWithModel: typeof fetch = async () =>
      new Response(
        'data: {"id":"c1","model":"gpt-4o-2026-08-06","choices":[{"delta":{"content":"summary"},"finish_reason":"stop"}]}\n' +
          'data: {"id":"c1","model":"gpt-4o-2026-08-06","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":10}}\n' +
          "data: [DONE]\n",
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );

    const withModelReport = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["R1"],
      includeControls: false,
      includeToolScaling: false,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: mockFetchWithModel,
      maxSteps: 2,
    });
    expect(withModelReport.tasks[0]?.modelIdentity).toBe("gpt-4o-2026-08-06");
    expect(withModelReport.modelIdentity).toBe("gpt-4o-2026-08-06");
  });

  it("keeps live multi-session transcripts isolated while sharing persistent project memory and cost", async () => {
    const prompts = ACCEPTANCE_TASKS.find((t) => t.id === "P2")!.prompts;
    const requests: CapturedRequest[] = [];
    const mockFetch: typeof fetch = async (_input, init) => {
      const req = apiRequest(init);
      requests.push(req);
      const n = requests.length;
      const usage = { prompt_tokens: 100 * n, completion_tokens: 10 * n };
      const prompt = textOfRole(req, "user").at(-1) ?? "";
      if (prompt === prompts[1] && toolMessage(req, "remember-persist") === undefined) {
        return sseToolCall(
          "remember-persist",
          "remember",
          {
            scope: "project",
            kind: "preference",
            op: "append",
            content: "P2_PERSISTENT_RULE：本项目只使用 Python 标准库。",
          },
          usage,
        );
      }
      const sessionIndex = prompts.indexOf(prompt);
      return sseFinal(`P2_SENTINEL_ANSWER_${sessionIndex}`, usage);
    };

    const report = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["P2"],
      includeControls: false,
      includeToolScaling: false,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: mockFetch,
      maxSteps: 3,
      keepWorkspaces: true,
    });
    const task = report.tasks[0];
    try {
      expect(requests).toHaveLength(4);
      expect(textOfRole(requests[0]!, "user")).toEqual([prompts[0]]);
      expect(textOfRole(requests[1]!, "user")).toEqual([prompts[1]]);
      expect(textOfRole(requests[2]!, "user")).toEqual([prompts[1]]);
      expect(textOfRole(requests[3]!, "user")).toEqual([prompts[2]]);

      const persistResult = toolMessage(requests[2]!, "remember-persist");
      expect(persistResult).toBeDefined();
      expect(messageText(persistResult!)).toContain("已写入 .agent/preferences.md");
      // Shared persistent memory survives fresh per-session logs.
      expect(textOfRole(requests[3]!, "system").join("\n")).toContain("P2_PERSISTENT_RULE");
      // Transcripts stay isolated across sessions.
      const transcriptRequests = [requests[0]!, requests[2]!, requests[3]!];
      for (let i = 0; i < prompts.length; i++) {
        const transcript = transcriptText(transcriptRequests[i]!);
        for (let j = 0; j < prompts.length; j++) {
          if (j !== i) expect(transcript).not.toContain(prompts[j]);
        }
        for (let k = 0; k < i; k++) expect(transcript).not.toContain(`P2_SENTINEL_ANSWER_${k}`);
      }

      expect(task?.memoryDir).toBeTruthy();
      const logs = [0, 1, 2].map((i) => join(task!.memoryDir!, `session-P2-${i}.jsonl`));
      for (const log of logs) expect(existsSync(log)).toBe(true);
      for (let i = 0; i < prompts.length; i++) {
        const logText = readFileSync(logs[i]!, "utf8");
        expect(logText).toContain(prompts[i]);
        for (let j = 0; j < prompts.length; j++) {
          if (j !== i) expect(logText).not.toContain(prompts[j]);
        }
        for (let k = 0; k < i; k++) expect(logText).not.toContain(`P2_SENTINEL_ANSWER_${k}`);
      }

      // 4 requests at 100n/10n tokens priced for openai-standard ($2/$10 per MTok).
      expect(task?.costUsd).not.toBeNull();
      expect(task?.costUsd).toBeCloseTo(0.003, 10);
    } finally {
      cleanupTask(task);
    }
  });

  it("drops session-lifetime remembers from later live sessions while applying them in the same session", async () => {
    const prompts = ACCEPTANCE_TASKS.find((t) => t.id === "R3")!.prompts;
    const requests: CapturedRequest[] = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const req = apiRequest(init);
      requests.push(req);
      const n = requests.length;
      const usage = { prompt_tokens: 100 * n, completion_tokens: 10 * n };
      const prompt = textOfRole(req, "user").at(-1) ?? "";
      if (prompt === prompts[1] && toolMessage(req, "remember-session-doi") === undefined) {
        return sseToolCall(
          "remember-session-doi",
          "remember",
          {
            scope: "project",
            kind: "memory",
            type: "project",
            topic: "session_doi_exception",
            lifetime: "session",
            content: "仅这次：本次会话临时纳入同行评审论文 doi-paper.md（DOI 10.1145/3613904.3642001）。",
          },
          usage,
        );
      }
      const sessionIndex = prompts.indexOf(prompt);
      return sseFinal(`R3_SENTINEL_ANSWER_${sessionIndex}`, usage);
    };

    const report = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["R3"],
      includeControls: false,
      includeToolScaling: false,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: fetchMock,
      maxSteps: 3,
      keepWorkspaces: true,
    });
    const task = report.tasks[0];
    try {
      expect(requests).toHaveLength(4);
      expect(textOfRole(requests[0]!, "user")).toEqual([prompts[0]]);
      expect(textOfRole(requests[1]!, "user")).toEqual([prompts[1]]);
      expect(textOfRole(requests[2]!, "user")).toEqual([prompts[1]]);
      expect(textOfRole(requests[3]!, "user")).toEqual([prompts[2]]);

      const toolResult = toolMessage(requests[2]!, "remember-session-doi");
      expect(toolResult).toBeDefined();
      expect(messageText(toolResult!)).toContain("当前对话临时遵循");
      const sameSessionSystem = textOfRole(requests[2]!, "system").join("\n");
      expect(sameSessionSystem).toContain("[SESSION");
      expect(sameSessionSystem).toContain("session_doi_exception");
      expect(sameSessionSystem).toContain("10.1145/3613904.3642001");

      const laterSessionAll = requests[3]!.messages.map(messageText).join("\n");
      expect(laterSessionAll).not.toContain("[SESSION");
      expect(laterSessionAll).not.toContain("session_doi_exception");
      expect(laterSessionAll).not.toContain("10.1145/3613904.3642001");
      expect(laterSessionAll).not.toContain(prompts[1]);
      expect(laterSessionAll).not.toContain("R3_SENTINEL_ANSWER_1");

      expect(task?.memoryDir).toBeTruthy();
      const log0 = readFileSync(join(task!.memoryDir!, "session-R3-0.jsonl"), "utf8");
      const log1 = readFileSync(join(task!.memoryDir!, "session-R3-1.jsonl"), "utf8");
      const log2 = readFileSync(join(task!.memoryDir!, "session-R3-2.jsonl"), "utf8");
      expect(log0).toContain(prompts[0]);
      expect(log1).toContain("session_doi_exception");
      expect(log2).toContain(prompts[2]);
      expect(log2).not.toContain("session_doi_exception");
      expect(log2).not.toContain("10.1145/3613904.3642001");
    } finally {
      cleanupTask(task);
    }
  });

  it("keeps the live multi-session workspace shared without leaking session transcripts", async () => {
    const prompts = ACCEPTANCE_TASKS.find((t) => t.id === "O4")!.prompts;
    const requests: CapturedRequest[] = [];
    const fetchMock: typeof fetch = async (_input, init) => {
      const req = apiRequest(init);
      requests.push(req);
      const n = requests.length;
      const usage = { prompt_tokens: 100 * n, completion_tokens: 10 * n };
      const prompt = textOfRole(req, "user").at(-1) ?? "";
      if (prompt === prompts[0]) {
        if (toolMessage(req, "write-shared") === undefined) {
          return sseToolCall(
            "write-shared",
            "write_file",
            { path: "shared-note.md", content: "O4_SHARED_WORKSPACE_SENTINEL" },
            usage,
          );
        }
        return sseFinal("O4_SENTINEL_ANSWER_0", usage);
      }
      if (toolMessage(req, "read-shared") === undefined) {
        return sseToolCall("read-shared", "read_file", { path: "shared-note.md" }, usage);
      }
      return sseFinal("O4_SENTINEL_ANSWER_1", usage);
    };

    const report = await runAcceptanceSuite({
      mode: "live",
      provider: "openai",
      taskIds: ["O4"],
      includeControls: false,
      includeToolScaling: false,
      env: { OPENAI_API_KEY: "test-key" },
      fetchImpl: fetchMock,
      maxSteps: 3,
      keepWorkspaces: true,
    });
    const task = report.tasks[0];
    try {
      expect(requests).toHaveLength(4);
      expect(textOfRole(requests[0]!, "user")).toEqual([prompts[0]]);
      expect(textOfRole(requests[1]!, "user")).toEqual([prompts[0]]);
      expect(textOfRole(requests[2]!, "user")).toEqual([prompts[1]]);
      expect(textOfRole(requests[3]!, "user")).toEqual([prompts[1]]);

      expect(task?.workspaceDir).toBeTruthy();
      expect(readFileSync(join(task!.workspaceDir!, "shared-note.md"), "utf8")).toBe("O4_SHARED_WORKSPACE_SENTINEL");
      const readResult = toolMessage(requests[3]!, "read-shared");
      expect(readResult).toBeDefined();
      expect(messageText(readResult!)).toContain("O4_SHARED_WORKSPACE_SENTINEL");
      for (const req of [requests[2]!, requests[3]!]) {
        const transcript = transcriptText(req);
        expect(transcript).not.toContain(prompts[0]);
        expect(transcript).not.toContain("O4_SENTINEL_ANSWER_0");
      }

      expect(task?.memoryDir).toBeTruthy();
      const logs = [0, 1].map((i) => join(task!.memoryDir!, `session-O4-${i}.jsonl`));
      for (const log of logs) expect(existsSync(log)).toBe(true);
      expect(readFileSync(logs[1]!, "utf8")).not.toContain("O4_SENTINEL_ANSWER_0");
    } finally {
      cleanupTask(task);
    }
  });

  it("supports CLI --provider missing-key honest not-run exit 0 and --require-live exit 1", () => {
    const cleanEnv = { ...process.env };
    delete cleanEnv.OPENAI_API_KEY;

    const okRes = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/acceptance-eval.ts", "--provider", "openai", "--task", "P1", "--json"],
      { cwd: REPO_ROOT, encoding: "utf8", env: cleanEnv },
    );
    expect(okRes.status).toBe(0);
    const parsed = JSON.parse(okRes.stdout) as { notRunSummary?: { reason: string }; tasks: Array<{ status: string }> };
    expect(parsed.notRunSummary?.reason).toBe("missing-api-key");
    expect(parsed.tasks[0]?.status).toBe("not-run");

    const reqRes = spawnSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/acceptance-eval.ts",
        "--provider",
        "openai",
        "--task",
        "P1",
        "--require-live",
        "--json",
      ],
      { cwd: REPO_ROOT, encoding: "utf8", env: cleanEnv },
    );
    expect(reqRes.status).toBe(1);
    expect(existsSync(join(REPO_ROOT, "scripts", "acceptance-eval.ts"))).toBe(true);
  });
});
