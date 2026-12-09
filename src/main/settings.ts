import { CUSTOM_INSTRUCTIONS_MAX_BYTES } from "../user-instructions";
export { CUSTOM_INSTRUCTIONS_MAX_BYTES } from "../user-instructions";
// 主进程 settings 存储（§10.7 layout.get|set + §13 设置页）：JSON 文件，原子写，加载时逐字段校验，
// 非法值回退默认（验收：写入后重新加载得到相同布局 / 非法布局值回退默认）。electron-free，可 headless 单测。
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../atomic-write";
import { ENV_KEYED_PROVIDERS } from "../providers/env-keys";
import { PROVIDER_ID_RE } from "../providers/provider-identifiers";
import { effectiveModelTable, findSpecByNameOrId, isKnownProviderId } from "../providers/registry";
import { parseSearchConfig, SEARCH_DEFAULT_ENDPOINTS, type SearchConfig, type SearchProvider } from "../tools/web-search";

// M2d：第四面板 memory（两层记忆快照 + 会话内 remember 审计投影）；M2e：第五面板 plugins（插件容器）；
// M2f：第六面板 sidechat（辅助对话：只读旁路会话 + 提升记录投影）；
// M3a：第七面板 agents（多 agent 状态：每 worker 一列，§10.2）；
// M4a：第八面板 schedule（定时任务：列表/表单/历史六态，§12.2.6）。
export const PANEL_IDS = ["approvals", "token", "git", "memory", "plugins", "sidechat", "agents", "schedule"] as const;
export type PanelId = (typeof PANEL_IDS)[number];

export interface LayoutState {
  /** 每面板开/关（缺省 false；布局状态由应用服务持久化）。 */
  open: Partial<Record<PanelId, boolean>>;
  /** 当前打开的面板（单面板制 §10.1；null = 右栏收起）。 */
  activePanel: PanelId | null;
  /** 右栏宽度（react-resizable-panels 百分比 10–70）。 */
  width: number;
}

/** 档位集合与类型都在 `../permissions/modes`（唯一事实源）；这里只 re-export，不再抄一份字面量。 */
export { PERMISSION_MODES, type PermissionMode } from "../permissions/modes";
import { clampDefaultPermissionMode, PERMISSION_MODES, type PermissionMode } from "../permissions/modes";
export type SafeMode = "off" | "report" | "gate";
export type ThemeSetting = "system" | "light" | "dark";
/** 2026-10-18：界面字号三档（tokens.css 的 `html[data-text-size=…]` 同名单）。
 *  md = 中间档 = --rem-scale 维持 1（缺省走这支，保证对既有用户零视觉变化）。 */
export type TextSizeSetting = "sm" | "md" | "lg";
/** 2026-10-20：组件尺寸档（双轴变体的**尺寸轴**，Claude 实测 data-step="1…5" 五档）。
 *  tokens.css 的 `html[data-ui-size="1..5"] { --size-scale: … }` 同名单。
 *  与 textSize 正交：字号改字号、尺寸改尺寸——规范 §4.5 尾「各调各的」。
 *  "2" = 中间档 = --size-scale 维持 1（缺省走这支，对既有用户零视觉变化）。 */
export type UiSizeSetting = "1" | "2" | "3" | "4" | "5";
/** v2.14：界面语言（i18n 偏好）——V1 只做持久化与校验（先让偏好可存可回读），渲染层文案翻译逐段接线。 */
export type LocaleSetting = "zh-CN" | "en-US";
/** 主对话模型通道：demo 是冻结剧本；内置家与 worker registry / env-key 表同源；
 *  自定义 provider（`.agent/providers.json` 里声明的）是**运行时**才知道的 id —— 静态枚举不出来，
 *  所以用 `(string & {})` 保留内置字面量的编辑器提示、同时允许任意 id。
 *  代价是类型不再是封闭联合 ⇒ 判据必须落在运行时那一道：`validateSettings` 里问 `isKnownProviderId`。 */
export type ProviderKind = "demo" | (typeof ENV_KEYED_PROVIDERS)[number] | (string & {});

/** 壁纸类型：none = 无壁纸；image / video = 用户自选的本地文件。
 *  2026-11-14（设计规格 §3.4）：壁纸是**应用内**对话背后的一层，不是系统桌面壁纸。
 *  kind=none 时 path 必为 null——「有路径才有壁纸」是单一事实，两个字段不许各说各话。 */
import { sanitizeDisplayMap, type DisplayMap } from "../wallpaper/displays";
import { isWeatherKind, WEATHER_KINDS } from "../wallpaper/weather";

export type WallpaperKind = "none" | "image" | "video" | "web";

export interface WallpaperSettings {
  kind: WallpaperKind;
  /** 绝对路径。只在主进程与 settings.json 里；渲染层经 cairn-wallpaper:// 协议取媒体。 */
  path: string | null;
  /** kind=web 时的页面地址（**只收 https**；http/data/blob 一律拒）。 */
  url: string | null;
  /** 壁纸自身不透明度 0..1。 */
  opacity: number;
  /** 压暗强度 0..1（把壁纸拉回主题方向）。 */
  scrim: number;
  /** 玻璃透明度 0..0.6：只改玻璃那一项，压不动可读性地板。 */
  glassAlpha: number;
  /** 主进程单调自增，用于给媒体 URL 破缓存；**只在 path 变化时自增**（滑杆不得重载媒体）。 */
  revision: number;
  /** 定时轮换（2026-11-16）：到点换下一张。`paths` 为空时轮换无意义（保持原样）。 */
  rotation: WallpaperRotation;
  /** 多显示器（2026-11-16）：每屏专属壁纸；没有的屏回落到全局 kind/path。 */
  perDisplay: DisplayMap;
}

