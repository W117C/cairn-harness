// 状态簇·外观与布局（Phase 2 · 批 2.3）。
//
// 分层契约（见 src/renderer/LAYERING.md）：
//   · 本层**不含 JSX**、**不 import components/**（I2）；
//   · 钩子只吐「状态 + 动作」，不吐界面；
//   · 搬移口径：代码逐行原样搬过来（判卷钉的是声明行与依赖数组的写法，搬家不改写法）。
//
// 装的是哪几样：侧栏（宽度/折叠）、插件侧栏、主题与字号/尺寸档、视图三档、
// 专注模式、右侧检查器、窗格集（含打开顺序）、v6 项目预览。
// 为什么它们住一起：它们**互相咬合**——专注模式要收起检查器、检查器展开要收起窄窗侧栏、
// 开窗格要露出检查器、检查器初始态要看窗格数。一拆开就得靠 ref 互指，越拆越绕。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PanelImperativeHandle } from "react-resizable-panels";
import type { TextSizeSetting, UiSizeSetting } from "../../../../../src/main/settings";
// 预览状态是**类型**导入（值面留在主进程：project-preview 拖 node:http/child_process，
// 渲染层只消费推送快照；文案在渲染层按 status 组合）。
import type { PreviewSnapshot } from "../../../../../src/main/project-preview";
import { initialInspectorOpen } from "../inspector-pref";
import { appMotionReduced } from "./motion-pref";
import { getStrings } from "./locale";
import { previewFailureError } from "../preview-failure";
import type { SurfaceError } from "../surface-error";
import { lastOpenedPane, PANE_META, type PaneKind } from "../pane-registry";
import type { RightPaneTab } from "../derived/context-pane";
import {
  INSPECTOR_SIDEBAR_COLLAPSE_BELOW,
  RIGHT_DEFAULT_TAB,
  widthPlanForInspector,
} from "../derived/skeleton";
import {
  clampInspectorRatio,
  INSPECTOR_LEGACY_WIDTH_KEY,
  INSPECTOR_MIN_PX,
  INSPECTOR_RATIO_KEY,
  inspectorPxForWidth,
  migrateInspectorWidthToRatio,
} from "../derived/inspector-ratio";
import { applyTheme, browserThemeEnv, type ThemePref } from "../theme";
import { toast } from "../toast";
import type { ViewMode } from "../view-mode";

/** 侧栏宽度域（2026-10-20 真机还原更正；2026-11-20 ADR 0019 1:1 单栏化再更正）。
 * 依据：Claude 桌面端 2.42304.2 真机实测——1100×700 原生窗、2× 截图（2200×1400，
 * 倍率严格 2.0，已用 CGWindowList 独立验证 bounds），侧栏/主区接缝在 y=200/400/900/1300
 * 四个高度**完全一致**落在 x=399–400 ⇒ 侧栏宽 **(399−2)/2 = 198.5pt**。
 * 规范 §3.11 写的 242px 与实测差 −19%，据此改域：缺省取 200（198.5 的整数近似）。
 * 上限保留 280（规范既有上限，不因本轮实测收窄）。
 * 2026-11-20：窄图标轨（48px 目的地列）下架、会话列吃满栏宽（官方首屏真机对照）——
 * 三档各让出 48px（旧 200/256/320 + 轨 48 = 248/304/368），列容量与两栏时期持平。 */
export const SIDEBAR_MIN = 240;
export const SIDEBAR_MAX = 368;
export const SIDEBAR_DEFAULT = 260;

/** Read the persisted width without allowing legacy values outside the measured domain. */
export function sidebarWidthFromStorage(raw: string | null): number {
  if (raw === null || raw.trim() === "") return SIDEBAR_DEFAULT;
  const width = Number(raw);
  if (!Number.isFinite(width) || width <= 0) return SIDEBAR_DEFAULT;
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, width));
}

/** 主组窄于「中栏保底 520 + 右栏最小 340 + 分隔条」时，开右栏要先收左侧栏。
 *  数值只住在 derived/skeleton.ts（ADR 0021 的机器面）——这里转出是给老调用点留的接口，
 *  不是第二份真相。 */
export { INSPECTOR_SIDEBAR_COLLAPSE_BELOW };

export interface ChromeDeps {
  /** 错误条（预览启动失败等）。载荷：一句话，或结构化的 SurfaceError（2026-11-02 真机订正）。 */
  setLastError: (message: string | SurfaceError, sessionId?: string, workspace?: string | null) => void;
  /** 提示条（导出回执等）。 */
  setLastNotice: (message: string, sessionId?: string, workspace?: string | null) => void;
  /** 元素选择信号（⌘⇧S）——草稿簇持有，这里只推它。 */
  setPickSignal: React.Dispatch<React.SetStateAction<number>>;
  /** 当前会话（宽屏首进自动展开检查器的判据）。 */
  activeId: string | null;
  /** 当前工作区（预览快照按工作区缓存/推送）。 */
  activeWorkspace: string | null;
  /** 当前工作区的镜像 ref（推送回调闭包只建一次 ⇒ 读 ref 避免过期值）。 */
  activeWorkspaceRef: React.MutableRefObject<string | null>;
}

