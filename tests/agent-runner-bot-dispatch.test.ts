import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { replay } from "../src/events";
import { handleAgentRun, waitForSessionTailWork } from "../src/main/agent-runner";
import { BotTeamRegistry, defaultBotsRegistryPath } from "../src/main/bot-registry";
import { initSettingsStore, setSettings } from "../src/main/settings-handlers";
import { PROVIDER_ENV_KEYS } from "../src/providers/env-keys";

type FetchBody = {
  model?: string;
  tools?: { function: { name: string } }[];
  messages?: { role: string; content: unknown }[];
};

let root: string | undefined;

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function setup(prefix: string, settingsModel = "glm-flash") {
  root = await mkdtemp(join(tmpdir(), prefix));
  const workspace = join(root, "workspace");
  const appData = join(root, "appdata");
  const memoryRoot = join(root, "memory");
  await mkdir(workspace, { recursive: true });
  await mkdir(appData, { recursive: true });
  await mkdir(memoryRoot, { recursive: true });
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("M0A_PROVIDER", "");
  vi.stubEnv("CAIRN_MODEL", "");
  vi.stubEnv("DSH_APPDATA", appData);
  vi.stubEnv("M2D_MEMORY_HOME", memoryRoot);
  vi.stubEnv(PROVIDER_ENV_KEYS.glm, "test-key");
  initSettingsStore(join(root, "settings.json"));
  await setSettings({ provider: "glm", model: settingsModel, autoMemory: false });
  const requests: FetchBody[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response(
      'data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1000000,"completion_tokens":1000000}}\n\ndata: [DONE]\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  }));
  return {
    root,
    workspace,
    appData,
    memoryRoot,
    registry: new BotTeamRegistry(defaultBotsRegistryPath(appData)),
    requests,
  };
}

it("runtime：@BotName 派发按 body 运行、锁模型、摘工具、写唯一 origin 并累计花费", async () => {
  const env = await setup("cairn-agent-bot-dispatch-");
  const bot = await env.registry.upsertBot({
    id: "coder-1",
    name: "Coder",
    handle: "Coder",
    role: "implement",
    model: "glm-standard",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
    budgetUsd: 100,
  });
  const logPath = join(env.root!, "session.jsonl");
  const result = await handleAgentRun(
    { message: "@Coder 检查 src 目录", mode: "auto", requestId: "req-runtime-1" },
    { workspace: env.workspace, logPath },
  );
  await waitForSessionTailWork(logPath);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(env.requests).toHaveLength(1);
  const body = env.requests[0]!;
  // modelLock（glm-standard → 调用名 glm-5.2）覆盖设置里的 glm-flash 档。
  expect(body.model).toBe("glm-5.2");
  const toolNames = (body.tools ?? []).map((t) => t.function.name);
  expect(toolNames).toContain("read_file");
  expect(toolNames).not.toContain("write_file");
  expect(toolNames).not.toContain("run_shell");
  expect(JSON.stringify(body.messages)).toContain("检查 src 目录");
  expect(JSON.stringify(body.messages)).toContain("角色：implement");
  expect(JSON.stringify(body.messages)).not.toContain("@Coder 检查 src 目录");

  const events = await replay(logPath);
  const userEvents = events.filter((e) => e.type === "user_message");
  expect(userEvents).toHaveLength(1);
  expect(userEvents[0]).toMatchObject({
    type: "user_message",
    content: "检查 src 目录",
    origin: { kind: "bot_dispatch", requestId: "req-runtime-1", botId: bot.id, handle: "Coder" },
  });

  const spend = JSON.parse(await readFile(join(env.appData, "bot-spend.json"), "utf8")) as {
    version: number;
    spent: Record<string, number>;
  };
  expect(spend.version).toBe(1);
  expect(spend.spent[`bot:${bot.id}`]).toBeGreaterThan(0);
});

it("runtime：中文句柄 @页面助手 派发并注入该 Bot 的记忆", async () => {
  const env = await setup("cairn-agent-bot-zh-");
  const bot = await env.registry.upsertBot({
    id: "page-helper",
    name: "页面助手",
    role: "research",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
    memoryNamespace: "page-ns",
  });
  expect(bot.handle).toBe("页面助手");
  await mkdir(join(env.memoryRoot, "bots", "page-ns"), { recursive: true });
  await writeFile(join(env.memoryRoot, "bots", "page-ns", "MEMORY.md"), "- ZH_BOT_MEMORY_CANARY 只在页面助手作用域\n", "utf8");
  await writeFile(join(env.memoryRoot, "MEMORY.md"), "- GLOBAL_MEMORY_CANARY 不应进 Bot 上下文\n", "utf8");

  const logPath = join(env.root!, "zh-session.jsonl");
  const result = await handleAgentRun(
    { message: "@页面助手 改标题", mode: "auto", requestId: "req-zh-1" },
    { workspace: env.workspace, logPath },
  );
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(env.requests).toHaveLength(1);
  const all = JSON.stringify(env.requests[0]!.messages);
  expect(all).toContain("改标题");
  expect(all).toContain("ZH_BOT_MEMORY_CANARY");
  expect(all).not.toContain("GLOBAL_MEMORY_CANARY");
  const events = await replay(logPath);
  const userEvents = events.filter((e) => e.type === "user_message");
  expect(userEvents[0]).toMatchObject({
    type: "user_message",
    origin: { kind: "bot_dispatch", requestId: "req-zh-1", botId: bot.id, handle: "页面助手" },
  });
});

it("runtime：记忆根按 Bot namespace 隔离，全局层 canary 不泄漏", async () => {
  const env = await setup("cairn-agent-bot-memory-");
  await env.registry.upsertBot({
    id: "mem-bot",
    name: "MemBot",
    handle: "MemBot",
    role: "research",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
    memoryNamespace: "mem-ns",
  });
  await mkdir(join(env.memoryRoot, "bots", "mem-ns"), { recursive: true });
  await writeFile(join(env.memoryRoot, "bots", "mem-ns", "MEMORY.md"), "- BOT_MEMORY_CANARY 只在 Bot 作用域\n", "utf8");
  await writeFile(join(env.memoryRoot, "MEMORY.md"), "- GLOBAL_MEMORY_CANARY 不应进 Bot 上下文\n", "utf8");

  const logPath = join(env.root!, "memory-session.jsonl");
  const result = await handleAgentRun(
    { message: "@MemBot 回忆一下", mode: "auto", requestId: "req-mem-1" },
    { workspace: env.workspace, logPath },
  );
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(env.requests).toHaveLength(1);
  const all = JSON.stringify(env.requests[0]!.messages);
  expect(all).toContain("BOT_MEMORY_CANARY");
  expect(all).not.toContain("GLOBAL_MEMORY_CANARY");
});

it("runtime：同 requestId 顺序重放与并发重复派发都只执行一次", async () => {
  const env = await setup("cairn-agent-bot-dedupe-");
  await env.registry.upsertBot({
    id: "dup-bot",
    name: "DupBot",
    handle: "DupBot",
    role: "implement",
    allowedProjects: [env.workspace],
    allowedTools: ["*"],
  });
  const logPath = join(env.root!, "dedupe-session.jsonl");
  const first = await handleAgentRun(
    { message: "@DupBot 做一次", mode: "auto", requestId: "req-dedupe-1" },
    { workspace: env.workspace, logPath },
  );
  expect(first, JSON.stringify(first)).toMatchObject({ ok: true });
  expect(env.requests).toHaveLength(1);

  const second = await handleAgentRun(
    { message: "@DupBot 做一次", mode: "auto", requestId: "req-dedupe-1" },
    { workspace: env.workspace, logPath },
  );
  expect(second).toMatchObject({ ok: true, deduplicated: true, notStarted: true });
  expect(env.requests).toHaveLength(1);

  const concurrentLog = join(env.root!, "concurrent-session.jsonl");
  const [a, b] = await Promise.all([
    handleAgentRun(
      { message: "@DupBot 并发一次", mode: "auto", requestId: "req-dedupe-concurrent" },
      { workspace: env.workspace, logPath: concurrentLog },
    ),
    handleAgentRun(
      { message: "@DupBot 并发一次", mode: "auto", requestId: "req-dedupe-concurrent" },
      { workspace: env.workspace, logPath: concurrentLog },
    ),
  ]);
  expect(a, JSON.stringify(a)).toMatchObject({ ok: true });
  expect(b, JSON.stringify(b)).toMatchObject({ ok: true });
  const deduped = [a, b].filter((result) => result.deduplicated === true);
  expect(deduped, JSON.stringify({ a, b })).toHaveLength(1);
  expect(deduped[0]).toMatchObject({ ok: true, deduplicated: true, notStarted: true });
  expect(env.requests).toHaveLength(2);
  const concurrentUsers = (await replay(concurrentLog)).filter((e) => e.type === "user_message");
  expect(concurrentUsers).toHaveLength(1);
});

it("runtime：暂停立即 fail-closed、写 paused 审计 origin、恢复后新 requestId 正常执行", async () => {
  const env = await setup("cairn-agent-bot-paused-");
  const bot = await env.registry.upsertBot({
    id: "paused-bot",
    name: "PausedBot",
    handle: "PausedBot",
    role: "implement",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
    paused: true,
  });
  const logPath = join(env.root!, "paused-session.jsonl");
  const blocked = await handleAgentRun(
    { message: "@PausedBot 不该跑", mode: "auto", requestId: "req-paused-1" },
    { workspace: env.workspace, logPath },
  );
  expect(blocked).toMatchObject({ ok: false, notStarted: true });
  expect(blocked.error).toContain("已暂停");
  expect(env.requests).toHaveLength(0);
  const pausedEvents = await replay(logPath);
  expect(pausedEvents).toHaveLength(1);
  expect(pausedEvents[0]).toMatchObject({
    type: "user_message",
    origin: { kind: "bot_dispatch", requestId: "req-paused-1", botId: bot.id, paused: true },
  });

  await env.registry.setBotPaused(bot.id, false);
  const resumed = await handleAgentRun(
    { message: "@PausedBot 恢复后跑", mode: "auto", requestId: "req-paused-2" },
    { workspace: env.workspace, logPath },
  );
  expect(resumed, JSON.stringify(resumed)).toMatchObject({ ok: true });
  expect(env.requests).toHaveLength(1);
});

it("runtime：预算耗尽与非法 modelLock 都在拨号前 fail-closed", async () => {
  const env = await setup("cairn-agent-bot-budget-");
  const overBudget = await env.registry.upsertBot({
    id: "budget-bot",
    name: "BudgetBot",
    handle: "BudgetBot",
    role: "implement",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
    budgetUsd: 5,
  });
  await writeFile(
    join(env.appData, "bot-spend.json"),
    JSON.stringify({ version: 1, spent: { [`bot:${overBudget.id}`]: 5 } }) + "\n",
    "utf8",
  );
  const budgetLog = join(env.root!, "budget-session.jsonl");
  const budgetResult = await handleAgentRun(
    { message: "@BudgetBot 再干点活", mode: "auto", requestId: "req-budget-1" },
    { workspace: env.workspace, logPath: budgetLog },
  );
  expect(budgetResult).toMatchObject({ ok: false, notStarted: true });
  expect(budgetResult.error).toContain("预算已用尽");

  await env.registry.upsertBot({
    id: "bad-lock-bot",
    name: "BadLockBot",
    handle: "BadLockBot",
    role: "implement",
    model: "not-a-registered-model",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
  });
  const lockResult = await handleAgentRun(
    { message: "@BadLockBot 跑一下", mode: "auto", requestId: "req-bad-lock-1" },
    { workspace: env.workspace, logPath: join(env.root!, "lock-session.jsonl") },
  );
  expect(lockResult).toMatchObject({ ok: false, notStarted: true });
  expect(lockResult.error).toContain("modelLock 未登记的模型");
  expect(env.requests).toHaveLength(0);
});

it("runtime：@TeamName 派发落到 leadBot，并记录 teamId 与 team 花费账", async () => {
  const env = await setup("cairn-agent-bot-team-");
  const lead = await env.registry.upsertBot({
    id: "team-lead",
    name: "TeamLead",
    handle: "TeamLead",
    role: "lead",
    model: "glm-standard",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
    budgetUsd: 100,
  });
  const member = await env.registry.upsertBot({
    id: "team-member",
    name: "TeamMember",
    handle: "TeamMember",
    role: "review",
    allowedProjects: [env.workspace],
    allowedTools: ["read_file"],
  });
  const team = await env.registry.upsertTeam({
    id: "team-1",
    name: "Alpha Team",
    handle: "AlphaTeam",
    leadBotId: lead.id,
    memberBotIds: [lead.id, member.id],
    budgetUsd: 100,
  });
  const logPath = join(env.root!, "team-session.jsonl");
  const result = await handleAgentRun(
    { message: "@AlphaTeam 出方案", mode: "auto", requestId: "req-team-1" },
    { workspace: env.workspace, logPath },
  );
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(env.requests).toHaveLength(1);
  const userEvent = (await replay(logPath)).find((e) => e.type === "user_message");
  expect(userEvent).toMatchObject({
    type: "user_message",
    content: "出方案",
    origin: { kind: "bot_dispatch", requestId: "req-team-1", botId: lead.id, teamId: team.id, handle: "AlphaTeam" },
  });
  expect(JSON.stringify(env.requests[0]!.messages)).toContain("Alpha Team");
  expect(JSON.stringify(env.requests[0]!.messages)).toContain("TeamMember");
  const spend = JSON.parse(await readFile(join(env.appData, "bot-spend.json"), "utf8")) as {
    spent: Record<string, number>;
  };
  expect(spend.spent[`bot:${lead.id}`]).toBeGreaterThan(0);
  expect(spend.spent[`team:${team.id}`]).toBeGreaterThan(0);
});

it("runtime：Bot 的 allowedTools 限制同样约束 worker 工具面（不能借 spawn_agent 越权读文件）", async () => {
  const env = await setup("cairn-agent-bot-worker-tools-");
  await env.registry.upsertBot({
    id: "tight-bot",
    name: "TightBot",
    handle: "Tight",
    role: "research",
    allowedProjects: [env.workspace],
    allowedTools: ["spawn_agent", "grep"],
    budgetUsd: 100,
  });
  const mainScript = join(env.root!, "main.jsonl");
  await writeFile(
    mainScript,
    [
      { type: "tool_call", id: "sp-1", name: "spawn_agent", args: { mode: "read", task: "读取 README.md", model: "read-worker.jsonl" } },
      { type: "assistant_message", content: "已派 worker。" },
    ].map((o) => JSON.stringify(o)).join("\n") + "\n",
    "utf8",
  );
  vi.stubEnv("M3A_MAIN_SCRIPT", mainScript);
  vi.stubEnv("M3A_AGENTS_DEMO", "1");
  const logPath = join(env.root!, "worker-tools-session.jsonl");
  const result = await handleAgentRun(
    { message: "@Tight 调研", mode: "auto", requestId: "req-worker-tools-1" },
    { workspace: env.workspace, logPath, unattended: true },
  );
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  const deadline = Date.now() + 30_000;
  let rejected: unknown;
  while (Date.now() < deadline) {
    const events = await replay(logPath);
    rejected = events.find(
      (e) =>
        e.type === "tool_result" &&
        (e as { output?: string }).output?.includes("read_file 不在本会话工具表"),
    );
    if (rejected !== undefined) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(rejected, JSON.stringify(await replay(logPath))).toBeDefined();
  expect((rejected as { ok?: boolean }).ok).toBe(false);
});