export interface WallpaperRotation {
  enabled: boolean;
  /** 轮换依据：`interval`（固定间隔）/ `dayNight`（日出日落）/ `weather`（按天气，手动档）。 */
  mode: "interval" | "dayNight" | "weather";
  /** 天气模式：当前天气 + 每档一张（默认手动，**不联网**）。 */
  weather: {
    kind: "clear" | "clouds" | "rain" | "snow";
    paths: Partial<Record<"clear" | "clouds" | "rain" | "snow", string>>;
    /** 天气来源：`manual`（面板选）/ `file`（外部写 JSON）/ `http`（联网，需填 URL，默认关）。 */
    source: "manual" | "file" | "http";
    /** `source=http` 时的地址（key 不在这里，走钥匙串）。 */
    httpUrl: string | null;
    /** `source=file` 时读哪个文件（绝对路径）。 */
    filePath: string | null;
  };
  /** 日出日落模式用：纬度/经度（度；东经/北纬为正）。 */
  latitude: number;
  longitude: number;
  /** 日出日落模式的两张：白天 / 夜里。 */
  dayPath: string | null;
  nightPath: string | null;
  /** 轮换间隔（分钟，1..1440）。 */
  everyMinutes: number;
  /** 候选绝对路径（最多 32 条；不存在的由主进程跳过并出声）。 */
  paths: string[];
  /** 上次轮换时间（毫秒时间戳；0 = 还没轮换过）。 */
  lastAt: number;
}

export const ROTATION_MIN_MINUTES = 1;
export const ROTATION_MAX_MINUTES = 1440;
export const ROTATION_MAX_PATHS = 32;

export const WALLPAPER_KINDS: readonly WallpaperKind[] = ["none", "image", "video", "web"];

/** 全局联网搜索（2026-12-09）：只存非敏感三件；密钥在钥匙串，全局作用域 id 见 web-search.ts。 */
export interface GlobalSearchSettings {
  enabled: boolean;
  provider: SearchProvider;
  endpoint: string;
  allowLocalEndpoint: boolean;
}

export interface AppSettings {
  layout: LayoutState;
  mode: PermissionMode;
  safeMode: SafeMode;
  theme: ThemeSetting;
  /** v2.14：界面语言（i18n 偏好）——V1 只做持久化与校验，文案翻译逐段接线。 */
  locale: LocaleSetting;
  /** 当前会话（JSONL 即会话；重启还原用）。 */
  currentSession: string | null;
  /** 用户级指令。每次 Agent 运行开始时读取。 */
  customInstructions: string;
  /** M2d：会话结束自动沉淀开关（记忆面板/设置页可关，默认开，§8.1.4 双轨）。 */
  autoMemory: boolean;
  /** 子代理三件套（spawn_agent / wait_for_agents / cancel_agents）挂不挂到模型面上。
   *  **缺省开**（能力 4「长程规划与任务分解」的正面）。关掉省 611 tok/轮——
   *  那是固定开销里最大的一块，且是**每一轮**都要重送的静态段。
   *  什么时候该关：这一轮根本不需要派 worker（单人小改动、只想省钱的短任务）。
   *  关掉之后模型连看都看不见这三把工具，也就不会去尝试派一个本来就派不出来的 worker。 */
  subagentTools: boolean;
  /** M3c §4.4.8：会话级成本闸上限（USD）；0 = off（缺省零行为，不破坏既有门）。 */
  maxBudgetUsd: number;
  /** M3c：每百万 token 单价（USD）；0 = 闸无效化（缺省零行为）。 */
  budgetPricePerMTok: number;
  /** M4a §12.2.3：同时运行的定时会话上限（1-8；缺省 2）。与 worker 并发上限 4 独立计数。 */
  scheduleConcurrencyCap: number;
  /** M4b §2.4：新手引导完成标记（缺省 false = 首启弹向导；完成后不再弹，设置页可重跑）。 */
  /** 首启引导是否已完成。**2026-10-06 起没有读者了**：用户要求删掉首启引导屏，
   *  引导门（App 的三态 takeover）随之移除。字段保留是为了不破坏既有 settings.json
   *  （删字段会让老档案被判成非法），但不要再拿它做任何门控。 */
  onboarded: boolean;
  /** M4b §2.3：更新 manifest URL（缺省空 = 「未配置更新源」显式态；V1 轻量检查不做自动下载）。 */
  updateManifestUrl: string;
  /** 联网搜索免批（2026-12-09 业主裁：开关，默认开）：开 ⇒ 只读联网工具 `web_search` 不再逐次弹窗；
   *  关掉则恢复逐次确认。`web_fetch` / `web_doc` 不随这颗开关放行。开关在「设置 › 联网搜索」里，
   *  关掉即生效。免批只放宽「问不问」，SSRF 闸与 isNetworkCommand / sandbox 出口红线原样不动；
   *  仍只对宿主来源生效（内存规则，不落盘）。 */
  webAutoApprove: boolean;
  /** 全局联网搜索配置（2026-12-09 业主裁）：端点/服务商/允许本机端点只存这一份全局，
   *  不再按项目存（原在 `.agent/config.json` 的 `search` 字段）。API Key 只进系统钥匙串
   *  （`web-search` owner + 全局作用域 id），绝不写进本文件。`enabled:false` = 显式关；
   *  运行时全局优先，项目里旧的 `search` 只在全局未配时作回退（CLI / 旧仓兼容）。 */
  search: GlobalSearchSettings;
  /** 代理 fake-IP 兼容（2026-12-07 业主裁定）：开 = 网络判据放行 198.18.0.0/15 一段
   *  （Clash/Surge 等代理把域名解析到这里）；其余保留段（回环/私网/云元数据/CGNAT/组播/保留）
   *  原样拦。缺省关——这是用户显式选择的例外，不开时失败提示会告诉他在哪开。 */
  allowProxyFakeIp: boolean;
  /** M4b §2.6：遥测开关（§13 默认关；V1 无上报实现 = 最强「零数据出门」保证，关于页注明）。 */
  telemetry: boolean;
  /** 完成通知开关（缺省开 = 与既有行为一致）：窗口不在前台时，run 收束发系统通知。 */
  notifyOnComplete: boolean;
  /** M5b §m5-proposal 步骤 9：bandit 在线学习开关（缺省 false = 零行为，不写 routing-bandit.json）。 */
  routingBandit: boolean;
  /** M5b 步骤 10 的产品侧接法（任务 #45）：pipeline 环跑完若**客观判据**（worker 事件流里的
   *  verify_result）判它没过，就升一档把同一环重跑（≤2 次）。缺省 false —— 一次升级 = 整份重跑，
   *  是真钱；且前提要有 routing（阶梯起点与升档都走路由）。worker 从没跑过 verify 时不升级（不猜）。 */
  routingCascade: boolean;
  /** SoL-Pi P-1 步骤 2：主对话 provider 档位（缺省 demo = 显式演示，不再是「未设 env 就静默 mock」）。 */
  provider: ProviderKind;
  /** 真实通道的模型名（缺省空 = 由 provider 层取缺省，如 glm-5.2）。 */
  model: string;
  /** SoL-Pi P-1 步骤 2：主对话工作区（缺省 null = 回落 M0B_WORKSPACE / 调用方 cwd）。 */
  workspace: string | null;
  /** SoL-Pi C1：写入后执行配置检查，显式开启，默认关闭。 */
  actionFusion: boolean;
  /** A1 写侧 prompt 缓存断点（Anthropic cache_control）。**缺省开**（用户裁决 2026-09-19）：
   *  GLM/OpenAI 是自动前缀缓存、Gemini 需另建 cachedContent 资源 ⇒ 目前只有 Anthropic 吃这个开关。
   *  生效前提是路由开启（routingBandit=true 才会合成真实 provider 档位）；路由关着时它是惰性配置，
   *  不打 warn（否则每次 run 都刷一条）。 */
  promptCache: boolean;
  requestMetering: boolean;
  observationPack: boolean;
  evidenceReceipts: boolean;
  economicCompaction: boolean;
  /** M7 影响面：write_file/edit_file 成功后回注跨文件波及（护栏，显式开启，默认关闭）。 */
  impactAnalysis: boolean;
  /** 能力 5 收束闸：写过盘但模型没自调 verify ⇒ 收束前 harness 补一拍验证（红字落事件流）。
   *  缺省关：一拍 = 真跑一遍 lint/test，成本与开闸判据见 BLOCKED「能力 5 收束闸」。 */
  autoVerify: boolean;
  /** 能力 5 的返修那一环：收束闸拍出**代码红**时再要一轮模型去修、修完重验一次（上限一次）。
   *  缺省关 = 与今日同形（红上时间线即收束）。开=每次红多付一轮模型请求 ⇒ 默认关，
   *  裁与不裁看 `replay:run-scorecard` 的返工读数与这一轮的实测价。 */
  autoVerifyRepair: boolean;
  /** plan 模式默认档：新对话是否默认武装「未批准方案即写禁」（composer 里的即时开关以此为初值）。
   *  缺省 false = 逐字同武装前（写禁只在模型自愿 propose_plan 后成立）。零 token 成本，只是谓词。 */
  planRequiredByDefault: boolean;
  /** 自动化页的保唤开关（2026-11-04 业主截图那行）：运行会话期间阻止系统休眠。
   *  缺省开；桌面主进程经 powerSaveBlocker('prevent-app-suspension') 落地，headless 无实现。 */
  keepAwake: boolean;
  /** 实验：macOS 窗口材质（侧栏半透明）。默认关；改动需重启窗口才生效。
   *  未做视觉验收前不默认开，避免把原型当 Claude 对齐。 */
  windowVibrancy: boolean;
  /** 桌面蓝本 §3.6：Ctrl+Tab / Ctrl+Shift+Tab 循环会话开关。缺省**开**（文档把这对键列为主力）；
   *  §7.3.3 点名「别做成不可关闭」——误触用户可在此关掉，只留 ⌘⇧[ / ]。 */
  ctrlTabCycle: boolean;
  /** 2026-10-18：界面字号档（双轴变体的**文字轴**）。CSS 侧三档早已写好并在用——
   *  `html[data-text-size=sm|lg] { --rem-scale: .92|1.08 }`，而 --rem-scale 乘在 tokens.css 的
   *  每一个字号 calc 上 ⇒ 改这一个值，全界面文字一起缩放。此前缺的只是**一个字段 + 一处赋值**：
   *  没有字段 ⇒ App 无处存偏好；data-text-size 从来没被任何代码写过 ⇒ 三档是死代码。
   *  "md" = 不动 --rem-scale（维持 1），所以缺省值对既有用户是**逐像素零变化**。 */
  textSize: TextSizeSetting;
  /** 2026-10-20：组件尺寸档（尺寸轴）。CSS 侧五档已写好——`html[data-ui-size="1..5"]`
   *  → --size-scale .833/1/1.167/1.333/1.667，乘在每一个几何 calc 上（控件高/圆角/间距/内边距）。
   *  "2" = 不动 --size-scale（维持 1）⇒ 缺省对既有用户逐像素零变化。 */
  uiSize: UiSizeSetting;
  /** 桌面端壁纸层（2026-11-14 · 设计规格 §3.4）。默认关：壁纸是功耗敏感项，不主动开。 */
  wallpaper: WallpaperSettings;
}

