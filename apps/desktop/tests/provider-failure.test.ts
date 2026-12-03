// 任务 C/D 判卷：缺模型密钥 → 错误条载荷（纯函数面）。
//
// 三条边界各钉一格，其中「半份读模型」那条是真机抓到的：`getProviderInfo` 兜底值给 `{}` 时，
// `providerInfo.providers.find` 直接把整棵渲染树带下来（画廊 root chars = 0），而它要做的
// 只是把一个名字变成另一个名字。
import { describe, expect, it } from "vitest";
import type { ProviderInfo } from "../../../src/main/ipc-protocol";
import { providerDisplayName, providerKeyMissingError, providerNotConfiguredNotice, runFailureError, sendBlockedError } from "../src/renderer/provider-failure";
import { providerInfoFixture } from "./helpers/provider-info-fixture";

const plain = {
  kind: "custom",
  provider: "custom",
  providers: [{ id: "custom", label: "自定义供应商", custom: true }],
  models: [],
  model: "",
  modelId: null,
  keyConfigured: false,
} as unknown as ProviderInfo;

describe("发送预检 sendBlockedError", () => {
  it("读不到 providerInfo ⇒ 放行（不拿「不知道」冒充「坏了」）", () => {
    expect(sendBlockedError(null)).toBeNull();
    expect(sendBlockedError(undefined)).toBeNull();
  });

  it("demo ⇒ 放行（keyConfigured=false 的意思是「不需要」）", () => {
    expect(sendBlockedError(providerInfoFixture({ kind: "demo", keyConfigured: false }))).toBeNull();
  });

  it("真模型 + key 已配 ⇒ 放行", () => {
    expect(sendBlockedError(providerInfoFixture({ kind: "custom", keyConfigured: true }))).toBeNull();
  });

  it("真模型 + 缺 key ⇒ 拦住，载荷是琥珀语气的可操作提示", () => {
    const block = sendBlockedError(plain);
    expect(block).not.toBeNull();
    expect(block?.tone).toBe("warning");
    expect(block?.body).toContain("自定义供应商");
    expect(block?.body).not.toContain("undefined");
    expect(block?.actions).toEqual(["open-provider-settings", "switch-to-demo"]);
  });

  it("半份读模型（缺 providers）不抛错：名字退回中性称呼", () => {
    const half = {} as ProviderInfo;
    expect(() => providerNotConfiguredNotice(half)).not.toThrow();
    // 2026-12-03 业主第 2 条：取不到名字时兜底「自定义供应商」（不是「当前供应商」）。
    expect(providerDisplayName(undefined, half)).toBe("自定义供应商");
  });
});

describe("运行期失败 runFailureError", () => {
  it("主进程给了结构化 failure ⇒ 人话 + 技术原文只进 detail", () => {
    const err = runFailureError(
      { error: "provider=custom 未配置 API key（CUSTOM_API_KEY 缺失）：真实模型通道不可用", failure: { kind: "provider-key-missing", provider: "custom", envName: "CUSTOM_API_KEY" } },
      plain,
    );
    expect(err?.tone).toBe("warning");
    expect(err?.title).toBe("还没有配置模型密钥");
    expect(err?.body).not.toContain("CUSTOM_API_KEY");
    expect(err?.detail).toContain("CUSTOM_API_KEY");
  });

  it("没有结构化 failure ⇒ 返回 null（按运行时失败渲染，不靠字符串前缀猜）", () => {
    expect(runFailureError({ error: "provider=custom 未配置 API key" }, plain)).toBeNull();
    expect(providerKeyMissingError({ provider: "custom", providerInfo: plain }).tone).toBe("warning");
  });
});
