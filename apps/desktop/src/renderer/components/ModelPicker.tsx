// C-21 `ModelPicker`（§5.4 Row3）——P2-2 合并单面（brief 三节：模型 chip「模型名 · 思考强度」，
// 点击一个弹窗：搜索 + 模型列表（上下文长度 / 思考 / 图片能力）+ 下半区思考强度 Segmented）。
// 旧两视图（思考面 × 换模型面）作废：一屏说全——上列表、下思考段，少一次翻面。
// 触发条 = 单芯片形态：`deepseek-chat · 思考 关 ⌄`（档词 = 关/低/中/强/最高；未声明支持不带思考段）。
// 数据面不变（唯一事实源仍是 `getProviderInfo()`，本层不造第二份）；文案全出处 STR。
import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Cpu, ChevronDown } from "lucide-react";
import type { ProviderInfo } from "../../../../../src/main/ipc-protocol";
import { getStrings, useStrings } from "../state/locale";
import type { StringCatalog } from "../strings";
import { usePopoverDismiss } from "./Popover";
import { THINKING_LEVELS, thinkingLevelLabel, type ThinkingLevel } from "./thinking-levels";
// 芯片与面板共用的纯函数与类型住在共享模块（两侧都能静态 import，不互相拖 chunk）。
import {
  tierBadge,
  formatCtxWindow,
  shortModelName,
  resolveModelOption,
  type ModelOption,
} from "./model-picker-shared";
import { clippingBounds, popoverLeft, popoverWidth, POPOVER_GUTTER } from "./popover-bounds";
// 外部（判卷与调用方）仍从本模块取这些类型/纯函数：路径不变，实现已搬到共享模块。
export { tierBadge, formatCtxWindow, groupModels, shortModelName, filterModelOptions } from "./model-picker-shared";
export type { ModelOption, ModelGroup } from "./model-picker-shared";
// 面板（点了芯片才开）按需加载：它原本和芯片同文件，把芯片的 20KB 也拖进首屏闭包。
const ModelMenu = lazy(() => import("./ModelMenu").then((m) => ({ default: m.ModelMenu })));

/** 菜单宽度上限（与 model-menu.css 的 `max-width: min(400px, calc(100vw - 24px))` 同一把尺）。
 *  CSS 是 fit-content（320–400）：这里取**最大**宽度做右沿夹取的保守假设。 */
export const MODEL_MENU_WIDTH = 400;
/** 弹层与窗口边缘的最小留白（与 CSS 的 `100vw - 24px` 一致：左右各 12px）。 */

/** 向上打开的真实可用高度：CSS 会话头 + 6px 间隙。空间不足交给布局选择向下开。 */
export function modelMenuMaxHeight(triggerTop: number, headerHeight: number): number {
  return Math.max(0, Math.min(560, Math.floor(triggerTop - headerHeight - 6)));
}

function currentSessionHeaderHeight(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--session-header-height"));
}

/** 水平落点（纯函数）：默认左对齐触发器，但整块必须留在窗口内（左右各让 12px）。
 *
 *  模型控制移到输入框右侧后，触发条贴着窗口右沿；344px 的菜单若仍一律 `left: 0`
 *  向右开，右半会被窗口切掉——模型行的「窗口 …」、图片徽标、思考档与说明只剩半截
 *  （真机窄窗复现）。夹取后菜单向左让位；窗口更窄时 CSS 会把宽度收到 `100vw - 24px`，
 *  这里同步收宽度，保证算出的左沿与真实渲染宽度是同一把尺。 */
export function modelMenuLeft(triggerLeft: number, viewportWidth: number): number {
  return popoverLeft(triggerLeft, viewportWidth, modelMenuWidth(viewportWidth), POPOVER_GUTTER);
}

/** 菜单实际可用宽度：同时受视口与最近裁剪祖先约束，窄主区不能再按 100vw 撑开。 */
export function modelMenuWidth(containerWidth: number): number {
  return popoverWidth(MODEL_MENU_WIDTH, containerWidth, POPOVER_GUTTER);
}