export const DEFAULT_SETTINGS: AppSettings = {
  layout: {
    open: { approvals: false, token: false, git: false, memory: false, plugins: false, sidechat: false, agents: false, schedule: false },
    activePanel: null,
    width: 32,
  },
  mode: "default",
  safeMode: "report",
  theme: "system",
  locale: "zh-CN",
  currentSession: null,
  customInstructions: "",
  autoMemory: true,
  subagentTools: true,
  maxBudgetUsd: 0,
  budgetPricePerMTok: 0,
  scheduleConcurrencyCap: 2,
  onboarded: false,
  updateManifestUrl: "",
  telemetry: false,
  webAutoApprove: true,
  search: { enabled: false, provider: "searxng", endpoint: "", allowLocalEndpoint: false },
  allowProxyFakeIp: false,
  notifyOnComplete: true,
  routingBandit: false,
  routingCascade: false,
  provider: "demo",
  model: "",
  workspace: null,
  actionFusion: false,
  promptCache: true,
  requestMetering: false,
  observationPack: false,
  evidenceReceipts: false,
  economicCompaction: false,
  // 跨文件波及面：写完一个文件后告诉模型「谁调用了它」，让它在改第二处之前先看见第一处。
  // 用户裁决 2026-09-27 翻默认——三个「省钱 / 少返工」开关里只翻这一个：它不改花钱行为，
  // 而 `routingBandit`（每轮换模型）与 `maxBudgetUsd`（要一个具体数字）都改，且仓里还没有
  // 外部基准读数可依（要翻先得接基准）。代价是每次写后多一次跨文件调用点扫描。
  impactAnalysis: true,
  // 能力 5 的收束闸：核心产品要求 lint/test 两者默认开，而这里曾长期 false
  // （09-19 设计稿 D7 记的"燃料默认不在线"）。用户裁决 2026-09-23：**只翻这一项**，
  // `actionFusion` 仍留关，等准确率与 `$/成功任务` 的对照数出来再裁。
  // 硬上界（开闸时）：每 run 至多一拍、模型自调过 verify 即让位、仓库没有可验面则整段跳过。
  autoVerify: true,
  autoVerifyRepair: false,
  planRequiredByDefault: false,
  keepAwake: true,
  windowVibrancy: false,
  ctrlTabCycle: true,
  textSize: "md",
  uiSize: "2",
  // 壁纸层默认关：功耗敏感项（视频解码持续耗电），不主动开（设计规格 §6）。
  wallpaper: {
    kind: "none", path: null, url: null, opacity: 1, scrim: 0.35, glassAlpha: 0.25, revision: 0,
    rotation: {
      enabled: false, mode: "interval", weather: { kind: "clear", paths: {}, source: "manual", filePath: null, httpUrl: null },
      latitude: 39.9042, longitude: 116.4074,
      dayPath: null, nightPath: null,
      everyMinutes: 60, paths: [], lastAt: 0,
    },
    perDisplay: {},
  },
};

