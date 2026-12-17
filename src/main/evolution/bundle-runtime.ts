// SEMA 模块包的**运行面装载**（账本 → 模型可调用工具）。
//
// 与 `activation-host.ts` 的分工：
//  · 那边管 content-pack（提示词正文）与收束缝的观察样本；
//  · 这边管 tool 包（可执行工具）。两处共用同一个 `openEvolutionRegistry` 开口，
//    于是「账本读不动」的降级语义只有一份。
//
// 纪律（与 plugins 那一套逐条对齐）：
//  · 零 `modules/` = 零行为：不建目录、不碰工具面；
//  · 只有账本上**已激活**且**权限足够**（`shell.exec`）的 tool 包才进模型面；
//  · 单包失败隔离：一个坏包只影响自己，其余照常；
//  · 拒载项**逐条点名**（不是静默跳过）——「装了但没生效」必须看得见原因。
import { openEvolutionRegistry } from "./activation-host";
import { RuntimeLoader, type LoadedTool } from "./canary";
import { bundleToolName, executableToolsFromLoaded } from "./bundle-tools";
import { pluginFingerprintEx } from "../../agent/plugins/trust";
import type { Tool } from "../../tools/base";
import { TOOLS } from "../../tools";
import { gatedBundleTool } from "../tool-gates";

/** 模型可见描述：说清「这是模块包」，并给出包 id（审计时能回指账本）。 */
export function bundleToolDescription(name: string): string {
  return "模块包工具（SEMA bundle，运行在独立子进程 + 沙箱里）：" + name +
    "。参数由包自己定义，见包的 manifest/文档；stdout 一行 JSON {ok, output}。";
}

/** 一个本轮真正会进模型面的模块包（id/版本 + 内容指纹）。 */
export interface ExecutableBundleFace {
  id: string;
  version: string;
  /** 模型可见工具名（`bundle_<id>`）。 */
  toolName: string;
  /** 面清单名（`bundle.<id>`）：与插件/散装 skill 同一种 `name@fp` 形状。 */
  name: string;
  /** 内容指纹；`null` = 内容快照不完整（bounded/unreadable）⇒ 记成 unrecorded，不冒充完整绑定。 */
  fingerprint: string | null;
}

/** 拒载 / 装载失败的一条（逐条点名，不是静默跳过）。 */
export interface BundleRefusal {
  id: string;
  version: string;
  reason: string;
}

export interface ExecutableBundleSurface {
  /** `ok` = 账本读得动（空数组就是真的没有包）；`broken` = 账本读不动 ⇒ 模块包面**未记录**，
   *  不是「没有包」（与 `active` 空数组必须分得开）。 */
  state: "ok" | "broken";
  tools: Tool[];
  active: ExecutableBundleFace[];
  refused: BundleRefusal[];
  failed: BundleRefusal[];
}

function emptyBundleSurface(state: "ok" | "broken" = "ok"): ExecutableBundleSurface {
  return { state, tools: [], active: [], refused: [], failed: [] };
}

/** 装载一个工作区里所有已激活的 tool 包，并把「哪些进了面（带内容指纹）、哪些被拒/失败」
 *  一并交出来（运行时面要记的正是这两件事）。零 modules/ ⇒ 空面（零行为）。 */
export async function loadExecutableBundleSurface(workspace: string): Promise<ExecutableBundleSurface> {
  const opened = await openEvolutionRegistry(workspace);
  if (opened.kind === "absent") return emptyBundleSurface();
  if (opened.kind === "broken") {
    console.warn(
      "[bundles] 账本读不动（" + opened.detail + "）——本链跳过装载"
        + "（不是没有包：盘上可能装着包，是这本账读不动；先修账，工具会自动回来）",
    );
    return emptyBundleSurface("broken");
  }
  const { registry, index } = opened;
  const loader = new RuntimeLoader(registry);
  const loaded: LoadedTool[] = [];
  const failed: BundleRefusal[] = [];
  for (const [id, entry] of Object.entries(index.bundles).sort(([a], [b]) => a.localeCompare(b))) {
    if (entry.kind !== "tool" || entry.active === undefined) continue;
    try {
      const bundle = await loader.load(id);
      if (bundle.kind === "tool") loaded.push(bundle);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      failed.push({ id, version: entry.active.version, reason });
      console.warn("[bundles] " + id + " 装载失败，跳过（不等于没有这个包）: " + reason);
    }
  }
  if (loaded.length === 0) return { ...emptyBundleSurface(), failed };
  // 权限面从账本已定格的记录取（不是从盘上 manifest 重读）：账本才是「注册时定格」的事实源。
  const { tools, refused } = executableToolsFromLoaded(
    loaded,
    (id, version) => index.bundles[id]?.versions[version]?.permissions ?? [],
    workspace,
  );
  for (const r of refused) {
    console.warn("[bundles] " + r.id + "@" + r.version + " 拒载：" + r.reason);
  }
  const refusedIds = new Set(refused.map((r) => r.id));
  const active: ExecutableBundleFace[] = [];
  for (const bundle of loaded) {
    if (refusedIds.has(bundle.id)) continue;
    let fingerprint: string | null = null;
    try {
      const snap = await pluginFingerprintEx(bundle.dir);
      fingerprint = snap.bounded ? null : snap.fp;
    } catch (err) {
      // 指纹读不到只影响审计绑定，不挡工具执行（工具本身已过装载校验）；
      // 但必须记成 unrecorded，让人看得出「这个包的内容没绑住」。
      console.warn("[bundles] " + bundle.id + " 内容指纹读不到，按 unrecorded 记: " + (err instanceof Error ? err.message : String(err)));
    }
    active.push({
      id: bundle.id,
      version: bundle.version,
      toolName: bundleToolName(bundle.id),
      name: "bundle." + bundle.id,
      fingerprint,
    });
  }
  return { state: "ok", tools, active, refused, failed };
}

/** 兼容入口：只要工具清单的调用方（零 modules/ ⇒ 空数组）。 */
export async function loadExecutableBundleTools(workspace: string): Promise<Tool[]> {
  return (await loadExecutableBundleSurface(workspace)).tools;
}

/** 把模块包工具装进统一执行表（与 `installPluginTools` 同一种装/摘纪律）。
 *  返回注入名清单，调用方在 run 收束时逐名摘除（零残留）。 */
export function installBundleTools(tools: readonly Tool[]): string[] {
  const table = TOOLS as unknown as Record<string, Tool>;
  const injected: string[] = [];
  for (const tool of tools) {
    const name = String(tool.name);
    // 与内建/插件同名 ⇒ 不覆盖（内建优先；同名冲突要出声，不能静默顶掉）。
    if (Object.hasOwn(table, name)) {
      console.warn("[bundles] 工具名与既有工具冲突，已跳过注入:", name);
      continue;
    }
    // **必须过权限门**：loop 的执行路径是 `TOOLS[name].run(...)`，不经过 `gatedTool`。
    // 插件面安全是因为它进表前已被 `gatedMcpTool` 包了一层；模块包同理，裸进表就是绕过四档权限。
    table[name] = gatedBundleTool(tool);
    injected.push(name);
  }
  return injected;
}
