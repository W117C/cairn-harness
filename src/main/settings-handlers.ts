import { dirname, join } from "node:path";
import {
  deleteProviderKey,
  providerKeyStatus,
  putProviderKey,
} from "./provider-keys";
import { importLicenseFile, verifyLicenseFile, type LicenseImportOutcome, type LicenseState } from "./license";
import type { BuildInfo } from "./build-info";
import { checkUpdate, type UpdateCheckResult } from "./updater";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { SettingsStore, isPersistableProvider, type AppSettings, type ProviderKind, type SettingsLoadIssue, type SettingsLoadWarnings } from "./settings";
import { effectiveModelTable, findSpecByNameOrId } from "../providers/registry";
import { ENV_KEYED_PROVIDERS, customEnvKeyedProviders, envKeyOf } from "../providers/env-keys";
import {
  buildProviderInfo,
  providerKindFromEnv,
  resolveMainModel,
  type ProviderInfo,
} from "./provider-runtime";
import { ONBOARDING_GROUPS, type OnboardingGroup } from "./onboarding-groups";
import { injectStoredProviderKey, revokeInjectedProviderKey } from "./provider-key-inject";

// ---- M1e：settings 存储 + 会话目录 + Provider 只读信息 ----
// settings 文件与会话目录由 shell（index.ts）按环境初始化：M1E_SETTINGS_PATH / M1E_SESSIONS_DIR
// （验收脚本注入临时目录；electron 壳缺省 userData）。store 惰性建（headless 脚本未初始化时用缺省值）。

/** 本模块不反向依赖 agent-runner（那是装配根）：需要它的两处按回调解耦，由装配根启动时注入。 */
export interface SettingsHostDeps {
  /** 与 run 同源的 provider 判定（runAgent 那套 settings + env 覆盖）。 */
  resolveProviderKind: () => Promise<ProviderKind>;
  /** M4a：scheduleConcurrencyCap 变更 → 调度器即时生效。 */
  onScheduleCapChange: (cap: number) => void;
  /** 自动化保唤（2026-11-04）：keepAwake 变更 → 桌面主进程即时 start/stop powerSaveBlocker。 */
  onKeepAwakeChange: (on: boolean) => void;
}
const UNWIRED: SettingsHostDeps = {
  resolveProviderKind: async () => "demo",
  onScheduleCapChange: () => {},
  onKeepAwakeChange: () => {},
};
let host: SettingsHostDeps = UNWIRED;

/** 装配根注入（未注入 = demo provider + 并发上限不热更新，不静默假装生效）。 */
export function setSettingsHostDeps(deps: SettingsHostDeps): void {
  host = deps;
}

let settingsStore: SettingsStore | null = null;
let fallbackSettingsPath: string | null = null;

/** shell 启动时初始化 settings 存储（文件路径）。
 *
 *  M4b license 状态面随这条**真实初始化路径**一起挂上（2026-10-22 修登记缺陷「产品 P1：
 *  initLicenseStore 零调用点 ⇒ license 状态恒 inactive」）：license.json 与 settings.json 同目录
 *  ——桌面 <userData>/license.json、headless <ws>/.agent/license.json，正是 license.ts 文档里的
 *  「<appData>/license.json」那一格。此前只有 initLicenseStore 这个死锚点，没有任何真实初始化路径
 *  调它，agent:state 应答里的 license 因此永远是 {state:"inactive"}。
 */
export function initSettingsStore(filePath: string, opts: { licensePublicKey?: string; source?: "host" | "workspace" } = {}): void {
  settingsStore = new SettingsStore(filePath, opts.source);
  initLicenseStore(join(dirname(filePath), "license.json"), { publicKey: opts.licensePublicKey });
}

export function store(): SettingsStore {
  if (!settingsStore) {
    fallbackSettingsPath ??= join(mkdtempSync(join(tmpdir(), "cairn-settings-")), "settings.json");
    settingsStore = new SettingsStore(fallbackSettingsPath);
  }
  return settingsStore;
}

/** 转发：全局搜索配置的形状已定义在 settings.ts（校验与它同源），这里只递出去。 */
export { globalSearchConfig } from "./settings";

export async function getSettings(): Promise<AppSettings> {
  return await store().get();
}

