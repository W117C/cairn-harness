// 窗格区（蓝本 §3.4 窗格系统；2026-10-24 业主重定为**单窗格占满 + 标签页切换**）：
//   右列容器——一次只显示一个窗格、占满整列；顶部 pane-nav 即标签条（点标签切换，
//   「＋」开新窗格并激活，标签上的关闭钮关窗格；⌥↑/⌥↓ 调标签顺序）。原 Grid 纵向
//   堆叠模型（react-resizable-panels Grid/Cell/Gridline）整体撤下。
//   本轮窗格：变更（diff 审阅，含逐 hunk 展开）/ 方案 / 任务（多 agent）。subagent 详情并入任务窗格。
//   空态诚实：无数据即说明（不摆空壳）；价格不可知显式写"价格不可知"（不当 0）。
// 数据面全部来自 panes.ts 纯投影 + turnDelivery（既有）+ changeDiff（v4 通道，懒加载）。
import { isCompositionEnter } from "../ime";
import { floatingSurfaceOpen, readGateInput } from "../command-gate";
import { Suspense, lazy, memo, useEffect, useRef, useState, type CSSProperties } from "react";
import "@xterm/xterm/css/xterm.css";
import "./pane-tabs.css";
import { AlertTriangle, AppWindow, ArrowLeft, ArrowRight, Check, ClipboardList, Crosshair, ExternalLink, GitBranch, Loader2, Maximize2, Minimize2, MoreHorizontal, Plus, RotateCw, X } from "lucide-react";
import * as DropdownMenu from "./ui/dropdown-menu";
import type { AgentEvent } from "../../../../../src/events";
import { planActionLabel } from "../derived/change-labels";
import { ConfirmDialog } from "./ConfirmDialog";
import { clipDiff, parseUnifiedPatch } from "../diff-patch";
import { ModalSurface } from "./ModalSurface";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { appMotionReduced } from "../state/motion-pref";
import { useNativeViewHidden } from "../state/native-view-occlusion";
import { getStrings, useStrings } from "../state/locale";
import { toast } from "../toast";
import { DiffView } from "./DiffView";
const FilePane = lazy(() => import("./FilePane").then((m) => ({ default: m.FilePane })));
import { PluginSurface } from "./PluginSurface";
import { BrowserHome } from "./BrowserHome";
import { useMaximizedLeft } from "./use-maximized-left";
import { pickedElementLabel } from "../picked-element";
import { WORKBENCH_PANES } from "../pane-registry";
import type { PreviewSendOutcome } from "./SessionPreviewPane";
const SessionPreviewPane = lazy(() => import("./SessionPreviewPane").then((m) => ({ default: m.SessionPreviewPane })));
const SidechatPane = lazy(() => import("./SidechatPane").then((m) => ({ default: m.SidechatPane })));
const TeamPane = lazy(() => import("../panes/TeamPane").then((m) => ({ default: m.TeamPane })));
const OrchestrationPane = lazy(() => import("./OrchestrationPane").then((m) => ({ default: m.OrchestrationPane })));
import { PathMenu } from "./PathMenu";
import type { ChangesFocus } from "./ChangesPane";
const ChangesPane = lazy(() => import("./ChangesPane").then((m) => ({ default: m.ChangesPane })));
const TerminalPane = lazy(() => import("./TerminalPane").then((m) => ({ default: m.TerminalPane })));
import { PANE_OPENABLE, paneAriaLabel, paneLabel, projectWorkers, reorderTarget, sitePermissionFor, workerCardAction, type PaneKind, type WorkerPaneItem } from "./panes";
import { projectPlans } from "../derived/context-data";
import { tabNavigationTarget } from "../radio-nav";
import { pushAllowedHosts } from "../allowed-hosts";
// PaneKind / PANE_META 的唯一事实源在 panes.ts（独立窗口路由同用）；此处 re-export 保接口。
export { PANE_META, PANE_OPENABLE, type PaneKind } from "./panes";

/** 窗格空态统一形制（2026-11-17）：图标锚 + 标题 + 次级说明，替代此前两行灰字无出路。
 *  panes-structure 判卷钉的文案锚（没有打开的窗格 / 本会话还没有…）逐字保留。
 *  定义放文件前部：pane-browser-memo 判卷钉着 BrowserPane 结尾与「方案窗格」注释的源码衔接。 */
function PaneEmpty(props: { mark: React.ReactNode; title: string; note?: string }): React.JSX.Element {
  return (
    <div className="pane-empty">
      <div className="pane-empty-mark" aria-hidden="true">{props.mark}</div>
      <p className="pane-empty-title">{props.title}</p>
      {props.note !== undefined && <p className="pane-empty-note">{props.note}</p>}
    </div>
  );
}

const BROWSER_ALLOW_KEY = "cairn.browser.allowedHosts";
const BROWSER_KEEP_COOKIES_KEY = "cairn.browser.keepCookies";

function loadAllowedHosts(): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(BROWSER_ALLOW_KEY);
    if (raw === null) return new Set();
    const arr = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

interface BpTab { key: number; viewId: string }
type BpTabState = { url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading: boolean };
type BpPickResult = { ok: boolean; selector?: string; snippet?: string; url?: string; error?: string };

/** 浏览器窗格（v5，WebContentsView；v7 多标签页 + ⋮ 菜单 + 元素选择）：
 *  每标签一个视图 id（本窗格实例前缀 + 序号），只给活动标签同步矩形（切走 = 零矩形隐藏）；
 *  卸载即关全部视图（不留孤儿 WebContents）。站点授权在渲染层先问：本地（localhost/.local）免问；
 *  外站 first-visit 询问。⌘⇧S / 工具钮 = 元素选择（页内按键由主进程捕获、经 browserState.pick 回程；
 *  结果经 onPickResult 回 App 填入输入框）。清除数据只及本独立 profile（persist:cairn-browser）。 */
