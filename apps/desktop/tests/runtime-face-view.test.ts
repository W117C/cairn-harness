// 检查器「内核」页的纯投影（2026-12-17）：
// ① 与 CLI 回放共用同一份读侧解析器（不另写一份形状校验）；
// ② 三态分得开：没记录 / 读不动（带行号）/ 正常；
// ③ 缺席字段不折成 0/false——「老版本没记」不是「工具面 0 字符」。
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../../../src/events";
import { runtimeFaceViewOf } from "../src/renderer/projections";
import { buildRuntimeFace } from "../../../src/agent/runtime-face";
import { KERNEL_PROFILES, kernelProfileFace } from "../../../src/agent/kernel-profile";

const face = buildRuntimeFace({
  toolNames: ["read_file", "grep"],
  plugins: [{ name: "office", fingerprint: "abc" }],
  settings: {
    provider: "deepseek",
    model: "deepseek-chat",
    ...kernelProfileFace(KERNEL_PROFILES.deep),
  },
  appVersion: "0.2.0",
  protocolVersion: 90,
  kernelReason: "auto:deep-hint",
});

const withFace = (raw: unknown): AgentEvent[] => [
  { type: "user_message", content: "x", ts: 1 },
  { type: "session_meta_update", patch: {}, runtimeFace: raw, ts: 2 },
] as unknown as AgentEvent[];

describe("runtimeFaceViewOf（检查器读数）", () => {
  it("正常：档位/步数/思考/返修/压缩/工具面/插件面/版本逐项带出", () => {
    const v = runtimeFaceViewOf(withFace(face));
    expect(v.state.kind).toBe("ok");
    expect(v.eventId).toBe(2);
    expect(v.profile).toBe("deep");
    expect(v.profileReason).toBe("auto:deep-hint");
    expect(v.maxSteps).toBe(120);
    expect(v.thinking).toBe("high");
    expect(v.autoVerifyRepair).toBe(true);
    expect(v.deliveryRepair).toBe(true);
    expect(v.compactionRatio).toBe(0.7);
    expect(v.toolCount).toBe(2);
    expect(v.toolSpecChars).toBeNull(); // 这份面没记字符数 ⇒ 未记录，不是 0
    expect(v.pluginCount).toBe(1);
    expect(v.provider).toBe("deepseek");
    expect(v.model).toBe("deepseek-chat");
    expect(v.appVersion).toBe("0.2.0");
    expect(v.protocolVersion).toBe(90);
  });

  it("没记录：absent、eventId null、所有读数 null（不编一个 standard）", () => {
    const v = runtimeFaceViewOf([{ type: "user_message", content: "x" }] as unknown as AgentEvent[]);
    expect(v.state.kind).toBe("absent");
    expect(v.eventId).toBeNull();
    expect(v.profile).toBeNull();
    expect(v.profileReason).toBeNull();
    expect(v.maxSteps).toBeNull();
  });

  it("读不动：bad 带 1-based 行号（与回放 #N 同源）", () => {
    const v = runtimeFaceViewOf(withFace({ toolFace: 1 }));
    expect(v.state.kind).toBe("bad");
    expect(v.eventId).toBe(2);
    expect(v.profile).toBeNull();
  });

  it("旧版本面（无内核键）：档位读数为 null，工具面照常显示", () => {
    const old = buildRuntimeFace({
      toolNames: ["read_file"],
      plugins: [],
      settings: { provider: "demo", model: "" },
      appVersion: "0.1.0",
      protocolVersion: 80,
      toolSpecChars: 123,
    });
    const v = runtimeFaceViewOf(withFace(old));
    expect(v.profile).toBeNull();
    expect(v.profileReason).toBeNull(); // 旧版本没记依据 ⇒ 未记录，不编一个 auto:default
    expect(v.maxSteps).toBeNull();
    expect(v.toolSpecChars).toBe(123);
    expect(v.model).toBeNull(); // 空串 = 没记具体模型，不显示一个空值
  });
});