/** 首读发现的问题（必须在 `getSettings()` 之后读才可靠）：调用方据此告诉用户设置没生效。 */
export function settingsLoadIssue(): SettingsLoadIssue | null {
  return store().loadIssue();
}

/** 搜索配置落盘前的硬闸：只读检查全局设置文件有没有致命 load issue。
 *  有 issue 时调用方必须拒绝写入——SettingsStore.applyPatch 会拿默认值覆盖坏文件，
 *  搜索保存不能借这条路把用户原文洗掉。 */
export async function assertSettingsWritableForSearch(): Promise<void> {
  await store().get();
  const issue = store().loadIssue();
  if (issue !== null) throw new Error(issue.message);
}

/** 首读软警告（同样要在 `getSettings()` 之后读）：存量默认档降档这类「改了但必须告知」的事走这里。 */
export function settingsLoadWarnings(): SettingsLoadWarnings {
  return store().loadWarnings();
}

/** IPC "agent:settings-reload"：外部修好/改坏 settings.json 后重读盘（不重启也能恢复）。 */
export async function reloadSettings(): Promise<{ ok: boolean; error?: string }> {
  try {
    await store().reload();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function setSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  if (patch === null || typeof patch !== "object" || Array.isArray(patch)) throw new Error("settings patch 必须是对象");
  // 2026-10-06 用户实测踩到：这两道闸原先是**只有内置四家的静态清单**，而读设置的通道
  // （settings.ts 的 validateSettings）早就改成「内置 ∪ 已装自定义」了 —— 写读口径不一致，
  // 于是自定义家刚存好、下一步"设为当前通道"就被打回（报 `未知 provider: agnes-ai`）。
  // 现在两边共用同一对判据（isPersistableProvider / effectiveModelTable）。
  if (patch.provider !== undefined && !isPersistableProvider(patch.provider)) {
    throw new Error(`未知 provider: ${String(patch.provider)}`);
  }
  if (patch.model !== undefined && patch.model !== "" && !findSpecByNameOrId(effectiveModelTable(), patch.model)) {
    throw new Error(`未知模型: ${JSON.stringify(patch.model)}`);
  }
  const next = await store().set(patch);
  // 环境转发：gatedTool 读 M1E_SAFE_MODE（M1e 最小语义）；主题/档位由 renderer 持有并随 run 传回
  if (patch.safeMode !== undefined) {
    if (next.safeMode === "off") delete process.env.M1E_SAFE_MODE;
    else process.env.M1E_SAFE_MODE = next.safeMode;
  }
  // M4a：定时并发上限变更 → 调度器即时生效
  if (patch.scheduleConcurrencyCap !== undefined) host.onScheduleCapChange(next.scheduleConcurrencyCap);
  // 自动化保唤：keepAwake 变更 → powerSaveBlocker 即时开/关（桌面主进程实现，headless 是 noop）
  if (patch.keepAwake !== undefined) host.onKeepAwakeChange(next.keepAwake);
  return next;
}

/** §13 引导覆盖面（只读）。向导的数据源只有这一份：渲染层自存副本 = 第二套事实，
 *  七组的增删改会只改一边（commercial-check D1 就是判这张表的）。 */
export async function onboardingGroups(): Promise<OnboardingGroup[]> {
  return [...ONBOARDING_GROUPS];
}

/** Settings/provider read model. It resolves the same selection as a run and exposes only registry rows.
 *
 *  2026-12-02：选择解不开时**不再整份抛错**。原因见 `ProviderInfo.selectionIssue` 的注释 ——
 *  抛错会让 `providers` / `models` 一起消失，设置页连「换一家」的下拉都没了。
 *  现在的行为：清单照发（`kind: "demo"` 的中性形状 + 全量档位表），选择相关字段置空，
 *  原因写进 `selectionIssue`。**不静默**：渲染层据此显示「custom 未声明」的提示与入口。 */
export async function providerInfo(): Promise<ProviderInfo> {
  const settings = await store().get();
  const configuredKind = await host.resolveProviderKind();
  try {
    const selection = resolveMainModel({
      forcedKind: providerKindFromEnv(process.env.M0A_PROVIDER),
      configuredKind,
      settingsModel: settings.model,
      legacyEnvModel: process.env.CAIRN_MODEL,
    });
    return buildProviderInfo(selection);
  } catch (err) {
    // 清单与档位表不依赖 selection：用 demo 形状拿一份中性读模型，再贴上失败原因。
    const fallback = buildProviderInfo({ kind: "demo" });
    return {
      ...fallback,
      selectionIssue: {
        reason: err instanceof Error ? err.message : String(err),
        provider: String(configuredKind),
      },
    };
  }
}

// ---- M4b：BYOK key（safeStorage）+ license V1 + 更新检查（§2.1/§2.2/§2.3）----
// 装配由 electron 壳（index.ts）注入；headless（未装配）= fail-closed / inactive / unconfigured 显式态。

// injectStoredProviderKey 已抽到 ./provider-key-inject（轻模块——本文件依赖链含 MCP SDK/LSP，
// 单测/启动注入不应被迫导入整条重链）；此处再导出，index.ts 与既有调用方接口不变。
export { injectStoredProviderKey } from "./provider-key-inject";

export async function handleProviderKeySet(provider: string, key: string): Promise<{ ok: boolean; error?: string }> {
  const result = await putProviderKey(provider, key);
  if (result.ok) await injectStoredProviderKey([provider]);
  return result;
}

export async function handleProviderKeyDelete(provider: string): Promise<{ ok: boolean; error?: string }> {
  const result = await deleteProviderKey(provider);
  if (result.ok) revokeInjectedProviderKey(provider);
  return result;
}

/** 状态面（设置页徽标 + env 并存提示；不含 key 值）。 */
export async function handleProviderKeyStatus(): Promise<{ available: boolean; stored: string[]; envActive: boolean; envProviders: string[] }> {
  const st = await providerKeyStatus();
  // env 在场的 provider 清单：renderer 侧「按已配 key 过滤内置模型」需要逐家判断，
  // envActive 是 any 粒度，无法区分是哪一家（注入面会把已存 key 写进 process.env，env 优先）。
  const envProviders = [...ENV_KEYED_PROVIDERS, ...customEnvKeyedProviders()].filter((provider) => {
    const envName = envKeyOf(provider);
    return envName !== null && !!process.env[envName];
  });
  return {
    ...st,
    envActive: envProviders.length > 0,
    envProviders,
  };
}

let licenseFilePath: string | null = null;
/** 验签公钥（缺省 = 内置公钥；自建签发链与判卷可注入，与 verifyLicenseFile 的可测性口径一致：
 *  「公钥/时间可注入」是 license.ts 自己写下的可测性契约，settings 这一层此前没把它接出来）。 */
let licensePublicKey: string | undefined;

/** shell 启动时初始化 license 文件路径（<appData>/license.json）。 */
export function initLicenseStore(filePath: string, opts: { publicKey?: string } = {}): void {
  licenseFilePath = filePath;
  licensePublicKey = opts.publicKey;
}

export async function handleLicenseStatus(): Promise<LicenseState> {
  if (!licenseFilePath) return { state: "inactive" };
  return await verifyLicenseFile(licenseFilePath, licensePublicKey !== undefined ? { publicKey: licensePublicKey } : {});
}

/** 导入外部签发的 license：验签通过才覆盖（写盘走 atomic），失败保持原文件。 */
export async function handleLicenseImport(sourcePath: string): Promise<LicenseImportOutcome> {
  if (!licenseFilePath) {
    return { ok: false, state: { state: "inactive" }, error: "许可证存储未初始化" };
  }
  return await importLicenseFile(sourcePath, licenseFilePath, licensePublicKey !== undefined ? { publicKey: licensePublicKey } : {});
}

let appVersion = "0.0.1";
let buildInfo: BuildInfo | null = null;

/** 装配根启动时注入包内 build-info.json；开发态/旧包为 null（关于页显示开发构建）。 */
export function initBuildInfo(info: BuildInfo | null): void {
  buildInfo = info;
}

export function getBuildInfo(): BuildInfo | null {
  return buildInfo;
}

/** shell 启动时注入当前版本（app.getVersion()；headless 缺省 package.json 版本）。 */
export function initUpdateContext(opts: { currentVersion: string }): void {
  appVersion = opts.currentVersion;
}

/** 装配根的状态面（agent:state 的 about 段）读版本号。 */
export function getAppVersion(): string {
  return appVersion;
}

export async function handleUpdateCheck(): Promise<UpdateCheckResult> {
  const manifestUrl = (await store().get()).updateManifestUrl;
  return await checkUpdate({ manifestUrl, currentVersion: appVersion });
}