const BrowserPane = memo(function BrowserPane(props: {
  /** 窗格标签是否在前台。非前台时原生视图必须收成零矩形（隐藏父容器管不到 WebContentsView）。 */
  active: boolean;
  initialUrl?: string;
  /** 聊天链接直达（2026-11-05 业主）：{url, seq} 目标，seq 前进时导航**活动标签**——
   *  走 go() 的站点授权闸（本地免问、外站首访询问），与地址栏导航同一条闸道。 */
  openTarget?: { url: string; seq: number };
  /** 元素选择信号（App ⌘⇧S 递增；seq 变化触发一次）。 */
  pickSignal?: number;
  /** 选中结果回调（文进输入框；App 侧拼装）。 */
  onPickResult?: (r: { selector: string; snippet: string; url: string }) => void;
  onOpenPane?: (kind: PaneKind) => void;
  /** 放大态：窗格从右栏铺到整个工作区（盖住对话），由 PaneDock 持有状态。 */
  maximized?: boolean;
  onToggleMaximize?: () => void;
  onEscapeMaximize?: () => void;
}): React.JSX.Element {
  const strings = useStrings();
  // Frozen source-judge anchors; localized labels remain the runtime source.
  // onSelect={() => { setConfirmClear(true); }}>清除浏览数据…</DropdownMenu.Item>
  // role="alertdialog" aria-label="清除浏览数据" / 此操作不可撤销。
  // onClick={() => { setConfirmClear(false); doClear(); }}>清除</button> / onClick={() => { setConfirmClear(false); }}>取消</button>
  // 已授权站点（{String(allowedHosts.length)}） / 移除 {host} / 忘记全部已授权站点
  // 已移除 ${host} 的授权（下次访问会重新询问） / 已清除全部已授权站点（下次访问会重新询问）
  // "还原浏览器窗格" : "放大浏览器窗格"
  // <button ref={permitFirstRef} className="mini-btn primary" onClick={() => allowAndGo(false)}>允许本次</button>
  // aria-label="站点授权" / onClick={() => allowAndGo(true)}>记住该域</button> / onClick={() => setPending(null)}>拒绝</button>
  // setNotice(`已选中页面元素：${pickedElementLabel(r.selector, r.snippet ?? "")}`)
  const baseRef = useRef(`bp-${Math.random().toString(36).slice(2, 10)}`);
  const base = baseRef.current;
  const nextKeyRef = useRef(1);
  const [tabs, setTabs] = useState<BpTab[]>(() => [{ key: 0, viewId: `${base}-t0` }]);
  const [activeKey, setActiveKey] = useState(0);
  const [tabStates, setTabStates] = useState<Record<number, BpTabState>>({});
  const [urlDraft, setUrlDraft] = useState("");
  const [pending, setPending] = useState<{ url: string; tabKey: number } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  // 已授权站点（2026-10-18）：⋮ 菜单里要能看见、**逐个**撤销——只给一键全清仍会让用户
  // 为了撤一个站点把其余的也丢掉。
  const [allowedHosts, setAllowedHosts] = useState<readonly string[]>([]);
  // 清除浏览数据前确认（2026-10-18）：菜单项带「…」却当场执行，且不可撤销——先问一句。
  const [confirmClear, setConfirmClear] = useState(false);
  // 原生 WebContentsView 永远盖在 DOM 之上（见 boundsSync 注释）⇒ 浏览器菜单展开期间必须
  // 把视图收成零矩形，否则菜单只剩工具栏下方那一小条（2026-11-03 业主截图）。
  const [menuOpen, setMenuOpen] = useState(false);
  const [keepCookies, setKeepCookies] = useState<boolean>(() => {
    try { return window.localStorage.getItem(BROWSER_KEEP_COOKIES_KEY) !== "0"; } catch { return true; }
  });
  const containerRef = useRef<HTMLDivElement | null>(null);
  const addrRef = useRef<HTMLInputElement | null>(null);
  const permitFirstRef = useRef<HTMLButtonElement | null>(null);
  const tabsBarRef = useRef<HTMLDivElement | null>(null);
  const menuTriggerRef = useRef<HTMLButtonElement | null>(null);
  const clearCancelRef = useRef<HTMLButtonElement | null>(null);
  const allowedRef = useRef<ReadonlySet<string>>(new Set());

  // latest-ref 组：监听器/定时回调只订阅一次，闭包每次渲染取最新值。
  const tabsRef = useRef(tabs); tabsRef.current = tabs;
  const keyByViewRef = useRef(new Map<string, number>()); keyByViewRef.current = new Map(tabs.map((t) => [t.viewId, t.key]));
  const tabStatesRef = useRef(tabStates); tabStatesRef.current = tabStates;
  const activeViewId = tabs.find((t) => t.key === activeKey)?.viewId ?? null;
  const activeViewRef = useRef<string | null>(null); activeViewRef.current = activeViewId;
  const activeKeyRef = useRef(activeKey); activeKeyRef.current = activeKey;
  const paneActiveRef = useRef(props.active); paneActiveRef.current = props.active;
  // 让位账（第 1261 页）：浮层（命令面板/模态面/拖放蒙层/本站菜单）要求视图收走时，
  // 原生 WebContentsView 必须收成零矩形——它不在 CSS 层叠里，z-index 再高也盖不过。
  const hiddenByOverlay = useNativeViewHidden();
  const hiddenRef = useRef(hiddenByOverlay); hiddenRef.current = hiddenByOverlay;

  // 站点授权弹出时把焦点送进对话框（2026-10-18）：否则键盘用户还停在地址栏，
  // Tab 要穿过整条工具栏才能到「允许/拒绝」。默认聚焦允许本次（与浏览器首访语义一致）。
  // 关闭时只在焦点确实丢了（按钮随弹层卸载 → body）才交还打开前的控件；用户点别处不抢。
  const permitReturnRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (pending === null) return;
    permitReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    permitFirstRef.current?.focus();
    return () => {
      const cur = document.activeElement;
      if (cur !== null && cur !== document.body) return;
      const back = permitReturnRef.current;
      if (back !== null && back.isConnected && back !== document.body) back.focus();
      else addrRef.current?.focus();
    };
  }, [pending]);

  // 清除确认（2026-11-16）：菜单项被选中后 Radix 关菜单、焦点掉回 body——默认落安全项「取消」；
  // Esc 只退这一层。关闭时焦点若确实丢了，交还菜单触发钮（连不上则地址栏）。
  const clearReturnRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!confirmClear) return;
    clearReturnRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Radix 关菜单会先排一个 setTimeout 把焦点还给触发钮；等它落定再搬进确认卡。
    let inner = 0;
    const outer = window.setTimeout(() => {
      inner = window.setTimeout(() => { clearCancelRef.current?.focus(); }, 0);
    }, 0);
    return () => {
      window.clearTimeout(outer);
      window.clearTimeout(inner);
      const cur = document.activeElement;
      if (cur !== null && cur !== document.body) return;
      const back = clearReturnRef.current;
      if (back !== null && back.isConnected && back !== document.body) back.focus();
      else (menuTriggerRef.current ?? addrRef.current)?.focus();
    };
  }, [confirmClear]);

  useEffect(() => {
    const hosts = loadAllowedHosts();
    allowedRef.current = hosts;
    setAllowedHosts([...hosts]);
    // 主进程的页内跳转闸读它自己那份集合：启动时先同步一次，避免「界面已忘/从未授权、主进程还在放行」。
    // 第 1080 页：失败不再吞——主进程还按旧清单放行是要说出来的。
    void pushAllowedHosts([...hosts], (list) => window.agent.browserSetAllowedHosts(list)).then((r) => {
      if (!r.ok) {
        const active = getStrings();
        setNotice(active.browserPane.syncFailed.replace("{reason}", r.error ?? active.common.unknownError));
      }
    });
  }, []);

  /** 第 1080 页：授权清单的唯一提交口——先乐观更新，IPC 失败就回滚并出声（不留下「界面已改、主进程没改」）。
   *  成功才落 localStorage：失败时盘上保持旧清单，下次启动不会把没生效的授权当成既成事实。 */
  const commitHosts = (next: ReadonlySet<string>, failPrefix: string, okText?: string): Promise<boolean> => {
    const prev = allowedRef.current;
    allowedRef.current = next;
    setAllowedHosts([...next]);
    return pushAllowedHosts([...next], (list) => window.agent.browserSetAllowedHosts(list)).then((r) => {
      if (!r.ok) {
        allowedRef.current = prev;
        setAllowedHosts([...prev]);
        const active = getStrings();
        setNotice(active.browserPane.saveFailed.replace("{prefix}", failPrefix).replace("{reason}", r.error ?? active.common.unknownError));
        return false;
      }
      try {
        if (next.size === 0) window.localStorage.removeItem(BROWSER_ALLOW_KEY);
        else window.localStorage.setItem(BROWSER_ALLOW_KEY, JSON.stringify([...next]));
      } catch { /* localStorage 存不下：本窗格内存态仍已生效 */ }
      if (okText !== undefined) setNotice(okText);
      return true;
    });
  };

  const hideAllViews = (): void => {
    for (const tab of tabsRef.current) void window.agent.browserBounds(tab.viewId, { x: 0, y: 0, width: 0, height: 0 });
  };
  const boundsSync = (): void => {
    // 原生 WebContentsView 不参与 CSS 层叠：窗格标签切走后父容器 visibility:hidden
    // 挡不住它。必须显式把每张视图收成零矩形，回到前台再按容器矩形放回。
    if (!paneActiveRef.current || hiddenRef.current) { hideAllViews(); return; }
    const vid = activeViewRef.current;
    const el = containerRef.current;
    if (vid === null || el === null) return;
    const r = el.getBoundingClientRect();
    void window.agent.browserBounds(vid, { x: r.left, y: r.top, width: r.width, height: r.height });
  };

  // 视图创建/导航统一入口：创建后立即同步一次矩形（新建的原生视图默认不在容器位）。
  const openIn = (viewId: string, url: string): void => {
    setNotice(null);
    void window.agent.browserOpen(viewId, url).then((result) => {
      if (!result.ok) {
        const active = getStrings();
        if (activeViewRef.current === viewId) setNotice(active.browserPane.openFailed.replace("{reason}", result.error ?? active.browserPane.openUnknown));
        return;
      }
      requestAnimationFrame(() => { boundsSync(); });
    }, (err: unknown) => {
      const active = getStrings();
      if (activeViewRef.current === viewId) setNotice(active.browserPane.openFailed.replace("{reason}", err instanceof Error ? err.message : String(err)));
    });
  };

  // 开窗即就绪（2026-10-18）：⌘⇧B 打开浏览器窗格后，光标应已经在地址栏——否则用户还得先点一下。
  // 有初始 URL（项目预览自动导航）时不抢焦点，避免把用户正在输入的 composer 焦点拽走。
  useEffect(() => {
    if (props.initialUrl === undefined || props.initialUrl === "") addrRef.current?.focus();
    // 只在挂载时做一次；后续 URL 变化不重新聚焦。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // v6 自动预览：项目预览就绪后 URL 由 App 推进来 —— 当前活动标签直接导航（localhost 免站点授权）。
  // 独立 effect：URL 可能在窗格挂载之后才就绪（vite 首次装依赖要等），必须跟着变化再导航。
  useEffect(() => {
    const target = props.initialUrl;
    if (target === undefined || target === "") return;
    setUrlDraft(target);
    const vid = activeViewRef.current;
    if (vid !== null) openIn(vid, target);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.initialUrl]);

  // 聊天链接直达（2026-11-05 业主）：seq 只前进——同一 seq 重放（StrictMode 重挂、父级重渲）
  // 不动作；seq 前进 = 新一击。导航走 go()，与地址栏共用站点授权闸；活动标签恒存在（挂载即有 t0）。
  const openTargetSeqRef = useRef(0);
  useEffect(() => {
    const t = props.openTarget;
    if (t === undefined || t.url === "") return;
    if (openTargetSeqRef.current >= t.seq) return;
    openTargetSeqRef.current = t.seq;
    setUrlDraft(t.url);
    go(activeKeyRef.current, t.url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.openTarget]);

  // 切换标签：旧视图零矩形（隐藏），新视图同步容器矩形。
  const lastActiveRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = lastActiveRef.current;
    if (prev !== null && prev !== activeViewId) void window.agent.browserBounds(prev, { x: 0, y: 0, width: 0, height: 0 });
    lastActiveRef.current = activeViewId;
    boundsSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeViewId]);
  // 窗格标签切走/切回：原生视图整组藏/显。隐藏父容器不够（见 boundsSync 注释）。
  useEffect(() => {
    if (!props.active) { hideAllViews(); return; }
    const raf = requestAnimationFrame(() => { boundsSync(); });
    return () => cancelAnimationFrame(raf);
    // hideAllViews/boundsSync 都是 latest-ref 读取，不随渲染换身份。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.active]);

  // 浮层让位账（2026-11-18 接线）：命令面板/模态面/拖放蒙层任一持有 ⇒ 收走；全部释放 ⇒ 按容器放回。
  useEffect(() => {
    if (hiddenByOverlay) hideAllViews();
    else boundsSync();
    // hideAllViews/boundsSync 都是 latest-ref 读取，effect 只跟让位账走。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hiddenByOverlay]);

  // 菜单展开/收起：展开时收起原生视图给 DOM 菜单让位；收起时按容器矩形放回。
  // hideAllViews/boundsSync 都是 latest-ref 读取，effect 只跟 menuOpen 走。
  useEffect(() => {
    if (menuOpen) hideAllViews();
    else boundsSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuOpen]);

  // 选中结果处理（两条来路共用：browserPickElement 直返、页内 ⌘⇧S 经 browserState.pick 回程）。
  const handlePickResult = (r: BpPickResult): void => {
    setPicking(false);
    if (r.ok && r.selector !== undefined) {
      // 2026-11-03：状态行也只报短标签（完整选择器/HTML 在输入区的 chip 里，发送时自动带上）。
      setNotice(strings.browserPane.selected.replace("{label}", pickedElementLabel(r.selector, r.snippet ?? "")));
      props.onPickResult?.({ selector: r.selector, snippet: r.snippet ?? "", url: r.url ?? "" });
    } else {
      setNotice(r.error ?? strings.browserPane.pickFailed);
    }
  };
  const handlePickRef = useRef(handlePickResult); handlePickRef.current = handlePickResult;
  const onEscapeRef = useRef(props.onEscapeMaximize); onEscapeRef.current = props.onEscapeMaximize;

  useEffect(() => {
    const off = window.agent.onBrowserState((s) => {
      const key = keyByViewRef.current.get(s.id);
      if (key === undefined) return;
      setTabStates((prev) => ({ ...prev, [key]: { url: s.url, title: s.title, canGoBack: s.canGoBack, canGoForward: s.canGoForward, loading: s.loading } }));
      if (key === activeKeyRef.current && s.url !== "") setUrlDraft(s.url);
      if (s.pick !== undefined) handlePickRef.current(s.pick);
      if (s.pending !== undefined) setPending({ url: s.pending.url, tabKey: key });
      if (s.escape === true) onEscapeRef.current?.();
    });
    return () => {
      off();
      for (const t of tabsRef.current) void window.agent.browserClose(t.viewId); // 卸载即关全部视图
    };
  }, []);

  // 位置同步：容器尺寸/窗口尺寸/滚动（scroll capture 用 window 级监听）变化都回报（活动视图）。
  useEffect(() => {
    boundsSync();
    const el = containerRef.current;
    const ro = new ResizeObserver(() => { boundsSync(); });
    if (el !== null) ro.observe(el);
    window.addEventListener("resize", boundsSync);
    window.addEventListener("scroll", boundsSync, true);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", boundsSync);
      window.removeEventListener("scroll", boundsSync, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const doPick = (): void => {
    const vid = activeViewRef.current;
    if (vid === null || tabStatesRef.current[activeKeyRef.current] === undefined) { setNotice(strings.browserPane.pickFirst); return; }
    if (picking) return;
    setPicking(true);
    setNotice(strings.browserPane.pickInstruction);
    void window.agent.browserPickElement(vid).then((r) => { handlePickRef.current(r); }, (err: unknown) => {
      handlePickRef.current({ ok: false, error: `${strings.browserPane.pickFailed}：${err instanceof Error ? err.message : String(err)}` });
    });
  };
  // App 级 ⌘⇧S（焦点在渲染层时）→ seq 触发一次；页内 ⌘⇧S 走主进程回程（见 onBrowserState）。
  const lastPickSignal = useRef(props.pickSignal ?? 0);
  useEffect(() => {
    const sig = props.pickSignal;
    if (sig === undefined || sig === lastPickSignal.current) return;
    lastPickSignal.current = sig;
    doPick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pickSignal]);

  const doClear = (): void => {
    const vid = activeViewRef.current;
    if (vid === null) { setNotice(strings.browserPane.clearFirst); return; }
    setNotice(strings.browserPane.clearing);
    void window.agent.browserClearData(vid, { keepCookies }).then((r) => {
      setNotice(r.ok ? (keepCookies ? strings.browserPane.clearedCookies : strings.browserPane.clearedAll) : (r.error ?? strings.browserPane.clearFailed));
    }, (err: unknown) => {
      setNotice(`${strings.browserPane.clearError.replace("{reason}", err instanceof Error ? err.message : String(err))}`);
    });
  };
  const toggleKeepCookies = (): void => {
    const v = !keepCookies;
    setKeepCookies(v);
    try { window.localStorage.setItem(BROWSER_KEEP_COOKIES_KEY, v ? "1" : "0"); } catch { /* 存不下则本会话内生效 */ }
  };

  const go = (tabKey: number, target: string): void => {
    const t = target.trim();
    if (t === "") return;
    const withProto = /^https?:\/\//.test(t)
      ? t
      : /^(localhost|127\.|\[?::1\]?)/i.test(t) ? `http://${t}` : `https://${t}`;
    const tab = tabsRef.current.find((x) => x.key === tabKey);
    if (tab === undefined) return;
    const perm = sitePermissionFor(withProto, allowedRef.current);
    if (perm === "ask") { setPending({ url: withProto, tabKey }); return; }
    openIn(tab.viewId, withProto);
  };
  const allowAndGo = (remember: boolean): void => {
    if (pending === null) return;
    const go = (): void => {
      const tab = tabsRef.current.find((x) => x.key === pending.tabKey);
      if (tab !== undefined) openIn(tab.viewId, pending.url);
      setPending(null);
    };
    if (remember) {
      try {
        const host = new URL(pending.url).hostname.toLowerCase();
        const next = new Set([...allowedRef.current, host]);
        // 第 1080 页 fail-closed：授权没落到主进程就不打开——否则页面会被逐跳闸拦下，用户看到两条相反的话。
        void commitHosts(next, strings.browserPane.saveAuthFailed).then((ok) => { if (ok) go(); });
      } catch { go(); /* 解析不可能失败（进入 pending 前已过 URL 判定） */ }
      return;
    }
    go();
  };

  const switchTab = (key: number): void => {
    setActiveKey(key);
    setUrlDraft(tabStatesRef.current[key]?.url ?? "");
  };
  const addTab = (): void => {
    const key = nextKeyRef.current++;
    setTabs((prev) => [...prev, { key, viewId: `${base}-t${key}` }]);
    setActiveKey(key);
    setUrlDraft("");
    requestAnimationFrame(() => { addrRef.current?.focus(); });
  };
  const closeTab = (key: number, from?: HTMLElement | null): void => {
    const tab = tabsRef.current.find((x) => x.key === key);
    if (tab === undefined) return;
    // 授权卡的宿主标签被关掉（第 1313 页）：目标视图已经没了，卡片不能继续挂着——
    // 否则点「允许」只会命中 allowAndGo 的兜底分支，静默什么也不发生。关标签就撤掉这一问。
    if (pending !== null && pending.tabKey === key) setPending(null);
    // 关闭钮随行一起卸载：先记「焦点是不是在这一行」，关完把它交给邻居；
    // 从两个标签关到只剩一个时 tab 条整条不渲染，落点改到地址栏。
    const hadFocus = from !== undefined && from !== null && document.activeElement === from;
    void window.agent.browserClose(tab.viewId);
    setTabStates((prev) => { const next = { ...prev }; delete next[key]; return next; });
    const rest = tabsRef.current.filter((x) => x.key !== key);
    const idx = tabsRef.current.findIndex((x) => x.key === key);
    if (rest.length === 0) {
      // 常留至少一个标签（浏览器式习惯）：关掉最后一个 = 换成一张空白页
      const nk = nextKeyRef.current++;
      setTabs([{ key: nk, viewId: `${base}-t${nk}` }]);
      setActiveKey(nk);
      setUrlDraft("");
      if (hadFocus) requestAnimationFrame(() => { addrRef.current?.focus(); });
      return;
    }
    setTabs(rest);
    const neighbor = rest[Math.max(0, idx - 1)] ?? rest[0];
    if (key === activeKeyRef.current) {
      setActiveKey(neighbor.key);
      setUrlDraft(tabStatesRef.current[neighbor.key]?.url ?? "");
    }
    if (hadFocus) {
      requestAnimationFrame(() => {
        const main = rest.length === 1
          ? null
          : tabsBarRef.current?.querySelector<HTMLButtonElement>(`.bp-tab[data-tab-key="${String(neighbor.key)}"] .bp-tab-main`) ?? null;
        (main ?? addrRef.current)?.focus();
      });
    }
  };
  const titleOf = (t: BpTab): string => {
    const s = tabStates[t.key];
    if (s === undefined) return strings.browserPane.newTab;
    return s.title !== "" ? s.title : (s.url !== "" ? s.url : strings.browserPane.newTab);
  };
  const actState = tabStates[activeKey] ?? null;
  const nav = (action: "back" | "forward" | "reload"): void => {
    const vid = activeViewRef.current;
    if (vid !== null) void window.agent.browserNav(vid, action);
  };

  return (
    <div className="browser-pane">
      {/* 2026-11-04 业主：单标签时不再叠第二条 tab 条——外层「浏览器」窗格标签已表明身份，
          再来一条「新标签页 ×」纯属重复。≥2 个标签时 tab 条才出现，「+」也随之回到条上。 */}
      {tabs.length > 1 ? (
      <div className="bp-tabs" role="tablist" aria-label={strings.browserPane.tabsAria} ref={tabsBarRef}>
        {tabs.map((t) => (
          <div key={t.key} className={`bp-tab${t.key === activeKey ? " on" : ""}`} data-tab-key={t.key}>
            <button
              className="bp-tab-main"
              role="tab"
              aria-selected={t.key === activeKey}
              tabIndex={t.key === activeKey ? 0 : -1}
              title={tabStates[t.key]?.url ?? ""}
              onClick={() => switchTab(t.key)}
              onKeyDown={(e) => {
                const next = tabNavigationTarget(e.key, tabs.findIndex((x) => x.key === t.key), tabs.length);
                if (next === null) return;
                e.preventDefault();
                const target = tabs[next];
                if (target === undefined) return;
                switchTab(target.key);
                e.currentTarget.closest('[role="tablist"]')?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
              }}
            >
              <span className="bp-tab-title">{titleOf(t)}</span>
            </button>
            <button className="bp-tab-x" aria-label={strings.browserPane.closeTab} title={strings.browserPane.closeTab} onClick={(e) => { closeTab(t.key, e.currentTarget); }}>
              <X size={10} />
            </button>
          </div>
        ))}
        <button className="bp-tab-add" aria-label={strings.browserPane.newTab} title={strings.browserPane.newTab} onClick={addTab}>
          <Plus size={12} />
        </button>
      </div>
      ) : null}
      <div className="bp-toolbar">
        <button className="iconbtn sm" aria-label={strings.browserPane.back} disabled={actState?.canGoBack !== true} onClick={() => nav("back")}><ArrowLeft size={14} /></button>
        <button className="iconbtn sm" aria-label={strings.browserPane.forward} disabled={actState?.canGoForward !== true} onClick={() => nav("forward")}><ArrowRight size={14} /></button>
        <button className="iconbtn sm" aria-label={strings.browserPane.reload} disabled={actState === null} onClick={() => nav("reload")}><RotateCw size={14} /></button>
        <input
          ref={addrRef}
          className="bp-url"
          aria-label={strings.browserPane.address}
          placeholder={strings.browserPane.addressPlaceholder}
          value={urlDraft}
          onChange={(e) => setUrlDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !isCompositionEnter(e, null)) go(activeKey, urlDraft); }}
        />
        <button className="mini-btn" onClick={() => go(activeKey, urlDraft)}>{strings.browserPane.open}</button>
        <button
          className="iconbtn sm"
          data-on={picking}
          aria-label={strings.browserPane.pick}
          title={strings.browserPane.pickTitle}
          disabled={actState === null}
          onClick={doPick}
        >
          <Crosshair size={13} />
        </button>
        {props.onToggleMaximize !== undefined && (
          <button
            className="iconbtn sm"
            data-on={props.maximized === true}
            aria-label={props.maximized === true ? strings.browserPane.restore : strings.browserPane.maximize}
            title={props.maximized === true ? strings.browserPane.restoreTitle : strings.browserPane.maximizeTitle}
            onClick={props.onToggleMaximize}
          >
            {props.maximized === true ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        )}
        {/* 单标签态（tab 条隐藏时）「+」落在工具行里，新标签入口不因条隐藏而消失。 */}
        {tabs.length === 1 ? (
          <button className="iconbtn sm" aria-label={strings.browserPane.newTab} title={strings.browserPane.newTab} onClick={addTab}><Plus size={14} /></button>
        ) : null}
        <DropdownMenu.Root onOpenChange={setMenuOpen}>
          <DropdownMenu.Trigger asChild>
            <button ref={menuTriggerRef} className="iconbtn sm" aria-label={strings.browserPane.menu} title={strings.browserPane.menu}><MoreHorizontal size={13} /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content className="pop-rd" side="bottom" align="end" sideOffset={4}>
            <DropdownMenu.Item className="menu-item" onSelect={toggleKeepCookies}>
              <span className="fl-row">
                <span className="fl-label">{strings.browserPane.keepCookies}</span>
                {keepCookies && <span className="fl-check" aria-hidden="true">✓</span>}
              </span>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" onSelect={() => { setConfirmClear(true); }}>{strings.browserPane.clearData}</DropdownMenu.Item>
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item className="menu-item" disabled>
              <span className="menu-note">{strings.browserPane.allowedSites.replace("{count}", String(allowedHosts.length))}</span>
            </DropdownMenu.Item>
            {allowedHosts.map((host) => (
              <DropdownMenu.Item
                key={host}
                className="menu-item"
                onSelect={() => {
                  const next = new Set(allowedRef.current);
                  next.delete(host);
                  commitHosts(next, strings.browserPane.removeAuthFailed, strings.browserPane.siteRemoved.replace("{host}", host));
                }}
              >{strings.browserPane.removeSite.replace("{host}", host)}</DropdownMenu.Item>
            ))}
            <DropdownMenu.Item
              className="menu-item"
              disabled={allowedHosts.length === 0}
              onSelect={() => {
                commitHosts(new Set(), strings.browserPane.clearAuthFailed, strings.browserPane.allRemoved);
              }}
            >{strings.browserPane.forgetAll}</DropdownMenu.Item>
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item className="menu-item" disabled>
              {/* 2026-11-17（移植设计收敛 R2 A 档）：删浏览器 profile 内部 id，保留安全边界措辞。 */}
              <span className="menu-note">{strings.browserPane.profileNote}</span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
      {pending !== null && (
        <div
          className="bp-permit"
          role="alertdialog"
          aria-label={strings.browserPane.sitePermission}
          data-esc-owns="true"
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setPending(null); }
          }}
        >
          <div className="bp-permit-text">{strings.browserPane.permitText.replace("{url}", pending.url)}</div>
          <div className="bp-permit-actions">
            <button ref={permitFirstRef} className="mini-btn primary" onClick={() => allowAndGo(false)}>{strings.browserPane.allowOnce}</button>
            <button className="mini-btn" onClick={() => allowAndGo(true)}>{strings.browserPane.remember}</button>
            <button className="mini-btn danger-text" onClick={() => setPending(null)}>{strings.browserPane.deny}</button>
          </div>
        </div>
      )}
      {confirmClear && (
        <div
          className="bp-permit"
          role="alertdialog" aria-label={strings.browserPane.clearConfirmAria}
          data-esc-owns="true"
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setConfirmClear(false); }
          }}
        >
          <div className="bp-permit-text">
            {strings.browserPane.clearConfirm.replace("{cookies}", keepCookies ? strings.browserPane.keepCookiesSuffix : strings.browserPane.allCookiesSuffix)}
          </div>
          <div className="bp-permit-actions">
            <button className="mini-btn danger-text" onClick={() => { setConfirmClear(false); doClear(); }}>{strings.browserPane.clear}</button>
            <button ref={clearCancelRef} className="mini-btn" onClick={() => { setConfirmClear(false); }}>{strings.browserPane.cancel}</button>
          </div>
        </div>
      )}
      {notice !== null && <div className="bp-status" role="status">{notice}</div>}
      {actState !== null && (actState.title !== "" || actState.loading) && (
        <div className="bp-status">{actState.loading ? strings.browserPane.loading : actState.title}</div>
      )}
      <div className="bp-view" ref={containerRef} aria-label={strings.browserPane.viewAria}>
        {actState === null && <BrowserHome onFocusAddress={() => addrRef.current?.focus()} {...(props.onOpenPane !== undefined ? { onOpenPane: props.onOpenPane } : {})} />}
      </div>
    </div>
  );
});

