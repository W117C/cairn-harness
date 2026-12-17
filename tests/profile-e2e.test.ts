// 内核档位的真实 HTTP/SSE 端到端判卷：不 mock `runAgent`，只把 OpenAI 兼容端点换成本地服务器。
//
// 为什么还要这一条（已有 `kernel-thinking-wiring` 截 fetch）：那条只验装配层；这里验
// 「CLI/IPC 入口 → loop → 两次请求 → 工具执行 → 收束 → 运行时面」的整条链。三档各跑一次，
// 判请求体里的思考档、工具面宽窄、档位参数与日志印章是否同源。
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAgentRun, initSessionsDir, initSettingsStore } from "../src/main/agent-runner";
import { resolveMainModel } from "../src/main/provider-runtime";
import { replay, type AgentEvent } from "../src/events";
import { runtimeFaceFromEvents } from "../src/agent/runtime-face";
import { KERNEL_PROFILES, type KernelProfileId } from "../src/agent/kernel-profile";
import type { ThinkingEffort } from "../src/providers/capabilities";

interface WireBody {
  model?: string;
  stream?: boolean;
  reasoning_effort?: string;
  thinking?: { type?: string };
  tools?: { function?: { name?: string } }[];
  messages?: { role?: string }[];
}

const SSE = (value: unknown): string => "data: " + JSON.stringify(value) + "\n\n";
const DONE = "data: [DONE]\n\n";

let dir = "";
let appData = "";
let server: ReturnType<typeof createServer> | null = null;
let bodies: WireBody[] = [];
let seq = 0;

async function listen(): Promise<string> {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as WireBody;
      bodies.push(body);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const hasToolResult = (body.messages ?? []).some((m) => m.role === "tool");
      if (!hasToolResult) {
        res.write(SSE({
          id: "local-1",
          choices: [{
            // DeepSeek 思考 + 工具的真实线上形状：assistant 消息必须带 reasoning_content，
            // 下一轮请求要原样回传；少了它产品会 fail-loud（这是正确的防串味守卫）。
            delta: {
              reasoning_content: "先读取 notes.txt，再回答数字。",
              tool_calls: [{ index: 0, id: "call-read", type: "function", function: { name: "read_file", arguments: '{"path":"notes.txt"}' } }],
            },
            finish_reason: null,
          }],
        }));
        res.write(SSE({ id: "local-1", choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 10, completion_tokens: 4 } }));
      } else {
        res.write(SSE({ id: "local-2", choices: [{ delta: { content: "42" }, finish_reason: "stop" }], usage: { prompt_tokens: 20, completion_tokens: 1 } }));
      }
      res.end(DONE);
    });
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const port = (server!.address() as AddressInfo).port;
  return `http://127.0.0.1:${String(port)}/v1`;
}

async function runProfile(
  profile: KernelProfileId | null,
  extra: { quality?: boolean; thinking?: ThinkingEffort } = {},
): Promise<AgentEvent[]> {
  // DeepSeek 的档位行在模型表里声明了 reasoningEfforts（low/high/max），所以「deep 的 high
  // 真的进请求体」才有可判的能力前提；OpenAI 默认行没有思考档自述，深档会被按能力夹掉。
  const selection = resolveMainModel({ forcedKind: "deepseek", configuredKind: "deepseek", settingsModel: "deepseek-flash" });
  const logPath = join(dir, `profile-${profile}-${String(seq++)}.jsonl`);
  const res = await handleAgentRun(
    {
      message: "读取 notes.txt，只回答文件里的数字；不要修改任何文件。",
      mode: "auto",
      ...(extra.thinking !== undefined ? { thinking: extra.thinking } : {}),
    },
    {
      workspace: dir,
      logPath,
      sessionId: `profile-${profile}-${String(seq)}`,
      unattended: true,
      trustedRepo: true,
      modelSelection: selection,
      ...(profile !== null ? { kernelProfile: profile } : {}),
      ...(extra.quality === true ? { quality: true } : {}),
    },
  );
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return await replay(logPath);
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "profile-e2e-"));
  appData = await mkdtemp(join(tmpdir(), "profile-e2e-appdata-"));
  await writeFile(join(dir, "notes.txt"), "The answer is 42.\n", "utf8");
  const baseURL = await listen();
  vi.stubEnv("DEEPSEEK_API_KEY", "offline-test-key");
  vi.stubEnv("DEEPSEEK_ENDPOINT", baseURL + "/chat/completions");
  vi.stubEnv("M1E_SAFE_MODE", "off");
  vi.stubEnv("DSH_APPDATA", appData);
  vi.stubEnv("M2E_USER_PLUGINS", join(dir, "plugins"));
  vi.stubEnv("M2E_LOOSE_SKILLS", join(dir, "skills"));
  vi.stubEnv("M2E_PLUGIN_DATA", join(dir, "plugin-data"));
  // 信任表必须放在项目控制目录之外：放在工作区里等于让项目给自己签发信任，会被 fail-loud 拒载。
  vi.stubEnv("M2E_TRUST_FILE", join(appData, "trust.json"));
  initSettingsStore(join(dir, "settings.json"));
  initSessionsDir(join(dir, "sessions"));
  bodies = [];
});

