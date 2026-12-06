// 模型菜单**面板**（芯片点开后弹出的两级面板：模型列表 + 思考强度档位）。
//
// 为什么从 ModelPicker.tsx 拆出来（2026-11-27）：芯片（首屏常驻）与面板（点了才开）
// 原先在同一个文件里 ⇒ 面板的代码进首屏静态闭包（main 路由体积超帽）。
// 拆开后：芯片留在首屏（它一直在画面上），面板按需加载（用户点了才需要）。
// 面板的契约与行为逐字迁来，未改一行逻辑。
//
// 判卷序列见 render-structure.test.tsx / model-picker-axis.test.tsx。
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronRight, Eye, Info, Search, Settings, SlidersHorizontal, X } from "lucide-react";
import { useStrings } from "../state/locale";
import { isCompositionEnter } from "../ime";
import { Popover } from "./Popover";
import { THINKING_LEVELS, thinkingLevelHint, thinkingLevelLabel } from "./thinking-levels";
import {
  readThinkingHidden,
  visibleThinkingLevels,
  toggleThinkingHidden,
  reconcileVisibleLevel,
  writeThinkingHidden,
} from "../state/thinking-prefs";
import {
  tierBadge,
  formatCtxWindow,
  groupModels,
  shortModelName,
  resolveModelOption,
  filterModelOptions,
  type ModelOption,
} from "./model-picker-shared";
import "./model-menu.css";

type Pane = "root" | "model" | "effort";

