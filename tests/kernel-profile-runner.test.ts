// 内核档位的**生产入口那一腿**（设置盘 → runAgent）。
//
// 为什么单独立一条：`selectKernelProfile` 的纯函数判据与 `runAgent` 的装配各自有判卷，
// 但「设置页选的档位真的到得了下一轮」此前零观察者——把 `runOpts.kernelProfile` 整行
// 写成 `"auto"` 或吞掉 override，所有单测照绿。这里走 `handleAgentRun` + 只写 settings.json，
// 读回事件流里 loop 落的 `session_meta_update.runtimeFace`，看它记的是不是那一档。
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleAgentRun, initSessionsDir, initSettingsStore } from "../src/main/agent-runner";
import { replay, type AgentEvent } from "../src/events";
import { runtimeFaceFromEvents } from "../src/agent/runtime-face";
import type { RuntimeFaceStamp } from "../src/agent/runtime-face";

let dir = "";
let appData = "";
let seq = 0;

async function settings(raw: Record<string, unknown>): Promise<void> {
  await writeFile(join(dir, "settings.json"), JSON.stringify(raw), "utf8");
}

/** 走生产入口跑一轮：剧本一句普通改代码（不触发 deep/lean 的自动判据）。 */
async function run(message = "把 src/a.ts 里的常量改成配置项"): Promise<AgentEvent[]> {
  const script = join(dir, `script-${String(seq++)}.jsonl`);
  await writeFile(script, JSON.stringify({ type: "assistant_message", content: "完成。" }) + "\n", "utf8");
  vi.stubEnv("M3A_MAIN_SCRIPT", script);
  const logPath = join(dir, `events-${String(seq++)}.jsonl`);
  const res = await handleAgentRun(
    { message, mode: "auto" },
    { workspace: dir, logPath, sessionId: `sess-${String(seq)}`, unattended: true },
  );
  expect(res.ok, JSON.stringify(res)).toBe(true);
  return await replay(logPath);
}

function faceOf(events: AgentEvent[]): { profile: string | undefined; steps: string | undefined; reason: string | undefined } {
  const r = runtimeFaceFromEvents(events);
  expect(r.kind, "生产入口没有落运行时面").toBe("ok");
  if (r.kind !== "ok") return { profile: undefined, steps: undefined, reason: undefined };
  return { profile: r.face.settings.kernelProfile, steps: r.face.settings.kernelMaxSteps, reason: r.face.kernelReason };
}

function fullFaceOf(events: AgentEvent[]): RuntimeFaceStamp {
  const r = runtimeFaceFromEvents(events);
  expect(r.kind, "生产入口没有落运行时面").toBe("ok");
  if (r.kind !== "ok") throw new Error("unreachable");
  return r.face;
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kernel-profile-runner-"));
  appData = await mkdtemp(join(tmpdir(), "kernel-profile-appdata-"));
  vi.stubEnv("M0A_PROVIDER", "demo");
  vi.stubEnv("M1E_SAFE_MODE", "off");
  vi.stubEnv("DSH_APPDATA", appData);
  vi.stubEnv("M2E_USER_PLUGINS", join(dir, "plugins"));
  vi.stubEnv("M2E_LOOSE_SKILLS", join(dir, "skills"));
  vi.stubEnv("M2E_PLUGIN_DATA", join(dir, "plugin-data"));
  vi.stubEnv("M2E_TRUST_FILE", join(dir, "trust.json"));
  initSettingsStore(join(dir, "settings.json"));
  initSessionsDir(join(dir, "sessions"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all([dir, appData].map((p) => rm(p, { recursive: true, force: true })));
});

describe("内核档位：设置盘 → 生产入口 → 运行时面", () => {
  it("只写 settings.json 的 deep ⇒ 这一轮真按 120 步跑，面里记 deep", async () => {
    await settings({ provider: "demo", safeMode: "off", kernelProfile: "deep" });
    const face = faceOf(await run());
    expect(face.profile).toBe("deep");
    expect(face.steps).toBe("120");
    expect(face.reason).toBe("explicit");
  });

  it("缺键（旧档案）⇒ auto，普通改代码落到 standard / 50 步", async () => {
    await settings({ provider: "demo", safeMode: "off" });
    const face = faceOf(await run());
    expect(face.profile).toBe("standard");
    expect(face.steps).toBe("50");
    expect(face.reason).toBe("auto:default");
  });

  it("显式 override 压过设置盘（CLI --profile lean 不被设置里的 deep 盖掉）", async () => {
    await settings({ provider: "demo", safeMode: "off", kernelProfile: "deep" });
    const script = join(dir, `script-${String(seq++)}.jsonl`);
    await writeFile(script, JSON.stringify({ type: "assistant_message", content: "完成。" }) + "\n", "utf8");
    vi.stubEnv("M3A_MAIN_SCRIPT", script);
    const logPath = join(dir, `events-${String(seq++)}.jsonl`);
    const res = await handleAgentRun(
      { message: "把 src/a.ts 里的常量改成配置项", mode: "auto" },
      { workspace: dir, logPath, sessionId: `sess-${String(seq)}`, unattended: true, kernelProfile: "lean" },
    );
    expect(res.ok, JSON.stringify(res)).toBe(true);
    const face = faceOf(await replay(logPath));
    expect(face.profile).toBe("lean");
    expect(face.steps).toBe("16");
    expect(face.reason).toBe("explicit");
  });
});

describe("插件装载状态进面：降级 ≠ 本来没有插件", () => {
  it("信任表落在工作区内 ⇒ 装载被拒，面记 broken（清单为空但原因可见）", async () => {
    await settings({ provider: "demo", safeMode: "off" });
    // beforeEach 的 M2E_TRUST_FILE 就在工作区里：PluginRuntime.load 会 fail loud 拒载。
    const face = fullFaceOf(await run());
    expect(face.pluginState).toBe("broken");
    expect(face.plugins).toEqual([]);
  });

  it("信任表在工作区外 ⇒ 装载成功，面记 ok", async () => {
    vi.stubEnv("M2E_TRUST_FILE", join(appData, "trust.json"));
    await settings({ provider: "demo", safeMode: "off" });
    const face = fullFaceOf(await run());
    expect(face.pluginState).toBe("ok");
  });
});

describe("写入门与全局指令进面（生产入口那一腿）", () => {
  it("settings.planRequiredByDefault 与 customInstructions 真的进面（正文只留指纹/字符数）", async () => {
    await settings({
      provider: "demo",
      safeMode: "off",
      planRequiredByDefault: true,
      customInstructions: "只用中文回答，改代码前先说明影响面。",
    });
    const face = fullFaceOf(await run());
    expect(face.settings.planRequired).toBe("true");
    expect(Number(face.settings.customInstructionsChars)).toBeGreaterThan(0);
    expect(face.settings.customInstructionsSha256).toMatch(/^[0-9a-f]{16}$/u);
    // 正文绝不进日志：整份印章的 JSON 里不得出现原句。
    expect(JSON.stringify(face)).not.toContain("只用中文回答");
  });
});
