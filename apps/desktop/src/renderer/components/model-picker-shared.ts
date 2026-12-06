// 芯片与面板共用的纯函数与类型（2026-11-27 拆出）。
//
// 为什么单独一个模块：ModelPicker（芯片，首屏常驻）与 ModelMenu（面板，按需加载）
// 拆成两个文件后，它们共用的**纯函数**（取档位徽章、格式化上下文窗口、按 provider 分组、
// 短名、过滤……）需要一个双方都能静态 import 的落点——放进任一侧都会把那一侧拖进对方的
// chunk（芯片被面板拖走、面板被芯片拖住）。
//
// 纯函数、零 IO、零时钟、零随机 ⇒ 可单测。
import { STR } from "../strings";
import { formatTokens } from "../derived/format-tokens";

export interface ModelOption {
  registryId: string | null;
  label: string;
  provider: string | null;
  tier?: string;
  ctxWindow?: number;
  /** 识图能力（能力在菜单里可见，用户不用去猜模型名）。 */
  vision?: boolean;
  /** 该模型**自己声明**的思考档位（capability.thinking.values）；未声明支持 = 缺席。
   *  对标 Codex：每个模型带自己的 supportedReasoningEfforts，菜单按**当前模型**出档，
   *  而不是把全局四档硬塞给所有模型（此前能给不支持的档 ⇒ 请求被 provider 拒）。 */
  thinkingLevels?: readonly string[];
  /** 该模型的缺省思考档（capability.thinking.default）。 */
  thinkingDefault?: string;
}

export interface ModelGroup {
  provider: string;
  models: ModelOption[];
}

export function tierBadge(tier: string | undefined): string {
  switch (tier) {
    case "cheap":
      return STR.modelPicker.tierCheap;
    case "standard":
      return STR.modelPicker.tierStandard;
    case "strong":
      return STR.modelPicker.tierStrong;
    default:
      return STR.modelPicker.tierUndefined;
  }
}

export function formatCtxWindow(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return STR.composer.dash;
  return formatTokens(n);
}

export function groupModels(options: readonly ModelOption[]): ModelGroup[] {
  const groups: ModelGroup[] = [];
  const index = new Map<string, ModelGroup>();
  for (const o of options) {
    if (o.provider === null) continue;
    const hit = index.get(o.provider);
    if (hit) hit.models.push(o);
    else {
      const g: ModelGroup = { provider: o.provider, models: [o] };
      index.set(o.provider, g);
      groups.push(g);
    }
  }
  return groups;
}

/** 把存的模型值解析回注册表条目（2026-12-06 第二批第 4 项，单源）。
 *
 *  根因：`settings.model` 存的可能是 **wire 名**（`cn:hy4flash-free`），
 *  而注册表条目的 registryId 是 `provider-wire`（`custom-cn:hy4flash-free`）。
 *  只按 registryId 查 ⇒ 落空 ⇒ 不只是名字不对，**选中态、思考档、上下文窗口全丢**。
 *  注意：`cn:` 不是供应商前缀，是上游模型名自带的，不能剥。
 *  先 registryId 后 label；都落空返回 null（调用方显示原名 + 悬停提示）。 */
export function resolveModelOption(value: string | null, options: readonly ModelOption[]): ModelOption | null {
  if (value === null) return null;
  return options.find((o) => o.registryId === value) ?? options.find((o) => o.label === value) ?? null;
}

export function shortModelName(value: string | null, options: readonly ModelOption[]): string {
  const raw = value === null ? STR.modelPicker.demo : (resolveModelOption(value, options)?.label ?? value);
  return raw.length > 140 ? `${raw.slice(0, 139)}…` : raw;
}

export function filterModelOptions(options: readonly ModelOption[], query: string): ModelOption[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...options];
  const fuzzy = (hay: string): boolean => {
    const h = hay.toLowerCase();
    let i = 0;
    for (const ch of h) {
      if (ch === q[i]) i += 1;
      if (i === q.length) return true;
    }
    return false;
  };
  return options.filter((o) =>
    o.provider !== null && (fuzzy(o.label) || fuzzy(o.provider)),
  );
}