/** 空间不足时向下打开；高度只取真实可用空间，不能靠最小高度越出窗口。 */
export function modelMenuLayout(top: number, bottom: number, viewportHeight: number, headerHeight: number): { up: boolean; maxHeight: number; viewportTop?: number } {
  const above = modelMenuMaxHeight(top, headerHeight);
  const below = Math.max(0, Math.min(560, Math.floor(viewportHeight - bottom - 8)));
  // 矮窗口两边都放不下一份可操作的列表时，改用窗口内浮层。
  if (Math.max(above, below) < 260) {
    const viewportTop = headerHeight + 6;
    return { up: false, maxHeight: Math.max(0, viewportHeight - viewportTop - 12), viewportTop };
  }
  // 哪边空间大就往哪边开。旧判据是 `above >= min(320, below)`：上方只要凑够 320 就赢，
  // 于是 1440×900 的空屏上（上 327 / 下 456）明明下面多出 129px 却仍向上开——
  // 列表被挤到 139px（内容 209px），最后一个 provider 的组头露着、它那一行模型整行看不见，
  // 读起来就是一个空分组（真机自查 `模型分组裁剪自查` 抓到过：dangling: ["glm"]）。
  const up = above >= below;
  return { up, maxHeight: up ? above : below };
}

/** 菜单项：registryId = null 即「演示」（run 时不透传 model，走 settings 缺省）。 */
/** 档位徽标文字。**必须有文字**：只靠颜色的徽标对色觉障碍用户等于没有（规范 a11y 条）。 */
/** 上下文窗口的人话写法（第 937 页）：与用量环 / 检查器 / 时间线 / 用量页同一把尺（`formatTokens`）。
 *  这里原来自己写了一套（12000 → `12k`、1_000_000 → `1M`）⇒ 同一个窗口在模型菜单写「128k」、
 *  在用量浮层写「128.0k」。缺省仍给「—」而不是 0。 */
/** 真模型铺平（provider 分组交给菜单的分节）。
 *  多个 ProviderInfo 会重复铺同一行 ⇒ 按 spec.id 去重，顺序保持首见。
 *
 *  「演示」**不在列表里**（业主 2026-11-01 裁：「不要演示」）：演示仍是 app 的缺省通道，
 *  芯片照旧显示它的名字（`shortModelName` / `describeSelection`），只是不再占一格可选项。 */
export function flattenModels(infos: readonly ProviderInfo[]): ModelOption[] {
  const options: ModelOption[] = [];
  const seen = new Set<string>();
  for (const info of infos) {
    for (const spec of info.models) {
      if (seen.has(spec.id)) continue;
      seen.add(spec.id);
      const th = spec.capability.thinking;
      options.push({
        registryId: spec.id,
        label: spec.model,
        provider: spec.provider,
        tier: spec.tier,
        ctxWindow: spec.ctxWindow,
        ...(spec.capability.attachments.image === true ? { vision: true } : {}),
        ...(th.supported === true ? { thinkingLevels: th.values, thinkingDefault: th.default } : {}),
      });
    }
  }
  return options;
}

/** 按 provider 分组（保持首见顺序）。无 provider 的项（演示通道）不归组。 */
/** provider id → 人话标签（唯一事实源 = `ProviderInfo.providers`，主进程从注册表铺出来）。
 *  组头原先直接印 id（「custom」「agnes-ai」）——用户看到的是配置里的机器名，不是这家叫什么。
 *  没登记在册的 id 兜底回 id（不猜、不编）。 */
export function providerLabelMap(infos: readonly ProviderInfo[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const info of infos) {
    for (const p of info.providers) {
      if (p.label !== "" && !map.has(p.id)) map.set(p.id, p.label);
    }
  }
  return map;
}

/** 换模型后思考档的**归位**（对标 Codex 的 `supportedReasoningEfforts` + `defaultReasoningEffort`：
 *  当前档不被新模型支持 ⇒ 落到该模型的缺省档 ⇒ 再退 ⇒ 该模型声明的第一档）。
 *
 *  模型**没声明**思考（levels 缺席）⇒ 归位到 "off"：给不支持思考的模型发思考参数
 *  = 白烧 token（provider 侧会拒）。
 *
 *  纯函数、可判卷；调用方在**换模型**与**渲染芯片**两处都用它 ⇒ 界面显示的档
 *  与真正发出去的档永远是同一个（此前两者会分叉：芯片显示旧档、请求发新档）。 */