export const SAFE_MODES = ["off", "report", "gate"] as const;
export const THEMES = ["system", "light", "dark"] as const;
export const LOCALES = ["zh-CN", "en-US"] as const;
/** 字号三档（与 tokens.css 的 html[data-text-size=…] 选择器逐字对应——改一处必须改另一处）。 */
export const TEXT_SIZES = ["sm", "md", "lg"] as const;
/** 尺寸五档（与 tokens.css 的 html[data-ui-size="…"] 选择器逐字对应——改一处必须改另一处）。 */
export const UI_SIZES = ["1", "2", "3", "4", "5"] as const;
/** 设置 schema 版本（roadmap「schema 版本字段」，2026-11-10）：写盘时带上；读到**更高**版本
 *  = 文件出自更新的应用 ⇒ 不猜字段含义，按 fail-loud 出问题结论（loadIssue 通道），
 *  字段校验照旧宽容回退（老版本读新文件不该炸，该说得清）。 */
export const SETTINGS_SCHEMA_VERSION = 1;
/** 设置面可持久化的主会话 provider 的**内置**子集：demo + 四个真实 adapter。
 *  自定义 provider 不在这个字面量里（它们是运行时才知道的），由 `isPersistableProvider` 一并放行。 */
export const PROVIDER_KINDS = ["demo", ...ENV_KEYED_PROVIDERS] as const;

/** 这个 provider 值能不能落盘：内置清单，或**已装上**的自定义 provider。
 *  为什么不是「任意字符串」：写盘的值会在下次启动被回读并拿去拨号，收下一个永远不会生效的 id
 *  等于让用户以为切过去了（静默回落）。 */
export function isPersistableProvider(v: unknown): boolean {
  if (typeof v !== "string") return false;
  return (PROVIDER_KINDS as readonly string[]).includes(v) || isKnownProviderId(v);
}

function isPanelId(v: unknown): v is PanelId {
  return typeof v === "string" && (PANEL_IDS as readonly string[]).includes(v);
}

/** 0..1 的滑杆值：越界/非数回默认（坏值不落库，与既有偏好校验同形）。 */
function unitInterval(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1 ? v : fallback;
}

/** 玻璃透明度：0..1 再收到 0.6（玻璃再厚就吃掉可读性地板的余量）。 */
function glassAlphaOf(v: unknown, fallback: number): number {
  return Math.min(0.6, unitInterval(v, fallback));
}

/** 全局搜索字段：provider 白名单、endpoint 长度上限，坏值回退默认（与壁纸同形）。
 *  只做结构校验——URL 合法性与 SSRF 在实际检索时由 web-search 闸负责，不在这里重复判。 */
const SEARCH_PROVIDERS: readonly SearchProvider[] = ["searxng", "brave", "tavily", "custom", "html"] as const;

function validateGlobalSearch(raw: unknown): GlobalSearchSettings {
  const d = DEFAULT_SETTINGS.search;
  if (typeof raw !== "object" || raw === null) return { ...d };
  const r = raw as Record<string, unknown>;
  return {
    enabled: r.enabled === true,
    provider: SEARCH_PROVIDERS.includes(r.provider as SearchProvider) ? (r.provider as SearchProvider) : d.provider,
    endpoint: typeof r.endpoint === "string" && r.endpoint.trim().length <= 4096 ? r.endpoint.trim() : d.endpoint,
    allowLocalEndpoint: r.allowLocalEndpoint === true,
  };
}

/** 全局搜索 → 工具侧 SearchConfig；enabled=false 或端点解不出合法配置 ⇒ null（= 没配）。 */
export function globalSearchConfig(settings: Pick<AppSettings, "search">): SearchConfig | null {
  if (!settings.search.enabled) return null;
  return parseSearchConfig({
    provider: settings.search.provider,
    endpoint: settings.search.endpoint || (settings.search.provider === "brave" || settings.search.provider === "tavily" ? SEARCH_DEFAULT_ENDPOINTS[settings.search.provider] : ""),
    ...(settings.search.allowLocalEndpoint ? { allowLocalEndpoint: true } : {}),
  });
}

/** 壁纸字段：kind 白名单、path 与 kind 从属（kind=none ⇒ path 归零）、revision 非负整数。 */
function validateWallpaper(raw: unknown): WallpaperSettings {
  const d = DEFAULT_SETTINGS.wallpaper;
  if (typeof raw !== "object" || raw === null) return { ...d };
  const r = raw as Record<string, unknown>;
  const kind = WALLPAPER_KINDS.includes(r.kind as WallpaperKind) ? (r.kind as WallpaperKind) : d.kind;
  const path =
    typeof r.path === "string" && r.path.trim() !== "" && r.path.length <= 4096 ? r.path : null;
  const rawUrl = typeof r.url === "string" ? r.url.trim() : "";
  // 网站壁纸只收 https：http 会混进明文、data:/blob: 等于把页面内容塞进设置。
  const url = /^https:\/\/[^\s]+$/i.test(rawUrl) && rawUrl.length <= 4096 ? rawUrl : null;
  const revision =
    typeof r.revision === "number" && Number.isInteger(r.revision) && r.revision >= 0 ? r.revision : d.revision;
  return {
    kind: kind === "web" && url === null ? "none" : kind,
    path: kind === "none" || kind === "web" ? null : path,
    url: kind === "web" ? url : null,
    opacity: unitInterval(r.opacity, d.opacity),
    scrim: unitInterval(r.scrim, d.scrim),
    glassAlpha: glassAlphaOf(r.glassAlpha, d.glassAlpha),
    revision,
    rotation: validateRotation(r.rotation, d.rotation),
    perDisplay: sanitizeDisplayMap(r.perDisplay).kept,
  };
}

