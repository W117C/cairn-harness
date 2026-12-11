import { CUSTOM_INSTRUCTIONS_MAX_BYTES } from "../user-instructions";
export { CUSTOM_INSTRUCTIONS_MAX_BYTES } from "../user-instructions";
// 主进程 settings 存储（§10.7 layout.get|set + §13 设置页）：JSON 文件，原子写，加载时逐字段校验，
// 非法值回退默认（验收：写入后重新加载得到相同布局 / 非法布局值回退默认）。electron-free，可 headless 单测。
import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "../atomic-write";
import { isRecord } from "../is-record";
import { withProcessLockFile } from "./lock-file";
import { ENV_KEYED_PROVIDERS } from "../providers/env-keys";
import { PROVIDER_ID_RE } from "../providers/provider-identifiers";
import { effectiveModelTable, findSpecByNameOrId, isKnownProviderId } from "../providers/registry";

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
import { PERMISSION_MODES, type PermissionMode } from "../permissions/modes";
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
  /** 联网免批（2026-11-05 业主裁「为什么每次都要问」）：开 = web_search / web_fetch 在所有档
   *  免审批（以内存 allow 规则种进每场 run，不落 permissions.json）；关（缺省）= 照旧逐次出卡。
   *  出网仍是「外部不可信输入」——开关只是把「问不问」的决定权交给用户，风险通道（SSRF 面的
   *  命令侧判据）原样不动。 */
  webAutoApprove: boolean;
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
  autoMemory: true,
  customInstructions: "",
  subagentTools: true,
  maxBudgetUsd: 0,
  budgetPricePerMTok: 0,
  scheduleConcurrencyCap: 2,
  onboarded: false,
  updateManifestUrl: "",
  telemetry: false,
  webAutoApprove: false,
  notifyOnComplete: true,
  routingBandit: false,
  routingCascade: false,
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
  provider: "demo",
  model: "",
  workspace: null,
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
const settingKeys = Object.keys(DEFAULT_SETTINGS) as (keyof AppSettings)[];
export const KNOWN_SETTING_KEYS: ReadonlySet<string> = new Set(settingKeys);

function validateLayout(raw: unknown): LayoutState {
  const layout = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const open = { ...DEFAULT_SETTINGS.layout.open };
  if (typeof layout.open === "object" && layout.open !== null) {
    for (const [key, value] of Object.entries(layout.open)) {
      if (isPanelId(key) && typeof value === "boolean") open[key] = value;
    }
  }
  const width = typeof layout.width === "number" && Number.isFinite(layout.width) && layout.width >= 10 && layout.width <= 70
    ? layout.width : DEFAULT_SETTINGS.layout.width;
  return { open, activePanel: isPanelId(layout.activePanel) ? layout.activePanel : null, width };
}

function choice<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? value as T : fallback;
}

