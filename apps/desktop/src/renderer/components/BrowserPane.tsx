import { memo, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Crosshair, Maximize2, Minimize2, MoreHorizontal, Plus, RotateCw, X } from "lucide-react";
import { pushAllowedHosts } from "../allowed-hosts";
import { isCompositionEnter } from "../ime";
import { pickedElementLabel } from "../picked-element";
import { tabNavigationTarget } from "../radio-nav";
import { getStrings, useStrings } from "../state/locale";
import { useNativeViewHidden } from "../state/native-view-occlusion";
import { BrowserHome } from "./BrowserHome";
import { sitePermissionFor, type PaneKind } from "./panes";
import * as DropdownMenu from "./ui/dropdown-menu";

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
export const BrowserPane = memo(function BrowserPane(props: {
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
