// 运行时面指纹（动态加载的可重放底座）。
//
// 为什么需要它：Cairn 的卖点是「同一份 JSONL 能逐字重放、分叉、审计」。一旦工具面、
// 插件面、配置能在 run 之间变化（动态加载），同一份日志回放出来就可能是另一套行为——
// 那「可重放」就只剩日志格式，没有语义。本模块把「这一次 run 到底用了哪张面」压成一个
// 稳定指纹，由调用方写进 `session_meta_update.runtimeFace`，重放时再算一遍当前面做对比。
//
// 纪律（与 `src/agent/reproducibility.ts` 同源）：
// - 零 IO、零时钟、零随机：同一份输入必得同一份输出。
// - 指纹里**不放**绝对路径、毫秒时间戳、进程 id——这些是环境事实，不是行为身份。
// - 排序后再哈希：`Object.keys` 的顺序不该改变「这是同一张面」的结论。
// - 缺字段 ≠ 空值：缺席的输入按「未记录」处理，由调用方决定要不要报漂移，本模块不替它猜。
import { createHash } from "node:crypto";
import type { RuntimeFaceStamp } from "./runtime-face-log";

export { parseRuntimeFaceStamp, runtimeFaceFromEvents } from "./runtime-face-log";
export type { RuntimeFaceFromLog, RuntimeFaceStamp } from "./runtime-face-log";

/** 一份运行时面的**声明**（写日志前的那一份，人可读）。 */
export interface RuntimeFaceInput {
  /** 本 run 模型可见的工具名（已排序或未排序都行，指纹前统一排序）。 */
  toolNames: readonly string[];
  /** 插件/散装 skill 的 `name@指纹` 清单。指纹缺席的条目按 `name@unrecorded` 记——
   *  「没算指纹」与「指纹是空串」必须分得开。 */
  plugins: readonly { name: string; fingerprint?: string | null }[];
  /** 模块包（SEMA bundle）的 `bundle.<id>@指纹` 清单。**可选**：缺席 = 这个调用方不记录
   *  模块包面（旧调用方/旧日志），不折成空数组——否则「没记」会被漂移报告读成
   *  「移除了所有模块包」。 */
  bundles?: readonly { name: string; fingerprint?: string | null }[];
  /** 模块包账本的**读取状态**。缺席 = 旧调用方没记。
   *  `broken` = 账本读不动 ⇒ 本轮跳过装载。此时**不写** `bundles`（写空数组会把
   *  「账本坏了、不知道有几个包」说成「一个包都没有」）。 */
  bundleState?: "ok" | "broken";
  /** 盘上有、但本轮**没进模型面**的模块包（拒载 / 装载失败）。
   *  只记 `bundle.<id>@<version>:<refused|failed>`——原因文本可能带绝对路径，不进面。 */
  bundleSkipped?: readonly { name: string; version: string; kind: "refused" | "failed" }[];
  /** 插件/散装 skill 的**装载状态**。缺席 = 旧调用方没记（不折成 ok）。
   *  `broken` = 装载过程抛错、本轮零插件降级——此时 `plugins: []` 说的是「一个都没载进来」，
   *  不是「本来就没有插件」。两者混成同一个空清单，审计就把一次失败读成了正常配置。 */
  pluginState?: "ok" | "broken";
  /** 本轮 MCP server 的失败清单（`plugin/server`）。**只记名字，不记错误文本**：
   *  错误里常带 URL / header / 密钥片段，整段抄进日志等于把它复制到每份会话。
   *  为什么要记：插件装载成功 ≠ 插件面完整——server 连不上时那一批工具根本不在模型面里，
   *  而 `plugins` 清单与 `pluginState` 都还是正常的。缺席 = 旧调用方没记。 */
  mcpFailed?: readonly string[];
  /** 内容包（content-pack）注入面。**缺席 = 旧调用方没记**。
   *  `broken` = 账本读不动、本轮跳过注入；`skipped` = 盘上有包但没注入（摘要不符/超帽/拒载）。
   *  它改的是**系统提示词正文**——不记的话，回放会以为两轮看到的是同一段前缀。 */
  contentPackState?: "ok" | "broken";
  /** 真正拼进系统提示词的包（`id@version`）。 */
  contentPacks?: readonly string[];
  /** 盘上有、本轮没注入的包（`id@version`）。原因文本可能带路径，不进面。 */
  contentPacksSkipped?: readonly string[];
  /** 影响行为的配置项（只放会影响模型面/权限面的键，不放界面偏好）。 */
  settings: Readonly<Record<string, string | number | boolean | null>>;
  /** 应用版本（`app.getVersion()` / package.json 版本）。 */
  appVersion: string;
  /** 内核协议版本（`IPC_PROTOCOL_VERSION`）：事件形状变了它就该变。 */
  protocolVersion: number;
  /** 工具面（模型可见规格）的字符数。**可选**：老调用方不传 = 未记录，不折成 0。
   *  为什么要它：工具面是**每轮重送**的固定成本，而「最省 token」必须能看见它到底花了多少。
   *  只记字符数不记 token：token 是估算（`estimateTextTokens` 按字重表算），字符数是原始事实，
   *  两者要能分开对账（估算器变了不该让历史读数失真）。 */
  toolSpecChars?: number;
  /** 技能路由清单（渐进披露）的**实际交付面**。**缺席 = 老调用方没记**。
   *  它每轮按任务文本排序后进系统提示词；超预算时后面的条目降级成「只列名字」或整条丢掉。
   *  不记的话回放会以为两轮模型看见的技能清单一样，而「这轮为什么没想起那个技能」恰恰要在这里回答。 */
  skillsFace?: { chars: number; dropped: number; nameOnly: number };
  /** 内核档位的选档依据（`explicit` / `auto:read-only-question` …）。**可选**：
   *  老调用方不传 = 未记录。它不参与任何指纹，只让人看懂「为什么自动选了这一档」。 */
  kernelReason?: string;
  /** 每轮拼进系统提示词的动态附加文字（自进化/经验注记、质量档环境事实、hooks 上下文）的
   *  内容指纹与字符数。**只记指纹与字数，不记正文**（可能含私有笔记或上一轮复盘）。
   *  它改的是模型真正读到的字节 ⇒ 换了一块回放必须看得见。缺席 = 老调用方没记。 */
  promptExtras?: { sha256: string; chars: number };
}