afterEach(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()) ?? resolve());
  server = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all([dir, appData].map((p) => rm(p, { recursive: true, force: true })));
});

describe("三档真实 HTTP/SSE 端到端", () => {
  it("lean：7 把只读工具、low 思考、16 步；请求体与运行时面同源", async () => {
    const events = await runProfile("lean");
    expect(bodies).toHaveLength(2);
    const first = bodies[0]!;
    const names = (first.tools ?? []).map((t) => t.function?.name ?? "");
    expect(names).toContain("read_file");
    expect(names).not.toContain("write_file");
    expect(names.length).toBeLessThanOrEqual(10);
    expect(first.reasoning_effort).toBe("low");
    const face = runtimeFaceFromEvents(events);
    expect(face.kind).toBe("ok");
    if (face.kind === "ok") {
      expect(face.face.settings.kernelProfile).toBe("lean");
      expect(face.face.settings.kernelMaxSteps).toBe(String(KERNEL_PROFILES.lean.maxSteps));
      expect(face.face.settings.kernelThinking).toBe("low");
      expect(face.face.kernelReason).toBe("explicit");
      // 面清单按装配顺序记，请求体里的 tools 数组另一序；判同一集合，不押排列。
      expect([...face.face.toolNames].sort()).toEqual([...names].sort());
      // 新日志把「本轮没有模块包」记成空清单（与旧日志「没记」分得开）。
      expect(face.face.bundles).toEqual([]);
      expect(face.face.bundleFace).toMatch(/^[0-9a-f]{16}$/u);
      // 系统附加提示：这轮没有自进化/内容包/hooks 注记 ⇒ 记 0 字（旧日志是「没记」，不是 0）。
      expect(face.face.promptExtras?.chars).toBe(0);
      expect(face.face.promptExtras?.sha256).toMatch(/^[0-9a-f]{16}$/u);
    }
  });

  it("standard：全量工具面、50 步、压缩线与产品缺省同源；不把 deep 的 high 写进请求", async () => {
    const events = await runProfile("standard");
    expect(bodies).toHaveLength(2);
    const first = bodies[0]!;
    const names = (first.tools ?? []).map((t) => t.function?.name ?? "");
    expect(names).toContain("write_file");
    expect(names.length).toBeGreaterThan(10);
    expect(first.reasoning_effort).not.toBe("high");
    const face = runtimeFaceFromEvents(events);
    if (face.kind === "ok") {
      expect(face.face.settings.kernelProfile).toBe("standard");
      expect(face.face.settings.kernelMaxSteps).toBe(String(KERNEL_PROFILES.standard.maxSteps));
      // 面记的是实际生效线（=产品缺省），不是档位表里那句过期的 0.9。
      expect(face.face.settings.kernelCompactionRatio).toBe(String(KERNEL_PROFILES.standard.compactionRatio));
      expect(face.face.kernelReason).toBe("explicit");
    } else {
      expect(face.kind).toBe("ok");
    }
  });

  it("deep：high 思考、120 步、两个返修开、压缩线 0.7；请求体确实带 reasoning_effort", async () => {
    const events = await runProfile("deep");
    expect(bodies).toHaveLength(2);
    const first = bodies[0]!;
    expect(first.reasoning_effort).toBe("high");
    expect((first.tools ?? []).length).toBeGreaterThan(10);
    const face = runtimeFaceFromEvents(events);
    if (face.kind === "ok") {
      expect(face.face.settings.kernelProfile).toBe("deep");
      expect(face.face.settings.kernelMaxSteps).toBe(String(KERNEL_PROFILES.deep.maxSteps));
      expect(face.face.settings.kernelThinking).toBe("high");
      // 设置缺省 autoVerify = true ⇒ 验证返修真的生效，面记 true 与 loop 收到的一致。
      expect(face.face.settings.kernelAutoVerifyRepair).toBe("true");
      expect(face.face.settings.kernelDeliveryRepair).toBe("true");
      expect(face.face.settings.kernelCompactionRatio).toBe(String(KERNEL_PROFILES.deep.compactionRatio));
    } else {
      expect(face.kind).toBe("ok");
    }
  });

  it("用户显式思考档压过档位：deep + low ⇒ 请求体 low，面同时记下档位表 high 与显式 low", async () => {
    const events = await runProfile("deep", { thinking: "low" });
    expect(bodies).toHaveLength(2);
    // 请求体听用户的：档位表的 high 不得盖过用户显式给的 low。
    expect(bodies[0]!.reasoning_effort).toBe("low");
    const face = runtimeFaceFromEvents(events);
    expect(face.kind).toBe("ok");
    if (face.kind === "ok") {
      // 档位表原文与显式档各记一格：回放能回答「用户关掉/调低了思考」，不会读成 deep 的 high。
      expect(face.face.settings.kernelThinking).toBe("high");
      expect(face.face.settings.thinkingExplicit).toBe("low");
    }
  });

  it("用户显式关掉思考压过档位：deep + off ⇒ 请求体不带 reasoning_effort，面记显式 off", async () => {
    const events = await runProfile("deep", { thinking: "off" });
    expect(bodies).toHaveLength(2);
    // 显式 off 不能被 deep 档位的 high 重新打开（「用户说过」优先级最高）。
    expect(bodies[0]!.reasoning_effort).toBeUndefined();
    const face = runtimeFaceFromEvents(events);
    expect(face.kind).toBe("ok");
    if (face.kind === "ok") {
      expect(face.face.settings.kernelThinking).toBe("high");
      expect(face.face.settings.thinkingExplicit).toBe("off");
    }
  });

  it("模块包账本读不动 ⇒ 面不写 bundles（未记录 ≠ 没有包），本轮照常跑", async () => {
    await mkdir(join(dir, "modules"), { recursive: true });
    await writeFile(join(dir, "modules", "registry.jsonl"), "{ not json\n", "utf8");
    const events = await runProfile("standard");
    const face = runtimeFaceFromEvents(events);
    expect(face.kind).toBe("ok");
    if (face.kind === "ok") {
      expect(face.face.bundles).toBeUndefined();
      expect(face.face.bundleFace).toBeUndefined();
      expect(face.face.toolNames).toContain("read_file");
      expect(face.face.settings.kernelProfile).toBe("standard");
    }
  });

  it("deep + 显式关掉 autoVerify ⇒ 面记验证返修 false（档位不能伪造花钱闸已开）", async () => {
    // 缺省 autoVerify 是 true；这里显式写 false，模拟「用户关掉了收束闸」。
    // deep 档只能加「红了再修」，不能把「真跑 lint/test」这道花钱闸偷偷打开。
    await writeFile(join(dir, "settings.json"), JSON.stringify({ provider: "deepseek", safeMode: "off", autoVerify: false }), "utf8");
    const events = await runProfile("deep");
    const face = runtimeFaceFromEvents(events);
    expect(face.kind).toBe("ok");
    if (face.kind === "ok") {
      expect(face.face.settings.autoVerify).toBe("false");
      expect(face.face.settings.kernelAutoVerifyRepair).toBe("false");
      // 交付返修不套 autoVerify 前置，仍然生效。
      expect(face.face.settings.kernelDeliveryRepair).toBe("true");
    }
  });

  it("--quality 走生产入口 ⇒ 面记质量模式（换工具面/强制绿验必须可回放）", async () => {
    // 不给 --profile：质量档应当**自己**选到 deep，依据记 quality（不是 explicit）。
    const events = await runProfile(null, { quality: true });
    const wireNames = (bodies[0]?.tools ?? []).map((t) => t.function?.name ?? "");
    const face = runtimeFaceFromEvents(events);
    expect(face.kind).toBe("ok");
    if (face.kind === "ok") {
      expect(face.face.settings.quality).toBe("true");
      expect(face.face.kernelReason).toBe("quality");
      // 质量档的思考档逐请求变（规划/返修 high、执行 low）：面记「分阶段」，不记一个静态 high。
      expect(face.face.settings.kernelThinking).toBe("staged");
      // 质量档的最小工具面：不是全量工具表
      expect(face.face.toolNames.length).toBeLessThan(35);
      // 面里记的必须是**模型真收到**的那份（否则回放读到的是一张假的全量面）。
      expect([...face.face.toolNames].sort()).toEqual([...wireNames].sort());
      // 质量档会往系统提示词拼环境事实/笔记 ⇒ 系统附加提示非空，且只记字数与指纹。
      expect(face.face.promptExtras?.chars ?? 0).toBeGreaterThan(0);
      expect(face.face.promptExtras?.sha256).toMatch(/^[0-9a-f]{16}$/u);
    }
  });
});