function nonNegative(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

// Booleans follow their declared defaults. Every other setting has a typed validator.
type SettingValidators = {
  [Key in keyof AppSettings as AppSettings[Key] extends boolean ? never : Key]: (value: unknown) => AppSettings[Key];
};

const settingValidators: SettingValidators = {
  layout: validateLayout,
  mode: (value) => choice(value, PERMISSION_MODES, DEFAULT_SETTINGS.mode),
  safeMode: (value) => choice(value, SAFE_MODES, DEFAULT_SETTINGS.safeMode),
  theme: (value) => choice(value, THEMES, DEFAULT_SETTINGS.theme),
  locale: (value) => choice(value, LOCALES, DEFAULT_SETTINGS.locale),
  currentSession: (value) => typeof value === "string" && value.length > 0 ? value : null,
  customInstructions: (value) => typeof value === "string" && Buffer.byteLength(value) <= CUSTOM_INSTRUCTIONS_MAX_BYTES
    ? value : DEFAULT_SETTINGS.customInstructions,
  maxBudgetUsd: (value) => nonNegative(value, DEFAULT_SETTINGS.maxBudgetUsd),
  budgetPricePerMTok: (value) => nonNegative(value, DEFAULT_SETTINGS.budgetPricePerMTok),
  scheduleConcurrencyCap: (value) => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 8
    ? value : DEFAULT_SETTINGS.scheduleConcurrencyCap,
  updateManifestUrl: (value) => typeof value === "string" ? value : DEFAULT_SETTINGS.updateManifestUrl,
  textSize: (value) => choice(value, TEXT_SIZES, DEFAULT_SETTINGS.textSize),
  uiSize: (value) => choice(value, UI_SIZES, DEFAULT_SETTINGS.uiSize),
  provider: (value) => isPersistableProvider(value) ? value as ProviderKind : DEFAULT_SETTINGS.provider,
  // Legacy settings may store a registered wire model name or a stable registry ID.
  model: (value) => typeof value === "string" && findSpecByNameOrId(effectiveModelTable(), value)
    ? value.slice(0, 200) : DEFAULT_SETTINGS.model,
  workspace: (value) => typeof value === "string" && value.trim() !== "" && value.length <= 4096
    ? value : DEFAULT_SETTINGS.workspace,
  wallpaper: validateWallpaper,
};

export function validateSettings(raw: unknown): AppSettings {
  if (typeof raw !== "object" || raw === null) return structuredClone(DEFAULT_SETTINGS);
  const input = raw as Record<string, unknown>;
  const settings: Record<string, unknown> = {};
  for (const key of settingKeys) {
    const fallback = DEFAULT_SETTINGS[key];
    const value = input[key];
    if (typeof fallback === "boolean") {
      settings[key] = typeof value === "boolean" ? value : fallback;
    } else {
      settings[key] = settingValidators[key as keyof SettingValidators](value);
    }
  }
  return settings as unknown as AppSettings;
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
}

const EMPTY_WARNINGS: SettingsLoadWarnings = { unknownKeys: [], futureVersion: null };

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

  private enqueue<T>(operation: () => Promise<T>, persist = false): Promise<T> {
    const next = this.writes.then(() => persist
      ? withProcessLockFile(this.filePath + ".lock", operation, {
          mode: 0o600, unavailableMessage: "其他进程正在保存设置，请稍后重试",
        })
      : operation());
    this.writes = next.catch(() => undefined);
    return next;
  }

  /** 仓库可设置运行偏好，不能自行授权联网免审批。 */
  async webAutoApproveForRun(): Promise<boolean> {
    return this.source === "host" && (await this.get()).webAutoApprove === true;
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
    }
    return this.cache;
  }

  /** A run resolves these preferences against its own workspace, independent of the UI cache. */
  async runModelPreferences(): Promise<Pick<AppSettings, "provider" | "model">> {
    const { raw } = await this.readRaw();
    const cached = await this.get();
    return {
      provider: typeof raw?.provider === "string" && PROVIDER_ID_RE.test(raw.provider) ? raw.provider : cached.provider,
      model: typeof raw?.model === "string" && raw.model.length <= 200 ? raw.model : cached.model,
    };
  }

  /** 重新读盘（外部修好/改坏文件后由设置页「重新读取」触发）：丢掉缓存与旧失败结论，按盘上内容重来。
   *  排在写队列里——不能与在写的 patch 交错，否则会把刚写的字段读回旧值。 */
  async reload(): Promise<AppSettings> {
    return this.enqueue(async () => {
      const read = await this.readDisk();
      this.cache = read.settings;
      this.issue = read.issue; // 修好 ⇒ 清空；仍坏 ⇒ 换成这一次的结论
      this.warnings = read.warnings;
      return this.cache;
    });
  }

  private async readDisk() {
    const read = await this.readRaw();
    const { raw } = read;
    let issue = read.issue;
    let warnings: SettingsLoadWarnings = EMPTY_WARNINGS;
    if (raw !== null) {
      const version = raw.version;
      const future = typeof version === "number" && Number.isInteger(version) && version > SETTINGS_SCHEMA_VERSION ? version : null;
      // 版本超前 = 文件出自更新的应用：不猜字段含义，走 issue 通道 fail-visible（比静默当 v1 读诚实）。
      if (future !== null) issue = { kind: "future-version", message: `设置文件出自新版本的应用（schema v${String(future)} > v${String(SETTINGS_SCHEMA_VERSION)}）：未知字段按默认回退，保存会把它们覆盖成已知形状`, path: this.filePath };
      const unknownKeys = Object.keys(raw)
        .filter((k) => k !== "version" && !KNOWN_SETTING_KEYS.has(k))
        .sort();
      warnings = { unknownKeys, futureVersion: future };
    }
    return { raw, settings: validateSettings(raw), issue, warnings };
  }

  /** 部分更新：深合并 layout，其余浅合并；原子写盘后返回新值。写入按发起顺序串行。 */
  async set(patch: Partial<Omit<AppSettings, "layout">> & { layout?: Partial<LayoutState> }): Promise<AppSettings> {
    return this.enqueue(() => this.applyPatch(patch), true);
  }

  /** 迁移只在现有指令为空时写入，检查和提交共用设置写队列。 */
  async importCustomInstructions(content: string): Promise<boolean> {
    return this.enqueue(async () => {
      const read = await this.readDisk();
      const current = this.cache ?? read.settings;
      if (this.issue !== null || read.issue !== null) throw new Error("请先修复设置文件");
      const raw = read.raw?.customInstructions;
      if (current.customInstructions.trim() !== "" || (typeof raw === "string" && raw.trim() !== "")) return false;
      await this.applyPatch({ customInstructions: content }, read);
      return true;
    }, true);
  }

  private async applyPatch(
    patch: Partial<Omit<AppSettings, "layout">> & { layout?: Partial<LayoutState> },
    snapshot?: Awaited<ReturnType<SettingsStore["readDisk"]>>,
  ): Promise<AppSettings> {
    if ("customInstructions" in patch &&
      (typeof patch.customInstructions !== "string" || Buffer.byteLength(patch.customInstructions) > CUSTOM_INSTRUCTIONS_MAX_BYTES)) {
      throw new Error(`自定义指令最多 ${CUSTOM_INSTRUCTIONS_MAX_BYTES} 字节`);
    }
    const { raw, settings, issue } = snapshot ?? await this.readDisk();
    const cur = raw === null ? this.cache ?? settings : settings;
    if ("customInstructions" in patch && (issue !== null || this.issue !== null)) throw new Error("请先修复设置文件");
    // 所有标量统一合并，只给 layout 保留按现有面板状态合并的规则。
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
    // 同一份磁盘快照保留未识别字段。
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
    await writeFileAtomic(this.filePath, JSON.stringify(persisted, null, 2), { mode: 0o600 });
    this.cache = validated;
    this.issue = null;
    this.warnings = EMPTY_WARNINGS; // 盘上已是全认识形状（未知键已保留并出过声）
    return validated;
  }

  private async readRaw(): Promise<{ raw: Record<string, unknown> | null; issue: SettingsLoadIssue | null }> {
    let text: string;
    try {
      text = await readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { raw: null, issue: null };
      return { raw: null, issue: { kind: "unreadable", message: `读取失败：${error instanceof Error ? error.message : String(error)}`, path: this.filePath } };
    }
    try {
      const raw: unknown = JSON.parse(text);
      return { raw: isRecord(raw) ? raw : null, issue: null };
    } catch (error) {
      return { raw: null, issue: { kind: "invalid-json", message: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}`, path: this.filePath } };
    }
  }
}