export function reconcileThinkingLevel(
  current: string,
  levels: readonly string[] | undefined,
  fallback: string | undefined,
): string {
  if (levels === undefined || levels.length === 0) return "off";
  if (levels.includes(current)) return current;
  if (fallback !== undefined && levels.includes(fallback)) return fallback;
  return levels[0] ?? "off";
}

/** 菜单搜索（纯函数判卷）。子序列模糊匹配（"ds" 命中 deepseek——fuzzy finder 惯例），
 *  大小写不敏感，命中 label 或 provider；「演示」只在空查询时出现——它不是被搜的对象。 */
/** 触发条上的短名（规范：截断 140）。 */
/** key 未配置时的置顶提示（fail-visible）。配好了就返回 null。
 *  demo 不算「未配置」—— 它按设计不需要 key（规范里单列一条）。 */
export function pickerKeyNotice(info: ProviderInfo | null, strings: StringCatalog["modelPicker"] = getStrings().modelPicker): string | null {
  if (info === null || info.kind === "demo") return null;
  if (info.keyConfigured) return null;
  return strings.unconfiguredKey.replace("{provider}", info.provider);
}

/** 选中项描述（触发条的 title 唯一事实源；三态都说人话）。 */
export function describeSelection(value: string | null, options: readonly ModelOption[], strings: StringCatalog["modelPicker"] = getStrings().modelPicker): string {
  if (value === null) return strings.demoDesc;
  const hit = resolveModelOption(value, options);
  if (!hit) return strings.fallbackDesc.replace("{value}", value);
  const provider = hit.provider ? strings.descProvider.replace("{provider}", hit.provider) : "";
  const tier = hit.tier !== undefined ? strings.descTier.replace("{tier}", tierBadge(hit.tier)) : "";
  const ctx = hit.ctxWindow !== undefined ? strings.descCtx.replace("{ctx}", formatCtxWindow(hit.ctxWindow)) : "";
  return strings.descName.replace("{name}", hit.label) + provider + tier + ctx;
}

// 思考档位词表住在独立模块（见 thinking-levels.ts 的理由：它是 Composer 首屏要的东西，
// 不能住在按需加载的 ModelPicker 里）。这里 import 供本模块用、re-export 保持外部路径不变。
export { THINKING_LEVELS, type ThinkingLevel };

/** 「信号开菜单」这一步的判据（纯函数）：seq 前进一次 = 开一次。
 *
 *  `prev === null` 是**首帧**（含重挂后的首帧）：那时只对齐基线、不开。
 *  这一支是修的那一格：ModelPicker 按 `key={draftKey}` 在切会话时重挂，重挂把「上一次见过的 seq」
 *  这个 ref 复位掉了，而 Composer 那边的 seq 不会复位、还留着上一次 ⌘⇧I 的值 ⇒ 重挂后的 picker
 *  以为"seq 前进了一大截"⇒ **切会话时菜单自己弹开**，悬在新会话的输入框上抢焦点。
 *  语义不变：「seq 前进一次 = 开一次」，而**重挂不算前进**。
 *
 *  seq 回退（< prev）也不开：基线不倒退，避免下一次前进被算成"连跳两格"而开两次。 */
export function nextOpenSeqState(
  prev: number | null,
  incoming: number | undefined,
): { open: boolean; baseline: number | null } {
  if (incoming === undefined) return { open: false, baseline: prev };
  if (prev === null) return { open: false, baseline: incoming };
  if (incoming <= prev) return { open: false, baseline: prev };
  return { open: true, baseline: incoming };
}

