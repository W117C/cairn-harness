// 运行时面的桌面投影：把事件流里最后一次 `session_meta_update.runtimeFace` 解成可渲染读数。
//
// 纯模块（I3）：只吃事件流、只吐视图数据；不读时钟、不做 IO。读侧形状校验来自
// `src/agent/runtime-face-log.ts`（零 Node 依赖），与 CLI `--replay` 用的是**同一份**解析器
// ——两处各写一份的话，桌面说「读得动」而回放说「读不动」这种分歧迟早发生。
import {
  runtimeFaceFromEvents,
  type RuntimeFaceFromLog,
} from "../../../../../src/agent/runtime-face-log";

/** 检查器「内核」页要的一屏读数。`face` 缺席/坏形状原样带出，由组件决定怎么显示。 */
export interface RuntimeFaceView {
  state: RuntimeFaceFromLog;
  /** 行号（1-based，与回放 `#N` 同源）。absent = null。 */
  eventId: number | null;
  /** 人读的档位名；`settings.kernelProfile` 缺席 = null（旧版本没记，不猜）。 */
  profile: string | null;
  /** 选档依据（`explicit` / `auto:deep-hint` …）；缺席 = null（旧版本没记）。 */
  profileReason: string | null;
  /** 数值/布尔读数从 `settings` 里取；缺席一律 null（**不折成 0/false**）。 */
  maxSteps: number | null;
  thinking: string | null;
  /** 用户显式思考档（压过档位表）；`null` = 用户没显式指定（不是「没记」——档位表那格另算）。 */
  thinkingExplicit: string | null;
  autoVerifyRepair: boolean | null;
  deliveryRepair: boolean | null;
  /** 质量模式；`null` = 这份日志没记（旧版本，不是 false）。 */
  quality: boolean | null;
  /** plan 模式（未批准方案即禁写）；`null` = 没记。 */
  planRequired: boolean | null;
  /** 用户全局指令字符数；`null` = 没记（旧版本，不是「没有指令」）。 */
  customInstructionsChars: number | null;
  /** 系统附加提示字符数（自进化/经验注记 + hooks 上下文）；`null` = 没记（旧版本，不是 0 字）。 */
  promptExtrasChars: number | null;
  compactionRatio: number | null;
  toolFace: string | null;
  pluginFace: string | null;
  settingsFace: string | null;
  toolCount: number;
  toolSpecChars: number | null;
  /** 技能路由面读数；`null` = 没记（旧版本，不是「0 字符」）。 */
  skillsChars: number | null;
  skillsDropped: number | null;
  skillsNameOnly: number | null;
  pluginCount: number;
  /** 插件装载状态；`null` = 这份日志没记（旧版本，不折成正常）。 */
  pluginState: "ok" | "broken" | null;
  /** 连不上的 MCP server；`null` = 没记（旧版本，不是「都连上了」）。 */
  mcpFailed: string[] | null;
  /** 内容包账本状态；`null` = 没记。 */
  contentPackState: "ok" | "broken" | null;
  /** 没注入的内容包；`null` = 没记。 */
  contentPacksSkipped: string[] | null;
  /** 模块包数；`null` = 这份日志没记模块包面（旧版本，不是 0）。 */
  bundleCount: number | null;
  bundleFace: string | null;
  /** 模块包账本状态；`null` = 这份日志没记（旧版本，不折成正常）。 */
  bundleState: "ok" | "broken" | null;
  /** 盘上有但没进模型面的模块包；`null` = 没记（旧版本，不是空）。 */
  bundleSkipped: string[] | null;
  provider: string | null;
  model: string | null;
  appVersion: string | null;
  protocolVersion: number | null;
}

function numOf(settings: Readonly<Record<string, string>> | null, key: string): number | null {
  if (settings === null) return null;
  const raw = settings[key];
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function boolOf(settings: Readonly<Record<string, string>> | null, key: string): boolean | null {
  if (settings === null) return null;
  const raw = settings[key];
  if (raw === "true") return true;
  if (raw === "false") return false;
  return null;
}

function strOf(settings: Readonly<Record<string, string>> | null, key: string): string | null {
  if (settings === null) return null;
  const raw = settings[key];
  return raw === undefined || raw === "" ? null : raw;
}

/** 纯投影：同一份事件流必得同一份读数。 */
export function runtimeFaceViewOf(events: readonly { type: string }[]): RuntimeFaceView {
  const state = runtimeFaceFromEvents(events);
  if (state.kind !== "ok") {
    return {
      state,
      eventId: state.kind === "absent" ? null : state.eventId,
      profile: null,
      profileReason: null,
      maxSteps: null,
      thinking: null,
      thinkingExplicit: null,
      autoVerifyRepair: null,
      deliveryRepair: null,
      quality: null,
      planRequired: null,
      customInstructionsChars: null,
      promptExtrasChars: null,
      compactionRatio: null,
      toolFace: null,
      pluginFace: null,
      settingsFace: null,
      toolCount: 0,
      toolSpecChars: null,
      skillsChars: null,
      skillsDropped: null,
      skillsNameOnly: null,
      pluginCount: 0,
      pluginState: null,
      mcpFailed: null,
      contentPackState: null,
      contentPacksSkipped: null,
      bundleCount: null,
      bundleFace: null,
      bundleState: null,
      bundleSkipped: null,
      provider: null,
      model: null,
      appVersion: null,
      protocolVersion: null,
    };
  }
  const face = state.face;
  return {
    state,
    eventId: state.eventId,
    profile: strOf(face.settings, "kernelProfile"),
    profileReason: face.kernelReason ?? null,
    maxSteps: numOf(face.settings, "kernelMaxSteps"),
    thinking: strOf(face.settings, "kernelThinking"),
    thinkingExplicit: strOf(face.settings, "thinkingExplicit"),
    autoVerifyRepair: boolOf(face.settings, "kernelAutoVerifyRepair"),
    deliveryRepair: boolOf(face.settings, "kernelDeliveryRepair"),
    quality: boolOf(face.settings, "quality"),
    planRequired: boolOf(face.settings, "planRequired"),
    customInstructionsChars: numOf(face.settings, "customInstructionsChars"),
    promptExtrasChars: face.promptExtras?.chars ?? null,
    compactionRatio: numOf(face.settings, "kernelCompactionRatio"),
    toolFace: face.toolFace,
    pluginFace: face.pluginFace,
    settingsFace: face.settingsFace,
    toolCount: face.toolNames.length,
    // 缺席 = 这个版本没记（不是 0）：老日志不该被读成「工具面 0 字符」。
    toolSpecChars: face.toolSpecChars ?? null,
    skillsChars: face.skillsFace?.chars ?? null,
    skillsDropped: face.skillsFace?.dropped ?? null,
    skillsNameOnly: face.skillsFace?.nameOnly ?? null,
    pluginCount: face.plugins.length,
    pluginState: face.pluginState ?? null,
    mcpFailed: face.mcpFailed ?? null,
    contentPackState: face.contentPackState ?? null,
    contentPacksSkipped: face.contentPacksSkipped ?? null,
    bundleCount: face.bundles === undefined ? null : face.bundles.length,
    bundleFace: face.bundleFace ?? null,
    bundleState: face.bundleState ?? null,
    bundleSkipped: face.bundleSkipped ?? null,
    provider: strOf(face.settings, "provider"),
    model: strOf(face.settings, "model"),
    appVersion: face.appVersion,
    protocolVersion: face.protocolVersion,
  };
}