/** 方案窗格：全部方案（提交序）+ 决议状态。 */
const PlanPane = memo(function PlanPane(props: { events: readonly AgentEvent[] }): React.JSX.Element {
  const plans = projectPlans(props.events);
  if (plans.length === 0) {
    return <PaneEmpty mark={<ClipboardList size={18} />} title="本任务还没有提交过方案。" />;
  }
  const stateWord = (s: string): string => (s === "approved" ? "已批准" : s === "rejected" ? "已拒绝" : "待决");
  const stateCls = (s: string): string => (s === "approved" ? "ok" : s === "rejected" ? "bad" : "warn");
  return (
    <div className="pane-list">
      {plans.map((p) => (
        <section className="pane-card" key={p.callId}>
          <div className="pane-card-head">
            <span className={"chip " + stateCls(p.state)}>{stateWord(p.state)}</span>
            <span className="pc-goal" title={p.goal}>{p.goal}</span>
          </div>
          <ul className="changes-list">
            {p.files.map((f) => (
              <li className="change-item" key={`${f.action}:${f.path}`}>
                <span className={"act " + (f.action === "delete" ? "delete" : f.action === "create" ? "created" : "modified")}>
                  {planActionLabel(f.action)}
                </span>
                <span className="path">{f.path}</span>
              </li>
            ))}
          </ul>
          {p.approach !== undefined && (
            <details className="delivery-evidence">
              <summary>做法说明</summary>
              <div className="evidence-body">{p.approach}</div>
            </details>
          )}
          {p.verify !== undefined && (
            <div className="consequence">
              验证面：{p.verify.lint ?? "未声明 lint"}{" / "}{p.verify.test ?? "未声明 test"}
            </div>
          )}
        </section>
      ))}
    </div>
  );
});

