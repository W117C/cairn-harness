// 「预览常驻」的纯判据与存储形状（无 React / 无 DOM / 无 IO）。
// 记住每个工作区上次预览的目标（工作区目录，或其中被直开的单个 HTML 文件）；下次进入工作区自动接回来。

export const PREVIEW_TARGETS_KEY = "cairn.preview.targets.v1";
export type PreviewTargets = Record<string, string>;

/** localStorage 原始串 → {工作区: 上次预览目标}。坏 JSON / 非对象 / 空键值一律丢弃，不猜。 */
export function parsePreviewTargets(raw: string | null): PreviewTargets {
  if (raw === null || raw === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: PreviewTargets = {};
    for (const [workspace, target] of Object.entries(parsed as Record<string, unknown>)) {
      if (workspace !== "" && typeof target === "string" && target !== "") out[workspace] = target;
    }
    return out;
  } catch {
    return {};
  }
}

/** 从没预览过的工作区能不能自动起预览：只有受控的零依赖静态目录（diagnose supported + static）才自动——
 *  静态服务不起子进程、不装依赖；Vite 首次要跑 pnpm install，留给用户手动开（开过一次会被记住，之后常驻）。 */
export function canAutoStartStaticPreview(diagnosis: { verdict: string; runKind: string | null } | null | undefined): boolean {
  return diagnosis !== null && diagnosis !== undefined && diagnosis.verdict === "supported" && diagnosis.runKind === "static";
}

/** 预览常驻：进入工作区（有会话）后该做什么。纯判据，方便表驱动单测。 */
export type AutoPreviewAction =
  | { kind: "none" }
  /** 当前工作区的预览已 ready：本次进入第一次接回右栏（只一次，不跟会话切换/快照刷新反复抢）。 */
  | { kind: "ensure-pane" }
  /** 有记住的上次预览目标：自动重开。 */
  | { kind: "open"; target: string }
  /** 从没预览过：去诊断是不是可自动开的静态目录。 */
  | { kind: "diagnose" }
  /** 自动/手动预览失败了：忘掉记住的目标，别每次进工作区都重试着报错。 */
  | { kind: "forget" };

export function planAutoPreview(input: {
  /** 是否在一个会话里（首页 activeId === null 时不自动起预览）。 */
  activeSession: boolean;
  /** 本次进入这个工作区是否已经处理过（每个工作区激活一次；会话切换不算重新进入）。 */
  handled: boolean;
  /** 属于当前工作区的预览快照状态；null = 当前工作区没有预览快照。 */
  liveStatus: string | null;
  /** 记住的上次预览目标（没有 = undefined）。 */
  rememberedTarget: string | undefined;
}): AutoPreviewAction {
  if (!input.activeSession) return { kind: "none" };
  const live = input.liveStatus;
  if (live === "preparing" || live === "starting") return { kind: "none" };
  if (live === "ready") return input.handled ? { kind: "none" } : { kind: "ensure-pane" };
  if (live === "failed") return input.rememberedTarget !== undefined ? { kind: "forget" } : { kind: "none" };
  if (live === "stopped") return { kind: "none" }; // 用户停掉/没在跑：不擅自重开
  if (input.handled) return { kind: "none" };
  if (input.rememberedTarget !== undefined) return { kind: "open", target: input.rememberedTarget };
  return { kind: "diagnose" };
}