/** 指纹长度：16 位十六进制 = 64 bit。够区分「同一台机器上的两次面」，又不把日志撑大。
 *  它不是密码学校验和，不需要抗碰撞到 2^128；要的是「变了就能看出来」。 */
export const RUNTIME_FACE_HASH_CHARS = 16;

/** 稳定序列化：对象键排序、数组保序、`undefined` 按缺席处理（不写 `null`——那会把
 *  「没这个键」变成「这个键是空」）。只支持 JSON 可表达的值，超出范围直接抛：
 *  静默降级成 `String(v)` 会让两个不同的面得到同一个指纹。 */
export function stableStringify(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "string") return JSON.stringify(value);
  if (t === "number") {
    if (!Number.isFinite(value as number)) throw new Error("runtime-face: 非有限数字不能进指纹");
    return String(value);
  }
  if (t === "boolean") return value === true ? "true" : "false";
  if (Array.isArray(value)) {
    return "[" + value.map((v) => (v === undefined ? "null" : stableStringify(v))).join(",") + "]";
  }
  if (t === "object") {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec).filter((k) => rec[k] !== undefined).sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + stableStringify(rec[k])).join(",") + "}";
  }
  throw new Error("runtime-face: 不支持的值类型 " + t);
}

/** 稳定指纹：`sha256(stableStringify(value))` 的前 `RUNTIME_FACE_HASH_CHARS` 位。 */
export function stableFingerprint(value: unknown): string {
  return createHash("sha256").update(stableStringify(value), "utf8").digest("hex").slice(0, RUNTIME_FACE_HASH_CHARS);
}

/** 工具名归一：去重、排序。`tool_search` 这类运行期元工具也在内——它们进模型面，
 *  换掉就是换面。 */
export function normalizeToolNames(names: readonly string[]): string[] {
  return [...new Set(names)].sort();
}

/** 「名字 @ 指纹」清单归一（插件/散装 skill 与模块包共用一条口径）：按条排序。
 *  同名多条（不同作用域）保留并各自带指纹——合并成一条会把「项目级覆盖了用户级」抹掉。 */
