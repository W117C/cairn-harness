// 共享密钥激活逻辑，避免导入整个 agent-runner。
import { customProviderKeyRoute, getProviderKey, PROVIDER_IDS } from "./provider-keys";
import { customEnvKeyedProviders, envKeyOf, providerApiKey, loadScopedProviderKey } from "../providers/env-keys";
import { customProviderById } from "../providers/registry";
import type { DerivedCustomProvider } from "../providers/provider-config";

// Only values injected by Cairn may be refreshed or removed. External env remains authoritative.
const injectedValues = new Map<string, { provider: string; value: string; route: string | undefined }>();

export function hasExternalProviderKey(envName: string): boolean {
  const value = process.env[envName];
  return !!value && injectedValues.get(envName)?.value !== value;
}

/** An app-injected key belongs to the route that activated it. External env values stay explicit. */
export function customProviderKeyForRun(provider: DerivedCustomProvider): string | undefined {
  const value = process.env[provider.keyEnvName];
  const injected = injectedValues.get(provider.keyEnvName);
  if (injected === undefined || injected.value !== value) return value;
  return injected.route === customProviderKeyRoute(provider) ? value : undefined;
}

/** Revoke only this provider's own values, including mappings no longer in the registry. */
export function revokeInjectedProviderKey(provider: string, keepEnv?: string): boolean {
  let revoked = false;
  for (const [envName, owner] of injectedValues) {
    if (owner.provider !== provider || envName === keepEnv) continue;
    injectedValues.delete(envName);
    if (process.env[envName] === owner.value) {
      delete process.env[envName];
      revoked = true;
    }
  }
  return revoked;
}

/** 只为本次选中的服务读取凭据。自定义端点的密钥不得泄漏到其他工作区。 */
export async function ensureProviderKey(provider: string): Promise<void> {
  const name = envKeyOf(provider);
  if (!name || providerApiKey(provider) || process.env[name]) return;
  const custom = customProviderById(provider);
  if (custom && await loadScopedProviderKey(provider, () => getProviderKey(provider, customProviderKeyRoute(custom)))) return;
  await injectStoredProviderKey([provider]);
}

/** 把已存 key 注入各自 provider 的 env；外部 env 优先，Cairn 自己的旧注入可刷新/撤销。
 *  注入只发生在进程内 env——不落日志、不进事件流（明文零落盘三处纪律）。
 *  **遍历存储白名单**，不再硬编码 `"glm"`：白名单加一家，注入面自动跟上门（原实现是「能力发货、
 *  入口不通」的下半截——存得进、没人读）。缺 env 名映射即崩：那是登记漏了一半，静默跳过会让
 *  用户以为「key 存了就生效」，而 provider 层读不到 key 才是真后果。
 *  `providers` 形参给判卷留缝：判据要能问「白名单是四家时注入面跟不跟得上」，而不只问今天一家。
 *  true 表示读回确认了 Cairn 管理的注入值，或已撤销旧注入；重复刷新仍可确认已生效。 */
export async function injectStoredProviderKey(
  providers: readonly string[] = [...PROVIDER_IDS, ...customEnvKeyedProviders()],
): Promise<boolean> {
  let injected = false;
  for (const provider of providers) {
    const envName = envKeyOf(provider);
    if (envName === null) {
      throw new Error(`provider-key 注入：provider=${JSON.stringify(provider)} 没有 env 名映射（须登记进 src/providers/env-keys.ts）`);
    }
    const custom = customProviderById(provider);
    const route = custom === undefined ? undefined : customProviderKeyRoute(custom);
    const current = process.env[envName];
    const owner = injectedValues.get(envName);
    const previous = owner?.provider === provider ? owner.value : undefined;
    if (owner !== undefined && current !== owner.value) injectedValues.delete(envName);
    if (current && current !== previous) continue;
    const stored = await getProviderKey(provider, route);
    // Another refresh or the caller may change env while storage is being read.
    if (process.env[envName] !== current) continue;
    if (!stored) {
      if (previous !== undefined && current === previous && owner?.route === route) {
        delete process.env[envName];
        injectedValues.delete(envName);
        injected = true;
      }
      continue;
    }
    revokeInjectedProviderKey(provider, envName);
    process.env[envName] = stored;
    injectedValues.set(envName, { provider, value: stored, route });
    injected = true;
  }
  return injected;
}