export function ModelMenu(props: {
  id?: string;
  options: readonly ModelOption[];
  /** provider id → 人话标签（组头显示它；没登记在册的 id 兜底回 id）。 */
  providerLabels?: ReadonlyMap<string, string>;
  value: string | null;
  /** 运行中：模型列表整列禁用（规范「运行中 disabled」）；**思考强度不在此列**——
   *  v7.2 业主裁：思考档是「下一轮派活」的旋钮，跑着也能拧（只随 capability 锁）。 */
  running?: boolean;
  /** key 未配置时的置顶提示行（root 面板底部）；undefined / null = 不显示。 */
  keyNotice?: string | null;
  onPick: (registryId: string | null) => void;
  onOpenSettings?: () => void;
  /** 向上开时允许的最大高度（px）；undefined = 不限制（测试/旧调用）。
   *  视觉上限照 DeepSeek 卡片 ≤360px（超出滚动；空间不足时取实际可用高度）。 */
  maxHeight?: number;
  /** 最近裁剪祖先内的可用宽度（px）；给了就同时夹住 min/max，避免窄主区按 100vw 被裁掉。 */
  availableWidth?: number;
  /** 弹层落点（相对 `.mp`）：left 始终给（窗口右沿夹取）；top 只在矮窗口的窗口内浮层档给。 */
  viewportPosition?: { top?: number; left?: number };
  up?: boolean;
  /** 当前思考档位（缺省 off）。 */
  thinking?: string;
  /** 当前模型**自己声明**的思考档位；给了就只出这些档（对标 Codex 的 supportedReasoningEfforts）。
   *  不给 = 沿用全局四档（旧行为；未声明支持的模型整段禁用，见下）。 */
  thinkingLevels?: readonly string[];
  /** 当前模型是否**声明**支持思考档位；未声明 ⇒ 思考面出空态 + 配置折叠（ADR-0009 fail-visible）。 */
  thinkingSupported?: boolean;
  onThinkingChange?: (level: string) => void;
  /** 打开落点（2026-10-18）：effort = 直落思考面（⌘⇧E）；model = 直落模型面聚焦搜索（⌘⇧I）；
   *  缺省（点击开）= root 面板；未选模型（演示）时 root 没有可显示的值 ⇒ 直落模型面。 */
  /** 落地面。缺省 = model（2026-12-06 第二批 4-b：一屏看全）；root 仍可达，供概览路径与判卷。 */
  initialFocus?: "model" | "effort" | "root";
  /** 请求关闭（⇧Tab 在 root / 退无可退时的 Esc 之外通道；开合真相在上层）。 */
  onClose?: () => void;
}): React.JSX.Element {
  const strings = useStrings();
  const wantEffort = props.onThinkingChange !== undefined;
  // 2026-12-06（第二批第 4-b 项）：**落地就是模型面**——列表 + 思考分段 + 管理模型一屏看全。
  // 改前默认落在 root 概览面，选模型要钻一层、调思考再钻一层（共三面）。
  // root / effort 面保留作为可选深入（收档/恢复默认），但不再是必经之路。
  const [pane, setPane] = useState<Pane>(() =>
    props.initialFocus === "effort" ? "effort" : props.initialFocus === "root" ? "root" : "model");
  const [query, setQuery] = useState("");
  const [hl, setHl] = useState(() => {
    // 高亮落在当前选中的那一行；选中项不在列表里（演示通道）⇒ 回到首行，不越界。
    const ordered = groupModels(props.options).flatMap((g) => g.models);
    return Math.max(0, ordered.findIndex((m) => m.registryId === props.value));
  });
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const effortRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const modelCellRef = useRef<HTMLButtonElement | null>(null);
  const effortCellRef = useRef<HTMLButtonElement | null>(null);
  // DeepSeek 规则：目录 >4 个模型才出搜索；更短的目录不需要搜。
  const showSearch = props.options.length > 4;
  // 第 1124 页：搜索/高亮变化不重建目录——filter/group/flat/index 都按上一层引用记忆。
  const filtered = useMemo(() => filterModelOptions(props.options, showSearch ? query : ""), [props.options, showSearch, query]);
  const groups = useMemo(() => groupModels(filtered), [filtered]);
  const flat: ModelOption[] = useMemo(() => groups.flatMap((g) => g.models), [groups]);
  // 第 1102 页：组内每行原先 indexOfModel(m) 扫全表（菜单打开时 O(n²)）；一次 Map 建索引。
  const flatIndex = useMemo(() => new Map(flat.map((m, i) => [m, i] as const)), [flat]);
  const indexOfModel = (m: ModelOption): number => flatIndex.get(m) ?? 0;
  const warn = props.keyNotice !== undefined && props.keyNotice !== null;
  const modelsDisabled = props.running === true;
  const supported = props.thinkingSupported === true;
  const level = props.thinking ?? "off";
  // root 思考 cell 的当前值（档位短词；不支持时显示「不支持」注记）。
  const levelLabel = thinkingLevelLabel(level, strings.modelPicker);
  // 档位列表 = **当前模型声明的档**（对标 Codex：每个模型带自己的 supportedReasoningEfforts）。
  // 模型没声明 ⇒ 思考面出空态（fail-visible，见下）。
  const declared = props.thinkingLevels;
  // 2026-10-31 · 业主「有多少档、用户可以自己定义，但默认从上游得知」：
  // 声明表仍由上游决定（capability），用户只能收起不想看到的档（存 localStorage，见 state/thinking-prefs）。
  const [hidden, setHidden] = useState<readonly string[]>(() => {
    if (props.value === null) return [];
    return readThinkingHidden()[props.value] ?? [];
  });
  const [editingEfforts, setEditingEfforts] = useState(false);
  useEffect(() => {
    setHidden(props.value === null ? [] : readThinkingHidden()[props.value] ?? []);
    setEditingEfforts(false);
  }, [props.value]);
  const declaredIds = declared ?? THINKING_LEVELS.map((l) => l.id);
  const visibleIds = visibleThinkingLevels(declaredIds, hidden);
  const levels: readonly string[] = (declared === undefined || declared.length === 0
    ? THINKING_LEVELS.map((l) => l.id)
    : declaredIds
  ).filter((id) => visibleIds.includes(id));
  const levelLabelOf = (id: string): string => thinkingLevelLabel(id, strings.modelPicker);
  // 走同一份解析（2026-12-06 第二批第 4 项）：存 wire 名时这里也会落空，思考默认档跟着丢。
  const modelDefaultLevel = resolveModelOption(props.value, props.options)?.thinkingDefault;
  // 勾选也走同一份解析：存 wire 名时按 registryId 直比会一个勾都打不上（2026-12-06）。
  const selectedRegistryId = resolveModelOption(props.value, props.options)?.registryId ?? null;
  // 用户收起当前档 ⇒ 当场归位（显示与请求永远同一个；与换模型归位同一条契约）。
  useEffect(() => {
    if (!supported) return;
    const next = reconcileVisibleLevel(level, levels, modelDefaultLevel);
    if (next !== level) props.onThinkingChange?.(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hidden, props.value]);
  const commitHidden = (next: readonly string[]): void => {
    if (props.value === null) return;
    const map = { ...readThinkingHidden(), [props.value]: next };
    writeThinkingHidden(map);
    setHidden(next);
  };
  const optionId = (index: number): string => `${listId}-option-${index}`;
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-highlighted="true"]')?.scrollIntoView({ block: "nearest" });
  }, [hl, query]);
  // 面板切换后把焦点送进当前面板（对标 DeepSeek：drill 进的面板聚焦当前值那一行；
  // root 不抢焦点——触发条保持焦点）。⌘⇧E 首帧（pane 初始即 effort）同走这里：
  // 聚焦当前档那一行（不支持 ⇒ 聚焦面板容器）。
  // 注：↑/↓ 只在本面板（Popover）内生效——触发条在 Popover 外，它的键盘事件到不了这里。
  useEffect(() => {
    if (pane === "root") return;
    const raf = requestAnimationFrame(() => {
      if (pane === "model") {
        if (showSearch) { searchRef.current?.focus({ preventScroll: true }); return; }
        const checked = listRef.current?.querySelector<HTMLButtonElement>('button[aria-selected="true"]:not(:disabled)')
          ?? listRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
        checked?.focus({ preventScroll: true });
        checked?.scrollIntoView({ block: "nearest" });
        return;
      }
      const checked = effortRef.current?.querySelector<HTMLButtonElement>('button[aria-selected="true"]:not(:disabled)')
        ?? effortRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      if (checked !== null && checked !== undefined) {
        checked.focus({ preventScroll: true });
        checked.scrollIntoView({ block: "nearest" });
      } else {
        effortRef.current?.focus({ preventScroll: true }); // 空态/不支持：聚焦面板容器，读屏报空态
      }
      // ⌘⇧E 的落点承诺：聚焦后把当前行滚进视口（真机窄窗下当前档可能在滚动区外）。
      checked?.scrollIntoView({ block: "nearest" });
    });
    return () => window.cancelAnimationFrame(raf);
  }, [pane, showSearch]);

  // 键位（对标 DeepSeek MenuSelect）：Esc / ⇧Tab 先退回 root 再关菜单；Tab 在行上 = 选中该行，
  // 在搜索框 = 接受高亮行；↑/↓ 在搜索框 = 移动高亮（焦点留在搜索框），其余场合 = 行间移动焦点；
  // 1–9 快选第 N 项（蓝本 §3.6；数字在搜索框里是输入，让路）。
  const onMenuKeyDown = (e: React.KeyboardEvent): void => {
    if (isCompositionEnter(e, null)) return;
    const key = e.key;
    const inSearch = e.target === searchRef.current;
    // 1–9 快选（模型面；搜索框里的数字是**输入**不是选择——先让路）。
    // 运行中锁定模型（v7.2：行 disabled + 键盘同口径，思考档行不锁）——否则鼠标被闸挡住、
    // 键盘 1–9 照样换模型，同一扇门两把锁。
    if (pane === "model" && !inSearch && /^[1-9]$/.test(key)) {
      if (modelsDisabled) return;
      const target = flat[Number(key) - 1];
      if (target !== undefined) { e.preventDefault(); props.onPick(target.registryId); }
      return;
    }
    if (key === "Enter" && inSearch) {
      // 搜索框聚焦时的 Enter = 接受高亮行（组字态已在函数头被拦下）。运行中同样不捡模型。
      if (modelsDisabled) return;
      const target = flat[hl];
      if (target !== undefined) { e.preventDefault(); props.onPick(target.registryId); }
      return;
    }
    if (key === "Escape" || (key === "Tab" && e.shiftKey)) {
      if (pane !== "root") {
        // 先退回 root，别让 usePopoverDismiss 的文档级 Esc 把菜单整个关掉。
        e.preventDefault();
        e.stopPropagation();
        back(pane);
      } else if (key === "Tab") {
        e.preventDefault();
        props.onClose?.();
      }
      return;
    }
    if (key === "Tab") {
      e.preventDefault();
      const active = document.activeElement;
      const onButton = active instanceof HTMLButtonElement && surfaceRef.current?.contains(active) === true && active !== searchRef.current;
      if (onButton) { active.click(); return; }
      if (inSearch) {
        if (modelsDisabled) return;
        const target = flat[hl];
        if (target !== undefined) props.onPick(target.registryId);
        return;
      }
      // 焦点在面板容器（不在任何行上，如空态 focus 落在 .mp-effort）：送进当前值那一行
      //（root cell / 选中行 / 当前档行）。
      const checked = surfaceRef.current?.querySelector<HTMLButtonElement>('button[aria-selected="true"]:not(:disabled)')
        ?? surfaceRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)");
      checked?.focus();
      return;
    }
    if (key === "ArrowDown" || key === "ArrowUp") {
      e.preventDefault();
      const dir = key === "ArrowDown" ? 1 : -1;
      if (pane === "model" && showSearch && inSearch) {
        if (flat.length === 0) return;
        setHl((h) => (h + dir + flat.length) % flat.length);
        return;
      }
      moveFocus(dir);
    }
  };

  /** Leave a drilled pane for the root one, handing the keyboard back to its cell. */
  const back = (from: Exclude<Pane, "root">): void => {
    const cell = from === "model" ? modelCellRef : effortCellRef;
    setPane("root");
    window.requestAnimationFrame(() => { cell.current?.focus(); });
  };

  /** 行间移动焦点（DeepSeek moveFocus：焦点在触发条时，前进进首行、后退进末行）。 */
  const moveFocus = (offset: number): void => {
    const items = Array.from(surfaceRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? []);
    if (items.length === 0) return;
    const active = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = active === -1
      ? (offset > 0 ? 0 : items.length - 1)
      : (active + offset + items.length) % items.length;
    items[next]?.focus();
  };


  return (
    <Popover
      open
      id={props.id}
      up={props.up !== false}
      className="mp-pop"
      role="dialog"
      aria-label={strings.modelPicker.menuAria}
      onKeyDown={onMenuKeyDown}
      style={{
        // DeepSeek 卡片视觉上限 360px：更高的列表在内部滚动（空间不足时仍取实际可用高度）。
        maxHeight: props.maxHeight === undefined ? undefined : Math.min(props.maxHeight, 360),
        ...(props.availableWidth === undefined ? {} : {
          minWidth: Math.min(320, props.availableWidth),
          maxWidth: Math.min(400, props.availableWidth),
        }),
        // top 只在窗口内浮层档出现；否则保留 .pop.up/.down 的 bottom/top 贴边。
        ...(props.viewportPosition?.top === undefined ? {} : { top: props.viewportPosition.top, bottom: "auto" }),
        ...(props.viewportPosition?.left === undefined ? {} : { left: props.viewportPosition.left }),
      }}
    >
      {pane === "root" && (
        <div className="mp-cells">
          <button type="button" ref={modelCellRef} className="mp-cell" onClick={() => setPane("model")}>
            <span className="mp-cell-label">{strings.modelPicker.menuModel}</span>
            <span className="mp-cell-value">{shortModelName(props.value, props.options)}</span>
            <ChevronRight size={12} aria-hidden="true" />
          </button>
          {wantEffort && (
            <button type="button" ref={effortCellRef} className="mp-cell" onClick={() => setPane("effort")}>
              <span className="mp-cell-label">{strings.modelPicker.effortLabel}</span>
              <span className="mp-cell-value">{supported ? levelLabel : strings.modelPicker.unsupportedNote}</span>
            </button>
          )}
          {warn && (
            <button type="button" className="menu-item mp-warn" onClick={() => props.onOpenSettings?.()}>
              <span>⚠ {props.keyNotice}</span>
            </button>
          )}
          {props.onOpenSettings !== undefined && (
            <div className="mp-foot">
              <button type="button" className="menu-item" onClick={() => props.onOpenSettings?.()}>
                <Settings size={12} aria-hidden="true" />
                <span>{strings.modelPicker.manage}</span>
              </button>
            </div>
          )}
        </div>
      )}
      {pane === "model" && (
        <>
          {showSearch && (
            <div className="mp-search">
              <Search size={14} aria-hidden="true" />
              <input
                ref={searchRef}
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-autocomplete="list"
                aria-controls={listId}
                aria-activedescendant={flat[hl] === undefined || modelsDisabled ? undefined : optionId(hl)}
                aria-label={strings.modelPicker.searchAria}
                placeholder={strings.modelPicker.searchPlaceholder}
                value={query}
                onChange={(e) => { setQuery(e.target.value); setHl(0); }}
              />
              {query !== "" && (
                <button
                  type="button"
                  className="mp-search-clear"
                  aria-label={strings.modelPicker.searchClear}
                  onClick={() => { setQuery(""); searchRef.current?.focus(); }}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </div>
          )}
          <div id={listId} className="mp-models" role="listbox" aria-label={strings.modelPicker.menuAria} ref={listRef}>
            {groups.map((g, gi) => (
              <div key={g.provider} className={"mp-group" + (gi > 0 ? " separated" : "")}>
                {/* 组头显示人话标签（ProviderInfo.providers）；没登记在册就显示原 id。 */}
                <div className="mp-group-label">{props.providerLabels?.get(g.provider) ?? g.provider}</div>
                {g.models.map((m) => (
                  <button
                    key={m.registryId ?? "model"}
                    type="button"
                    role="option"
                    id={optionId(indexOfModel(m))}
                    aria-selected={m.registryId === selectedRegistryId}
                    className="menu-item"
                    disabled={modelsDisabled}
                    tabIndex={showSearch ? -1 : 0}
                    data-highlighted={indexOfModel(m) === hl}
                    title={strings.modelPicker.tierMeta.replace("{tier}", tierBadge(m.tier)).replace("{ctx}", formatCtxWindow(m.ctxWindow))}
                    onPointerMove={() => setHl(indexOfModel(m))}
                    onFocus={() => setHl(indexOfModel(m))}
                    onClick={() => props.onPick(m.registryId)}
                  >
                    <span className="mi-name">{m.label}</span>
                    {m.vision === true && (
                      <span className="v-badge" title={strings.modelPicker.visionTip}>
                        <Eye size={10} aria-hidden="true" />
                        <span>{strings.modelPicker.visionBadge}</span>
                      </span>
                    )}
                    {m.registryId === selectedRegistryId && <span className="check">✓</span>}
                  </button>
                ))}
              </div>
            ))}
            {groups.length === 0 && (
              <div className="pop-label mp-empty" role="status">
                {query.trim() === "" ? strings.modelPicker.noModels : strings.modelPicker.noMatch.replace("{q}", query.trim())}
              </div>
            )}
          </div>
          {/* 2026-12-06（第二批第 4-b 项）：弹层改成**单页**——模型列表（当前项打勾）
              + 思考强度分段 + 底部「管理模型」。改前思考档要再钻一层才看得到。
              原 effort 面保留（收档/恢复默认仍在那里），但主路径不再需要钻取。 */}
          {supported && (
            <>
            <div className="mp-effort-title">{strings.modelPicker.effortLabel}</div>
            <div className="mp-effort-seg" role="group" aria-label={strings.modelPicker.effortAria}>
              {levels.map((lv) => (
                <button
                  key={"seg-" + lv}
                  type="button"
                  className="mp-seg-btn"
                  data-e={lv}
                  aria-pressed={level === lv}
                  disabled={modelsDisabled}
                  title={thinkingLevelHint(lv, strings.modelPicker)}
                  onClick={() => { props.onThinkingChange?.(lv); }}
                >{levelLabelOf(lv)}</button>
              ))}
            </div>
            </>
          )}
          <div className="mp-manage-foot">
            <button
              type="button"
              className="menu-item"
              onClick={() => { props.onClose?.(); props.onOpenSettings?.(); }}
            >
              <Settings size={12} aria-hidden="true" />
              <span>{strings.modelPicker.manage}</span>
            </button>
          </div>
        </>
      )}
      {pane === "effort" && (
        <div className="mp-effort" ref={effortRef} tabIndex={-1} role="listbox" aria-label={strings.modelPicker.effortAria} data-unsupported={supported ? undefined : "true"}>
          {/* 运行中注记只在真有可调的东西时出现（未声明支持的模型不谎称「思考程度可调」）。 */}
          {modelsDisabled && supported && <div className="menu-note">{strings.modelPicker.runningNote}</div>}
          {supported ? (
            <>
              {levels.map((lv) => (
                <button
                  key={lv}
                  type="button"
                  role="option"
                  data-e={lv}
                  title={thinkingLevelHint(lv, strings.modelPicker)}
                  aria-selected={level === lv}
                  className="menu-item"
                  onClick={() => { props.onThinkingChange?.(lv); props.onClose?.(); }}
                >
                  <span className="mi-name">{levelLabelOf(lv)}</span>
                  {level === lv && <span className="check">✓</span>}
                </button>
              ))}
              {declared !== undefined && declared.length > 1 && (
                <div className="mp-foot">
                  <button type="button" className="menu-item th-custom" aria-expanded={editingEfforts}
                    onClick={() => { setEditingEfforts(!editingEfforts); }}>
                    <SlidersHorizontal size={12} aria-hidden="true" />
                    <span>{editingEfforts ? strings.modelPicker.effortDone : strings.modelPicker.effortCustom}</span>
                  </button>
                </div>
              )}
              {editingEfforts && (
            <div className="th-edit" role="group" aria-label={strings.modelPicker.effortEditAria}>
              <p className="th-edit-note">{strings.modelPicker.effortEditNote.replace("{levels}", declaredIds.filter((id) => id !== "off").join(" / ") || strings.modelPicker.effortUndeclared)}</p>
              <div className="th-edit-list">
                {declaredIds.filter((id) => id !== "off").map((id) => {
                  const on = !hidden.includes(id);
                  return (
                    <button
                      key={id}
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      className="th-edit-chip"
                      onClick={() => { commitHidden(toggleThinkingHidden(hidden, id, declaredIds)); }}
                    >
                      <span className="th-edit-box" aria-hidden="true">{on ? "✓" : ""}</span>
                      <span>{levelLabelOf(id)}</span>
                    </button>
                  );
                })}
              </div>
              <button type="button" className="th-reset" onClick={() => { commitHidden([]); }}>
                {strings.modelPicker.effortReset}
              </button>
            </div>
              )}
            </>
          ) : (
            <>
              {/* 只有一句明说（ADR-0009：fail-visible，不谎称可调）；「这家没提供思考能力」收进折叠里，
                  不再在它旁边摆第三句话——展开后 whyBody 把机制讲全。 */}
              <div className="mp-empty" role="status">{strings.modelPicker.unsupportedNote}</div>
              <details className="th-why">
                <summary className="th-info">
                  <Info size={12} className="th-info-ico" aria-hidden="true" />
                  <span className="th-info-link">{strings.modelPicker.whyLink}</span>
                </summary>
                <div className="th-why-body">
                  <p>{strings.modelPicker.whySummary}</p>
                  <p>{strings.modelPicker.whyBody}</p>
                </div>
              </details>
            </>
          )}
        </div>
      )}
    </Popover>
  );
}
