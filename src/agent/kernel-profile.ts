// 内核档位（kernel profile）：把「这一轮 loop 按哪套参数跑」做成**显式、可重放、可解释**的一份选择。
//
// 用户诉求是「动态加载的内核」——但 loop 的语义若能在 run 中途热替换，「为什么这轮花了这么多钱、
// 为什么停在这里」就无法归因（见 ADR 0010 的裁决 1）。所以这里取的是**运行起点选版**：
//   · 每一次 run 开始时，按「任务形状 + 用户配置」确定性地选一个档位；
//   · 档位只影响一组**有界、可枚举**的参数（步数帽、思考档、验证/返修开关、工具面宽窄）；
//   · 选中的档位 id 与参数一起写进运行时面指纹 ⇒ 回放时能看见「当时按哪套跑」；
//   · 在途 run 不换档：换档要等下一次 run 起点（与配置热加载同一条生效边界）。
//
// 为什么不是「让模型自己改 loop」：那是把 harness 的失败模式（步数烧穿、无限返修、工具面臃肿）
// 交给被约束方自己决定。这里保留人的最终裁量权：`profile` 显式给了就用它，没给才按判据选。
//
// 纯函数、零 IO、零时钟：同一份输入必得同一份输出（可单测、可进指纹）。
import type { PermissionMode } from "../permissions/modes";
import { DEFAULT_COMPACTION_RATIO } from "./compaction-defaults";

/** 内核档位的 id。新增档位必须同时给出 `KERNEL_PROFILES` 条目与判据说明。 */
export type KernelProfileId = "lean" | "standard" | "deep";

/** 用户偏好：`auto` = 按任务形状自动选；其余 = 显式钉死一档。
 *  与 `KernelProfileId` 分开：`auto` 不是一档参数，而是「不钉死」这个选择本身。 */
export type KernelProfilePreference = "auto" | KernelProfileId;

/** 一个档位对 loop 的**全部**影响面。字段都是可选覆盖：缺席 = 用 loop 自己的缺省，
 *  这样「档位没提到的参数」不会因为档位机制本身而改变（零行为回归面）。 */
export interface KernelProfile {
  id: KernelProfileId;
  /** 人读的一句话：这个档位为谁准备、代价是什么。 */
  summary: string;
  /** 步数帽。 */
  maxSteps: number;
  /** 思考档（provider 能力允许时生效；`off` = 不展开 reasoning 参数）。 */
  thinking?: "off" | "low" | "medium" | "high" | "xhigh";
  /** 拍红后再要一轮去修（上限一次）。 */
  autoVerifyRepair: boolean;
  /** 交付断言落红后再要一轮补做。 */
  deliveryRepair: boolean;
  /** 压缩触发线（上下文窗口占比）。越低越早压缩：省 token，但丢细节更早。 */
  compactionRatio: number;
  /** 工具面收窄：非空时，模型只看见这些工具（执行面同步摘除）。
   *  **只在用户显式 `--profile lean` 时生效**，自动选档永不给它：自动收窄会让
   *  「搜历史 / 查符号地图」这类**不在白名单里但本会话已装配**的工具静默消失
   *  （tests/search-history-tool.test.ts 实测撞到）。工具规格是每轮重送的固定成本，
   *  但「省 token」不能以「用户装了却看不见」为代价——选择权留在显式档位上。
   *  `undefined` = 不收窄（standard/deep 与今日逐字相同）。 */
  toolAllowlist?: readonly string[];
}

/** 三档的取值。`standard` 与今日缺省逐项相同——这是「不选档 = 不变」的锚点。
 *
 *  刻意**不**把 `autoVerify` / `stuckNudge` / `truncationRepair` 放进档位：这三项在三档下取值相同
 *  （都跟随用户设置/产品缺省），放进来只会让指纹多出三个永远不变的键，还会让人误以为档位能关掉
 *  用户显式打开的开关。档位只调**真正随任务形状变化**的四项。 */
export const KERNEL_PROFILES: Readonly<Record<KernelProfileId, KernelProfile>> = {
  lean: {
    id: "lean",
    summary: "短问答：少步数、低思考，只留读与检索工具，把每轮固定成本压到最低",
    maxSteps: 16,
    thinking: "low",
    autoVerifyRepair: false,
    deliveryRepair: false,
    compactionRatio: 0.85,
    // 只留「读 + 检索 + 澄清」：显式 lean 的用户要的是最小面，写/图/调度/后台任务都不该出现。
    // 实测（read-only 面 18 把 / 9501 字符）：收到 7 把 / 4341 字符 ⇒ 每轮省 5160 字符（约 1.4k token，54%）。
    toolAllowlist: ["read_file", "grep", "glob", "list_dir", "read_doc", "calc", "clarify"],
  },
  standard: {
    id: "standard",
    summary: "日常改代码：用默认步数与验证闭环，行为与没有这个设置时完全一致",
    maxSteps: 50,
    autoVerifyRepair: false,
    deliveryRepair: false,
    // 与产品缺省同源：档位表写死 0.9 而缺省已调到 0.8，装配处的「不等于缺省才覆盖」
    // 会让 standard 静默用 0.8 却把 0.9 写进面——面与行为分叉。引用同一个常量，漂不了。
    compactionRatio: DEFAULT_COMPACTION_RATIO,
  },
  deep: {
    id: "deep",
    summary: "长任务/高难：给更多步数与返修机会，更早压缩上下文以留出验证余量",
    maxSteps: 120,
    thinking: "high",
    autoVerifyRepair: true,
    deliveryRepair: true,
    compactionRatio: 0.7,
  },
};

