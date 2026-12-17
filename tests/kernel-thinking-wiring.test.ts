// 内核档位的思考档**真的到了请求体**（2026-12-17）。
//
// 缺陷原形（本轮实测）：`deep` 档在运行时面里记着 `kernelThinking: "high"`，但请求体里一个
// `reasoning_effort` 都没有。根因是装配条件写的是 `sessionOptions.thinking === undefined`，
// 而 `handleAgentRun` 总会把「用户值 ?? 模型缺省」填进 `thinking` ⇒ 条件恒假，档位静默作废。
// 这条测试走真实 `createProvider` + 假 fetch 截请求体，不看日志、不看源码文本：
// 判的就是「发出去的那个字节」。
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clampKernelThinking } from "../src/main/agent-runner";
import { createProvider } from "../src/main/provider-assembly";
import { resolveMainModel } from "../src/main/provider-runtime";
import { createEventLog } from "../src/events";

const dirs: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

/** 跑一轮真实装配，返回模型请求体（假 fetch 截获）。 */
async function bodyOf(opts: {
  kernelThinking?: "low" | "high";
  thinking?: "low" | "high";
  thinkingExplicit?: boolean;
}): Promise<Record<string, unknown>> {
  const dir = await mkdtemp(join(tmpdir(), "kernel-thinking-"));
  dirs.push(dir);
  const logPath = join(dir, "session.jsonl");
  const log = createEventLog(logPath);
  await log.append({ type: "user_message", content: "hi" });
  await log.close?.();

  vi.stubEnv("DEEPSEEK_API_KEY", "offline-test-key");
  const bodies: Record<string, unknown>[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init: unknown) => {
    bodies.push(JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>);
    return new Response('data: {"choices":[{"delta":{"content":"好"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }));

  const selection = resolveMainModel({ forcedKind: "deepseek", configuredKind: "deepseek", settingsModel: "deepseek-flash" });
  const provider = createProvider("hi", undefined, selection, {
    logPath,
    workspace: dir,
    emit: async () => { /* 事件落盘不是本判据 */ },
    requestFace: () => ({ tools: [], note: "" }),
    ...(opts.thinking !== undefined ? { thinking: opts.thinking } : {}),
    ...(opts.kernelThinking !== undefined ? { kernelThinking: opts.kernelThinking } : {}),
    ...(opts.thinkingExplicit !== undefined ? { thinkingExplicit: opts.thinkingExplicit } : {}),
  });
  for await (const _ of provider.stream([], [])) { /* drain */ }
  expect(bodies.length, "没有发出请求").toBeGreaterThan(0);
  return bodies[0]!;
}

describe("内核档位的思考档到达请求体", () => {
  it("没有用户显式档时：deep 档的 high 真的写进 reasoning_effort", async () => {
    const body = await bodyOf({ kernelThinking: "high", thinking: "low", thinkingExplicit: false });
    // thinking=low 是「模型缺省」而不是用户选择 ⇒ 档位应当压过它。
    expect(body.reasoning_effort).toBe("high");
    expect(body.thinking).toEqual({ type: "enabled" });
  });

  it("用户显式给了档：用户值优先，档位不许覆盖", async () => {
    const body = await bodyOf({ kernelThinking: "high", thinking: "low", thinkingExplicit: true });
    expect(body.reasoning_effort).toBe("low");
  });

  it("缺省行为不变：没有档位时仍走 thinking（逐字旧行为）", async () => {
    const body = await bodyOf({ thinking: "high" });
    expect(body.reasoning_effort).toBe("high");
  });
});

describe("档位思考档按模型能力夹取（只降不升）", () => {
  const deepseek = resolveMainModel({ forcedKind: "deepseek", configuredKind: "deepseek", settingsModel: "deepseek-flash" });
  const glm = resolveMainModel({ forcedKind: "glm", configuredKind: "glm", settingsModel: "" });

  it("模型支持 high ⇒ 原样用 high", () => {
    expect(deepseek.kind === "demo" ? null : clampKernelThinking(deepseek.spec, "high")).toBe("high");
  });

  it("模型不支持思考档 ⇒ 不给档位（保持模型缺省），而不是把整场 run 打挂", () => {
    expect(glm.kind === "demo" ? "skip" : clampKernelThinking(glm.spec, "high")).toBeUndefined();
  });

  it("档位集合里的每一档都认识（max 不能被当成未知档静默丢掉）", () => {
    for (const level of ["max", "xhigh", "high", "medium", "low"] as const) {
      const got = deepseek.kind === "demo" ? "skip" : clampKernelThinking(deepseek.spec, level);
      // DeepSeek 声明 low/high/max：max 原样、xhigh 降到 high、medium 降到 low。
      expect(got, "档位 " + level + " 被丢了").not.toBeUndefined();
    }
  });
});