function normalizeFingerprintedEntries(entries: readonly { name: string; fingerprint?: string | null }[]): string[] {
  return entries
    .map((p) => p.name + "@" + (typeof p.fingerprint === "string" && p.fingerprint.length > 0 ? p.fingerprint.slice(0, RUNTIME_FACE_HASH_CHARS) : "unrecorded"))
    .sort();
}
export function normalizePlugins(plugins: readonly { name: string; fingerprint?: string | null }[]): string[] {
  return normalizeFingerprintedEntries(plugins);
}
export function normalizeBundles(bundles: readonly { name: string; fingerprint?: string | null }[]): string[] {
  return normalizeFingerprintedEntries(bundles);
}
/** 未进面的模块包归一：`bundle.<id>@<version>:<kind>`，排序去重。 */
export function normalizeBundleSkipped(
  skipped: readonly { name: string; version: string; kind: "refused" | "failed" }[],
): string[] {
  return [...new Set(skipped.map((s) => s.name + "@" + s.version + ":" + s.kind))].sort();
}

/** 配置面归一：只保留影响行为的键，值统一成字符串（`true` / `42` / `"x"` 各自稳定）。 */
export function normalizeSettings(settings: Readonly<Record<string, string | number | boolean | null>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(settings).sort()) {
    const v = settings[key];
    if (v === undefined) continue;
    out[key] = v === null ? "null" : String(v);
  }
  return out;
}
/** 把一份面压成落日志的印章。纯函数：同一份输入必得同一份输出。 */
export function buildRuntimeFace(input: RuntimeFaceInput): RuntimeFaceStamp {
  const toolNames = normalizeToolNames(input.toolNames);
  const plugins = normalizePlugins(input.plugins);
  const bundles = input.bundles !== undefined ? normalizeBundles(input.bundles) : undefined;
  const bundleSkipped = input.bundleSkipped !== undefined ? normalizeBundleSkipped(input.bundleSkipped) : undefined;
  const mcpFailed = input.mcpFailed !== undefined ? [...new Set(input.mcpFailed)].sort() : undefined;
  const contentPacks = input.contentPacks !== undefined ? [...new Set(input.contentPacks)].sort() : undefined;
  const contentPacksSkipped = input.contentPacksSkipped !== undefined
    ? [...new Set(input.contentPacksSkipped)].sort()
    : undefined;
  const settings = normalizeSettings(input.settings);
  // 字符数必须是有限非负整数：坏值进指纹会让「同一张面」算出两个身份（同 stableStringify 的纪律）。
  if (input.toolSpecChars !== undefined &&
      (!Number.isInteger(input.toolSpecChars) || input.toolSpecChars < 0)) {
    throw new Error("runtime-face: toolSpecChars 必须是非负整数");
  }
  if (input.skillsFace !== undefined) {
    for (const [k, v] of Object.entries(input.skillsFace)) {
      if (!Number.isInteger(v) || v < 0) throw new Error("runtime-face: skillsFace." + k + " 必须是非负整数");
    }
  }
  if (input.kernelReason !== undefined && (typeof input.kernelReason !== "string" || input.kernelReason.length === 0)) {
    throw new Error("runtime-face: kernelReason 必须是非空字符串");
  }
  if (input.promptExtras !== undefined) {
    if (typeof input.promptExtras.sha256 !== "string" || input.promptExtras.sha256.length === 0) {
      throw new Error("runtime-face: promptExtras.sha256 必须是非空字符串");
    }
    if (!Number.isInteger(input.promptExtras.chars) || input.promptExtras.chars < 0) {
      throw new Error("runtime-face: promptExtras.chars 必须是非负整数");
    }
  }
  if (input.pluginState !== undefined && input.pluginState !== "ok" && input.pluginState !== "broken") {
    throw new Error("runtime-face: pluginState 取值域为 ok / broken");
  }
  if (input.bundleState !== undefined && input.bundleState !== "ok" && input.bundleState !== "broken") {
    throw new Error("runtime-face: bundleState 取值域为 ok / broken");
  }
  if (input.bundleState === "broken" && bundles !== undefined) {
    throw new Error("runtime-face: 账本读不动时不能写模块包清单（空数组会说成「一个包都没有」）");
  }
  if (input.contentPackState !== undefined && input.contentPackState !== "ok" && input.contentPackState !== "broken") {
    throw new Error("runtime-face: contentPackState 取值域为 ok / broken");
  }
  if (input.contentPackState === "broken" && contentPacks !== undefined) {
    throw new Error("runtime-face: 账本读不动时不能写内容包清单（空数组会说成「一个包都没有」）");
  }
  return {
    toolFace: stableFingerprint(toolNames),
    toolNames,
    pluginFace: stableFingerprint(plugins),
    plugins,
    ...(input.pluginState !== undefined ? { pluginState: input.pluginState } : {}),
    ...(mcpFailed !== undefined ? { mcpFailed } : {}),
    ...(input.contentPackState !== undefined ? { contentPackState: input.contentPackState } : {}),
    ...(contentPacks !== undefined ? { contentPacks } : {}),
    ...(contentPacksSkipped !== undefined ? { contentPacksSkipped } : {}),
    ...(bundles !== undefined ? { bundleFace: stableFingerprint(bundles), bundles } : {}),
    ...(input.bundleState !== undefined ? { bundleState: input.bundleState } : {}),
    ...(bundleSkipped !== undefined ? { bundleSkipped } : {}),
    settingsFace: stableFingerprint(settings),
    settings,
    appVersion: input.appVersion,
    protocolVersion: input.protocolVersion,
    ...(input.toolSpecChars !== undefined ? { toolSpecChars: input.toolSpecChars } : {}),
    ...(input.skillsFace !== undefined
      ? { skillsFace: { chars: input.skillsFace.chars, dropped: input.skillsFace.dropped, nameOnly: input.skillsFace.nameOnly } }
      : {}),
    ...(input.kernelReason !== undefined ? { kernelReason: input.kernelReason } : {}),
    ...(input.promptExtras !== undefined
      ? { promptExtras: { sha256: input.promptExtras.sha256, chars: input.promptExtras.chars } }
      : {}),
  };
}