export interface ChromeState {
  // ── 侧栏 ──
  sidebarCollapsed: boolean;
  setSidebarCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  sidebarWidth: number;
  sidebarWidthRef: React.MutableRefObject<number>;
  persistSidebarWidth: (w: number) => void;
  startSidebarDrag: (e: React.PointerEvent<HTMLDivElement>) => void;
  toggleSidebar: () => void;
  // ── 插件侧栏 ──
  pluginSidebarOpen: boolean;
  togglePluginSidebar: () => void;
  closePluginSidebar: () => void;
  // ── 外观档 ──
  themePref: ThemePref;
  setThemePref: React.Dispatch<React.SetStateAction<ThemePref>>;
  changeTheme: (next: ThemePref) => void;
  textSize: TextSizeSetting;
  setTextSize: React.Dispatch<React.SetStateAction<TextSizeSetting>>;
  uiSize: UiSizeSetting;
  setUiSize: React.Dispatch<React.SetStateAction<UiSizeSetting>>;
  // ── 视图三档 ──
  viewMode: ViewMode;
  setViewMode: React.Dispatch<React.SetStateAction<ViewMode>>;
  viewToast: string | null;
  setViewToast: React.Dispatch<React.SetStateAction<string | null>>;
  viewRef: React.MutableRefObject<ViewMode>;
  viewToastTimer: React.MutableRefObject<number | null>;
  // ── 专注模式 ──
  focusMode: boolean;
  focusModeRef: React.MutableRefObject<boolean>;
  focusRestoreRef: React.MutableRefObject<{ sidebar: boolean; inspector: boolean; inspectorWidth: number | null } | null>;
  exitFocusRef: React.MutableRefObject<() => void>;
  toggleFocusMode: () => void;
  // ── 右侧检查器 ──
  inspectorCollapsed: boolean;
  setInspectorCollapsed: React.Dispatch<React.SetStateAction<boolean>>;
  inspectorDefault: number;
  inspectorRatio: number;
  persistInspectorRatio: (ratio: number) => void;
  activeRightTab: RightPaneTab;
  setActiveRightTab: React.Dispatch<React.SetStateAction<RightPaneTab>>;
  openRightTab: (tab: RightPaneTab) => void;
  inspectorRef: React.MutableRefObject<PanelImperativeHandle | null>;
  inspectorColRef: React.MutableRefObject<HTMLDivElement | null>;
  mainGroupRef: React.MutableRefObject<HTMLDivElement | null>;
  inspectorSaveTimer: React.MutableRefObject<number | null>;
  revealInspector: () => void;
  revealInspectorRef: React.MutableRefObject<(() => void) | null>;
  toggleInspector: () => void;
  /** 右栏此刻是覆盖层（宽度让路的最后一步）。 */
  inspectorOverlay: boolean;
  // ── 底部终端抽屉 ──
  terminalDrawer: {
    open: boolean;
    mounted: boolean;
    height: number;
    toggle: () => void;
    openDrawer: () => void;
    close: () => void;
    persistHeight: (px: number) => void;
  };
  // ── 窗格集 ──
  paneTabs: PaneKind[];
  setPaneTabs: React.Dispatch<React.SetStateAction<PaneKind[]>>;
  notePaneOpened: (kind: PaneKind) => void;
  togglePane: (kind: PaneKind) => void;
  closePane: (kind: PaneKind) => void;
  closeLastPane: () => boolean;
  openPane: (kind: PaneKind) => void;
  requestPickElement: () => void;
  // ── v6 项目预览 ──
  preview: PreviewSnapshot | null;
  openPreview: (target: string) => Promise<void>;
  exportActiveProject: (projectPath: string) => Promise<void>;
}