function clampCoord(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== "number" || !Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
}

/** 轮换字段：间隔夹在 1..1440、路径去空且上限 32、时间戳非负整数、经纬度夹在合法范围。 */
function validateRotation(raw: unknown, fallback: WallpaperRotation): WallpaperRotation {
  if (typeof raw !== "object" || raw === null) return { ...fallback, paths: [...fallback.paths] };
  const r = raw as Record<string, unknown>;
  const minutes = typeof r.everyMinutes === "number" && Number.isFinite(r.everyMinutes)
    ? Math.min(ROTATION_MAX_MINUTES, Math.max(ROTATION_MIN_MINUTES, Math.round(r.everyMinutes)))
    : fallback.everyMinutes;
  const paths = Array.isArray(r.paths)
    ? r.paths
      .filter((p): p is string => typeof p === "string" && p.trim() !== "" && p.length <= 4096)
      .slice(0, ROTATION_MAX_PATHS)
    : [...fallback.paths];
  const lastAt = typeof r.lastAt === "number" && Number.isFinite(r.lastAt) && r.lastAt >= 0 ? r.lastAt : fallback.lastAt;
  const mode = r.mode === "dayNight" ? "dayNight" : r.mode === "weather" ? "weather"
    : r.mode === "interval" ? "interval" : fallback.mode;
  const latitude = clampCoord(r.latitude, -90, 90, fallback.latitude);
  const longitude = clampCoord(r.longitude, -180, 180, fallback.longitude);
  const pick = (v: unknown, fb: string | null): string | null =>
    typeof v === "string" && v.trim() !== "" && v.length <= 4096 ? v : fb;
  const rawWeather = (r.weather ?? {}) as { kind?: unknown; paths?: Record<string, unknown>; source?: unknown; filePath?: unknown };
  const weatherKind = isWeatherKind(rawWeather.kind) ? rawWeather.kind : "clear";
  const weatherSource = rawWeather.source === "file" ? "file" : rawWeather.source === "http" ? "http" : "manual";
  const rawUrl = (rawWeather as { httpUrl?: unknown }).httpUrl;
  const httpUrl = typeof rawUrl === "string" && /^https?:\/\//i.test(rawUrl) && rawUrl.length <= 4096 ? rawUrl : null;
  const weatherFilePath = typeof rawWeather.filePath === "string" && rawWeather.filePath.trim() !== "" && rawWeather.filePath.length <= 4096
    ? rawWeather.filePath : null;
  const weatherPaths: Partial<Record<"clear" | "clouds" | "rain" | "snow", string>> = {};
  for (const k of WEATHER_KINDS) {
    const v = rawWeather.paths?.[k];
    if (typeof v === "string" && v.trim() !== "" && v.length <= 4096) weatherPaths[k] = v;
  }
  return {
    enabled: r.enabled === true, mode,
    weather: { kind: weatherKind, paths: weatherPaths, source: weatherSource, filePath: weatherFilePath, httpUrl },
    latitude, longitude,
    dayPath: pick(r.dayPath, fallback.dayPath),
    nightPath: pick(r.nightPath, fallback.nightPath),
    everyMinutes: minutes, paths, lastAt,
  };
}

/** 逐字段校验：合法取原值，非法/缺失取默认（验收②：非法布局值回退默认）。
 *  已知键集合 = 缺省值的键集（唯一事实源）；未知键不进内存形状，但盘上**原样保留**
 *  （见 applyPatch 的「警告不丢」那一半），并由 loadWarnings() 出声。 */
export const KNOWN_SETTING_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_SETTINGS));

