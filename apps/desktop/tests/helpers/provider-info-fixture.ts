// ProviderInfo 夹具（判卷用）：主进程真的读模型形状，字段一个不少。
// 为什么单列一份：send 预检、错误条载荷、ProviderBanner 合并三处判卷都要同一只
// 「明确不可用 / 明确可用 / 读不到」的样本；各写一份迟早漂成三套事实。
import type { ProviderInfo } from "../../../../src/main/ipc-protocol";

export function providerInfoFixture(over: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    kind: "deepseek",
    providers: [{ id: "deepseek", label: "DeepSeek", custom: false }],
    provider: "DeepSeek",
    model: "deepseek-chat",
    modelId: "deepseek-standard",
    models: [],
    keyConfigured: true,
    ...over,
  };
}