export const KERNEL_PROFILE_IDS: readonly KernelProfileId[] = ["lean", "standard", "deep"];
export const KERNEL_PROFILE_PREFERENCES: readonly KernelProfilePreference[] = ["auto", ...KERNEL_PROFILE_IDS];

/** 自动判据命中的 lean：与显式 lean 同一套步数/思考/压缩，但**不收窄工具面**。
 *  自动档不许改变「模型看得见哪些工具」——那是可发现性，只有用户显式选择才能动。 */
export const AUTO_LEAN: KernelProfile = {
  ...KERNEL_PROFILES.lean,
  summary: "短问答（自动选中）：少步数、低思考；工具面保持全量",
  toolAllowlist: undefined,
};

export function isKernelProfileId(v: unknown): v is KernelProfileId {
  return typeof v === "string" && (KERNEL_PROFILE_IDS as readonly string[]).includes(v);
}

export function isKernelProfilePreference(v: unknown): v is KernelProfilePreference {
  return typeof v === "string" && (KERNEL_PROFILE_PREFERENCES as readonly string[]).includes(v);
}

/** 选档依据：只收**确定性**输入（任务文本、权限档、用户显式选择、是否质量档）。
 *  刻意不看时间、不看历史花费、不看随机数——同一句话重放必须选到同一档。 */
export interface KernelProfileInput {
  /** 本轮任务原文（可为空：goal 续跑/定时任务可能没有新的用户消息）。 */
  task: string;
  mode: PermissionMode;
  /** 用户/调用方显式指定的档位；给了就不再猜。
   *  `"auto"`（设置页的缺省选择）等价于没指定——它不是第四档，而是「交给判据」。 */
  requested?: KernelProfilePreference | null;
  /** 质量档（CLI `--quality` / 产品内的质量模式）：它的语义已经是一套更严的闭环，
   *  档位只负责「不把它降级」——固定选 deep。 */
  quality?: boolean;
}

/** 判据里用的形状信号。全部是**词面**特征，不调模型、不读盘：
 *  - 长任务：文本较长，或出现「重构/迁移/实现/修复…并…测试」这类多阶段动词；
 *  - 只读问答：权限档 read-only，且没有写向动词。
 *  这些信号只决定**起点**，跑起来后 loop 自己的收束闸仍然是最终裁判。 */
const DEEP_HINTS: readonly RegExp[] = [
  /重构|迁移|实现|设计|排查|定位|修复|补齐|端到端|全量|批量|多个文件|整个仓库|架构/u,
  /refactor|migrate|implement|investigate|root cause|end-to-end|across the repo/iu,
];
const LEAN_HINTS: readonly RegExp[] = [
  /^(什么是|是什么|为什么|怎么理解|解释一下|介绍一下|对比一下)/u,
  /^(what|why|how|explain|compare|summari[sz]e)\b/iu,
];
/** 判「长任务」的文本长度阈值（字符）。取 400：一句需求 + 几行报错通常在这之下，
 *  而带验收标准/多段背景的任务描述通常在这之上。 */
export const DEEP_TASK_CHARS = 400;

/** 选档依据（为什么是这一档）。它是**解释**，不参与选档判据本身：
 *  同样的输入必得同样的依据，因此可以安全地写进运行时面做审计。 */
export type KernelProfileReason =
  | "explicit"
  | "quality"
  | "auto:read-only-question"
  | "auto:long-task"
  | "auto:deep-hint"
  | "auto:default";

/** 依据的人读说明（与 `KERNEL_PROFILES.summary` 同族：给人看，不进指纹）。 */
export const KERNEL_PROFILE_REASON_LABELS: Readonly<Record<KernelProfileReason, string>> = {
  explicit: "你显式指定的档位",
  quality: "质量模式固定用深度档",
  "auto:read-only-question": "只读问答，自动选精简档",
  "auto:long-task": "任务描述较长，自动选深度档",
  "auto:deep-hint": "出现多阶段/重构类动词，自动选深度档",
  "auto:default": "普通任务，自动选标准档",
};