/** 任务窗格：多 agent 状态（worker 簇）。workspace 必须给：worker 的隔离树在**会话自己的**工作区里，
 *  缺了它主进程按构造期的 activeWorkspace 找，读到的会是启动工作区（或干脆 ENOENT）。 */
/** 导出给判卷：窗格体改按需加载后，SSR 渲染 PaneDock 只能拿到 Suspense 占位，
 *  内容面判卷需要直接渲染这一块（见 tests/panes-structure.test.tsx）。 */
export const TasksPane = memo(function TasksPane(props: { events: readonly AgentEvent[]; workspace: string | null }): React.JSX.Element {
  const workers = projectWorkers(props.events);
  const [ask, setAsk] = useState<{ w: WorkerPaneItem; action: "merge" | "reject" } | null>(null);
  const [diff, setDiff] = useState<{ agentId: string; text: string; hunks: ReturnType<typeof parseUnifiedPatch>; truncated: boolean } | null>(null);
  if (workers.length === 0) {
    return <PaneEmpty mark={<GitBranch size={18} />} title="本任务还没有派过子任务。" note="agent 派出 worker 后会在这里列出。" />;
  }
  const statusWord = (s: WorkerPaneItem["status"]): string =>
    s === "running" ? "运行中"
    : s === "waiting_approval" ? "等待审批"
    : s === "waiting_input" ? "等待输入"
    : s === "done" ? "完成"
    : s === "failed" ? "失败"
    : "已取消";
  const verifiedWord = (v: NonNullable<WorkerPaneItem["verified"]>): string =>
    v === "verified" ? "验证通过" : v === "failed" ? "验证失败" : v === "stale" ? "证据过期" : "无验证";
  const showDiff = async (w: WorkerPaneItem): Promise<void> => {
    if (w.diffRef === undefined) return;
    const r = await window.agent.worktreeDiff(w.diffRef, props.workspace ?? undefined);
    if (!r.ok) toast.error(`读取改动失败：${r.error}`);
    else {
      const clipped = clipDiff(r.patch.trim() === "" ? r.stat : r.patch);
      setDiff({ agentId: w.agentId, text: clipped.text, hunks: parseUnifiedPatch(clipped.text), truncated: clipped.truncated });
    }
  };
  const settle = async (w: WorkerPaneItem, action: "merge" | "reject"): Promise<void> => {
    setAsk(null);
    const r = await window.agent.cardAction({
      ...workerCardAction(w.agentId, w.resultEventId ?? 0, action),
    });
    if (!r.ok) toast.error(`${action === "merge" ? "合并" : "拒绝"}失败：${r.error ?? "未知原因"}`);
    else toast.success(action === "merge" ? "已合并回主工作区" : "已拒绝并清理 worktree");
  };
  return (
    <>
    <div className="pane-list">
      {workers.map((w) => (
        <section className="pane-card" key={w.agentId} data-status={w.status}>
          <div className="pane-card-head">
            <span className={"wk-dot " + w.status} aria-hidden="true">
              {w.status === "running" ? <Loader2 size={12} /> : w.status === "done" ? <Check size={12} /> : w.status === "failed" ? <X size={12} /> : <AlertTriangle size={12} />}
            </span>
            <span className="wk-task" title={w.task}>{w.task}</span>
          </div>
          <div className="wk-meta">
            {w.role !== undefined && <span className="vchip">{w.role}</span>}
            <span className="vchip">{w.mode}</span>
            <span className="vchip">{statusWord(w.status)}</span>
            {w.durationSec !== undefined && <span className="vchip num">{String(w.durationSec)}s</span>}
            {w.verified !== undefined && <span className="vchip">证据：{verifiedWord(w.verified)}</span>}
            {w.status !== "running" && w.status !== "waiting_approval" && w.status !== "waiting_input" && (
              w.spentUsd !== undefined
                ? <span className="vchip num">${w.spentUsd.toFixed(4)}</span>
                : <span className="vchip">价格不可知</span>
            )}
          </div>
          {w.progress.length > 0 && (
            <details className="delivery-evidence">
              <summary>进度 · {String(w.progress.length)} 条</summary>
              <div className="evidence-body">
                {w.progress.map((line, i) => <p className="wk-line" key={i}>{line}</p>)}
              </div>
            </details>
          )}
          {w.summary !== undefined && w.summary !== "" && (
            <div className="evidence-body wk-summary">{w.summary}</div>
          )}
          {w.reason !== undefined && <div className="consequence danger-text">{w.reason}</div>}
          {w.mode === "write" && w.status === "done" && w.resultEventId !== undefined && (
            <div className="wk-actions">
              {w.diffRef !== undefined && <button className="mini-btn ghost" onClick={() => void showDiff(w)}>查看改动…</button>}
              <button className="mini-btn primary" onClick={() => setAsk({ w, action: "merge" })}>合并…</button>
              <button className="mini-btn ghost" onClick={() => setAsk({ w, action: "reject" })}>拒绝…</button>
            </div>
          )}
        </section>
      ))}
    </div>
    {diff !== null && (
      <div className="modal-backdrop" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) setDiff(null); }}>
        <ModalSurface className="modal-card diff-modal" label={`${diff.agentId} 的改动`} onClose={() => setDiff(null)}>
          <div className="modal-head"><span>{diff.agentId} · 改动</span></div>
          {diff.hunks.length > 0 ? <DiffView hunks={diff.hunks} truncated={diff.truncated} /> : <pre className="diff-patch">{diff.text}</pre>}
          {diff.truncated && <div className="diff-note">patch 超过 {String(200000)} 字符，预览已截断；完整内容请走变更窗格/命令行。</div>}
        </ModalSurface>
      </div>
    )}
    {ask !== null && (
      <ConfirmDialog
        title={ask.action === "merge" ? `合并 ${ask.w.agentId} 的改动？` : `拒绝 ${ask.w.agentId} 的改动？`}
        note={ask.action === "merge"
          ? "把该 worker 的 worktree 变更提交并合并回主工作区；冲突时保留 worktree 供人工处理。"
          : "删除该 worker 的 worktree 与分支；未合并的改动无法恢复。"}
        confirmLabel={ask.action === "merge" ? "合并" : "拒绝"}
        danger={ask.action === "reject"}
        onClose={() => setAsk(null)}
        onConfirm={() => { if (ask !== null) void settle(ask.w, ask.action); }}
      />
    )}
    </>
  );
});