export function useChrome(deps: ChromeDeps): ChromeState {
  const { setLastError, setLastNotice, setPickSignal, activeWorkspace, activeWorkspaceRef } = deps;

  // 侧栏折叠（渲染态，V1 不落 settings）。
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [pluginSidebarOpen, setPluginSidebarOpen] = useState<boolean>(() => {
    try {
      if (window.localStorage.getItem("cairn.pluginSidebar") === "1") return true;
      const saved: unknown = JSON.parse(window.localStorage.getItem("cairn.panes.v1") ?? "[]");
      return Array.isArray(saved) && saved.includes("plugins");
    } catch { return false; }
  });
  useEffect(() => {
    try { window.localStorage.setItem("cairn.pluginSidebar", pluginSidebarOpen ? "1" : "0"); } catch { /* current session still works */ }
  }, [pluginSidebarOpen]);
  // 侧栏宽度：可拖拽，持久在 localStorage。
  // 2026-10-20 真机还原更正：Claude 真机实测侧栏 **198.5pt**（1100×700 原生窗 2× 截图，
  // y=200/400/900/1300 四个高度接缝一致）。旧域 240–280（brief 第九节）据此改为
  // 200–280、缺省 200；旧值读回时就地收进新域。
  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    try {
      return sidebarWidthFromStorage(window.localStorage.getItem("cairn.sidebar.width"));
    } catch { /* 读不到用缺省 */ }
    return SIDEBAR_DEFAULT;
  });
  const sidebarWidthRef = useRef(sidebarWidth);
  sidebarWidthRef.current = sidebarWidth;
  const persistSidebarWidth = useCallback((w: number) => {
    const clamped = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, w));
    setSidebarWidth(clamped);
    try { window.localStorage.setItem("cairn.sidebar.width", String(clamped)); } catch { /* 存不下则本会话内生效 */ }
  }, []);
  const startSidebarDrag = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = sidebarWidthRef.current;
    let last = startW;
    // 拖拽期间关掉宽度过渡（2026-10-18）：.side-wrap 上挂着一层 `--t-fast` 宽度过渡
    // （⌘B 收/开要它），而拖拽是同一个 width 属性逐 pointermove 重写 ⇒ 每次移动都被插值 140ms，
    // 把手肉眼可见地落后于光标、松手又补一段。收/开要过渡、拖拽要即时，靠 data-resizing 分流。
    document.body.dataset.resizing = "sidebar";
    const onMove = (ev: PointerEvent): void => {
      last = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, startW + (ev.clientX - startX)));
      setSidebarWidth(last);
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      delete document.body.dataset.resizing;
      try { window.localStorage.setItem("cairn.sidebar.width", String(last)); } catch { /* 同上 */ }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);

  // 主题（设计规范 §4.6）：settings.theme 单一持有 → data-theme 属性（tokens.css 消费）。
  const [themePref, setThemePref] = useState<ThemePref>("system");
  // 2026-10-18：界面字号档（双轴变体的文字轴）。settings.textSize 单一持有 → html[data-text-size]，
  // tokens.css 的 `--rem-scale` 乘在每一个字号 calc 上 ⇒ 全界面文字一起缩放。
  // CSS 三档（html[data-text-size=sm|md|lg] → --rem-scale .92|1|1.08）早已写好，
  // 此前缺的只是「一个字段 + 这一处赋值」——data-text-size 从来没被任何代码写过。
  const [textSize, setTextSize] = useState<TextSizeSetting>("md");
  // 2026-10-20：组件尺寸档（双轴变体的**尺寸轴**，销 G2）。Claude 实测 data-step="1…5"。
  // 与 textSize 正交：几何令牌乘 --size-scale，字号令牌乘 --rem-scale，
  // 于是「调大字号」不再连带把控件也撑大（规范 §4.5 尾）。
  const [uiSize, setUiSize] = useState<UiSizeSetting>("2");
  // 主题应用（§4.6）：偏好变化即写 data-theme；system 跟随系统并订阅变化（清理函数解除）。
  useEffect(() => applyTheme(themePref, browserThemeEnv()), [themePref]);
  // 头像菜单「外观」子菜单的切主题（批 130）：点选即生效并落盘；
  // 失败要说人话（否则界面停在旧主题，用户以为点了没反应）。
  const changeTheme = useCallback((next: ThemePref) => {
    void window.agent.setSettings({ theme: next }).then(() => {
      setThemePref(next);
    }).catch((err: unknown) => {
      toast.error(getStrings().footer.themeChangeFailed.replace("{reason}", err instanceof Error ? err.message : String(err)));
    });
  }, []);
  // 2026-10-18 字号档应用：与主题同一形制——单一事实源写一个 data 属性，tokens.css 消费。
  // md 档不写属性（让 --rem-scale 保持 :root 的 1），不往 DOM 上堆无意义的状态。
  useEffect(() => {
    if (textSize === "md") document.documentElement.removeAttribute("data-text-size");
    else document.documentElement.setAttribute("data-text-size", textSize);
  }, [textSize]);
  // 2026-10-20 尺寸档应用：与字号同一形制——单一事实源写一个 data 属性，tokens.css 消费。
  // "2" 档不写属性（让 --size-scale 保持 :root 的 1），不往 DOM 上堆无意义的状态。
  useEffect(() => {
    if (uiSize === "2") document.documentElement.removeAttribute("data-ui-size");
    else document.documentElement.setAttribute("data-ui-size", uiSize);
  }, [uiSize]);

  // 视图三档（蓝本 §3.4）：Ctrl+O 循环，toast 一闪即走（不留常驻态）。
  const [viewMode, setViewMode] = useState<ViewMode>("normal");
  const [viewToast, setViewToast] = useState<string | null>(null);
  const viewToastTimer = useRef<number | null>(null);
  const viewRef = useRef(viewMode);
  viewRef.current = viewMode;

  // ── P3-2 右侧检查器（Inspector）：右 Panel 常驻但默认收起；⌘⌥I 开合；打开窗格时自动露出。──
  const [inspectorCollapsed, setInspectorCollapsed] = useState(true);
  /** 右栏改覆盖层（ADR 0021 宽度让路最后一步）：连左侧栏都让开也放不下时不再挤中栏。 */
  const [inspectorOverlay, setInspectorOverlay] = useState(false);
  const sidebarAutoCollapsedRef = useRef(false);
  const mainGroupRef = useRef<HTMLDivElement | null>(null);
  const inspectorRef = useRef<PanelImperativeHandle | null>(null);
  const inspectorColRef = useRef<HTMLDivElement | null>(null);
  // ── 右侧检查器：比例制（默认 36%，最小 340px，兼容旧像素键一次性迁移）──
  const [inspectorRatio, setInspectorRatio] = useState<number>(() => {
    try {
      const w = typeof window !== "undefined" ? window.innerWidth : 1280;
      const { ratio, migratedFromLegacy } = migrateInspectorWidthToRatio(
        window.localStorage.getItem(INSPECTOR_RATIO_KEY),
        window.localStorage.getItem(INSPECTOR_LEGACY_WIDTH_KEY),
        w,
      );
      if (migratedFromLegacy) {
        window.localStorage.setItem(INSPECTOR_RATIO_KEY, String(ratio));
        window.localStorage.removeItem(INSPECTOR_LEGACY_WIDTH_KEY);
      }
      return ratio;
    } catch { return 0.36; }
  });
  const persistInspectorRatio = useCallback((ratio: number): void => {
    const clamped = clampInspectorRatio(ratio);
    setInspectorRatio(clamped);
    try { window.localStorage.setItem(INSPECTOR_RATIO_KEY, String(clamped)); } catch { /* ignore */ }
  }, []);
  const [inspectorDefault] = useState<number>(() => {
    const w = typeof window !== "undefined" ? window.innerWidth : 1280;
    const px = inspectorPxForWidth(inspectorRatio, w);
    return px > 0 ? px : INSPECTOR_MIN_PX;
  });
  const [activeRightTab, setActiveRightTab] = useState<RightPaneTab>(RIGHT_DEFAULT_TAB);
  const inspectorSaveTimer = useRef<number | null>(null);
  // ── 底部终端抽屉 ──
  const [terminalOpen, setTerminalOpen] = useState<boolean>(() => {
    try {
      if (window.localStorage.getItem("cairn.terminal.open.v1") === "1") return true;
      const raw = window.localStorage.getItem("cairn.panes.v1");
      if (raw !== null) {
        const list: unknown = JSON.parse(raw);
        if (Array.isArray(list) && list.includes("terminal")) return true;
      }
      return false;
    } catch { return false; }
  });
  const [terminalMounted, setTerminalMounted] = useState<boolean>(terminalOpen);
  const [terminalHeight, setTerminalHeight] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem("cairn.terminal.height.v1"));
      return Number.isFinite(n) && n >= 140 && n <= 520 ? Math.round(n) : 240;
    } catch { return 240; }
  });
  const openTerminalDrawer = useCallback((): void => {
    setTerminalMounted(true);
    setTerminalOpen(true);
    try { window.localStorage.setItem("cairn.terminal.open.v1", "1"); } catch { /* ignore */ }
  }, []);
  const closeTerminalDrawer = useCallback((): void => {
    setTerminalOpen(false);
    try { window.localStorage.setItem("cairn.terminal.open.v1", "0"); } catch { /* ignore */ }
  }, []);
  const toggleTerminalDrawer = useCallback((): void => {
    setTerminalOpen((cur) => {
      const next = !cur;
      if (next) setTerminalMounted(true);
      try { window.localStorage.setItem("cairn.terminal.open.v1", next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  }, []);
  const persistTerminalHeight = useCallback((px: number): void => {
    const clamped = Math.min(520, Math.max(140, Math.round(px)));
    setTerminalHeight(clamped);
    try { window.localStorage.setItem("cairn.terminal.height.v1", String(clamped)); } catch { /* ignore */ }
  }, []);
  // 检查器开合状态（2026-10-18）：只记用户显式 ⌘⌥I 的结果；有恢复窗格时窗格优先可见。
  // 用 lazy state，而不是 useRef(IIFE)：useRef 的实参每次渲染都会求值，等于每帧读一次 localStorage。
  const [inspectorPrefSet] = useState<boolean>(() => {
    try { return window.localStorage.getItem("cairn.inspector.open.v1") !== null; } catch { return true; }
  });
  /** 自动展开判据必须读**实时**偏好：用户在第一个会话之前按 ⌘⌥I 关掉，写进了 storage，
   *  但启动快照还是 false；仍读快照会在第一个会话到来时把它强行掰开。 */
  const inspectorPrefSetRef = useRef(inspectorPrefSet);
  const [inspectorDefaultOpen] = useState<boolean>(() => {
    try { return window.localStorage.getItem("cairn.inspector.open.v1") === "1"; } catch { return false; }
  });
  // 专注模式（批 101）：只留中栏与输入区。进入时记下侧栏/检查器的开合，退出原样放回；
  // 专注中用户改开侧栏/检查器/窗格 ⇒ 视为放弃专注（不还原旧布局），状态与画面不打架。
  const [focusMode, setFocusMode] = useState(false);
  const focusModeRef = useRef(false);
  const focusRestoreRef = useRef<{ sidebar: boolean; inspector: boolean; inspectorWidth: number | null } | null>(null);
  const exitFocusRef = useRef<() => void>(() => undefined);
  const revealInspector = useCallback((): void => {
    // 专注模式里打开窗格/预览/检查器 = 明确要看右栏：先退出专注（不还原旧布局），再展开。
    exitFocusRef.current();
    const ref = inspectorRef.current;
    if (ref === null) return;
    // 意图先落盘：resize 让路读的是「用户想开」而不是此刻几何（挤压会先把列压成 0）。
    try { window.localStorage.setItem("cairn.inspector.open.v1", "1"); } catch { /* 存不下则本会话内生效 */ }
    if (!ref.isCollapsed()) return;
    const groupWidth = mainGroupRef.current === null ? window.innerWidth : mainGroupRef.current.getBoundingClientRect().width;
    const reclaimableSidebar = sidebarCollapsed ? 0 : sidebarWidthRef.current;
    const plan = widthPlanForInspector(groupWidth, reclaimableSidebar);
    setInspectorOverlay(plan.overlay);
    if (plan.overlay) {
      if (plan.collapseSidebar && !sidebarCollapsed) {
        sidebarAutoCollapsedRef.current = true;
        setSidebarCollapsed(true);
      }
      // 覆盖层：面板本身不再占布局宽度，内容改由 shell 里的固定浮层渲染。
      ref.collapse();
      setInspectorCollapsed(false);
      return;
    }
    if (plan.collapseSidebar) {
      if (!sidebarCollapsed) sidebarAutoCollapsedRef.current = true;
      setSidebarCollapsed(true);
      // 2026-10-20 真机：窄窗（主组 < 744）且侧栏开着时，⌘⌥I 第一次只把 storage 写成 "1"、
      // 宽度仍是 0；再按一次才开。两个 rAF 时侧栏 240ms 收起动画还没走完，expand() 被布局
      // 夹回 0。等过渡落定再 expand（与专注模式退出恢复宽度的 240ms 同口径）。
      const expandDelay = appMotionReduced() ? 0 : 260;
      window.setTimeout(() => { inspectorRef.current?.expand(); setInspectorCollapsed(false); }, expandDelay);
      return;
    }
    ref.expand();
  }, [sidebarCollapsed]);
  const revealInspectorRef = useRef<(() => void) | null>(null);
  revealInspectorRef.current = revealInspector; // 供上方 openPreview 绕开 TDZ 调用
  // 插件面板的唯一主场是右栏的「插件」临时页（ADR 0021）：不再是独立的第四列，
  // 所以这里没有自己的宽度——宽度就是右栏的比例宽。
  const togglePluginSidebar = useCallback((): void => {
    if (pluginSidebarOpen && activeRightTab === "plugins") {
      setPluginSidebarOpen(false);
      setActiveRightTab(RIGHT_DEFAULT_TAB);
      return;
    }
    setPluginSidebarOpen(true);
    setActiveRightTab("plugins");
    revealInspector();
  }, [pluginSidebarOpen, activeRightTab, revealInspector]);
  const closePluginSidebar = useCallback((): void => {
    setPluginSidebarOpen(false);
    if (activeRightTab === "plugins") setActiveRightTab(RIGHT_DEFAULT_TAB);
    // 从面板内部关闭时把焦点还给「工具」入口；别处关闭不抢焦点。
    const active = document.activeElement;
    const fromPanel = active instanceof HTMLElement && active.closest(".context-pane") !== null;
    if (fromPanel) requestAnimationFrame(() => { document.querySelector<HTMLElement>('[data-workbench-tools-trigger]')?.focus() });
  }, [activeRightTab]);
  const toggleSidebar = useCallback((): void => {
    exitFocusRef.current();
    const opening = sidebarCollapsed;
    const groupWidth = mainGroupRef.current === null ? window.innerWidth : mainGroupRef.current.getBoundingClientRect().width;
    sidebarAutoCollapsedRef.current = false;
    if (opening && inspectorRef.current?.isCollapsed() === false && groupWidth - sidebarWidthRef.current < INSPECTOR_SIDEBAR_COLLAPSE_BELOW) {
      inspectorRef.current.collapse();
      // 2026-10-20：imperative collapse() 不保证触发 Panel onResize ⇒ React 仍以为展开、inert 不上、
      // 窄窗自动收起的侧栏也不回开。显式落状态，别只信 resize 回调。
      setInspectorCollapsed(true);
      try { window.localStorage.setItem("cairn.inspector.open.v1", "0"); } catch { /* ignore */ }
    }
    setSidebarCollapsed(!sidebarCollapsed);
  }, [sidebarCollapsed]);
  const toggleInspector = useCallback((): void => {
    inspectorPrefSetRef.current = true; // 用户已表态：首屏自动展开从此不再抢
    exitFocusRef.current();
    const ref = inspectorRef.current;
    if (ref === null) return;
    // 覆盖层态：顶栏开关 / Esc 都是「关掉它」。此刻面板本来就是 0 宽，
    // 走下面的 isCollapsed() 分支会把它当成「要打开」而重新露出来。
    if (inspectorOverlay) {
      setInspectorOverlay(false);
      setInspectorCollapsed(true);
      ref.collapse();
      try { window.localStorage.setItem("cairn.inspector.open.v1", "0"); } catch { /* 同上 */ }
      return;
    }
    if (ref.isCollapsed()) {
      revealInspector();
      try { window.localStorage.setItem("cairn.inspector.open.v1", "1"); } catch { /* 存不下则忽略 */ }
    } else {
      ref.collapse();
      setInspectorCollapsed(true);
      setInspectorOverlay(false);
      try { window.localStorage.setItem("cairn.inspector.open.v1", "0"); } catch { /* 同上 */ }
    }
  }, [revealInspector, inspectorOverlay]);

  // 窗口 resize 时的让路（ADR 0021）：与「打开右栏」读**同一张表**——
  // 先收左栏 → 再不行改覆盖层 → 都不行才整条收起。旧实现在这一步直接把右栏扔了
  // （1440 缩到 880 时用户正看着插件页，一缩就没了，回来还得重开）。
  const sidebarCollapsedRef = useRef(sidebarCollapsed);
  sidebarCollapsedRef.current = sidebarCollapsed;
  const inspectorOverlayRef = useRef(inspectorOverlay);
  inspectorOverlayRef.current = inspectorOverlay;
  useEffect(() => {
    let timer = 0;
    let followTimer = 0;
    const applyPlan = (): void => {
      const group = mainGroupRef.current;
      if (group === null) return;
      // 判据是「用户想开右栏」（落盘的那位），不是此刻的列宽：
      // 窗口一缩，react-resizable-panels 会先把右列压成 0 —— 那时 isCollapsed() 已经为真，
      // 拿它判就等于「一缩就放弃」，而契约要求先收左栏。
      let wantsOpen = false;
      try { wantsOpen = window.localStorage.getItem("cairn.inspector.open.v1") === "1"; } catch { wantsOpen = false; }
      if (!wantsOpen) return;
      const ref = inspectorRef.current;
      const groupWidth = group.getBoundingClientRect().width;
      const reclaimableSidebar = sidebarCollapsedRef.current ? 0 : sidebarWidthRef.current;
      const plan = widthPlanForInspector(groupWidth, reclaimableSidebar);
      if (plan.collapseSidebar && !sidebarCollapsedRef.current) {
        sidebarAutoCollapsedRef.current = true;
        setSidebarCollapsed(true);
        // 左栏收起是 240ms 过渡：等它落定再判第二次，否则拿的还是旧宽度。
        window.clearTimeout(followTimer);
        followTimer = window.setTimeout(applyPlan, 280);
        return;
      }
      setInspectorOverlay(plan.overlay);
      if (plan.overlay) {
        ref?.collapse();
        setInspectorCollapsed(false);
      } else {
        if (sidebarAutoCollapsedRef.current && sidebarCollapsedRef.current && groupWidth - sidebarWidthRef.current >= INSPECTOR_SIDEBAR_COLLAPSE_BELOW) {
          sidebarAutoCollapsedRef.current = false;
          setSidebarCollapsed(false);
        }
        if (ref !== null && ref.isCollapsed()) {
          ref.expand();
          setInspectorCollapsed(false);
        }
      }
    };
    const onResize = (): void => {
      window.clearTimeout(timer);
      window.clearTimeout(followTimer);
      timer = window.setTimeout(applyPlan, 180);
    };
    onResize(); // 冷启动时也要判一次（上次退出时检查器开着、这次从小窗启动）
    window.addEventListener("resize", onResize);
    return () => { window.clearTimeout(timer); window.clearTimeout(followTimer); window.removeEventListener("resize", onResize); };
  }, []);
  // 专注模式开合（⌘⌥F / 顶栏按钮）：进入 = 收起侧栏与检查器；退出 = 回到进入前的开合。
  // 退出路径只认这一处（⌘⌥F / 按钮）；专注中改开其它 chrome 走 exitFocusRef（不还原）。
  const toggleFocusMode = useCallback((): void => {
    if (focusModeRef.current) {
      focusModeRef.current = false;
      setFocusMode(false);
      const prev = focusRestoreRef.current;
      focusRestoreRef.current = null;
      setSidebarCollapsed(prev?.sidebar ?? false);
      if (prev !== null && !prev.inspector) {
        const width = prev.inspectorWidth;
        window.requestAnimationFrame(() => {
          const ref = inspectorRef.current;
          ref?.expand();
          setInspectorCollapsed(false);
          // 宽度也回到进入前（展开是百分比口径，侧栏同时回开时会重新分配）；等侧栏过渡落定再钉宽。
          if (width !== null) {
            const restoreDelay = appMotionReduced() ? 0 : 240;
            window.setTimeout(() => { ref?.resize(width); }, restoreDelay);
          }
        });
      }
      toast("已退出专注模式");
      return;
    }
    {
      const inspector = inspectorRef.current;
      const inspectorOpen = inspector !== null && !inspector.isCollapsed();
      focusRestoreRef.current = {
        sidebar: sidebarCollapsed,
        inspector: !inspectorOpen,
        inspectorWidth: inspectorOpen ? Math.round(inspector.getSize().inPixels) : null,
      };
    }
    focusModeRef.current = true;
    setFocusMode(true);
    setSidebarCollapsed(true);
    inspectorRef.current?.collapse();
    setInspectorCollapsed(true);
    toast("专注模式：只留对话与输入（⌘⌥F 退出）");
  }, [sidebarCollapsed]);
  exitFocusRef.current = () => {
    if (!focusModeRef.current) return;
    focusModeRef.current = false;
    setFocusMode(false);
    focusRestoreRef.current = null;
  };
  useLayoutEffect(() => {
    // 初始收起（brief 七「默认收起」）：layout 时机 collapse，不闪出 360 再收。
    // 恢复内容只在「用户没有显式偏好」时参与决策；显式关掉后带窗格重载必须保持关
    // （旧条件把 paneTabs 放在前面，等于让恢复内容覆盖用户的选择）。
    if (initialInspectorOpen({
      prefSet: inspectorPrefSet,
      defaultOpen: inspectorDefaultOpen,
      paneCount: paneTabs.length,
    })) {
      // 2026-10-20 真机：带窗格重载后 Panel 实际展开（宽 ~293），但 inspectorCollapsed 初值 true
      // ⇒ inert 挂在可见面板上，整列点不动/读屏不念。初始展开必须同步落状态。
      setInspectorCollapsed(false);
      return;
    }
    inspectorRef.current?.collapse();
    setInspectorCollapsed(true);
  }, []);
  useEffect(() => {
    if (!inspectorCollapsed || !sidebarAutoCollapsedRef.current) return;
    sidebarAutoCollapsedRef.current = false;
    setSidebarCollapsed(false);
  }, [inspectorCollapsed]);
  // 检查器收起 ⇒ 整列 inert（2026-10-18）：屏外控件不许进 Tab 序与无障碍树。
  // 为什么不用 hidden/display:none：那会把 react-resizable-panels 正在做的宽度收起动画
  // 一刀砍掉（⌘⌥I 退化成硬切）。inert 同样移出 Tab 序/无障碍树，但保留布局、过渡照常播完。
  // 走 setAttribute（同 ModalSurface 的 imperative 口径）——@types/react 18.3 没有 inert prop。
  useEffect(() => {
    const el = inspectorColRef.current;
    if (el === null) return;
    if (inspectorCollapsed) el.setAttribute("inert", "");
    else el.removeAttribute("inert");
  }, [inspectorCollapsed]);

  // 窗格区（蓝本 §3.4）：打开的窗格集（网格化后多窗格同屏、纵向堆叠；渲染态，不落 settings）。
  // 窗格布局跨重启保留（2026-10-18）：上次开着的终端/浏览器/变更…重启后应还在。
  // 只存 kind 列表；终端会挂一个新 PTY、浏览器窗格空着开——各窗格自己的状态（标签/tab）不在此列。
  const [paneTabs, setPaneTabs] = useState<PaneKind[]>(() => {
    try {
      const raw = window.localStorage.getItem("cairn.panes.v1");
      if (raw === null) return [];
      const list: unknown = JSON.parse(raw);
      if (!Array.isArray(list)) return [];
      const valid = new Set<string>(Object.keys(PANE_META));
      const seen = new Set<string>();
      return list.filter((k): k is PaneKind => {
        if (typeof k !== "string" || k === "session" || k === "plugins" || k === "terminal" || !valid.has(k) || seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    } catch {
      return [];
    }
  });
  useEffect(() => {
    try { window.localStorage.setItem("cairn.panes.v1", JSON.stringify(paneTabs)); } catch { /* 存不下则本会话内生效 */ }
  }, [paneTabs]);
  // 窗格打开顺序（2026-10-18）：只增不减（关掉的不删，lastOpenedPane 会跳过已不在场的）。
  // 为什么单记一份：paneTabs 的数组顺序是**渲染顺序**，会被拖拽/⌥↑⌥↓ 重排；
  // 而 ⌘\ 的文档承诺是「关闭最近打开的窗格」——那是打开顺序，两件事不能共用一个数组。
  const paneOpenOrder = useRef<PaneKind[]>(paneTabs);
  // 当前窗格集的镜像 ref：closeLastPane 要读「此刻开着哪些」，但不能为此把 paneTabs 塞进依赖
  // （那会让回调每次开合窗格都变，快捷键表跟着重建）。镜像 ref 是既有模式（activeIdRef 同用法）。
  const paneTabsRef = useRef<PaneKind[]>(paneTabs);
  paneTabsRef.current = paneTabs;
  // 右栏退出语义（2026-11-03 业主）：窗格是「临时看一眼」的右栏占用——开窗格时若检查器本来
  // 收着，说明整条右栏是**为窗格**才露出的；关掉最后一个窗格就该把右栏整个收回（⌘\ 的
  // 「关闭最近窗格」同理），而不是落回检查器内容。检查器原本就开着的，关窗格仍回检查器。
  const inspectorRevealedForPanes = useRef(false);
  const collapseInspectorIfForPanes = useCallback((): void => {
    if (!inspectorRevealedForPanes.current) return;
    inspectorRevealedForPanes.current = false;
    inspectorRef.current?.collapse();
    setInspectorCollapsed(true);
    try { window.localStorage.setItem("cairn.inspector.open.v1", "0"); } catch { /* 存不下则忽略 */ }
  }, []);
  const notePaneOpened = useCallback((kind: PaneKind): void => {
    const cur = paneOpenOrder.current;
    if (!cur.includes(kind)) paneOpenOrder.current = [...cur, kind];
  }, []);
  const togglePane = useCallback((kind: PaneKind) => {
    if (kind === "plugins") { togglePluginSidebar(); return; }
    if (kind === "terminal") { toggleTerminalDrawer(); return; }
    const opening = !paneTabs.includes(kind);
    if (opening) {
      // 记下右栏是「本来开着」还是「为窗格才露出」：关窗格时据此决定收回整栏还是回检查器。
      inspectorRevealedForPanes.current = (inspectorRef.current?.isCollapsed() ?? false) || inspectorRevealedForPanes.current;
      notePaneOpened(kind);
      if (kind === "file") setActiveRightTab("files");
      else if (kind === "browser") setActiveRightTab("browser");
      else if (kind === "changes") setActiveRightTab("changes");
      revealInspector(); // 打开窗格 ⇒ 右栏可见；检查器内容由 data-panes-open 让位（2026-10-24）
    } else if (paneTabs.length === 1 && paneTabs[0] === kind) {
      collapseInspectorIfForPanes(); // 最后一个窗格关掉：右栏是借来的 ⇒ 归还 = 收回
    }
    setPaneTabs((tabs) => (tabs.includes(kind) ? tabs.filter((k) => k !== kind) : [...tabs, kind]));
  }, [paneTabs, notePaneOpened, revealInspector, togglePluginSidebar, toggleTerminalDrawer, collapseInspectorIfForPanes]);
  const closePane = useCallback((kind: PaneKind) => {
    const remaining = paneTabsRef.current.filter((k) => k !== kind);
    setPaneTabs((tabs) => tabs.filter((k) => k !== kind));
    if (remaining.length === 0) collapseInspectorIfForPanes();
  }, [collapseInspectorIfForPanes]);
  /** ⌘\ 「关闭最近打开的窗格」（2026-10-18 修）：从 paneOpenOrder 里找最后一位仍在场的窗格。
   *  旧实现直接 slice(0,-1) 取数组尾项——数组顺序会被拖拽/⌥↑⌥↓ 重排，重排后关的就不再是
   *  「最近打开」的那个；且空窗格时 slice 仍是空数组、键却被 preventDefault 吞掉，按了没反应。
   *  返回 false = 无可关 ⇒ 调用方别 preventDefault（不吞键）。读 paneTabsRef 而非 paneTabs，
   *  好让本回调保持稳定引用（ shortcuts 表每次渲染重建无谓）。 */
  const closeLastPane = useCallback((): boolean => {
    const target = lastOpenedPane(paneTabsRef.current, paneOpenOrder.current);
    if (target === null) return false;
    const remaining = paneTabsRef.current.filter((k) => k !== target);
    setPaneTabs((tabs) => tabs.filter((k) => k !== target));
    if (remaining.length === 0) collapseInspectorIfForPanes();
    return true;
  }, [collapseInspectorIfForPanes]);
  /** 「＋」菜单/命令面板用：打开（幂等，不做 toggle）。 */
  const openPane = useCallback((kind: PaneKind): void => {
    if (kind === "plugins") {
      // 插件页现在是右栏的一条临时页：开它 = 露出右栏并选中那一页（ADR 0021）。
      setPluginSidebarOpen(true);
      setActiveRightTab("plugins");
      revealInspector();
      return;
    }
    if (kind === "terminal") {
      openTerminalDrawer();
      return;
    }
    inspectorRevealedForPanes.current = (inspectorRef.current?.isCollapsed() ?? false) || inspectorRevealedForPanes.current;
    setPaneTabs((tabs) => (tabs.includes(kind) ? tabs : [...tabs, kind]));
    notePaneOpened(kind);
    if (kind === "file") setActiveRightTab("files");
    else if (kind === "browser") setActiveRightTab("browser");
    else if (kind === "changes") setActiveRightTab("changes");
    revealInspector();
  }, [notePaneOpened, openTerminalDrawer, revealInspector]);

  const openRightTab = useCallback((tab: RightPaneTab): void => {
    const ref = inspectorRef.current;
    const open = inspectorOverlay || (ref !== null && !ref.isCollapsed());
    if (open && activeRightTab === tab) {
      setInspectorOverlay(false);
      ref?.collapse();
      setInspectorCollapsed(true);
      try { window.localStorage.setItem("cairn.inspector.open.v1", "0"); } catch { /* ignore */ }
      return;
    }
    setActiveRightTab(tab);
    if (tab === "changes") {
      // 改动页由 ChangesPane 直接渲染，不入 paneTabs（避免污染 cairn.panes.v1 与 ⌘\ 关闭顺序）。
    } else if (tab === "files") {
      setPaneTabs((tabs) => (tabs.includes("file") ? tabs : [...tabs, "file"]));
      notePaneOpened("file");
    } else if (tab === "browser") {
      setPaneTabs((tabs) => (tabs.includes("browser") ? tabs : [...tabs, "browser"]));
      notePaneOpened("browser");
    } else if (tab === "plugins") {
      setPluginSidebarOpen(true);
    } else {
      // 其余临时页（会话预览 / 团队 / 旁聊）：页签存在即窗格开着。
      setPaneTabs((tabs) => (tabs.includes(tab) ? tabs : [...tabs, tab]));
      notePaneOpened(tab);
    }
    inspectorPrefSetRef.current = true;
    revealInspector();
    try { window.localStorage.setItem("cairn.inspector.open.v1", "1"); } catch { /* ignore */ }
  }, [activeRightTab, inspectorOverlay, notePaneOpened, revealInspector]);

  // v6 预览：先开浏览器窗格再起服务（就绪后由快照推着导航）；失败按分类文案落到错误条，
  // 不把「点过一次预览」说成「已经能看了」。
  // 传 HTML 文件路径也认（2026-10-15 修）：单文件交付物此前只会拿到 spec 阶段失败
  // 「不是 Cairn 模板项目 + 去用模板新建一个」，而那是错的方向——main 侧 PreviewRuntime
  // 对 .html/.htm 文件走静态服务，URL 直接指向那个文件。
  const [preview, setPreview] = useState<PreviewSnapshot | null>(null);
  const previewByPath = useRef(new Map<string, PreviewSnapshot>());
  // v6 预览快照：按工作区缓存（切回工作区能看到上次的状态），推送只刷新当前工作区。
  useEffect(() => {
    activeWorkspaceRef.current = activeWorkspace;
    setPreview(activeWorkspace === null ? null : (previewByPath.current.get(activeWorkspace) ?? null));
  }, [activeWorkspace]);
  useEffect(() => {
    const off = window.agent.onPreviewState((s) => {
      previewByPath.current.set(s.projectPath, s);
      if (s.projectPath === activeWorkspaceRef.current) setPreview(s);
    });
    return off;
  }, []);
  const openPreview = useCallback(async (target: string): Promise<void> => {
    let snapshot: PreviewSnapshot;
    try {
      // 已有预览（preparing/starting/ready）就复用，重复点「预览」不重启服务；
      // idle/stopped/failed 才走 start。previewStatus 这条通道由此有了真实消费点。
      const existing = await window.agent.previewStatus(target).catch(() => null);
      snapshot = existing !== null && (existing.status === "preparing" || existing.status === "starting" || existing.status === "ready")
        ? existing
        : await window.agent.previewStart(target);
    } catch (err) {
      setLastError(`预览启动失败：${err instanceof Error ? err.message : String(err)}`);
      return;
    }
    setPreview(snapshot);
    previewByPath.current.set(snapshot.projectPath, snapshot);
    if (snapshot.status === "failed") {
      // 失败不开窗格（2026-10-18）：先开再失败会留下一个空白浏览器页，用户还得手动关；
      // 错误条已经说清原因与下一步，窗格只在真有东西可看时出现。
      // 载荷走结构化（2026-11-02 真机订正）：原因 / 依据 / 下一步分三段，不再拍成一行，
      // 阶段枚举也不直接印给用户（真机截图里那行「预览失败（spec）：…——…——…」就是这么来的）。
      setLastError(previewFailureError(snapshot));
      return;
    }
    // 2026-10-24：reveal 保证右栏可见；栏内检查器内容让位（data-panes-open），浏览器窗格占满。
    setPaneTabs((tabs) => (tabs.includes("browser") ? tabs : [...tabs, "browser"]));
    notePaneOpened("browser");
    revealInspectorRef.current?.();
  }, [setLastError, notePaneOpened]);

  // v6 导出：用户取消不是错误（不弹失败条）。
  const exportActiveProject = useCallback(async (projectPath: string): Promise<void> => {
    try {
      const r = await window.agent.projectExport(projectPath);
      if (r.ok) {
        setLastNotice(`项目已导出：${r.dest}（${r.copiedFiles} 个文件）`);
        return;
      }
      if (r.cancelled === true) return;
      setLastError(`导出失败：${r.error}`);
    } catch (err) {
      setLastError(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }, [setLastError, setLastNotice]);

  // v7 元素选择（§3.6 ⌘⇧S）：开浏览器窗格 + 递增选择信号 + 必须展开检查器。
  const requestPickElement = useCallback(() => {
    setPaneTabs((t) => (t.includes("browser") ? t : [...t, "browser"]));
    notePaneOpened("browser");
    setPickSignal((s) => s + 1);
    // 2026-10-24：reveal 保证右栏可见；栏内检查器内容让位（data-panes-open），浏览器窗格占满。
    revealInspector();
  }, [notePaneOpened, revealInspector]);

  return {
    sidebarCollapsed,
    setSidebarCollapsed,
    sidebarWidth,
    sidebarWidthRef,
    persistSidebarWidth,
    startSidebarDrag,
    toggleSidebar,
    pluginSidebarOpen,
    togglePluginSidebar,
    closePluginSidebar,
    themePref,
    setThemePref,
    changeTheme,
    textSize,
    setTextSize,
    uiSize,
    setUiSize,
    viewMode,
    setViewMode,
    viewToast,
    setViewToast,
    viewRef,
    viewToastTimer,
    focusMode,
    focusModeRef,
    focusRestoreRef,
    exitFocusRef,
    toggleFocusMode,
    inspectorCollapsed,
    setInspectorCollapsed,
    inspectorDefault,
    inspectorRatio,
    persistInspectorRatio,
    activeRightTab,
    setActiveRightTab,
    openRightTab,
    inspectorRef,
    inspectorColRef,
    mainGroupRef,
    inspectorSaveTimer,
    revealInspector,
    revealInspectorRef,
    toggleInspector,
    inspectorOverlay,
    terminalDrawer: {
      open: terminalOpen,
      mounted: terminalMounted,
      height: terminalHeight,
      toggle: toggleTerminalDrawer,
      openDrawer: openTerminalDrawer,
      close: closeTerminalDrawer,
      persistHeight: persistTerminalHeight,
    },
    paneTabs,
    setPaneTabs,
    notePaneOpened,
    togglePane,
    closePane,
    closeLastPane,
    openPane,
    requestPickElement,
    preview,
    openPreview,
    exportActiveProject,
  };
}
