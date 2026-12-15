import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { handleAgentRun, waitForSessionTailWork } from "../src/main/agent-runner";
import { initSettingsStore, setSettings } from "../src/main/settings-handlers";
import { PROVIDER_ENV_KEYS } from "../src/providers/env-keys";

let root: string | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  if (root) await rm(root, { recursive: true, force: true });
});

it("main and session-end requests keep the same personalized system prefix", async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-prompt-continuity-"));
  // 用户级 agents（~/.dsh/agents、~/.claude/agents）经 homedir() 进系统提示：桩到本用例的空根，
  // 前缀比较不看真人目录（USERPROFILE 是 Windows 上 homedir() 的取值键）。
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  vi.stubEnv("M0A_PROVIDER", "");
  vi.stubEnv("CAIRN_MODEL", "");
  vi.stubEnv("M2D_MEMORY_HOME", join(root, "memory"));
  vi.stubEnv(PROVIDER_ENV_KEYS.glm, "test-key");
  initSettingsStore(join(root, "settings.json"));
  await setSettings({ provider: "glm", model: "glm-standard", autoMemory: true, customInstructions: "用简体中文解释，保留用户未提交的修改。" });
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response('data: {"choices":[{"delta":{"content":"无"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n', {
      headers: { "content-type": "text/event-stream" },
    });
  }));

  const logPath = join(root, "session.jsonl");
  const result = await handleAgentRun({ message: "检查现状，记住我的反馈。", mode: "auto" }, { workspace, logPath });
  await waitForSessionTailWork(logPath);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(requests).toHaveLength(2);
  const systems = requests.map((request) => request.messages.filter((message) => message.role === "system"));
  expect(systems[0]).not.toHaveLength(0);
  expect(JSON.stringify(systems[0])).toContain("用简体中文解释，保留用户未提交的修改。");
  expect(systems[1]).toEqual(systems[0]);
  expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain("会话结束沉淀检查");
});

/* 用户级角色（~/.claude/agents/*.md）经 PluginRuntime.routingList() 拼进 skillsRouting，
   只挂在主轮 provider 的 `plugins` 选项上 ⇒ 主轮 system 带 `user:demo` 路由行、沉淀轮不带，
   「personalized system prefix」分叉、沉淀轮的前缀缓存必然落空。沉淀轮必须与主轮共用同一份
   plugins 注入面（不是把角色行从主轮砍掉）。 */
it("user-level agent role appears in both main and session-end system prefixes", async () => {
  root = await mkdtemp(join(tmpdir(), "cairn-prompt-continuity-user-role-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  const agentsDir = join(root, ".claude", "agents");
  await mkdir(agentsDir, { recursive: true });
  await writeFile(join(agentsDir, "demo.md"), "---\nname: demo\ndescription: Demo role\n---\nDemo role body.\n", "utf8");
  const workspace = join(root, "workspace");
  await mkdir(workspace);
  vi.stubEnv("M0A_PROVIDER", "");
  vi.stubEnv("CAIRN_MODEL", "");
  vi.stubEnv("M2D_MEMORY_HOME", join(root, "memory"));
  vi.stubEnv(PROVIDER_ENV_KEYS.glm, "test-key");
  initSettingsStore(join(root, "settings.json"));
  await setSettings({ provider: "glm", model: "glm-standard", autoMemory: true, customInstructions: "用简体中文解释。" });
  const requests: { messages: { role: string; content: unknown }[] }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    return new Response('data: {"choices":[{"delta":{"content":"无"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":1}}\n\ndata: [DONE]\n\n', {
      headers: { "content-type": "text/event-stream" },
    });
  }));

  const logPath = join(root, "session.jsonl");
  const result = await handleAgentRun({ message: "检查现状，记住我的反馈。", mode: "auto" }, { workspace, logPath });
  await waitForSessionTailWork(logPath);
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  expect(requests).toHaveLength(2);
  const systems = requests.map((request) => request.messages.filter((message) => message.role === "system"));
  expect(JSON.stringify(systems[0])).toContain("user:demo");
  expect(JSON.stringify(systems[1])).toContain("user:demo");
  expect(systems[1]).toEqual(systems[0]);
});
