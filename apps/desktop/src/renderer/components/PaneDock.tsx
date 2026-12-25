// 窗格区（蓝本 §3.4 窗格系统；2026-10-24 业主重定为**单窗格占满 + 标签页切换**）：
//   右列容器——一次只显示一个窗格、占满整列；顶部 pane-nav 即标签条（点标签切换，
//   「＋」开新窗格并激活，标签上的关闭钮关窗格；⌥↑/⌥↓ 调标签顺序）。原 Grid 纵向
//   堆叠模型（react-resizable-panels Grid/Cell/Gridline）整体撤下。
//   本轮窗格：变更（diff 审阅，含逐 hunk 展开）/ 方案 / 任务（多 agent）。subagent 详情并入任务窗格。
//   空态诚实：无数据即说明（不摆空壳）；价格不可知显式写"价格不可知"（不当 0）。
// 数据面全部来自 panes.ts 纯投影 + turnDelivery（既有）+ changeDiff（v4 通道，懒加载）。
import { shouldReduceMotion } from "../state/motion-pref";
import { useEffect, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import "@xterm/xterm/css/xterm.css";
import "./pane-tabs.css";
import { ExternalLink, FileSpreadsheet, FileText, FolderOpen, Presentation, X } from "lucide-react";
import type { AgentEvent } from "../../../../../src/events";

import { planActionLabel } from "../derived/change-labels";
import { RenderErrorBoundary } from "./RenderErrorBoundary";
import { FilePane } from "./FilePane";
import { PluginSurface } from "./PluginSurface";
import { BrowserPane } from "./BrowserPane";
import { useMaximizedLeft } from "./use-maximized-left";
import { PaneMenu, paneIcons } from "./PaneMenu";
import { SessionPreviewPane,type PreviewSendOutcome } from "./SessionPreviewPane";
import { SidechatPane } from "./SidechatPane";
import { OrchestrationPane } from "./OrchestrationPane";
import { PathMenu } from "./PathMenu";
import { ChangesPane, type ChangesFocus } from "./ChangesPane";
import { officeDeliverablesOf, type OfficeDeliverableMeta } from "./Inspector";
import { TasksPane } from "./TasksPane";
import { toast } from "../toast";
import { terminalThemeFromDocument } from "../terminal-theme";
import { PANE_META, PANE_OPENABLE, paneTabTargetForKey, projectPlans, reorderTarget, type PaneKind } from "./panes";
// PaneKind / PANE_META 的唯一事实源在 panes.ts（独立窗口路由同用）；此处 re-export 保接口。
export { PANE_META, PANE_OPENABLE, type PaneKind } from "./panes";

declare const __IPC_PROTOCOL_VERSION__: number;

/** 终端窗格（macOS）：xterm.js 渲染 + Python PTY 宿主，行列随面板尺寸同步。
 *  xterm 动态 import（SSR/判卷环境不加载 DOM 依赖）；卸载即 kill 终端（不留孤儿 shell）。 */
function TerminalPane(): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [notice, setNotice] = useState<{ message: string; canRetry: boolean } | null>(null);
  // 退出后可就地重启（2026-10-18）：此前只把“已退出”写进终端，唯一出路是关窗格再开。
  // gen 递增触发 effect 重跑：旧 xterm 在 cleanup 里 dispose + kill，新会话接在同一 host 上。
  const [exited, setExited] = useState<string | null>(null);
  const [gen, setGen] = useState(0);
  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    let alive = true;
    const showError = (message: string, canRetry = true): void => { if (alive) setNotice({ message, canRetry }); };
    let term: import("@xterm/xterm").Terminal | null = null;
    let termId: string | null = null;
    let offData: (() => void) | null = null;
    let offExit: (() => void) | null = null;
    let dataSub: { dispose: () => void } | null = null;
    let resizeSub: { dispose: () => void } | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let themeObserver: MutationObserver | null = null;
    const fontFamily = getComputedStyle(host).fontFamily;
    // xterm 首次 fit 就要拿到真实字宽。字体不可用时仍可用系统等宽字体打开终端。
    const fontReady = document.fonts.load(`12px ${fontFamily}`).catch(() => undefined);
    void Promise.all([window.agent.protocolVersion(), import("@xterm/xterm"), import("@xterm/addon-fit"), fontReady]).then(([version, { Terminal }, { FitAddon }]) => {
      if (!alive) return;
      if (version !== __IPC_PROTOCOL_VERSION__) { showError("桌面协议版本不一致，请关闭并重新打开应用", false); return; }
      const t = new Terminal({
        fontSize: 12,
        cursorBlink: true,
        fontFamily,
        scrollback: 4000,
        theme: terminalThemeFromDocument(),
      });
      const fit = new FitAddon();
      t.loadAddon(fit);
      // 复制/粘贴/全选（2026-10-18）：xterm 默认不把选区写进系统剪贴板，Ctrl/Cmd+V 也不归它管——
      // 终端里选中的文字复制不出来、粘贴不进去，是“按键功能缺失”最典型的一处。只在“主修饰键”上拦：
      // macOS 用 ⌘；其他平台用 Ctrl+Shift（裸 Ctrl+C 必须留给 SIGINT）。
      t.attachCustomKeyEventHandler((e) => {
        if (e.type !== "keydown") return true;
        const primary = e.metaKey || (e.ctrlKey && e.shiftKey);
        if (!primary) return true;
        const k = e.key.toLowerCase();
        if (k === "a" && !e.shiftKey) { t.selectAll(); return false; }
        if (k === "c") {
          const sel = t.getSelection();
          if (sel !== "") void navigator.clipboard.writeText(sel).catch(() => undefined);
          return false;
        }
        if (k === "v") {
          void navigator.clipboard.readText().then(
            (text) => { if (text !== "") t.paste(text); },
            () => undefined,
          );
          return false;
        }
        return true;
      });
      term = t;
      t.open(host);
      // 主题切换（设置/系统）时令牌重算；已开终端颜色跟着桌面主题走。
      themeObserver = new MutationObserver(() => {
        if (alive) t.options.theme = terminalThemeFromDocument();
      });
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-mode"] });
      const syncSize = (): void => {
        const id = termId;
        if (!alive || id === null || host.clientWidth === 0 || host.clientHeight === 0) return;
        void window.agent.terminalResize(id, t.cols, t.rows).then((ok) => {
          if (alive && termId === id && !ok) showError("终端尺寸未能同步，请重新启动终端");
        }, (error: unknown) => {
          if (alive && termId === id) showError(`终端尺寸同步失败：${error instanceof Error ? error.message : String(error)}`);
        });
      };
      resizeSub = t.onResize(syncSize);
      // 列数自适应容器宽（此前固定 80 列在窄格被右缘裁切）；容器尺寸变化跟随。
      try { fit.fit(); } catch { /* 容器尺寸为 0 时忽略 */ }
      resizeObserver = new ResizeObserver(() => { try { fit.fit(); } catch { /* 同上 */ } });
      resizeObserver.observe(host);
      offData = window.agent.onTerminalData((e) => { if (termId !== null && e.id === termId) t.write(e.data); });
      offExit = window.agent.onTerminalExit((e) => {
        if (termId !== null && e.id === termId) {
          const why = e.code === null ? "信号终止" : `code ${String(e.code)}`;
          t.write(`\r\n[terminal] 已退出（${why}）——点上方「重新启动」或重开窗格\r\n`);
          termId = null;
          setExited(why);
        }
      });
      dataSub = t.onData((d) => {
        const id = termId;
        if (id === null) return;
        void window.agent.terminalWrite(id, d).then((ok) => {
          if (alive && termId === id && !ok) showError("终端已不可写，请重新启动终端");
        }, (error: unknown) => {
          if (alive && termId === id) showError(`终端输入失败：${error instanceof Error ? error.message : String(error)}`);
        });
      });
      void window.agent.terminalStart().then((r) => {
        if (r === undefined) { showError("通道无应答（主进程未返回终端）"); return; }
        if (!alive) { if (r.ok) void window.agent.terminalKill(r.id); return; }
        if (!r.ok) { showError(r.error); t.write(`[terminal] ${r.error}\r\n`); return; }
        termId = r.id;
        syncSize(); // fit 可能早于 IPC 返回 id；创建完成后必须补初次同步。
      }).catch((err: unknown) => {
        showError(err instanceof Error ? err.message : String(err));
      });
    }).catch((err: unknown) => {
      if (alive) showError(`终端无法启动：${err instanceof Error ? err.message : String(err)}`);
    });
    return () => {
      alive = false;
      offData?.(); offExit?.(); dataSub?.dispose(); resizeSub?.dispose();
      resizeObserver?.disconnect();
      themeObserver?.disconnect();
      if (termId !== null) void window.agent.terminalKill(termId);
      term?.dispose();
    };
  }, [gen]);
  return (
    <div className="term-pane">
      {notice !== null && <div className="fp-note err" role="alert">{notice.message}</div>}
      {(exited !== null || notice?.canRetry === true) && (
        <div className="fp-note" role="status">
          {exited !== null && <span>终端已退出（{exited}）</span>}
          <button
            className="mini-btn ghost"
            onClick={() => { setExited(null); setNotice(null); setGen((g) => g + 1); }}
          >重新启动</button>
        </div>
      )}
      <div className="term-host" ref={hostRef} aria-label="终端会话" />
    </div>
  );
}

