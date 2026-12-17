// 运行时面的**读侧纯模块**（零 Node 依赖）。
//
// 为什么从 `runtime-face.ts` 拆出来：写侧要 `node:crypto` 算指纹，桌面渲染层只该读
// 事件流里的印章、不该把哈希实现（以及 Node 内置模块）拖进渲染包。这里只放类型、
// 形状校验与事件流取面；写侧的 `buildRuntimeFace` / `diffRuntimeFaces` 仍在原文件。
//
// 纪律与写侧一致：纯函数、零 IO、零时钟、零随机；坏形状返回 null（「读不出」≠「没记录」）。

/** 落进 `session_meta_update.runtimeFace` 的那一份（全部是稳定字符串）。 */
export interface RuntimeFaceStamp {
  /** 工具面指纹：`sha256` 前 16 位十六进制。 */
  toolFace: string;
  /** 工具名清单（排序后）：审计时要能直接看出「当时有哪些工具」，不必反解哈希。 */
  toolNames: string[];
  /** 插件面指纹：`sha256` 前 16 位十六进制。 */
  pluginFace: string;
  /** 插件清单（按名字排序）：`name@指纹前 16 位`。 */
  plugins: string[];
  /** 插件装载状态：`ok` = 装载成功；`broken` = 装载抛错、本轮零插件降级。
   *  **缺席 = 这个版本没记**（不折成 ok）。为什么要它：失败降级后 `plugins` 是空数组，
   *  与「本来就没有插件」同形——没有这一位，审计会把一次装载失败读成一份正常配置。 */
  pluginState?: "ok" | "broken";
  /** 本轮连不上的 MCP server（`plugin/server`）。**只记名字**，错误文本可能带 URL/密钥，不进面。
   *  **缺席 = 这个版本没记**（不折成空数组）。 */
  mcpFailed?: string[];
  /** 内容包账本状态。**缺席 = 这个版本没记**；`broken` = 账本读不动、本轮跳过注入。 */
  contentPackState?: "ok" | "broken";
  /** 真正拼进系统提示词的包（`id@version`）。**缺席 = 没记**。 */
  contentPacks?: string[];
  /** 盘上有、本轮没注入的包（`id@version`）。**缺席 = 没记**。 */
  contentPacksSkipped?: string[];
  /** 模块包面指纹：`sha256` 前 16 位十六进制。**缺席 = 这个版本没记**（不等于「没有模块包」）。 */
  bundleFace?: string;
  /** 模块包清单（按名字排序）：`bundle.<id>@指纹前 16 位`。**缺席 = 这个版本没记**。 */
  bundles?: string[];
  /** 模块包账本状态。**缺席 = 这个版本没记**。`broken` = 账本读不动、本轮跳过装载，
   *  此时 `bundles` 必须缺席（空数组会说成「一个包都没有」）。 */
  bundleState?: "ok" | "broken";
  /** 盘上有但**没进模型面**的模块包：`bundle.<id>@<version>:<refused|failed>`。**缺席 = 没记**。 */
  bundleSkipped?: string[];
  /** 配置面指纹：`sha256` 前 16 位十六进制。 */
  settingsFace: string;
  /** 参与指纹的配置键值（排序后）：只放影响行为的那几项。 */
  settings: Record<string, string>;
  appVersion: string;
  protocolVersion: number;
  /** 工具面字符数。**缺席 = 这个版本没记**（不等于 0）。 */
  toolSpecChars?: number;
  /** 技能路由面的实际交付读数（字符数 + 被丢/只列名的条数）。**缺席 = 这个版本没记**。 */
  skillsFace?: { chars: number; dropped: number; nameOnly: number };
  /** 内核档位的选档依据（`explicit` / `auto:deep-hint` …）。**缺席 = 这个版本没记**。
   *  它是解释而不是身份：不参与任何指纹，也不产生漂移；只让人在回放/检查器里看懂
   *  「为什么自动选了这一档」。 */
  kernelReason?: string;
  /** 每轮拼进系统提示词的动态附加文字（自进化/经验注记、质量档环境事实、hooks 上下文）的
   *  内容指纹与字符数。**只记指纹与字数，不记正文**（可能含私有笔记或上一轮复盘）。
   *  它改的是模型真正读到的字节 ⇒ 换了一块，回放必须看得见。**缺席 = 这个版本没记**。 */
  promptExtras?: { sha256: string; chars: number };
}

/** 从日志里的 `session_meta_update.patch.runtimeFace` 读回印章。
 *  坏形状返回 `null`（「读不出」≠「没记录」：调用方要能分开报）。 */
