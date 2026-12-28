// 浏览器窗格（从 PaneDock.tsx 抽出：PaneDock 曾贴 1200 行帽，renderer-layer-check I4）。
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Crosshair, Maximize2, Minimize2, MoreHorizontal, Plus, RotateCw, X } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { isCompositionEnter } from "../ime";
import { pickedElementLabel } from "../picked-element";
import { shouldReloadPreviewAfterRun } from "../preview-compare";
import { BrowserHome } from "./BrowserHome";
import { sitePermissionFor, type PaneKind } from "./panes";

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
export function BrowserPane(props: {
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
  /** 当前工作区是否有会话在跑：run 收束那一拍自动刷新预览页（改完立刻能看到结果）。 */
  workspaceRunning?: boolean;
}): React.JSX.Element {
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
  // 「点哪里改哪里」的改前/改后对比：选元素时自动截「改前」，点「对比改前」截当前页作「改后」。
  // 截图经主进程 capturePage（WebContentsView 是原生视图，DOM 里画不出来）返回 PNG data URL。
  const [beforeShot, setBeforeShot] = useState<{ dataUrl: string; label: string } | null>(null);
  const [compare, setCompare] = useState<{ before: { dataUrl: string; label: string }; after: { dataUrl: string; label: string } } | null>(null);
  const [capturing, setCapturing] = useState(false);
  const compareOpenRef = useRef(false); compareOpenRef.current = compare !== null;
  // 改前/改后绑定到页面：换页/换标签时一起作废；token 让迟到的截图结果被丢弃。
  const compareTokenRef = useRef(0);
  // 已发起、尚未落定的导航（openIn → 该视图报 loading 结束）：这期间旧页面的 tabStates 不能当作选择目标。
  const navPendingRef = useRef<{ viewId: string; url: string } | null>(null);
  const reloadAfterLoad = useRef<string | null>(null);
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
  const allowedRef = useRef<ReadonlySet<string>>(new Set());

  // latest-ref 组：监听器/定时回调只订阅一次，闭包每次渲染取最新值。
  const tabsRef = useRef(tabs); tabsRef.current = tabs;
  const keyByViewRef = useRef(new Map<string, number>()); keyByViewRef.current = new Map(tabs.map((t) => [t.viewId, t.key]));
  const tabStatesRef = useRef(tabStates); tabStatesRef.current = tabStates;
  const activeViewId = tabs.find((t) => t.key === activeKey)?.viewId ?? null;
  const activeViewRef = useRef<string | null>(null); activeViewRef.current = activeViewId;
  const activeKeyRef = useRef(activeKey); activeKeyRef.current = activeKey;
  const paneActiveRef = useRef(props.active); paneActiveRef.current = props.active;

  // 站点授权弹出时把焦点送进对话框（2026-10-18）：否则键盘用户还停在地址栏，
  // Tab 要穿过整条工具栏才能到「允许/拒绝」。默认聚焦允许本次（与浏览器首访语义一致）。
  useEffect(() => {
    if (pending !== null) permitFirstRef.current?.focus();
  }, [pending]);

  useEffect(() => {
    const hosts = loadAllowedHosts();
    allowedRef.current = hosts;
    setAllowedHosts([...hosts]);
    // 主进程的页内跳转闸读它自己那份集合：启动时先同步一次，避免「界面已忘/从未授权、主进程还在放行」。
    void window.agent.browserSetAllowedHosts([...hosts]).catch(() => undefined);
  }, []);

  const hideAllViews = (): void => {
    for (const tab of tabsRef.current) void window.agent.browserBounds(tab.viewId, { x: 0, y: 0, width: 0, height: 0 });
  };
  const boundsSync = (): void => {
    // 原生 WebContentsView 不参与 CSS 层叠：窗格标签切走后父容器 visibility:hidden
    // 挡不住它。必须显式把每张视图收成零矩形，回到前台再按容器矩形放回。
    if (!paneActiveRef.current) { hideAllViews(); return; }
    // 改前/改后对比层是 DOM 叠在容器里 ⇒ 开着时视图保持零矩形（否则尺寸同步一跑又盖回对比图）。
    if (compareOpenRef.current) { hideAllViews(); return; }
    const vid = activeViewRef.current;
    const el = containerRef.current;
    if (vid === null || el === null) return;
    const r = el.getBoundingClientRect();
    void window.agent.browserBounds(vid, { x: r.left, y: r.top, width: r.width, height: r.height });
  };

  // 换页 = 改前/改后的参照物变了：旧截图连同在途的截图请求/对比层一起作废。
  const invalidateCompare = (): void => {
    compareTokenRef.current += 1;
    setCompare(null);
    setBeforeShot(null);
    setCapturing(false);
  };

  // 视图创建/导航统一入口：创建后立即同步一次矩形（新建的原生视图默认不在容器位）。
  const openIn = (viewId: string, url: string): void => {
    setNotice(null);
    invalidateCompare();
    reloadAfterLoad.current = null;
    navPendingRef.current = { viewId, url };
    const navigation = navPendingRef.current;
    const failed = (message: string) => {
      if (navPendingRef.current !== navigation) return;
      navPendingRef.current = null;
      reloadAfterLoad.current = null;
      if (activeViewRef.current === viewId) setNotice(`打开失败：${message}`);
    };
    void window.agent.browserOpen(viewId, url).then((result) => {
      if (!result.ok) {
        failed(result.error ?? "无法加载网页，请检查地址后重试");
        return;
      }
      requestAnimationFrame(() => { boundsSync(); });
    }, (err: unknown) => {
      failed(err instanceof Error ? err.message : String(err));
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
      const label = pickedElementLabel(r.selector, r.snippet ?? "");
      setNotice(`已选中页面元素：${pickedElementLabel(r.selector, r.snippet ?? "")}`);
      props.onPickResult?.({ selector: r.selector, snippet: r.snippet ?? "", url: r.url ?? "" });
      // 新的选择开启新的一轮「改前/改后」：作废旧对比与在途截图（token 递增）。
      const token = ++compareTokenRef.current;
      setCompare(null);
      setCapturing(false);
      // 「改前」截图：选元素这一刻的画面（在用户发出修改指令之前）。
      const vid = activeViewRef.current;
      if (vid !== null) {
        void window.agent.browserCapture(vid).then((c) => {
          if (compareTokenRef.current !== token || activeViewRef.current !== vid) return;
          if (c.ok && c.dataUrl !== undefined) setBeforeShot({ dataUrl: c.dataUrl, label });
          else setNotice(`改前截图失败：${c.error ?? "未知错误"}`);
        }, (err: unknown) => {
          if (compareTokenRef.current !== token || activeViewRef.current !== vid) return;
          setNotice(`改前截图失败：${err instanceof Error ? err.message : String(err)}`);
        });
      }
    } else {
      setNotice(r.error ?? "选择元素失败");
    }
  };
  const handlePickRef = useRef(handlePickResult); handlePickRef.current = handlePickResult;

  useEffect(() => {
    const off = window.agent.onBrowserState((s) => {
      const key = keyByViewRef.current.get(s.id);
      if (key === undefined) return;
      setTabStates((prev) => ({ ...prev, [key]: { url: s.url, title: s.title, canGoBack: s.canGoBack, canGoForward: s.canGoForward, loading: s.loading } }));
      if (key === activeKeyRef.current && s.url !== "") setUrlDraft(s.url);
      // 这次导航落定了（加载结束或失败）：下一拍的选择信号可以对着新页面发起。
      if (navPendingRef.current !== null && navPendingRef.current.viewId === s.id && !s.loading) navPendingRef.current = null;
      if (s.pick !== undefined) handlePickRef.current(s.pick);
      // 页内跳转/302 被主进程拦下 ⇒ 走与地址栏相同的授权卡（允许一次/记住该域/拒绝）。
      if (s.pending !== undefined) setPending({ url: s.pending.url, tabKey: key });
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
    if (vid === null || tabStatesRef.current[activeKeyRef.current] === undefined) { setNotice("先打开一个网页，再选择元素"); return; }
    if (picking) return;
    setCompare(null); // 对比层开着时原生视图是零矩形（点不到页）；进入选择前先回到页面
    setPicking(true);
    setNotice("在页面上点选元素（Esc 取消）…");
    void window.agent.browserPickElement(vid).then((r) => { handlePickRef.current(r); }, (err: unknown) => {
      handlePickRef.current({ ok: false, error: `选择元素失败：${err instanceof Error ? err.message : String(err)}` });
    });
  };
  // App 级 ⌘⇧S（焦点在渲染层时）→ seq 触发一次；页内 ⌘⇧S 走主进程回程（见 onBrowserState）。
  // 信号可能比页面先到（刚起预览/刚开窗格、页面还在加载）⇒ 记下「待选择」，等页面加载完再进选择态；
  // 空窗格且没有导航在途时直接 doPick()，照旧给出「先打开一个网页，再选择元素」的提示（不静默挂起）。
  const lastPickSignal = useRef(props.pickSignal ?? 0);
  const pendingPickRef = useRef(false);
  useEffect(() => {
    const sig = props.pickSignal;
    if (sig === undefined || sig === lastPickSignal.current) return;
    lastPickSignal.current = sig;
    const st = tabStatesRef.current[activeKeyRef.current];
    if ((st !== undefined && st.loading) || navPendingRef.current !== null) { pendingPickRef.current = true; return; }
    pendingPickRef.current = false;
    doPick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pickSignal]);
  useEffect(() => {
    if (!pendingPickRef.current || navPendingRef.current !== null) return;
    const st = tabStates[activeKey];
    if (st === undefined || st.url === "" || st.loading) return;
    pendingPickRef.current = false;
    doPick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabStates, activeKey]);

  // 改完自动刷新预览：工作区里所有会话都跑完（在跑 → 收束）且活动标签正看当前预览页 ⇒ reload——
  // 静态预览没有 HMR，不刷新的话「改完」不会自己出现在对话旁。
  const lastWorkspaceRunningRef = useRef(props.workspaceRunning === true);
  const lastPreviewUrlRef = useRef(props.initialUrl);
  useEffect(() => {
    const previewChanged = lastPreviewUrlRef.current !== props.initialUrl;
    lastPreviewUrlRef.current = props.initialUrl;
    const vid = activeViewId;
    const was = lastWorkspaceRunningRef.current || (vid !== null && reloadAfterLoad.current === vid);
    const now = props.workspaceRunning === true;
    lastWorkspaceRunningRef.current = now;
    reloadAfterLoad.current = null;
    if (previewChanged) return; // 预览目标换了（切工作区/换预览地址）：这一拍不是同一页的 run 收束
    if (!was || now || vid === null) return;
    // 首屏可能还在读修改前的文件，甚至仍上报旧地址。只为这次预览导航保留一次刷新。
    const navigation = navPendingRef.current;
    if (navigation?.viewId === vid) {
      if (navigation.url === props.initialUrl) reloadAfterLoad.current = vid;
      return;
    }
    const st = tabStates[activeKey];
    if (!shouldReloadPreviewAfterRun(was, now, props.initialUrl, st?.url)) return;
    if (st?.loading) reloadAfterLoad.current = vid;
    else void window.agent.browserNav(vid, "reload");
  }, [props.workspaceRunning, props.initialUrl, activeViewId, activeKey, tabStates]);

  // 对比层是 DOM 叠在 .bp-view 里；原生视图永远压 DOM 之上 ⇒ 对比打开期间把视图收零，
  // 关掉后按容器矩形放回（与浏览器菜单让位同一手法）。
  useEffect(() => {
    if (compare !== null) hideAllViews();
    else boundsSync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compare]);

  const doClear = (): void => {
    const vid = activeViewRef.current;
    if (vid === null) { setNotice("先打开一个网页，再清除数据"); return; }
    setNotice("正在清除…");
    void window.agent.browserClearData(vid, { keepCookies }).then((r) => {
      setNotice(r.ok ? (keepCookies ? "已清除浏览数据（保留 cookies）" : "已清除浏览数据（含 cookies）") : (r.error ?? "清除失败"));
    }, (err: unknown) => {
      setNotice(`清除失败：${err instanceof Error ? err.message : String(err)}`);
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
    pendingPickRef.current = false; // 用户自己改了导航目标：先前排队的选择作废
    reloadAfterLoad.current = null;
    const perm = sitePermissionFor(withProto, allowedRef.current);
    if (perm === "ask") { setPending({ url: withProto, tabKey }); return; }
    openIn(tab.viewId, withProto);
  };
  const allowAndGo = (remember: boolean): void => {
    if (pending === null) return;
    if (remember) {
      try {
        const host = new URL(pending.url).hostname.toLowerCase();
        const next = new Set([...allowedRef.current, host]);
        allowedRef.current = next;
        setAllowedHosts([...next]);
        void window.agent.browserSetAllowedHosts([...next]).catch(() => undefined);
        window.localStorage.setItem(BROWSER_ALLOW_KEY, JSON.stringify([...next]));
      } catch { /* 解析不可能失败（进入 pending 前已过 URL 判定）；失败则不记 */ }
    }
    const tab = tabsRef.current.find((x) => x.key === pending.tabKey);
    if (tab !== undefined) openIn(tab.viewId, pending.url);
    setPending(null);
  };

  // 对比改前：把当前页面截成「改后」，与选元素时的「改前」截图并排看。
  const openCompare = (): void => {
    if (beforeShot === null || capturing) return;
    const vid = activeViewRef.current;
    if (vid === null) return;
    const token = ++compareTokenRef.current;
    setCapturing(true);
    void window.agent.browserCapture(vid).then((r) => {
      if (compareTokenRef.current !== token || activeViewRef.current !== vid) return;
      setCapturing(false);
      if (r.ok && r.dataUrl !== undefined) setCompare({ before: beforeShot, after: { dataUrl: r.dataUrl, label: beforeShot.label } });
      else setNotice(`截图失败：${r.error ?? "未知错误"}`);
    }, (err: unknown) => {
      if (compareTokenRef.current !== token || activeViewRef.current !== vid) return;
      setCapturing(false);
      setNotice(`截图失败：${err instanceof Error ? err.message : String(err)}`);
    });
  };

  const switchTab = (key: number): void => {
    setActiveKey(key);
    setUrlDraft(tabStatesRef.current[key]?.url ?? "");
    invalidateCompare();
    pendingPickRef.current = false;
  };
  const addTab = (): void => {
    const key = nextKeyRef.current++;
    setTabs((prev) => [...prev, { key, viewId: `${base}-t${key}` }]);
    setActiveKey(key);
    setUrlDraft("");
    invalidateCompare();
    pendingPickRef.current = false;
    requestAnimationFrame(() => { addrRef.current?.focus(); });
  };
  const closeTab = (key: number): void => {
    const tab = tabsRef.current.find((x) => x.key === key);
    if (tab === undefined) return;
    void window.agent.browserClose(tab.viewId);
    invalidateCompare();
    pendingPickRef.current = false;
    setTabStates((prev) => { const next = { ...prev }; delete next[key]; return next; });
    const rest = tabsRef.current.filter((x) => x.key !== key);
    if (rest.length === 0) {
      // 常留至少一个标签（浏览器式习惯）：关掉最后一个 = 换成一张空白页
      const nk = nextKeyRef.current++;
      setTabs([{ key: nk, viewId: `${base}-t${nk}` }]);
      setActiveKey(nk);
      setUrlDraft("");
      return;
    }
    setTabs(rest);
    if (key === activeKeyRef.current) {
      const idx = tabsRef.current.findIndex((x) => x.key === key);
      const neighbor = rest[Math.max(0, idx - 1)] ?? rest[0];
      setActiveKey(neighbor.key);
      setUrlDraft(tabStatesRef.current[neighbor.key]?.url ?? "");
    }
  };
  const titleOf = (t: BpTab): string => {
    const s = tabStates[t.key];
    if (s === undefined) return "新标签页";
    return s.title !== "" ? s.title : (s.url !== "" ? s.url : "新标签页");
  };
  const actState = tabStates[activeKey] ?? null;
  const nav = (action: "back" | "forward" | "reload"): void => {
    reloadAfterLoad.current = null;
    // 后退/前进 = 换页：改前参照物作废；刷新不换参照物（改完自动刷新后还要拿「改前」对比）。
    if (action !== "reload") invalidateCompare();
    const vid = activeViewRef.current;
    if (vid !== null) void window.agent.browserNav(vid, action);
  };

  return (
    <div className="browser-pane">
      {/* 2026-11-04 业主：单标签时不再叠第二条 tab 条——外层「浏览器」窗格标签已表明身份，
          再来一条「新标签页 ×」纯属重复。≥2 个标签时 tab 条才出现，「+」也随之回到条上。 */}
      {tabs.length > 1 ? (
      <div className="bp-tabs" role="tablist" aria-label="浏览器标签页">
        {tabs.map((t) => (
          <div key={t.key} className={`bp-tab${t.key === activeKey ? " on" : ""}`}>
            <button
              className="bp-tab-main"
              role="tab"
              aria-selected={t.key === activeKey}
              title={tabStates[t.key]?.url ?? ""}
              onClick={() => switchTab(t.key)}
            >
              <span className="bp-tab-title">{titleOf(t)}</span>
            </button>
            <button className="bp-tab-x" aria-label="关闭标签页" title="关闭标签页" onClick={() => closeTab(t.key)}>
              <X size={10} />
            </button>
          </div>
        ))}
        <button className="bp-tab-add" aria-label="新标签页" title="新标签页" onClick={addTab}>
          <Plus size={12} />
        </button>
      </div>
      ) : null}
      <div className="bp-toolbar">
        <button className="iconbtn sm" aria-label="后退" disabled={actState?.canGoBack !== true} onClick={() => nav("back")}><ArrowLeft size={14} /></button>
        <button className="iconbtn sm" aria-label="前进" disabled={actState?.canGoForward !== true} onClick={() => nav("forward")}><ArrowRight size={14} /></button>
        <button className="iconbtn sm" aria-label="刷新" disabled={actState === null} onClick={() => nav("reload")}><RotateCw size={14} /></button>
        <input
          ref={addrRef}
          className="bp-url"
          aria-label="地址"
          placeholder="输入网址"
          value={urlDraft}
          onChange={(e) => setUrlDraft(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !isCompositionEnter(e, null)) go(activeKey, urlDraft); }}
        />
        <button className="mini-btn" onClick={() => go(activeKey, urlDraft)}>打开</button>
        <button
          className="iconbtn sm"
          data-on={picking}
          aria-label="选择页面元素"
          title="选择页面元素（⌘⇧S）"
          disabled={actState === null}
          onClick={doPick}
        >
          <Crosshair size={13} />
        </button>
        {beforeShot !== null && compare === null && (
          <button
            type="button"
            className="mini-btn"
            disabled={capturing}
            aria-label="对比改前"
            title="对比改前：把当前页面与选元素时的截图并排对比"
            onClick={openCompare}
          >
            {capturing ? "截图中…" : "对比改前"}
          </button>
        )}
        {props.onToggleMaximize !== undefined && (
          <button
            className="iconbtn sm"
            data-on={props.maximized === true}
            aria-label={props.maximized === true ? "还原浏览器窗格" : "放大浏览器窗格"}
            title={props.maximized === true ? "还原（Esc）" : "放大：铺满工作区并盖住对话"}
            onClick={props.onToggleMaximize}
          >
            {props.maximized === true ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
          </button>
        )}
        {/* 单标签态（tab 条隐藏时）「+」落在工具行里，新标签入口不因条隐藏而消失。 */}
        {tabs.length === 1 ? (
          <button className="iconbtn sm" aria-label="新标签页" title="新标签页" onClick={addTab}><Plus size={14} /></button>
        ) : null}
        <DropdownMenu.Root onOpenChange={setMenuOpen}>
          <DropdownMenu.Trigger asChild>
            <button className="iconbtn sm" aria-label="浏览器菜单" title="浏览器菜单"><MoreHorizontal size={13} /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content className="pop-rd" side="bottom" align="end" sideOffset={4}>
            <DropdownMenu.Item className="menu-item" onSelect={toggleKeepCookies}>
              <span className="fl-row">
                <span className="fl-label">保留 cookies（登录态）</span>
                {keepCookies && <span className="fl-check" aria-hidden="true">✓</span>}
              </span>
            </DropdownMenu.Item>
            <DropdownMenu.Item className="menu-item" onSelect={() => { setConfirmClear(true); }}>清除浏览数据…</DropdownMenu.Item>
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item className="menu-item" disabled>
              <span className="menu-note">已授权站点（{String(allowedHosts.length)}）</span>
            </DropdownMenu.Item>
            {allowedHosts.map((host) => (
              <DropdownMenu.Item
                key={host}
                className="menu-item"
                onSelect={() => {
                  const next = new Set(allowedRef.current);
                  next.delete(host);
                  allowedRef.current = next;
                  setAllowedHosts([...next]);
                  void window.agent.browserSetAllowedHosts([...next]).catch(() => undefined);
                  try {
                    if (next.size === 0) window.localStorage.removeItem(BROWSER_ALLOW_KEY);
                    else window.localStorage.setItem(BROWSER_ALLOW_KEY, JSON.stringify([...next]));
                  } catch { /* 存不下则仅本窗格生效 */ }
                  setNotice(`已移除 ${host} 的授权（下次访问会重新询问）`);
                }}
              >移除 {host}</DropdownMenu.Item>
            ))}
            <DropdownMenu.Item
              className="menu-item"
              disabled={allowedHosts.length === 0}
              onSelect={() => {
                try { window.localStorage.removeItem(BROWSER_ALLOW_KEY); } catch { /* 同上 */ }
                allowedRef.current = new Set();
                setAllowedHosts([]);
                void window.agent.browserSetAllowedHosts([]).catch(() => undefined);
                setNotice("已清除全部已授权站点（下次访问会重新询问）");
              }}
            >忘记全部已授权站点</DropdownMenu.Item>
            <DropdownMenu.Separator className="menu-sep" />
            <DropdownMenu.Item className="menu-item" disabled>
              <span className="menu-note">清除只及本窗格的独立 profile（persist:cairn-browser），不动你的个人浏览器</span>
            </DropdownMenu.Item>
          </DropdownMenu.Content>
        </DropdownMenu.Root>
      </div>
      {pending !== null && (
        <div
          className="bp-permit"
          role="alertdialog"
          aria-label="站点授权"
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setPending(null); }
          }}
        >
          <div className="bp-permit-text">要打开外部站点 <b>{pending.url}</b> 吗？（本地 dev server 与项目文件免授权）</div>
          <div className="bp-permit-actions">
            <button ref={permitFirstRef} className="mini-btn primary" onClick={() => allowAndGo(false)}>允许本次</button>
            <button className="mini-btn" onClick={() => allowAndGo(true)}>记住该域</button>
            <button className="mini-btn danger-text" onClick={() => setPending(null)}>拒绝</button>
          </div>
        </div>
      )}
      {confirmClear && (
        <div className="bp-permit" role="alertdialog" aria-label="清除浏览数据">
          <div className="bp-permit-text">
            清除本窗格的浏览数据{keepCookies ? "（保留 cookies）" : "（含 cookies）"}？此操作不可撤销。
          </div>
          <div className="bp-permit-actions">
            <button className="mini-btn danger-text" onClick={() => { setConfirmClear(false); doClear(); }}>清除</button>
            <button className="mini-btn" onClick={() => { setConfirmClear(false); }}>取消</button>
          </div>
        </div>
      )}
      {notice !== null && <div className="bp-status" role="status">{notice}</div>}
      {actState !== null && (actState.title !== "" || actState.loading) && (
        <div className="bp-status">{actState.loading ? "加载中…" : actState.title}</div>
      )}
      <div className="bp-view" ref={containerRef} aria-label="网页视图（原生视图叠放区）">
        {compare !== null && (
          <div className="bp-compare" role="region" aria-label="改前改后对比">
            <div className="bp-compare-bar">
              <span className="bp-compare-title">改前 / 改后{compare.before.label !== "" ? ` · ${compare.before.label}` : ""}</span>
              <button type="button" className="mini-btn" onClick={() => { setCompare(null); }}>返回预览</button>
            </div>
            <div className="bp-compare-grid">
              <figure className="bp-compare-shot">
                <figcaption>改前</figcaption>
                <img src={compare.before.dataUrl} alt="改前页面截图" />
              </figure>
              <figure className="bp-compare-shot">
                <figcaption>改后</figcaption>
                <img src={compare.after.dataUrl} alt="改后页面截图" />
              </figure>
            </div>
          </div>
        )}
        {compare === null && actState === null && <BrowserHome onFocusAddress={() => addrRef.current?.focus()} {...(props.onOpenPane !== undefined ? { onOpenPane: props.onOpenPane } : {})} />}
      </div>
    </div>
  );
}
