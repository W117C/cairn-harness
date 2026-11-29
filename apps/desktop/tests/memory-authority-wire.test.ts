import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { appendTopic } from "../../../src/agent/memory/store";
import { memberMemoryDir } from "../../../src/agent/memory/scope";
import { closeAllEventLogs, createEventLog } from "../../../src/events";
import { waitForSessionTailWork } from "../../../src/main/agent-runner";
import { pathOf } from "../../../src/main/sessions";
import { createKernelHost, type KernelHost } from "../src/main/kernel-host";
import { appendTeamPatch, memberLifecyclePatch, teamLogPath } from "../src/main/team-store";

const QUERY = "alpha member wire canary";
const CANARY = QUERY + " MEMBER_HOST_WIRE_CANARY";
const roots: string[] = [];
const hosts: KernelHost[] = [];
let server: Server | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(hosts.splice(0).map((host) => host.orchestrationClose()));
  await closeAllEventLogs();
  if (server !== undefined) {
    await new Promise<void>((resolve, reject) => server!.close((error) => error ? reject(error) : resolve()));
    server = undefined;
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function captureServer(): Promise<{ url: string; requests: Record<string, unknown>[] }> {
  const requests: Record<string, unknown>[] = [];
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    requests.push(JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>);
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(
      'data: {"choices":[{"delta":{"content":"TASK_COMPLETED"},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}}\n\n' +
      "data: [DONE]\n\n",
    );
  });
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => {
      server!.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("capture server has no TCP address");
  return { url: `http://127.0.0.1:${String(address.port)}/v1`, requests };
}

describe("real kernel-host memory identity to provider wire", () => {
  test("member canary reaches the wire through the real runner while anonymous wire stays clean", async () => {
    const root = await mkdtemp(join(tmpdir(), "memory-host-wire-"));
    roots.push(root);
    const workspace = join(root, "workspace");
    const userData = join(root, "userData");
    const memoryHome = join(root, "memory");
    await Promise.all([workspace, userData, memoryHome].map((dir) => mkdir(dir, { recursive: true })));
    vi.stubEnv("M2D_MEMORY_HOME", memoryHome);
    vi.stubEnv("M0A_PROVIDER", "openai");
    vi.stubEnv("M3A_MAIN_SCRIPT", "");
    vi.stubEnv("OPENAI_API_KEY", "sk-test-local-capture");

    const patch = memberLifecyclePatch({ id: "m1", mode: "create", fields: { name: "M", role: "R" } });
    await appendTeamPatch(teamLogPath(userData), patch);
    await appendTopic(
      memberMemoryDir(memoryHome, "m1", patch["member.m1.memoryGeneration"]),
      "wire",
      "user",
      CANARY,
      new Date().toISOString(),
    );

    const capture = await captureServer();
    vi.stubEnv("OPENAI_BASE_URL", capture.url);
    const host = createKernelHost({
      workspaces: [workspace],
      activeWorkspace: workspace,
      userDataDir: userData,
      outbox: () => {},
    });
    hosts.push(host);

    const memberSession = await host.createSession();
    const memberLogPath = pathOf(join(workspace, ".agent", "sessions"), memberSession.id);
    const memberLog = createEventLog(memberLogPath);
    await memberLog.append({ type: "session_meta_update", patch: { member: "m1" } });
    await memberLog.close?.();
    const memberResult = await host.run({ message: QUERY, mode: "read-only", sessionId: memberSession.id });
    await waitForSessionTailWork(memberLogPath);
    expect(memberResult.ok, memberResult.error).toBe(true);

    const anonymousSession = await host.createSession();
    const anonymousLogPath = pathOf(join(workspace, ".agent", "sessions"), anonymousSession.id);
    const anonymousResult = await host.run({ message: QUERY, mode: "read-only", sessionId: anonymousSession.id });
    await waitForSessionTailWork(anonymousLogPath);
    expect(anonymousResult.ok, anonymousResult.error).toBe(true);

    expect(capture.requests.length).toBeGreaterThanOrEqual(2);
    const memberWire = JSON.stringify(capture.requests[0]);
    const anonymousWire = JSON.stringify(capture.requests[1]);
    expect(memberWire).toContain("MEMBER_HOST_WIRE_CANARY");
    expect(anonymousWire).not.toContain("MEMBER_HOST_WIRE_CANARY");
  });
});