export function validateSettings(raw: unknown): AppSettings {
  const d = DEFAULT_SETTINGS;
  if (typeof raw !== "object" || raw === null) return structuredClone(d);
  const r = raw as Record<string, unknown>;
  const layoutRaw = (typeof r.layout === "object" && r.layout !== null ? r.layout : {}) as Record<string, unknown>;
  const open: Record<PanelId, boolean> = {
    approvals: d.layout.open.approvals === true,
    token: d.layout.open.token === true,
    git: d.layout.open.git === true,
    memory: d.layout.open.memory === true,
    plugins: d.layout.open.plugins === true,
    sidechat: d.layout.open.sidechat === true,
    agents: d.layout.open.agents === true,
    schedule: d.layout.open.schedule === true,
  };
  if (typeof layoutRaw.open === "object" && layoutRaw.open !== null) {
    for (const [k, v] of Object.entries(layoutRaw.open as Record<string, unknown>)) {
      if (isPanelId(k) && typeof v === "boolean") open[k] = v;
    }
  }
  const width =
    typeof layoutRaw.width === "number" && Number.isFinite(layoutRaw.width) && layoutRaw.width >= 10 && layoutRaw.width <= 70
      ? layoutRaw.width
      : d.layout.width;
  const activePanel = isPanelId(layoutRaw.activePanel) ? layoutRaw.activePanel : null;
  const nonNegNumber = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  const capRaw = typeof r.scheduleConcurrencyCap === "number" && Number.isInteger(r.scheduleConcurrencyCap)
    ? r.scheduleConcurrencyCap
    : null;
  // Legacy settings may store either the stable registry id or the provider wire model name.
  // Unregistered strings are discarded here; RunRequest itself remains strict-id-only.
  const model = typeof r.model === "string" && findSpecByNameOrId(effectiveModelTable(), r.model)
    ? r.model.slice(0, 200)
    : d.model;
  return {
    layout: { open, activePanel, width },
    mode: clampDefaultPermissionMode(PERMISSION_MODES.includes(r.mode as PermissionMode) ? (r.mode as PermissionMode) : d.mode),
    safeMode: SAFE_MODES.includes(r.safeMode as SafeMode) ? (r.safeMode as SafeMode) : d.safeMode,
    theme: THEMES.includes(r.theme as ThemeSetting) ? (r.theme as ThemeSetting) : d.theme,
    // v2.14：locale 白名单外回退默认（zh-CN）——与 theme 同式，非法值不落库
    locale: LOCALES.includes(r.locale as LocaleSetting) ? (r.locale as LocaleSetting) : d.locale,
    currentSession: typeof r.currentSession === "string" && r.currentSession.length > 0 ? r.currentSession : null,
    autoMemory: typeof r.autoMemory === "boolean" ? r.autoMemory : d.autoMemory,
    customInstructions: typeof r.customInstructions === "string" && Buffer.byteLength(r.customInstructions) <= CUSTOM_INSTRUCTIONS_MAX_BYTES
      ? r.customInstructions : d.customInstructions,
    subagentTools: typeof r.subagentTools === "boolean" ? r.subagentTools : d.subagentTools,
    maxBudgetUsd: nonNegNumber(r.maxBudgetUsd) ?? d.maxBudgetUsd,
    budgetPricePerMTok: nonNegNumber(r.budgetPricePerMTok) ?? d.budgetPricePerMTok,
    scheduleConcurrencyCap: capRaw !== null && capRaw >= 1 && capRaw <= 8 ? capRaw : d.scheduleConcurrencyCap,
    // M4b：onboarded / telemetry 非布尔回退默认；updateManifestUrl 非字符串回退空（未配置显式态）
    onboarded: typeof r.onboarded === "boolean" ? r.onboarded : d.onboarded,
    updateManifestUrl: typeof r.updateManifestUrl === "string" ? r.updateManifestUrl : d.updateManifestUrl,
    telemetry: typeof r.telemetry === "boolean" ? r.telemetry : d.telemetry,
    webAutoApprove: typeof r.webAutoApprove === "boolean" ? r.webAutoApprove : d.webAutoApprove,
    search: validateGlobalSearch(r.search),
    allowProxyFakeIp: typeof r.allowProxyFakeIp === "boolean" ? r.allowProxyFakeIp : d.allowProxyFakeIp,
    // 缺省开的键走 `d.` 回退（promptCache 同族）：老 settings.json 没有这个键时保持「发通知」。
    notifyOnComplete: typeof r.notifyOnComplete === "boolean" ? r.notifyOnComplete : d.notifyOnComplete,
    routingBandit: typeof r.routingBandit === "boolean" ? r.routingBandit : d.routingBandit,
    routingCascade: typeof r.routingCascade === "boolean" ? r.routingCascade : d.routingCascade,
    actionFusion: r.actionFusion === true,
    // promptCache 缺省开 ⇒ 读法回退 `d.`（同 autoMemory/telemetry），不能用 `=== true`：
    // 旧 settings JSON 里没这个键时 `undefined === true` 会把"缺省开"变成对老用户仍然是关。
    promptCache: typeof r.promptCache === "boolean" ? r.promptCache : d.promptCache,
    requestMetering: r.requestMetering === true,
    observationPack: r.observationPack === true,
    evidenceReceipts: r.evidenceReceipts === true,
    economicCompaction: r.economicCompaction === true,
    // 缺省开的键一律走 `d.` 回退（`promptCache` / `autoVerify` 同族）：写成 `=== true` 会让
    // 「缺省开」对每一台已写过 settings 文件的机器静默变成「关」——2026-09-27 翻默认时踩过。
    impactAnalysis: typeof r.impactAnalysis === "boolean" ? r.impactAnalysis : d.impactAnalysis,
    // 缺省开的键一律走 `d.` 回退（上一条 `promptCache` 同族）：写成 `=== true` 会让「缺省开」
    // 对每一台已写过 settings 文件的机器静默变成「关」——而 §483 要的正是默认开。
    autoVerify: typeof r.autoVerify === "boolean" ? r.autoVerify : d.autoVerify,
    // 缺省关的键才用 `=== true`（上面那条规矩的反面：默认关时严格真值才不会把 false 读成缺省）
    autoVerifyRepair: r.autoVerifyRepair === true,
    planRequiredByDefault: r.planRequiredByDefault === true,
    // 缺省开的键走 `d.` 回退（promptCache 同族）：老 settings.json 无此键时保持「唤醒」不被静默关掉。
    keepAwake: typeof r.keepAwake === "boolean" ? r.keepAwake : d.keepAwake,
    windowVibrancy: r.windowVibrancy === true,
    ctrlTabCycle: typeof r.ctrlTabCycle === "boolean" ? r.ctrlTabCycle : d.ctrlTabCycle,
    // 2026-10-18 字号档：白名单外（含旧档案没这个键）回退 "md" = --rem-scale 1 = 与今天逐像素一致。
    textSize: TEXT_SIZES.includes(r.textSize as TextSizeSetting) ? (r.textSize as TextSizeSetting) : d.textSize,
    // 2026-10-20 尺寸档：白名单外（含旧档案没这个键）回退 "2" = --size-scale 1 = 与今天逐像素一致。
    uiSize: UI_SIZES.includes(r.uiSize as UiSizeSetting) ? (r.uiSize as UiSizeSetting) : d.uiSize,
    provider: isPersistableProvider(r.provider) ? (r.provider as ProviderKind) : d.provider,
    model,
    // 工作区：非空字符串取原值（越界长度回退默认，避免把畸形路径带进 run 装配）；其余回退 null
    workspace:
      typeof r.workspace === "string" && r.workspace.trim() !== "" && r.workspace.length <= 4096
        ? r.workspace
        : d.workspace,
    wallpaper: validateWallpaper(r.wallpaper),
  };
}

/** settings 存储：内存缓存 + 每次写盘（原子写），多实例（重新加载 = 新实例）读到磁盘真相。 */
/** 首次读盘发现的问题。`missing` 不算：新档案没有文件是正常的。 */
export interface SettingsLoadIssue {
  kind: "invalid-json" | "unreadable" | "future-version";
  message: string;
  /** 出问题的那个文件（界面横幅/CLI 警告要能指向盘上位置）。 */
  path: string;
}

