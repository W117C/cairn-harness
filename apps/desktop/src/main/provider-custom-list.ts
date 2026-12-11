// `providerCustomList` 的只读投影（2026-12-04）。
//
// 为什么要单独一格纯函数：这条 IPC 以前对 broken 只说 `{ ok: true, entries: [] }`，
// 和 absent 完全同形 ⇒ 渲染层没有证据区分「没配」与「配坏了」，供应商页只能静默空着。
// 现在把三态里的 broken 原样带出去（path + message），entries 保持空；
// 保存/安装不经过这里，`prepareCustomProvider` / `commitProviderSetup` 仍按原样 fail-closed。
import type { ProviderCustomListResult } from "../../../../src/main/ipc-protocol";
import type { LoadedCustomProviders } from "../../../../src/main/custom-provider-store";

export function customProviderListPayload(loaded: LoadedCustomProviders): ProviderCustomListResult {
  const entries = loaded.kind === "ok"
    ? loaded.derived.map((d) => ({
        id: d.id,
        label: d.label,
        protocol: d.protocol,
        baseURL: d.baseURL,
        apiKeyEnv: d.apiKeyEnv,
        modelIds: d.specs.map((sp) => sp.id),
        // 每模型的思考声明（用户自己声明的那些）：编辑表单据此回填。缺了它，改个 key 再保存
        // 就会把 `reasoningEfforts` / `reasoningDefault` 一起冲掉 —— 那是静默丢用户配置。
        models: d.specs.map((sp) => ({
          id: sp.id,
          ...(sp.reasoningEfforts !== undefined ? { reasoningEfforts: [...sp.reasoningEfforts] } : {}),
          ...(sp.reasoningDefault !== undefined ? { reasoningDefault: sp.reasoningDefault } : {}),
        })),
      }))
    : [];
  return {
    ok: true,
    entries,
    ...(loaded.kind === "broken" ? { broken: { path: loaded.path, message: loaded.message } } : {}),
  };
}