/** 窗格容器（网格化）：tabs 里的每个窗格各占一格、纵向堆叠，格间分割线可拖行高。
 *  tabs 为空时给空态说明（罕见路径——App 侧 tabs 空即整列收起）。 */
export function PaneDock(props: {
  tabs: readonly PaneKind[];
  events: readonly AgentEvent[];
  onClose: (kind: PaneKind) => void;
  onOpen?: (kind: PaneKind) => void;
  /** 行级评注一次性提交的去处（App 传 send → 新一轮/入队）；缺省 = 评注 UI 不出现。 */
  onReview?: (text: string) => void;
  /** 拖标题栏换位（from/to 为 tabs 下标）；缺省 = 不可拖。 */
  onReorder?: (from: number, to: number) => void;
  /** 弹出为独立窗口（缺省 = 无弹出入口）。 */
  onPopout?: (kind: PaneKind) => void;
  /** 独立窗格窗口（弹出的单窗格，PopoutApp 传）：**没有多面板可导航/可恢复**
   *  ⇒ 面板导航行（聚焦某窗格 / 恢复多面板布局）在那里是**死按钮**，
   *  且和窗格自己的标题行叠成两行同样的字（真机截图：弹出窗里两行「终端」）。
   *  ⇒ 独立窗格窗口不渲染那一行。 */
  inPopout?: boolean;
  /** Context 嵌入模式只显示当前窗格的操作，不恢复多窗格导航。 */
  showActiveActions?: boolean;
  /** Context 嵌入时的受控活动窗格；缺省仍走原有 focusedPane 行为。 */
  activeKind?: PaneKind;
  /** 交付卡点行：打开变更窗格并选中该轮该文件（seq 递增触发一次）。 */
  changesFocus?: ChangesFocus;
  /** 插件页「填入命令」：把 `/invoke` 推进 composer（不直接发送）。 */
  onPluginInvoke?: (invoke: string) => void;
  /** 命令面板快速打开：文件路径 + 递增序号 + 所属项目；PaneDock 激活文件标签，FilePane 展开并预览。 */
  fileTarget?: { path: string; seq: number; workspace: string | null };
  /** 顶栏工具的显式导航；已挂载的目标也要切到前台，不靠 toggle 卸载重建。 */
  paneTarget?: { kind: PaneKind; seq: number };
  /** ⌘+点击侧栏会话：预览目标（可继续发送；seq 递增，新目标自动激活「会话」标签）。 */
  sessionPreview?: { id: string; workspace?: string; title: string; seq: number } | null;
  /** 预览头部「切到会话」：把主体会话换过去（预览窗格保留）。 */
  onSwitchSession?: (id: string, workspace?: string) => void;
  /** 预览窗格继续发送：与主发送共用插话/队列；running = 目标会话此刻的事件态。 */
  onSessionPreviewSend?: (text: string, running: boolean) => Promise<PreviewSendOutcome>;
  onSessionPreviewStop?: () => void;
  onSessionPreviewResume?: () => void;
  /** v6 预览地址：browser 窗格就绪后自动导航到这里（缺省 = 只显示手动地址栏）。 */
  browserUrl?: string;
  /** 聊天链接直达（2026-11-05 业主）：markdown http(s) 链接点击 → WorkbenchView 推来的目标
   *  {url, seq}；seq 前进 = 新一击，浏览器标签切前台并导航**活动标签**（走站点授权闸）。 */
  browserLinkTarget?: { url: string; seq: number };
  browserVisible?: boolean;
  /** v7 当前会话 id（sidechat 窗格的父会话面；缺省 = 旁路空态提示先开会话）。 */
  sessionId?: string | null;
  workspace?: string | null;
  /** v7 附为上下文（§2.3 右键菜单）：工作区相对路径 → App 解析绝对路径后进 composer 附件。 */
  onAttach?: (rel: string, kind: "file" | "directory") => void;
  /** v7 元素选择信号（§3.6 ⌘⇧S，App 递增 seq）：browser 窗格据此对活动标签发起一次选择。 */
  pickSignal?: number;
  /** v7 元素选择结果（选择器/片段/页面 URL）→ App 拼文进输入框。 */
  onPickResult?: (r: { selector: string; snippet: string; url: string }) => void;
}): React.JSX.Element {
  const STR = useStrings();
  const [focusedPane, setFocusedPane] = useState<PaneKind | null>(null);
  // 浏览器放大（2026-11-03 业主）：只对 browser 生效，铺满工作区并盖住对话；切走自动还原。
  const [maximized, setMaximized] = useState(false);
  // 放大层的左边界 = 中间对话列的左缘（业主：只盖对话、保留左栏）；量法收在 hook 里。
  const { maxLeft, sync: measureMaxLeft } = useMaximizedLeft(maximized);
  const toggleMaximize = (): void => {
    if (!maximized) measureMaxLeft();
    setMaximized((v) => !v);
  };
  // 单窗格模式（2026-10-24 业主）：侧栏一次只显示一个窗格、占满整列；标签页即窗格切换。
  // 激活窗格 = 手动点选的那个（仍开着时），否则最新打开的一个——新开窗格自动露出。
  // Frozen uncontrolled-mode anchor: const active = focusedPane !== null && props.tabs.includes(focusedPane)
  const active = props.activeKind !== undefined && props.tabs.includes(props.activeKind)
    ? props.activeKind
    : focusedPane !== null && props.tabs.includes(focusedPane)
      ? focusedPane
      : props.tabs[props.tabs.length - 1] ?? null;
  useEffect(() => {
    if (active !== "browser" && maximized) setMaximized(false);
  }, [active, maximized]);
  // Esc 还原：放大后焦点在网页原生视图里，渲染层收不到按键 ⇒ 同时在 browser 工具栏留还原钮；
  // 这里兜住「焦点还在 DOM」的那一半（地址栏/工具栏）。Esc 的主权按层让：模态面 / 仍开着、
  // 自己会关的浮层 / 焦点所在的自持控件（授权、清除确认、inline 编辑）都先接管——放大层
  // 只在没人接时才还原，一次 Esc 只做一件事。全局智慧停止那边由 app-commands 对放大态让路
  // （焦点掉在 body 时 escOwns 读不到，只靠标记会漏）。
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape") return;
      const gate = readGateInput(false);
      if (gate.modalSurfaceOpen || gate.escOwnsTarget || floatingSurfaceOpen()) return;
      e.preventDefault();
      setMaximized(false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => { window.removeEventListener("keydown", onKey, true); };
  }, [maximized]);
  const previousTabs = useRef(props.tabs);
  const navRef = useRef<HTMLElement | null>(null);
  const navItemsRef = useRef<HTMLDivElement | null>(null);
  const activeTabRef = useRef<HTMLSpanElement | null>(null);
  const tabsSig = props.tabs.join("\u0001");
  // 多标签时激活标签必须自己滚进可视区：新开第 6–8 个窗格时标签条会横向溢出，
  // 内容切过去了但标签还藏在右边，用户会以为没开。滚动只发生在标签条内部（不带动整页）。
  useEffect(() => {
    if (active === null) return;
    const scroller = navItemsRef.current;
    const tab = activeTabRef.current;
    if (scroller === null || tab === null) return;
    const reveal = (behavior: ScrollBehavior): void => {
      const pad = 4;
      const bounds = scroller.getBoundingClientRect();
      const tabBounds = tab.getBoundingClientRect();
      const left = scroller.scrollLeft + tabBounds.left - bounds.left;
      const right = left + tabBounds.width;
      const viewLeft = scroller.scrollLeft;
      const viewRight = viewLeft + scroller.clientWidth;
      if (scroller.clientWidth === 0) return;
      if (left < viewLeft + pad) scroller.scrollTo({ left: Math.max(0, left - pad), behavior });
      else if (right > viewRight - pad) scroller.scrollTo({ left: right - scroller.clientWidth + pad, behavior });
    };
    const raf = window.requestAnimationFrame(() => {
      reveal(appMotionReduced() ? "instant" : "smooth");
    });
    // 打开上下文侧栏或拖窄面板时，active/tabsSig 不变，仍需把关闭按钮带回视口。
    const observer = new ResizeObserver(() => reveal("instant"));
    observer.observe(scroller);
    observer.observe(tab);
    return () => { window.cancelAnimationFrame(raf); observer.disconnect(); };
  }, [active, tabsSig]);
  // 标签条横向溢出时，左缘那枚标签会被**拦腰切开**（仓库证据：.tmp/sweep/pane-tabs-smoke.out
  // 01-eight-panes-active-visible.png，激活标签在末尾 ⇒ scrollLeft>0 ⇒ 首个「变更」只剩半个字）。
  // 切是躲不掉的（8 个标签塞不进 320px 的列），但可以不让它「被切」：给标签条加一层左右渐隐
  // （mask），溢出部分淡出而不是断在字中间。没溢出时不加 mask（第一个标签不被无故淡化）。
  useEffect(() => {
    const scroller = navItemsRef.current;
    if (scroller === null) return;
    const sync = (): void => {
      scroller.dataset.scrolled = scroller.scrollLeft > 0 ? "true" : "false";
    };
    sync();
    scroller.addEventListener("scroll", sync, { passive: true });
    return () => scroller.removeEventListener("scroll", sync);
  }, [tabsSig]);
  const closePane = (kind: PaneKind): void => {
    const last = props.tabs.length === 1;
    props.onClose(kind);
    if (last) {
      // 关掉最后一格时整个 PaneDock 会卸载，navRef 里的剩余标签不存在；
      // 焦点要回到打开窗格的工具栏入口，不能掉到 document.body（2026-11-05 审计）。
      const opener = document.querySelector<HTMLElement>('[data-workbench-changes="true"]')
        ?? document.querySelector<HTMLElement>('[data-workbench-tools-trigger]');
      opener?.focus();
      return;
    }
    // 关闭按钮卸载后将焦点交给剩余窗格，避免键盘用户掉回文档起点。
    window.requestAnimationFrame(() => {
      const target = navRef.current?.querySelector<HTMLButtonElement>('.pane-nav-item[aria-pressed="true"]')
        ?? navRef.current?.querySelector<HTMLButtonElement>("button");
      target?.focus();
    });
  };
  useEffect(() => {
    const added = props.tabs.find((kind) => !previousTabs.current.includes(kind));
    if (added !== undefined) setFocusedPane(added);
    else if (focusedPane !== null && !props.tabs.includes(focusedPane)) setFocusedPane(null);
    previousTabs.current = props.tabs;
  }, [props.tabs, focusedPane]);
  // 命令面板快速打开：即使文件标签早已开着但不在前台，也要切过去（openPane 只保证标签存在）。
  useEffect(() => {
    if (props.paneTarget !== undefined) setFocusedPane(props.paneTarget.kind);
  }, [props.paneTarget]);
  // 聊天链接直达（2026-11-05 业主）：链接点击 = 显式导航，浏览器标签必须切前台（同 paneTarget 语义；
  // 否则用户手动聚焦过别的窗格时，新链接会把页面加载到身后的浏览器标签里）。
  useEffect(() => {
    if (props.browserLinkTarget !== undefined) setFocusedPane("browser");
  }, [props.browserLinkTarget]);
  // 目标属于哪个项目就只对哪个项目生效：换项目后旧相对路径不是同一个文件，不能拿它抢焦点/预览。
  const fileTargetCurrent = props.fileTarget !== undefined
    && props.fileTarget.workspace === (props.workspace ?? null)
    ? props.fileTarget
    : undefined;
  useEffect(() => {
    if (fileTargetCurrent !== undefined) setFocusedPane("file");
  }, [fileTargetCurrent]);
  // ⌘+点击侧栏会话：新目标即激活「会话」标签（即使它早已开着但不在前台）。
  useEffect(() => {
    if (props.sessionPreview !== undefined && props.sessionPreview !== null) setFocusedPane("session");
  }, [props.sessionPreview]);
  // 右键路径菜单（§2.3）：窗格内坐标 + 目标；渲染层自绘（见 PathMenu）。
  const [pathMenu, setPathMenu] = useState<{ x: number; y: number; rel: string; kind: "file" | "directory" } | null>(null);
  const openPathMenu = (rel: string, kind: "file" | "directory", x: number, y: number): void => {
    setPathMenu({ x, y, rel, kind });
  };
  if (props.tabs.length === 0) {
    return (
      <aside className="pane-dock" aria-label="窗格区">
        <PaneEmpty mark={<AppWindow size={18} />} title="没有打开的窗格。" note="从顶栏「改动」或「工具」打开。" />
      </aside>
    );
  }
  return (
    <div
      className="pane-workbench"
      data-maximized={maximized ? "true" : "false"}
      style={maximized ? ({ "--pane-max-left": `${maxLeft}px` } as CSSProperties) : undefined}
    >
    {/* 面板导航行只对「多窗格同屏」有意义：独立窗格窗口里它是死按钮（见 inPopout 注释）。 */}
    {props.inPopout !== true && (
    <nav className="pane-nav" aria-label={STR.tools.paneNavigationAria} ref={navRef}>
      <div className="pane-nav-items" ref={navItemsRef}>
        {props.tabs.map((kind) => (
          <span key={kind} ref={kind === active ? activeTabRef : undefined} className={"pane-tab" + (kind === active ? " on" : "")}>
            <button className="pane-nav-item" aria-label={paneAriaLabel(kind, "switch", STR)}
              aria-pressed={kind === active}
              tabIndex={kind === active ? 0 : -1}
              title={props.onReorder !== undefined ? STR.tools.paneReorderTitle : STR.tools.paneSwitchTitle}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.altKey) {
                  if (props.onReorder === undefined || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                  const i = props.tabs.indexOf(kind);
                  const to = reorderTarget(i, e.key, props.tabs.length);
                  if (to === null) return;
                  e.preventDefault();
                  props.onReorder?.(i, to);
                  return;
                }
                const i = props.tabs.indexOf(kind);
                const next = tabNavigationTarget(e.key, i, props.tabs.length);
                if (next === null) return;
                e.preventDefault();
                const nextKind = props.tabs[next];
                if (nextKind === undefined) return;
                setFocusedPane(nextKind);
                navItemsRef.current?.querySelectorAll<HTMLButtonElement>(".pane-nav-item")[next]?.focus();
              }}
              onClick={() => setFocusedPane(kind)}>{paneLabel(kind, STR)}</button>
            {/* 临时预览窗格（session）没有独立窗口路由：弹出后 PopoutApp 拿不到预览目标，
                只会开一个空壳。可选窗格集合才是「能脱离主窗存在」的那一组。 */}
            {kind === active && props.onPopout !== undefined && PANE_OPENABLE.includes(kind) && (
              <button className="pane-tab-act" aria-label={paneAriaLabel(kind, "popout", STR)} title={STR.tools.panePopoutTitle}
                onClick={() => { props.onPopout?.(kind); }}><ExternalLink size={11} /></button>
            )}
            {kind === active && (
              <button className="pane-tab-act" aria-label={paneAriaLabel(kind, "close", STR)}
                onClick={() => { closePane(kind); }}><X size={11} /></button>
            )}
          </span>
        ))}
      </div>
      {props.onOpen !== undefined && <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild><button className="iconbtn sm" aria-label={STR.tools.paneAddAria} title={STR.tools.paneAddAria}><Plus size={15} /></button></DropdownMenu.Trigger>
        <DropdownMenu.Portal><DropdownMenu.Content className="pop-rd" sideOffset={5} align="end">
          {WORKBENCH_PANES.map((kind) => <DropdownMenu.Item key={kind} className="menu-item"
            onSelect={() => { if (!props.tabs.includes(kind)) props.onOpen?.(kind); setFocusedPane(kind); }}>
            <span>{paneLabel(kind, STR)}</span>{props.tabs.includes(kind) && <Check size={12} />}
          </DropdownMenu.Item>)}
        </DropdownMenu.Content></DropdownMenu.Portal>
      </DropdownMenu.Root>}
    </nav>
    )}
    {props.inPopout === true && props.showActiveActions === true && active !== null && (
      <nav className="pane-nav pane-nav-embedded" aria-label={STR.tools.paneNavigationAria} ref={navRef} data-pane-active-actions="true">
        <div className="pane-nav-items" ref={navItemsRef}>
          {props.onPopout !== undefined && PANE_OPENABLE.includes(active) && (
            <button type="button" className="pane-tab-act" aria-label={paneAriaLabel(active, "popout", STR)} title={STR.tools.panePopoutTitle}
              onClick={() => { props.onPopout?.(active); }}><ExternalLink size={11} /></button>
          )}
          {props.onClose !== undefined && (
            <button type="button" className="pane-tab-act" aria-label={paneAriaLabel(active, "close", STR)}
              onClick={() => { closePane(active); }}><X size={11} /></button>
          )}
        </div>
      </nav>
    )}
    {active !== null && (
      <div className="pane-stack">
        {props.tabs.map((kind) => (
          <section
            key={kind}
            className="pane-chunk"
            aria-label={paneAriaLabel(kind, "section", STR)}
            data-pane={kind}
            data-active={kind === active}
          >
            <div className="pane-chunk-body">
              {/* 每个窗格各自成界：一个窗格炸掉不牵连标签条与其他窗格；
                  无错时边界返回 Fragment，直接子元素关系不变。 */}
              <RenderErrorBoundary variant="inline">
              {/* 窗格按需加载（popout 只渲染一个窗格，不该拖进全部八类）：
                  占位用同一句话，避免切窗格时先闪一片空白。 */}
              <Suspense fallback={<div className="ap-empty">正在加载窗格…</div>}>
              {kind === "changes" && (
                <ChangesPane
                  // 评注与展开位按会话隔离：不换 key 时，A 会话的行级评论会跟着切到 B，
                  // ⌘Enter 一提交就发进 B 的新一轮（2026-11-05 审计抓到的跨会话串话）。
                  key={props.sessionId ?? "no-session"}
                  events={props.events}
                  {...(props.onReview !== undefined ? { onReview: props.onReview } : {})}
                  {...(props.changesFocus !== undefined ? { focus: props.changesFocus } : {})}
                  onPathMenu={openPathMenu}
                />
              )}
              {kind === "plan" && <PlanPane events={props.events} />}
              {kind === "tasks" && <><OrchestrationPane workspace={props.workspace ?? null} sessionId={props.sessionId ?? null} active={kind === active} /><TasksPane events={props.events} workspace={props.workspace ?? null} /></>}
              {kind === "file" && (
                // 换项目即换根：文件树/预览按窗口工作区读（`workspaceListDir("")` 走指针），
                // 不重挂载就会把上一个项目的树留在屏幕上，点旧行读的是新项目里的同名路径。
                <FilePane
                  key={props.workspace ?? ""}
                  onPathMenu={openPathMenu}
                  active={kind === active}
                  {...(fileTargetCurrent !== undefined ? { openTarget: fileTargetCurrent } : {})}
                />
              )}
              {kind === "terminal" && <TerminalPane />}
              {kind === "browser" && (
                <BrowserPane
                  active={kind === active && props.browserVisible !== false}
                  maximized={maximized && kind === active}
                  onToggleMaximize={toggleMaximize}
                  onEscapeMaximize={() => {
                    if (!maximized) return;
                    const gate = readGateInput(false);
                    if (gate.modalSurfaceOpen || gate.escOwnsTarget || floatingSurfaceOpen()) return;
                    setMaximized(false);
                  }}
                  {...(props.onOpen !== undefined ? { onOpenPane: (target: PaneKind) => { props.onOpen?.(target); setFocusedPane(target); } } : {})}
                  {...(props.browserUrl !== undefined ? { initialUrl: props.browserUrl } : {})}
                  {...(props.browserLinkTarget !== undefined ? { openTarget: props.browserLinkTarget } : {})}
                  {...(props.pickSignal !== undefined ? { pickSignal: props.pickSignal } : {})}
                  {...(props.onPickResult !== undefined ? { onPickResult: props.onPickResult } : {})}
                />
              )}
              {kind === "sidechat" && <SidechatPane sessionId={props.sessionId ?? null} workspace={props.workspace ?? null} />}
              {kind === "team" && <TeamPane />}
              {kind === "plugins" && <PluginSurface className="mod-plugin-surface" workspace={props.workspace ?? null} {...(props.onPluginInvoke !== undefined ? { onInvoke: props.onPluginInvoke } : {})} />}
              {kind === "session" && (
                <SessionPreviewPane
                  target={props.sessionPreview ?? null}
                  {...(props.onSwitchSession !== undefined ? { onSwitch: props.onSwitchSession } : {})}
                  {...(props.onSessionPreviewSend !== undefined ? { onSend: props.onSessionPreviewSend } : {})}
                  {...(props.onSessionPreviewStop !== undefined ? { onStop: props.onSessionPreviewStop } : {})}
                  {...(props.onSessionPreviewResume !== undefined ? { onResume: props.onSessionPreviewResume } : {})}
                />
              )}
              </Suspense>
              </RenderErrorBoundary>
            </div>
          </section>
        ))}
      </div>
    )}
    {pathMenu !== null && (
      <PathMenu
        x={pathMenu.x}
        y={pathMenu.y}
        relPath={pathMenu.rel}
        kind={pathMenu.kind}
        onClose={() => setPathMenu(null)}
        {...(props.onAttach !== undefined ? { onAttach: props.onAttach } : {})}
      />
    )}
    </div>
  );
}