/** 首次读盘的**软**警告（不拦加载、拦不住加载）：roadmap「未知键统一警告不丢」（2026-11-10）。
 *  未知键在盘上原样保留（applyPatch 的合并基是盘上原文），但必须出声——「警告不丢」的警告那一半。 */
export interface SettingsLoadWarnings {
  /** 校验器不认识、但已原样保留在盘上的顶层键。 */
  unknownKeys: string[];
  /** 文件的 schema 版本比当前应用新 ⇒ 字段含义未知，不猜（fail-visible，不静默当 v1 读）。 */
  futureVersion: number | null;
  /** 盘上的默认档是「完全允许」，已夹回「需要审批」并写回（2026-12-06）。
   *  完全允许只能是任务级覆盖，不得当新任务的起点——降档必须通知，不静默。 */
  permissionDefaultDowngraded: boolean;
}

const EMPTY_WARNINGS: SettingsLoadWarnings = { unknownKeys: [], futureVersion: null, permissionDefaultDowngraded: false };

export class SettingsStore {
  private cache: AppSettings | null = null;
  /** 只记第一次读盘的结论；写盘成功后清空（文件已被修好）。字段级回退（宽度越界之类）不在此列。 */
  private issue: SettingsLoadIssue | null = null;
  /** 同 issue 的纪律：只记第一次读盘的软警告；写盘后清空（盘上已是全认识形状）。 */
  private warnings: SettingsLoadWarnings = EMPTY_WARNINGS;

  /** 调用方（CLI 提示 / 设置页横幅）据此把「你的设置没有生效」说出来，而不是静默用缺省。 */
  loadIssue(): SettingsLoadIssue | null {
    return this.issue;
  }

  /** 软警告读端（roadmap「未知键统一警告不丢」的「警告」一半；「不丢」在 applyPatch）。 */
  loadWarnings(): SettingsLoadWarnings {
    return this.warnings;
  }
  /* 写队列。此前「取合并基 → 写盘 → 更新缓存」三步之间没有串行化，同窗口两笔 set 会撞两台：
     ① 临时文件名只用 pid + 毫秒（那次硬化治的是**跨进程**固定名覆写，同进程同毫秒仍是同一个名）
       ⇒ 先 rename 的把文件搬走，后 rename 的直接抛 ENOENT，用户看到「保存设置失败」而屏幕已经改了；
     ② 就算错开毫秒，两笔都拿同一份**旧缓存**当合并基 ⇒ 后落地的那笔把对方刚写的字段原样盖回。
     燃料是现成的：layout 那一笔包在 renderSide 外层（每帧重绘一笔），设置页点一下又是一笔。 */
  private writes: Promise<unknown> = Promise.resolve();

  constructor(private readonly filePath: string, private readonly source: "host" | "workspace" = "host") {}

  /** 仓库可设置运行偏好，不能自行授权联网免审批。 */
  async webAutoApproveForRun(): Promise<boolean> {
    return this.source === "host" && (await this.get()).webAutoApprove === true;
  }

  /** 运行时读全局搜索配置：只有宿主来源能给（workspace 来源的 settings 不许冒充全局）。
   *  enabled=false / 没配端点 ⇒ null，由调用方回退项目配置或 fail-closed。 */
  async globalSearchConfigForRun(): Promise<SearchConfig | null> {
    if (this.source !== "host") return null;
    return globalSearchConfig(await this.get());
  }

  /** 读取：首读落盘校验（坏文件回退默认），后续走缓存。 */
  async get(): Promise<AppSettings> {
    if (this.cache) return this.cache;
    const read = await this.readDisk();
    // 首读可能晚于另一笔 get/set 完成，迟到的旧结果不能覆盖已更新的缓存（也不能把已修好的文件记成坏的）。
    if (this.cache === null) {
      this.cache = read.settings;
      if (read.issue !== null) this.issue = read.issue;
      this.warnings = read.warnings;
      // 存量 full-access 默认档：**立刻写回**。只夹在读端不写盘，会让文件与生效值
      // 成为两个真相（下一次 applyPatch 拿盘上原文当合并基，又把 full-access 写回去）。
      // 只在首读做一次；坏文件（issue 非空）不写——不能拿回退值覆盖用户原文。
      // 排在写队列里，不与在写的 patch 交错。
      if (read.warnings.permissionDefaultDowngraded && read.issue === null) {
        this.writes = this.writes.then(async () => {
          const raw = await this.readRaw();
          if (raw === null) return;
          await this.persist({ ...raw, mode: read.settings.mode });
        }).catch(() => undefined);
      }
    }
    return this.cache;
  }

  /** A run resolves these preferences against its own workspace, independent of the UI cache. */
  async runModelPreferences(): Promise<Pick<AppSettings, "provider" | "model">> {
    const raw = await this.readRaw();
    const cached = await this.get();
    return {
      provider: typeof raw?.provider === "string" && PROVIDER_ID_RE.test(raw.provider) ? raw.provider : cached.provider,
      model: typeof raw?.model === "string" && raw.model.length <= 200 ? raw.model : cached.model,
    };
  }

  /** 重新读盘（外部修好/改坏文件后由设置页「重新读取」触发）：丢掉缓存与旧失败结论，按盘上内容重来。
   *  排在写队列里——不能与在写的 patch 交错，否则会把刚写的字段读回旧值。 */
  async reload(): Promise<AppSettings> {
    const next = this.writes.then(async () => {
      const read = await this.readDisk();
      this.cache = read.settings;
      this.issue = read.issue; // 修好 ⇒ 清空；仍坏 ⇒ 换成这一次的结论
      this.warnings = read.warnings;
      return this.cache;
    });
    this.writes = next.catch(() => undefined);
    return next;
  }