export interface KernelProfileDecision {
  profile: KernelProfile;
  reason: KernelProfileReason;
}

/** 选档 + 依据。纯函数：同样的输入永远得到同一档、同一条依据。 */
export function selectKernelProfileDecision(input: KernelProfileInput): KernelProfileDecision {
  if (input.requested !== undefined && input.requested !== null && input.requested !== "auto") {
    return { profile: KERNEL_PROFILES[input.requested], reason: "explicit" };
  }
  if (input.quality === true) return { profile: KERNEL_PROFILES.deep, reason: "quality" };
  const task = input.task.trim();
  // 只读问答：没有写向动词、且以问句开头 ⇒ lean。写向权限下不据此降档：
  // 「为什么测试红了，修一下」也以「为什么」开头，但它要动盘。
  //
  // 自动选中的 lean **不带工具面收窄**：收窄只属于用户显式 `--profile lean`（见字段注释）。
  // 自动档只调步数/思考/压缩，不动「模型看得见哪些工具」——那是可发现性，不是成本旋钮。
  if (input.mode === "read-only" && LEAN_HINTS.some((re) => re.test(task)) && task.length < DEEP_TASK_CHARS) {
    return { profile: AUTO_LEAN, reason: "auto:read-only-question" };
  }
  if (task.length >= DEEP_TASK_CHARS) {
    return { profile: KERNEL_PROFILES.deep, reason: "auto:long-task" };
  }
  if (DEEP_HINTS.some((re) => re.test(task))) {
    return { profile: KERNEL_PROFILES.deep, reason: "auto:deep-hint" };
  }
  return { profile: KERNEL_PROFILES.standard, reason: "auto:default" };
}

/** 只要档位的旧入口（保留给不需要解释的调用方；行为与 `selectKernelProfileDecision` 一致）。 */
export function selectKernelProfile(input: KernelProfileInput): KernelProfile {
  return selectKernelProfileDecision(input).profile;
}

/** 档位 → 参与运行时面指纹的那几项（只放影响行为的键，不放 summary 这类文案）。
 *  回放对比时，档位变了会在这里逐项点名，而不是只报一句「配置面变了」。 */
export function kernelProfileFace(profile: KernelProfile): Record<string, string | number | boolean> {
  return {
    kernelProfile: profile.id,
    kernelMaxSteps: profile.maxSteps,
    kernelThinking: profile.thinking ?? "default",
    kernelAutoVerifyRepair: profile.autoVerifyRepair,
    kernelDeliveryRepair: profile.deliveryRepair,
    kernelCompactionRatio: profile.compactionRatio,
    // 工具面收窄本身已进工具面指纹（名字清单），这里只记「收窄策略是谁定的」，
    // 免得回放时把「档位收窄」误读成「用户装/卸了插件」。
    kernelToolFace: profile.toolAllowlist === undefined ? "full" : "lean:" + String(profile.toolAllowlist.length),
  };
}

/** 一次 run 里**实际生效**的返修开关（不是档位表原文，也不是用户设置原文）。
 *
 *  为什么单独成函数：档位表、CLI 旗标、质量模式、用户设置四个来源会在装配处合成一个值。
 *  以前装配处手写一份、运行时面直接抄档位表，两边就会分叉——`deep` 档的面写着
 *  `kernelAutoVerifyRepair: true`，而 loop 实际收到的 `autoVerifyRepair` 是 undefined。
 *  这正是 ADR 0010 要防的「日志说 A、实际跑 B」。
 *
 *  边界（与档位设计一致）：
 *  - 档位**不打开** `autoVerify`：真跑 lint/test 是花钱行为，只有用户/调用方显式开；
 *  - 档位只能在闸已开时把 `autoVerifyRepair` 加上，不能凭档位单独开闸；
 *  - `deliveryRepair` 不套 `autoVerify` 前置：它接的是「承诺了没落盘」，与代码红是两条路；
 *  - 用户显式打开的值保持打开（或），档位只往上加、不往下摘。 */
export interface EffectiveRepairFlags {
  autoVerify: boolean;
  autoVerifyRepair: boolean;
  deliveryRepair: boolean;
}

export function effectiveRepairFlags(
  profile: KernelProfile,
  input: {
    autoVerify?: boolean;
    autoVerifyRepair?: boolean;
    deliveryRepair?: boolean;
    quality?: boolean;
  },
): EffectiveRepairFlags {
  const autoVerify = input.autoVerify === true || input.quality === true;
  return {
    autoVerify,
    autoVerifyRepair:
      autoVerify &&
      (input.autoVerifyRepair === true || input.quality === true || profile.autoVerifyRepair),
    deliveryRepair:
      input.deliveryRepair === true || input.quality === true || profile.deliveryRepair,
  };
}