/** 方案窗格：全部方案（提交序）+ 决议状态。 */
function PlanPane(props: { events: readonly AgentEvent[] }): React.JSX.Element {
  const plans = projectPlans(props.events);
  if (plans.length === 0) {
    return <div className="pane-empty">本会话还没有提交过方案。<br />模型提请计划后会在审核后留档在这里。</div>;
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
}

function OfficeDeliverableStrip(props: {
  items: readonly OfficeDeliverableMeta[];
  workspace?: string | null;
}): React.JSX.Element {
  const act = (path: string, action: "reveal" | "open"): void => {
    const rel = props.workspace && path.startsWith(props.workspace + "/") ? path.slice(props.workspace.length + 1) : path;
    void window.agent.workspacePathAction(rel, action).then(
      (r) => {
        if (!r.ok) toast.error(r.error ?? (action === "reveal" ? "无法在 Finder 中显示" : "无法用默认应用打开"));
      },
      (err: unknown) => {
        toast.error(err instanceof Error ? err.message : String(err));
      },
    );
  };
  return (
    <div className="office-preview-strip" aria-label="Office 交付物预览">
      {props.items.map((item) => (
        <div key={item.path} className="office-preview-card" data-office-format={item.format}>
          <div className="office-preview-head">
            {item.format === "xlsx" ? <FileSpreadsheet size={13} aria-hidden="true" />
              : item.format === "pptx" ? <Presentation size={13} aria-hidden="true" />
              : <FileText size={13} aria-hidden="true" />}
            <span className="office-preview-path" title={item.path}>{item.path}</span>
            <span className="office-preview-badge">{item.formatLabel}</span>
          </div>
          <div className="office-preview-summary">{item.summary}</div>
          <div className="office-preview-actions">
            <button type="button" className="mini-btn ghost" onClick={() => act(item.path, "reveal")}>
              <FolderOpen size={11} aria-hidden="true" />
              <span>在 Finder 中显示</span>
            </button>
            <button type="button" className="mini-btn ghost" onClick={() => act(item.path, "open")}>
              <ExternalLink size={11} aria-hidden="true" />
              <span>用默认应用打开</span>
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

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
  /** 交付卡点行：打开变更窗格并选中该轮该文件（seq 递增触发一次）。 */
  changesFocus?: ChangesFocus;
  /** 命令面板快速打开：文件路径 + 递增序号；PaneDock 激活文件标签，FilePane 展开并预览。 */
  fileTarget?: { path: string; seq: number };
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
  /** 当前工作区是否有会话在跑：run 收束时浏览器窗格据此自动刷新预览（「改完」不用手动点刷新）。 */
  workspaceRunning?: boolean;
  /** v7 当前会话 id（sidechat 窗格的父会话面；缺省 = 旁路空态提示先开会话）。 */
  sessionId?: string | null;
  workspace?: string | null;
  /** v7 附为上下文（§2.3 右键菜单）：工作区相对路径 → App 解析绝对路径后进 composer 附件。 */
  onAttach?: (rel: string, kind: "file" | "directory") => void;
  /** v7 元素选择信号（§3.6 ⌘⇧S，App 递增 seq）：browser 窗格据此对活动标签发起一次选择。 */
  pickSignal?: number;
  /** v7 元素选择结果（选择器/片段/页面 URL）→ App 拼文进输入框。 */
  onPickResult?: (r: { selector: string; snippet: string; url: string }) => void;
  /** Esc 关停/最小化窗格时恢复焦点的触发按钮引用。 */
  triggerRef?: MutableRefObject<HTMLElement | null>;
  /** Esc 关闭/最小化回调。 */
  onEscapeClose?: () => void;
  /** 点击「活动」返回会话活动/检查器视图。 */
  onShowActivity?: () => void;
  /** 插件窗格「填入」到 Composer。 */
  onInvokePlugin?: (invoke: string) => void;
}): React.JSX.Element {
  const [focusedPane, setFocusedPane] = useState<PaneKind | null>(() => {
    if (props.inPopout || typeof window === "undefined") return null;
    try { return props.tabs.find(k => k === window.localStorage.getItem("cairn.panes.active")) ?? null; }
    catch { return null; }
  });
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
  const active = focusedPane !== null && props.tabs.includes(focusedPane)
    ? focusedPane
    : props.tabs[props.tabs.length - 1] ?? null;
  useEffect(() => {
    if (active !== null && active !== "session" && !props.inPopout) {
      try { window.localStorage.setItem("cairn.panes.active", active); } catch { /* 仅本窗口生效 */ }
    }
  }, [active, props.inPopout]);
  useEffect(() => {
    if ((active !== "browser" || props.browserVisible === false) && maximized) setMaximized(false);
  }, [active, maximized, props.browserVisible]);
  // Esc 还原：放大后焦点在网页原生视图里，渲染层收不到按键 ⇒ 同时在 browser 工具栏留还原钮；
  // 这里兜住「焦点还在 DOM」的那一半（地址栏/工具栏）。
  useEffect(() => {
    if (!maximized) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") { e.preventDefault(); setMaximized(false); }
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
    const raf = window.requestAnimationFrame(() => reveal(shouldReduceMotion() ? "instant" : "smooth"));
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
      // 焦点要回到打开窗格的触发入口，不能掉到 document.body（2026-11-05 审计）。
      const trigger = props.triggerRef?.current;
      const opener = (trigger !== null && trigger !== undefined && trigger.isConnected !== false ? trigger : null)
        ?? document.querySelector<HTMLElement>('[data-workbench-changes="true"]')
        ?? document.querySelector<HTMLElement>('[aria-label="工作台工具"]');
      opener?.focus();
      return;
    }
    // 关闭按钮卸载后将焦点交给剩余窗格，避免键盘用户掉回文档起点。
    window.requestAnimationFrame(() => {
      navRef.current?.querySelector<HTMLButtonElement>('.pane-nav-item[aria-pressed="true"]')?.focus();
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
    if (props.paneTarget === undefined) return;
    setFocusedPane(props.paneTarget.kind);
    // 空面板中的启动按钮会随首个标签卸载。仅在它丢失焦点时接管，避免抢走终端输入。
    const frame = requestAnimationFrame(() => {
      if (document.activeElement === document.body) {
        activeTabRef.current?.querySelector<HTMLButtonElement>(".pane-nav-item")?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [props.paneTarget]);
  // 聊天链接直达（2026-11-05 业主）：链接点击 = 显式导航，浏览器标签必须切前台（同 paneTarget 语义；
  // 否则用户手动聚焦过别的窗格时，新链接会把页面加载到身后的浏览器标签里）。
  useEffect(() => {
    if (props.browserLinkTarget !== undefined) setFocusedPane("browser");
  }, [props.browserLinkTarget]);
  useEffect(() => {
    if (props.fileTarget !== undefined) setFocusedPane("file");
  }, [props.fileTarget]);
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
        <div className="pane-empty">没有打开的窗格。<br />从顶栏「改动」或「工具」打开。</div>
      </aside>
    );
  }
  const officeDeliverables = officeDeliverablesOf(props.events, props.fileTarget?.path);
  return (
    <div
      className="pane-workbench"
      data-maximized={maximized ? "true" : "false"}
      style={maximized ? ({ "--pane-max-left": `${maxLeft}px` } as CSSProperties) : undefined}
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented || maximized) return;
        if (document.querySelector(".pop-rd, [role='menu'][data-state='open'], [role='dialog'], [role='alertdialog']") !== null) return;
        if (props.onEscapeClose === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        props.onEscapeClose();
        const trigger = props.triggerRef?.current;
        if (trigger && trigger.isConnected !== false) trigger.focus();
      }}
    >
    {/* 面板导航行只对「多窗格同屏」有意义：独立窗格窗口里它是死按钮（见 inPopout 注释）。 */}
    {props.inPopout !== true && (
    <nav className="pane-nav" aria-label="面板导航" ref={navRef}>
      <div className="pane-nav-items" ref={navItemsRef}>
        {props.tabs.map((kind) => {
          const Icon = paneIcons[kind];
          return <span key={kind} ref={kind === active ? activeTabRef : undefined} className={"pane-tab" + (kind === active ? " on" : "")}>
            <button className="pane-nav-item" aria-label={`切换到${PANE_META[kind].label}窗格`}
              aria-pressed={kind === active}
              tabIndex={kind === active ? 0 : -1}
              title={props.onReorder !== undefined ? "←/→ 切换；⌥↑ / ⌥↓ 调整标签顺序" : "←/→ 切换"}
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
                const next = paneTabTargetForKey(e.key, i, props.tabs.length);
                if (next === null) return;
                e.preventDefault();
                const nextKind = props.tabs[next];
                if (nextKind === undefined) return;
                setFocusedPane(nextKind);
                navItemsRef.current?.querySelectorAll<HTMLButtonElement>(".pane-nav-item")[next]?.focus();
              }}
              onClick={() => setFocusedPane(kind)}>
              <Icon size={16} aria-hidden="true" /><span>{PANE_META[kind].label}</span>
            </button>
            {/* 临时预览窗格（session）没有独立窗口路由：弹出后 PopoutApp 拿不到预览目标，
                只会开一个空壳。可选窗格集合才是「能脱离主窗存在」的那一组。 */}
            {kind === active && props.onPopout !== undefined && PANE_OPENABLE.includes(kind) && (
              <button className="pane-tab-act" aria-label={`弹出${PANE_META[kind].label}窗格`} title="弹出为独立窗口"
                onClick={() => { props.onPopout?.(kind); }}><ExternalLink size={13} /></button>
            )}
            {kind === active && (
              <button className="pane-tab-act" aria-label={`关闭${PANE_META[kind].label}窗格`}
                onClick={() => { closePane(kind); }}><X size={13} /></button>
            )}
          </span>;
        })}
      </div>
      {props.onShowActivity !== undefined && (
        <button type="button" className="iconbtn sm pane-activity-btn" aria-label="会话活动" title="返回会话活动"
          onClick={props.onShowActivity}>活动</button>
      )}
      {props.onOpen !== undefined && <PaneMenu tabs={props.tabs} onOpen={kind => {
        if (!props.tabs.includes(kind)) props.onOpen?.(kind);
        setFocusedPane(kind);
      }} />}
      {props.onEscapeClose && <button className="iconbtn sm" aria-label="收起侧面板" title="收起侧面板（⌘⌥I）"
        onClick={props.onEscapeClose}><X size={16} /></button>}
    </nav>
    )}
    {active !== null && (
      <div className="pane-stack">
        {props.tabs.map((kind) => (
          <section
            key={kind}
            className="pane-chunk"
            aria-label={`${PANE_META[kind].label}窗格`}
            data-pane={kind}
            data-active={kind === active}
          >
            <div className="pane-chunk-body">
              {/* 每个窗格各自成界：一个窗格炸掉不牵连标签条与其他窗格；
                  无错时边界返回 Fragment，直接子元素关系不变。 */}
              <RenderErrorBoundary variant="inline">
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
              {kind === "tasks" && <><OrchestrationPane workspace={props.workspace ?? null} sessionId={props.sessionId ?? null} active={kind === active} /><TasksPane events={props.events} /></>}
              {kind === "file" && (
                <>
                  {officeDeliverables.length > 0 && (
                    <OfficeDeliverableStrip items={officeDeliverables} workspace={props.workspace ?? null} />
                  )}
                  <FilePane
                    onPathMenu={openPathMenu}
                    {...(props.fileTarget !== undefined ? { openTarget: props.fileTarget } : {})}
                  />
                </>
              )}
              {kind === "terminal" && <TerminalPane />}
              {kind === "browser" && (
                <BrowserPane
                  active={kind === active && props.browserVisible !== false}
                  maximized={maximized && kind === active}
                  onToggleMaximize={toggleMaximize}
                  {...(props.onOpen !== undefined ? { onOpenPane: (target: PaneKind) => { props.onOpen?.(target); setFocusedPane(target); } } : {})}
                  {...(props.browserUrl !== undefined ? { initialUrl: props.browserUrl } : {})}
                  {...(props.browserLinkTarget !== undefined ? { openTarget: props.browserLinkTarget } : {})}
                  {...(props.pickSignal !== undefined ? { pickSignal: props.pickSignal } : {})}
                  {...(props.onPickResult !== undefined ? { onPickResult: props.onPickResult } : {})}
                  {...(props.workspaceRunning !== undefined ? { workspaceRunning: props.workspaceRunning } : {})}
                />
              )}
              {kind === "sidechat" && <SidechatPane sessionId={props.sessionId ?? null} />}
              {kind === "plugins" && <div id="pane-plugins" className="mod-plugin-surface"><PluginSurface {...(props.onInvokePlugin !== undefined ? { onInvoke: props.onInvokePlugin } : {})} /></div>}
              {kind === "session" && (
                <SessionPreviewPane
                  target={props.sessionPreview ?? null}
                  {...(props.onSwitchSession !== undefined ? { onSwitch: props.onSwitchSession } : {})}
                  {...(props.onSessionPreviewSend !== undefined ? { onSend: props.onSessionPreviewSend } : {})}
                  {...(props.onSessionPreviewStop !== undefined ? { onStop: props.onSessionPreviewStop } : {})}
                  {...(props.onSessionPreviewResume !== undefined ? { onResume: props.onSessionPreviewResume } : {})}
                />
              )}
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