  private async readDisk(): Promise<{ settings: AppSettings; issue: SettingsLoadIssue | null; warnings: SettingsLoadWarnings }> {
    let raw: unknown = null;
    let issue: SettingsLoadIssue | null = null;
    try {
      const text = await readFile(this.filePath, "utf8");
      try {
        raw = JSON.parse(text) as unknown;
      } catch (error) {
        issue = { kind: "invalid-json", message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`, path: this.filePath };
      }
    } catch (error) {
      // 文件不存在 = 新档案（不是问题）；其余（权限 / 路径是目录）都该被说出来。
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        issue = { kind: "unreadable", message: `读取失败：${error instanceof Error ? error.message : String(error)}`, path: this.filePath };
      }
    }
    // 软警告（不拦加载）：schema 版本超前与未知键都只在**文件真读到**时才有意义。
    let warnings: SettingsLoadWarnings = EMPTY_WARNINGS;
    if (issue === null && raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      const r = raw as Record<string, unknown>;
      const version = r.version;
      const future = typeof version === "number" && Number.isInteger(version) && version > SETTINGS_SCHEMA_VERSION ? version : null;
      // 版本超前 = 文件出自更新的应用：不猜字段含义，走 issue 通道 fail-visible（比静默当 v1 读诚实）。
      if (future !== null) issue = { kind: "future-version", message: `设置文件出自新版本的应用（schema v${String(future)} > v${String(SETTINGS_SCHEMA_VERSION)}）：未知字段按默认回退，保存会把它们覆盖成已知形状`, path: this.filePath };
      const unknownKeys = Object.keys(r)
        .filter((k) => k !== "version" && !KNOWN_SETTING_KEYS.has(k))
        .sort();
      // 存量迁移（2026-12-06 业主裁）：盘上拿「完全允许」当默认档 ⇒ validateSettings 已夹回
      // 「需要审批」。这里只负责**把这件事说出来**，静默降档比不降档更坏。
      warnings = { unknownKeys, futureVersion: future, permissionDefaultDowngraded: r.mode === "full-access" };
    }
    return { settings: validateSettings(raw), issue, warnings };
  }

  /** 部分更新：深合并 layout，其余浅合并；原子写盘后返回新值。写入按发起顺序串行。 */
  async set(patch: Partial<Omit<AppSettings, "layout">> & { layout?: Partial<LayoutState> }): Promise<AppSettings> {
    const next = this.writes.then(() => this.applyPatch(patch));
    // 一次写失败（磁盘满 / 权限）只回给当次调用者，不得把后面排队的写全卡死。
    this.writes = next.catch(() => undefined);
    return next;
  }

  /** 迁移只在现有指令为空时写入，检查和提交共用设置写队列。 */
  async importCustomInstructions(content: string): Promise<boolean> {
    const next = this.writes.then(async () => {
      const current = await this.get();
      if (this.issue !== null) throw new Error("请先修复设置文件");
      const raw = (await this.readRaw())?.customInstructions;
      if (current.customInstructions.trim() !== "" || (typeof raw === "string" && raw.trim() !== "")) return false;
      await this.applyPatch({ customInstructions: content });
      return true;
    });
    this.writes = next.catch(() => undefined);
    return next;
  }

  private async applyPatch(patch: Partial<Omit<AppSettings, "layout">> & { layout?: Partial<LayoutState> }): Promise<AppSettings> {
    if ("customInstructions" in patch &&
      (typeof patch.customInstructions !== "string" || Buffer.byteLength(patch.customInstructions) > CUSTOM_INSTRUCTIONS_MAX_BYTES)) {
      throw new Error(`自定义指令最多 ${CUSTOM_INSTRUCTIONS_MAX_BYTES} 字节`);
    }
    const cur = await this.get();
    if ("customInstructions" in patch && this.issue !== null) throw new Error("请先修复设置文件");
    /* 标量字段整体浅合并——旧写法把 26 个键名手抄成一条布尔表达式，只有列在里面的键才生效：
       往 AppSettings 加一个字段而忘了抄进名单，set() 会把它**连同整笔 patch** 静默丢成 {}
       （与 606fe7f 那两份名单同族）。名单由类型本身覆盖，没有可漂移的副本。 */
    const { layout: layoutPatch, ...scalars } = patch;
    const next: AppSettings = {
      ...cur,
      ...scalars,
      layout: layoutPatch
        ? {
            open: layoutPatch.open ? { ...cur.layout.open, ...layoutPatch.open } : cur.layout.open,
            activePanel: layoutPatch.activePanel !== undefined ? layoutPatch.activePanel : cur.layout.activePanel,
            width: layoutPatch.width !== undefined ? layoutPatch.width : cur.layout.width,
          }
        : cur.layout,
    };
    const validated = validateSettings(next);
    // 「不丢」的那一半（roadmap 未知键，2026-11-10）：合并基从「校验后的已知键」扩成
    // 「盘上原文」——校验器不认识的顶层键原样写回，任何一笔无关 set() 都不再把它们洗掉。
    // 已知键用校验后的值覆盖（回退默认也要落盘，坏值不该留在盘上）。
    const raw = await this.readRaw();
    const persisted: Record<string, unknown> = { ...(raw ?? {}) };
    for (const [k, v] of Object.entries(validated as unknown as Record<string, unknown>)) persisted[k] = v;
    persisted.version = SETTINGS_SCHEMA_VERSION;
    // 把「调用方这次没改、但校验器不认识」的 provider/model 原样写回磁盘（既有特例保持）：
    // 自定义 provider 在注册表未装载时会回退 demo，而随后任何一笔 layout 写都会把 demo
    // 持久化 ⇒ 配置修好后用户偏好也回不来（静默走 demo）。内存仍用校验后的值。
    for (const key of ["provider", "model"] as const) {
      if ((scalars as Record<string, unknown>)[key] === undefined && typeof raw?.[key] === "string") {
        persisted[key] = raw[key];
      }
    }
    await this.persist(persisted);
    this.cache = validated;
    this.issue = null;
    this.warnings = EMPTY_WARNINGS; // 盘上已是全认识形状（未知键已保留并出过声）
    return validated;
  }

  /** 磁盘原文（合并基的「不认识但别丢」那一半）。坏文件 = null。 */
  private async readRaw(): Promise<Record<string, unknown> | null> {
    try {
      const raw = JSON.parse(await readFile(this.filePath, "utf8")) as unknown;
      return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
    } catch {
      return null;
    }
  }

  /** 原子写（临时文件 + rename，中断自愈）。 */
  private async persist(s: Record<string, unknown>): Promise<void> {
    await writeFileAtomic(this.filePath, JSON.stringify(s, null, 2), { mode: 0o600 });
  }
}