export function parseRuntimeFaceStamp(raw: unknown): RuntimeFaceStamp | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const r = raw as Partial<Record<keyof RuntimeFaceStamp, unknown>>;
  if (typeof r.toolFace !== "string" || typeof r.pluginFace !== "string" || typeof r.settingsFace !== "string") return null;
  if (!Array.isArray(r.toolNames) || r.toolNames.some((n) => typeof n !== "string")) return null;
  if (!Array.isArray(r.plugins) || r.plugins.some((p) => typeof p !== "string")) return null;
  if (r.pluginState !== undefined && r.pluginState !== "ok" && r.pluginState !== "broken") return null;
  if (r.mcpFailed !== undefined &&
      (!Array.isArray(r.mcpFailed) || r.mcpFailed.some((m) => typeof m !== "string"))) return null;
  if (r.contentPackState !== undefined && r.contentPackState !== "ok" && r.contentPackState !== "broken") return null;
  if (r.contentPackState === "broken" && r.contentPacks !== undefined) return null;
  if (r.contentPacks !== undefined &&
      (!Array.isArray(r.contentPacks) || r.contentPacks.some((c) => typeof c !== "string"))) return null;
  if (r.contentPacksSkipped !== undefined &&
      (!Array.isArray(r.contentPacksSkipped) || r.contentPacksSkipped.some((c) => typeof c !== "string"))) return null;
  if (r.bundleState !== undefined && r.bundleState !== "ok" && r.bundleState !== "broken") return null;
  if (r.bundleFace !== undefined || r.bundles !== undefined) {
    // 两个字段要么都记、要么都不记：只有指纹没有清单（或反之）无法审计也无法点名。
    if (typeof r.bundleFace !== "string") return null;
    if (!Array.isArray(r.bundles) || r.bundles.some((b) => typeof b !== "string")) return null;
  }
  if (r.bundleState === "broken" && (r.bundleFace !== undefined || r.bundles !== undefined)) return null;
  if (r.bundleSkipped !== undefined &&
      (!Array.isArray(r.bundleSkipped) || r.bundleSkipped.some((b) => typeof b !== "string"))) return null;
  if (typeof r.settings !== "object" || r.settings === null || Array.isArray(r.settings)) return null;
  const settings: Record<string, string> = {};
  for (const [k, v] of Object.entries(r.settings as Record<string, unknown>)) {
    if (typeof v !== "string") return null;
    settings[k] = v;
  }
  if (typeof r.appVersion !== "string") return null;
  if (typeof r.protocolVersion !== "number" || !Number.isInteger(r.protocolVersion)) return null;
  if (r.toolSpecChars !== undefined &&
      (typeof r.toolSpecChars !== "number" || !Number.isInteger(r.toolSpecChars) || r.toolSpecChars < 0)) {
    return null;
  }
  if (r.skillsFace !== undefined) {
    const s = r.skillsFace as { chars?: unknown; dropped?: unknown; nameOnly?: unknown };
    if (typeof s !== "object" || s === null || Array.isArray(s)) return null;
    for (const v of [s.chars, s.dropped, s.nameOnly]) {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0) return null;
    }
  }
  if (r.kernelReason !== undefined && (typeof r.kernelReason !== "string" || r.kernelReason.length === 0)) {
    return null;
  }
  if (r.promptExtras !== undefined) {
    const p = r.promptExtras as { sha256?: unknown; chars?: unknown };
    if (typeof p !== "object" || p === null || Array.isArray(p)) return null;
    if (typeof p.sha256 !== "string" || p.sha256.length === 0) return null;
    if (typeof p.chars !== "number" || !Number.isInteger(p.chars) || p.chars < 0) return null;
  }
  return {
    toolFace: r.toolFace,
    toolNames: r.toolNames as string[],
    pluginFace: r.pluginFace,
    plugins: r.plugins as string[],
    ...(r.pluginState !== undefined ? { pluginState: r.pluginState } : {}),
    ...(r.mcpFailed !== undefined ? { mcpFailed: r.mcpFailed as string[] } : {}),
    ...(r.contentPackState !== undefined ? { contentPackState: r.contentPackState } : {}),
    ...(r.contentPacks !== undefined ? { contentPacks: r.contentPacks as string[] } : {}),
    ...(r.contentPacksSkipped !== undefined ? { contentPacksSkipped: r.contentPacksSkipped as string[] } : {}),
    ...(r.bundleFace !== undefined ? { bundleFace: r.bundleFace } : {}),
    ...(r.bundles !== undefined ? { bundles: r.bundles as string[] } : {}),
    ...(r.bundleState !== undefined ? { bundleState: r.bundleState } : {}),
    ...(r.bundleSkipped !== undefined ? { bundleSkipped: r.bundleSkipped as string[] } : {}),
    settingsFace: r.settingsFace,
    settings,
    appVersion: r.appVersion,
    protocolVersion: r.protocolVersion,
    ...(r.toolSpecChars !== undefined ? { toolSpecChars: r.toolSpecChars } : {}),
    ...(r.skillsFace !== undefined
      ? { skillsFace: r.skillsFace as { chars: number; dropped: number; nameOnly: number } }
      : {}),
    ...(r.kernelReason !== undefined ? { kernelReason: r.kernelReason } : {}),
    ...(r.promptExtras !== undefined
      ? { promptExtras: r.promptExtras as { sha256: string; chars: number } }
      : {}),
  };
}

/** 从事件流里取**最后一次**记录的运行时面（`session_meta_update.runtimeFace`）。
 *
 *  三态与 sidecar 读取同一条纪律：「没记录」≠「面是空的」≠「记录坏了」。
 *  `bad` 带行号（1-based，与 `#N` 回放序号同源）：审计要能直接跳到那一行去看。
 *  纯函数、零 IO：事件流由调用方读好递进来（回放路径已经读过了，不重复读盘）。 */
export type RuntimeFaceFromLog =
  | { kind: "absent" }
  | { kind: "ok"; face: RuntimeFaceStamp; eventId: number }
  | { kind: "bad"; detail: string; eventId: number };

export function runtimeFaceFromEvents(events: readonly { type: string }[]): RuntimeFaceFromLog {
  let found: RuntimeFaceFromLog = { kind: "absent" };
  events.forEach((e, i) => {
    if (e.type !== "session_meta_update") return;
    const raw = (e as { runtimeFace?: unknown }).runtimeFace;
    if (raw === undefined) return; // 与面无关的补丁：不覆盖先前结论
    const face = parseRuntimeFaceStamp(raw);
    found = face === null
      ? { kind: "bad", detail: "runtimeFace 形状非法", eventId: i + 1 }
      : { kind: "ok", face, eventId: i + 1 };
  });
  return found;
}