/** 一次对比里的一处漂移。 */
export interface RuntimeFaceDrift {
  /** 哪一面变了：工具 / 插件 / 模块包 / 配置 / 版本 / 协议。 */
  face: "tool" | "plugin" | "bundle" | "settings" | "app" | "protocol";
  /** 人读的一句话：变了什么、从什么变成什么。 */
  detail: string;
}

/** 系统附加提示那一行漂移的开头（导出给判卷**派生**期望值：抄一遍字面量就是一处
 *  「改一处不会响」的顶包候选，`prose-needle-scan` 的帽按条数收账）。 */
export const PROMPT_EXTRAS_DRIFT_LABEL = "系统附加提示";

/** 对比两份面，返回漂移清单（空数组 = 面一致）。
 *
 *  口径：**只报差异，不判好坏**。工具变多不一定是坏事（用户装了插件），
 *  但审计面必须能看见「这次回放用的面与当时不同」。 */
export function diffRuntimeFaces(logged: RuntimeFaceStamp, current: RuntimeFaceStamp): RuntimeFaceDrift[] {
  const out: RuntimeFaceDrift[] = [];
  if (logged.toolFace !== current.toolFace) {
    const before = new Set(logged.toolNames);
    const after = new Set(current.toolNames);
    const added = current.toolNames.filter((n) => !before.has(n));
    const removed = logged.toolNames.filter((n) => !after.has(n));
    out.push({
      face: "tool",
      detail: "工具面变了" +
        (added.length > 0 ? "；新增 " + added.join(", ") : "") +
        (removed.length > 0 ? "；移除 " + removed.join(", ") : ""),
    });
  }
  if (logged.pluginFace !== current.pluginFace) {
    const before = new Set(logged.plugins);
    const after = new Set(current.plugins);
    const added = current.plugins.filter((p) => !before.has(p));
    const removed = logged.plugins.filter((p) => !after.has(p));
    out.push({
      face: "plugin",
      detail: "插件面变了" +
        (added.length > 0 ? "；新增 " + added.join(", ") : "") +
        (removed.length > 0 ? "；移除 " + removed.join(", ") : ""),
    });
  }
  // 装载状态单独比：`broken` 时清单按实际装载结果记空数组，于是「本来没插件」与
  // 「装载失败降级成零插件」的 pluginFace 完全相同。只比清单会把一次失败读成正常配置。
  // 一侧缺席（旧日志）不报——「没记」不是「变了」。
  if (logged.pluginState !== undefined && current.pluginState !== undefined &&
      logged.pluginState !== current.pluginState) {
    out.push({
      face: "plugin",
      detail: "插件装载状态变了：" + pluginStateLabel(logged.pluginState) + "→" + pluginStateLabel(current.pluginState),
    });
  }
  // MCP 失败清单：同一批插件、同样的清单，连上与否决定模型看不看得见那批工具。
  if (logged.mcpFailed !== undefined && current.mcpFailed !== undefined) {
    const before = new Set(logged.mcpFailed);
    const after = new Set(current.mcpFailed);
    const added = current.mcpFailed.filter((m) => !before.has(m));
    const removed = logged.mcpFailed.filter((m) => !after.has(m));
    if (added.length > 0 || removed.length > 0) {
      out.push({
        face: "plugin",
        detail: "MCP 失败清单变了" +
          (added.length > 0 ? "；新增失败 " + added.join(", ") : "") +
          (removed.length > 0 ? "；恢复 " + removed.join(", ") : ""),
      });
    }
  }
  // 模块包面：只在一侧**完全没记**时跳过（没记 ≠ 清空了）。内容指纹变化时同名条目会同时出现在
  // 新增与移除里——那正是「换了实现」的可见形状，不合并成一句模糊的「变了」。
  if (logged.bundleFace !== undefined && current.bundleFace !== undefined &&
      logged.bundleFace !== current.bundleFace) {
    const before = new Set(logged.bundles ?? []);
    const after = new Set(current.bundles ?? []);
    const added = (current.bundles ?? []).filter((b) => !before.has(b));
    const removed = (logged.bundles ?? []).filter((b) => !after.has(b));
    out.push({
      face: "bundle",
      detail: "模块包面变了" +
        (added.length > 0 ? "；新增 " + added.join(", ") : "") +
        (removed.length > 0 ? "；移除 " + removed.join(", ") : ""),
    });
  }
  // 账本状态单独比：`broken` 时不写清单，于是与「账本读得动、但一个包都没有」只差这一位。
  if (logged.bundleState !== undefined && current.bundleState !== undefined &&
      logged.bundleState !== current.bundleState) {
    out.push({
      face: "bundle",
      detail: "模块包账本状态变了：" + bundleStateLabel(logged.bundleState) + "→" + bundleStateLabel(current.bundleState),
    });
  }
  // 盘上有但没进面的包：拒载/装载失败都是「装了却没生效」，回放必须看得见。
  if (logged.bundleSkipped !== undefined && current.bundleSkipped !== undefined) {
    const before = new Set(logged.bundleSkipped);
    const after = new Set(current.bundleSkipped);
    const added = current.bundleSkipped.filter((b) => !before.has(b));
    const removed = logged.bundleSkipped.filter((b) => !after.has(b));
    if (added.length > 0 || removed.length > 0) {
      out.push({
        face: "bundle",
        detail: "未进面的模块包变了" +
          (added.length > 0 ? "；新增 " + added.join(", ") : "") +
          (removed.length > 0 ? "；移除 " + removed.join(", ") : ""),
      });
    }
  }
  // 内容包面：它改的是系统提示词正文。账本状态与包清单分开比——`broken` 时清单缺席。
  if (logged.contentPackState !== undefined && current.contentPackState !== undefined &&
      logged.contentPackState !== current.contentPackState) {
    out.push({
      face: "settings",
      detail: "内容包账本状态变了：" + contentPackStateLabel(logged.contentPackState) +
        "→" + contentPackStateLabel(current.contentPackState),
    });
  }
  if (logged.contentPacks !== undefined && current.contentPacks !== undefined) {
    const before = new Set(logged.contentPacks);
    const after = new Set(current.contentPacks);
    const added = current.contentPacks.filter((c) => !before.has(c));
    const removed = logged.contentPacks.filter((c) => !after.has(c));
    if (added.length > 0 || removed.length > 0) {
      out.push({
        face: "settings",
        detail: "注入的内容包变了" +
          (added.length > 0 ? "；新增 " + added.join(", ") : "") +
          (removed.length > 0 ? "；移除 " + removed.join(", ") : ""),
      });
    }
  }
  if (logged.contentPacksSkipped !== undefined && current.contentPacksSkipped !== undefined) {
    const before = new Set(logged.contentPacksSkipped);
    const after = new Set(current.contentPacksSkipped);
    const added = current.contentPacksSkipped.filter((c) => !before.has(c));
    const removed = logged.contentPacksSkipped.filter((c) => !after.has(c));
    if (added.length > 0 || removed.length > 0) {
      out.push({
        face: "settings",
        detail: "没注入的内容包变了" +
          (added.length > 0 ? "；新增 " + added.join(", ") : "") +
          (removed.length > 0 ? "；恢复 " + removed.join(", ") : ""),
      });
    }
  }
  if (logged.settingsFace !== current.settingsFace) {
    const keys = [...new Set([...Object.keys(logged.settings), ...Object.keys(current.settings)])].sort();
    const changed = keys.filter((k) => logged.settings[k] !== current.settings[k]);
    out.push({
      face: "settings",
      detail: "配置面变了：" + changed.map((k) => k + "=" + (logged.settings[k] ?? "<缺席>") + "→" + (current.settings[k] ?? "<缺席>")).join("；"),
    });
  }
  if (logged.appVersion !== current.appVersion) {
    out.push({ face: "app", detail: "应用版本变了：" + logged.appVersion + "→" + current.appVersion });
  }
  if (logged.protocolVersion !== current.protocolVersion) {
    out.push({ face: "protocol", detail: "事件协议版本变了：" + String(logged.protocolVersion) + "→" + String(current.protocolVersion) });
  }
  // 工具面字符数只报「变了多少」，不单独成一面：它是工具面的**成本读数**，不是身份。
  // 缺席不报（「没记」不是「变少了」）。
  if (logged.toolSpecChars !== undefined && current.toolSpecChars !== undefined &&
      logged.toolSpecChars !== current.toolSpecChars) {
    const delta = current.toolSpecChars - logged.toolSpecChars;
    out.push({
      face: "tool",
      detail: "工具面字符数变了：" + String(logged.toolSpecChars) + "→" + String(current.toolSpecChars) +
        "（" + (delta > 0 ? "+" : "") + String(delta) + "）",
    });
  }
  // 技能路由面：成本读数（chars）与截断读数（dropped/nameOnly）都只报变化，不单独成一面。
  if (logged.skillsFace !== undefined && current.skillsFace !== undefined) {
    const before = logged.skillsFace;
    const after = current.skillsFace;
    if (before.chars !== after.chars || before.dropped !== after.dropped || before.nameOnly !== after.nameOnly) {
      out.push({
        face: "settings",
        detail: "技能路由面变了：" + String(before.chars) + " 字符（丢 " + String(before.dropped) +
          " / 只列名 " + String(before.nameOnly) + "）→ " + String(after.chars) + " 字符（丢 " +
          String(after.dropped) + " / 只列名 " + String(after.nameOnly) + "）",
      });
    }
  }
  // 系统附加提示：自进化/经验注记与 hooks 上下文每轮拼进系统提示词。只比指纹与字数——
  // 正文不进日志（可能含私有笔记），但「换了一块」必须被点名。一侧缺席不报（没记 ≠ 变了）。
  if (logged.promptExtras !== undefined && current.promptExtras !== undefined &&
      (logged.promptExtras.sha256 !== current.promptExtras.sha256 ||
       logged.promptExtras.chars !== current.promptExtras.chars)) {
    out.push({
      face: "settings",
      detail: PROMPT_EXTRAS_DRIFT_LABEL + "变了：" + String(logged.promptExtras.chars) + " 字（" +
        logged.promptExtras.sha256 + "）→ " + String(current.promptExtras.chars) + " 字（" +
        current.promptExtras.sha256 + "）",
    });
  }
  return out;
}

/** 装载状态的人读标签。导出是为了让判卷**派生**期望值（共用生产拼法），
 *  而不是把同一句话再抄一遍——抄一遍就多一处「改一处不会响」的顶包候选。 */
export function pluginStateLabel(state: "ok" | "broken"): string {
  return state === "broken" ? "装载失败（零插件降级）" : "正常";
}

/** 账本状态的人读标签（导出理由同 `pluginStateLabel`）。 */
export function bundleStateLabel(state: "ok" | "broken"): string {
  return state === "broken" ? "账本读不动（本轮跳过装载）" : "正常";
}

/** 内容包账本状态的人读标签（导出理由同 `pluginStateLabel`）。 */
export function contentPackStateLabel(state: "ok" | "broken"): string {
  return state === "broken" ? "账本读不动（本轮跳过注入）" : "正常";
}