export function ModelPicker(props: {
  infos: readonly ProviderInfo[];
  value: string | null;
  onChange: (registryId: string | null) => void;
  disabled?: boolean;
  /** 运行中（v7.2 业主裁）：模型档位照旧锁定，但**触发器不灰、菜单照开**——思考程度是
   *  「下一轮派活」的旋钮，跑着也能拧（透传给 ModelMenu 做「模型行禁用」）。 */
  running?: boolean;
  /** 「去设置配置」/「管理模型」的入口。 */
  onOpenSettings?: () => void;
  /** 这是**会话内**显式选择（与全局缺省不同）：触发条上点一个小圆点，规范要求可区分。 */
  sessionOverride?: boolean;
  /** 当前思考档位（缺省 off）；给了就在触发条上显示「· 思考 关」并在菜单里出思考强度区。 */
  thinking?: string;
  /** 当前模型是否声明支持思考档位。未声明 ⇒ 触发条不带「· 思考」段；菜单思考段整区禁用 +
   *  注「当前模型不支持思考强度」（brief 三节；不摆空壳也不噤声——为什么+怎么解锁在折叠里）。 */
  thinkingSupported?: boolean;
  onThinkingChange?: (level: string) => void;
  /** 已配置 key 的 provider id 集合（stored ∪ env 在场）。给了之后：列表里**只保留**该集合内
   *  provider 的真模型；未给 = 不过滤（测试/只读场景）。 */
  configuredProviders?: ReadonlySet<string>;
  /** 目录首次装载中（验收小修 4）：true 时芯片显中性占位「读取中…」，
   *  不先显「未选模型」——那是装载完成后的结论，不是装载中的状态。 */
  loading?: boolean;
  /** 快捷键开菜单信号（蓝本 §3.6 ⌘⇧I/⌘⇧E）：seq 递增即开一次；不给 = 不响应。 */
  openSeq?: number;
  /** 打开落点（2026-10-18）：model = 聚焦搜索框（⌘⇧I / 点击）；effort = 滚到并聚焦思考档（⌘⇧E）。
   *  两者开的是同一个菜单，但快捷键的承诺不同，落点必须不同。 */
  initialFocus?: "model" | "effort";
  /** 用户自己点开触发器（2026-10-18）：让上层把落点复位成 model，避免上一次 ⌘⇧E 的焦点意图残留。 */
  onUserOpen?: () => void;
  /** 开合**由上层持有**（2026-10-28 · 第 752 页）：模型菜单此前自己一份 open 态，
   *  与 Composer 的浮层槽（用量环/附件/权限）**互不知情** ⇒ 模型菜单开着时点用量环，
   *  两个浮层同屏叠放（真机复现：几何真的重叠，用量浮层盖住模型菜单右半）。
   *  现在开合真相在 Composer 一处，本组件是受控件。 */
  open?: boolean;
  /** 请求开/关（受控件的唯一出口）：上层据此收口同带的其他浮层。 */
  onOpenChange?: (open: boolean) => void;
}) {
  const strings = useStrings();
  const [internalOpen, setInternalOpen] = useState(false);
  // 受控优先：给了 `open` 就以外部为准；没给（嵌用面）退回内部态（旧行为不变）。
  const controlled = props.open !== undefined;
  const open = controlled ? props.open === true : internalOpen;
  const setOpen = useCallback((next: boolean): void => {
    if (props.onOpenChange !== undefined) {
      props.onOpenChange(next);
      return;
    }
    setInternalOpen(next);
  }, [props.onOpenChange]);
  const box = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  // 菜单向上开，高度必须让出标题栏：空屏输入卡在中部，393px 菜单会顶穿窗口上沿。
  const [menuMax, setMenuMax] = useState<number | undefined>(undefined);
  const [menuWidth, setMenuWidth] = useState<number | undefined>(undefined);
  const [menuUp, setMenuUp] = useState(true);
  // left 总会给（右沿夹取）；top 只在矮窗口的「窗口内浮层」档给，正常档仍吃 .pop.up/.down 的贴边。
  const [menuPosition, setMenuPosition] = useState<{ top?: number; left: number }>();
  useLayoutEffect(() => {
    if (!open) { setMenuMax(undefined); setMenuWidth(undefined); return; }
    const update = (): void => {
      const rect = box.current?.getBoundingClientRect();
      if (rect === undefined) return;
      const layout = modelMenuLayout(rect.top, rect.bottom, window.innerHeight, currentSessionHeaderHeight());
      setMenuMax(layout.maxHeight);
      setMenuUp(layout.up);
      // 在裁剪祖先的坐标系里夹取，再换算回 `.mp` 的相对偏移。
      const bounds = clippingBounds(box.current);
      setMenuWidth(modelMenuWidth(bounds.right - bounds.left));
      const left = modelMenuLeft(rect.left - bounds.left, bounds.right - bounds.left) + bounds.left - rect.left;
      setMenuPosition(layout.viewportTop === undefined
        ? { left }
        : { top: layout.viewportTop - rect.top, left });
    };
    update();
    window.addEventListener("resize", update);
    return () => { window.removeEventListener("resize", update); };
  }, [open]);
  // 信号开菜单：seq 前进且未被**硬锁**（disabled：门槛/排队读回）才开。
  // v7.2 业主裁后 running 不再折进 disabled ⇒ ⌘⇧E 运行中也能开（思考档要能调）。
  //
  // 首帧只**对齐**、不开（2026-10-19 独立评审追出）：ModelPicker 按 `key={draftKey}` 在切会话时
  // 重挂（见 Composer.tsx 的注释），重挂会把 `lastOpenSeq` 这个 ref 复位成 0；而 Composer 那边的
  // `pickerOpenSeq` 不会重挂、还留着上一次 ⌘⇧I 的值（3 之类）⇒ 重挂后的 picker 看到
  // "openSeq(3) > lastOpenSeq(0)" ⇒ **切会话时菜单自己弹开**，悬在新会话的输入框上抢焦点——
  // 正是那个 key 原本要防的症状（"模型搜索框还开着"）。
  // 修法：首帧把基线对齐到当前 openSeq（此后只在它**真的前进**时开），语义不变：
  // "seq 前进一次 = 开一次"，重挂不算前进。
  const lastOpenSeq = useRef<number | null>(null);
  useEffect(() => {
    if (props.openSeq === undefined) return;
    const step = nextOpenSeqState(lastOpenSeq.current, props.openSeq);
    lastOpenSeq.current = step.baseline;
    if (step.open && props.disabled !== true) setOpen(true);
  }, [props.openSeq, props.disabled]);
  // 第 1119 页：infos 不变时（搜索输入/高亮变化）不再重建模型表与标签表。
  const allOptions = useMemo(() => flattenModels(props.infos), [props.infos]);
  const options = useMemo(() => props.configuredProviders === undefined
    ? allOptions
    : allOptions.filter((o) => o.provider !== null && props.configuredProviders!.has(o.provider)), [allOptions, props.configuredProviders]);
  // 组头显示人话标签（「DeepSeek」而不是「deepseek」）——标签表随 infos 一路带下来。
  const providerLabels = useMemo(() => providerLabelMap(props.infos), [props.infos]);
  const info = props.infos[0] ?? null;
  const notice = pickerKeyNotice(info, strings.modelPicker);
  // 当前选中模型**自己声明**的思考档（缺席 = 该模型不支持思考）。
  const selected = resolveModelOption(props.value, options);
  // 芯片显示的是**当前档**（用户设的那一档 = 真正发出去的那一档；既有契约）。
  const level = props.thinking ?? "off";
  // 归位档：当前档不被该模型支持时的落点（对标 Codex 的 defaultReasoningEffort）。
  // 归位**不在显示层偷换**（芯片不许显示一档、请求发另一档），
  // 而是由下面的 effect 把它写回状态 ⇒ 显示与请求永远同一个。
  const reconciled = reconcileThinkingLevel(level, selected?.thinkingLevels, selected?.thinkingDefault);
  const levelLabel = thinkingLevelLabel(level, strings.modelPicker);
  // 首次挂载不弹（那是「进场」）；换过模型之后才弹（那是「值变了」）。
  const everPicked = useRef(false);
  // 换模型 ⇒ 思考档归位（对标 Codex）：两条路径都走这里——用户在菜单里点模型，
  // 以及父级直接换 value（切会话 / 恢复会话 / provider 列表变了）。
  // 只在「归位档 ≠ 当前档」时写回，避免来回写回造成死循环。
  useEffect(() => {
    if (props.onThinkingChange === undefined) return;
    if (reconciled !== level) props.onThinkingChange(reconciled);
    // 依赖只认 value：档本身变化不该再触发一次归位（那是 effect 自己写的）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.value]);

  const close = useCallback(() => setOpen(false), [setOpen]);
  // 外点 / Esc 关闭：单源在 Popover（阶段 1 共享化；行为与旧内联监听逐条同构）。
  usePopoverDismiss(open, close, box, triggerRef);

  const pick = (registryId: string | null): void => {
    // 换模型 ⇒ 思考档**归位**（对标 Codex）：新模型不支持当前档时，当场落到它的缺省档
    // 并通知上层。否则给不支持思考的模型发思考参数（provider 侧会拒）。
    const next = options.find((o) => o.registryId === registryId);
    const nextLevel = reconcileThinkingLevel(level, next?.thinkingLevels, next?.thinkingDefault);
    if (nextLevel !== level) props.onThinkingChange?.(nextLevel);
    everPicked.current = true;
    props.onChange(registryId);
    close();
  };

  return (
    <div className="mp" ref={box}>
      <button
        type="button"
        className="mp-trigger"
        ref={triggerRef}
        data-cds="ModelSelector"
        aria-label={strings.modelPicker.triggerAria}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        /* 映射不上注册表 ⇒ 显示原名，并在悬停里说清为什么（2026-12-06 第二批第 4 项）。 */
        data-model-unmapped={props.value !== null && selected === null ? "true" : "false"}
        title={props.loading === true ? strings.modelPicker.loading : props.value !== null && selected === null
          ? `${shortModelName(props.value, options)} · ${strings.modelPicker.unmappedHint}`
          : describeSelection(props.value, options, strings.modelPicker)}
        disabled={props.disabled}
        onClick={() => { props.onUserOpen?.(); setOpen(!open); }}
      >
        {/* 芯片的值变了 ⇒ 名字这一格**重挂** ⇒ 播放「弹一下」的动效（对标 Claude 的
            cds-pill-pop：上冲 40% 时长到 1.32，再落回，overshoot 收尾）。
            key 变了 ⇒ React 重挂 ⇒ CSS 动画重播（不必手动重置动画状态）。 */}
        {/* 收起态图标（2026-12-06 第二批第 5 项）：底栏放不下时名字隐藏、只留这枚图标。
            平时 display:none —— 触发钮原本没有前置图标，不留一个的话收起后只剩箭头，认不出是模型。 */}
        <span className="mp-ico" aria-hidden="true"><Cpu size={13} /></span>
        <span
          className="mp-name"
          key={`mp-name-${String(props.value)}`}
          data-pop={everPicked.current ? "true" : "false"}
          {...(props.value === null ? { "data-unset": "true" } : {})}
        >
          <span className="mp-model-name">{props.loading === true ? strings.modelPicker.loading : shortModelName(props.value, options)}</span>
          {/* 「· 思考 X」段只在模型真声明支持时出现——没能力的模型不带这个按键面（业主 22.01 裁）。 */}
          {props.onThinkingChange !== undefined && props.thinkingSupported === true
            ? <span className="mp-effort" data-cds="ModelSelectorEffort">{strings.modelPicker.thinkingChip.replace("{level}", levelLabel)}</span>
            : null}
        </span>
        {props.sessionOverride === true && <span className="mp-dot" aria-label={strings.modelPicker.sessionDotAria} />}
        <span className="mp-caret" aria-hidden="true"><ChevronDown size={10} /></span>
      </button>
      {open && (
        <Suspense fallback={null}>
        <ModelMenu
          id={menuId}
          up={menuUp}
          options={options}
          providerLabels={providerLabels}
          value={props.value}
          maxHeight={menuMax}
          availableWidth={menuWidth}
          viewportPosition={menuPosition}
          {...(props.disabled === true || props.running === true ? { running: true } : {})}
          initialFocus={props.initialFocus}
          keyNotice={notice}
          onClose={close}
          {...(props.onOpenSettings !== undefined ? { onOpenSettings: props.onOpenSettings } : {})}
          {...(props.onThinkingChange !== undefined
            ? {
                thinking: reconciled,
                thinkingSupported: props.thinkingSupported === true,
                ...(selected?.thinkingLevels !== undefined ? { thinkingLevels: selected.thinkingLevels } : {}),
                onThinkingChange: props.onThinkingChange,
              }
            : {})}
          onPick={pick}
        />
        </Suspense>
      )}
    </div>
  );
}
