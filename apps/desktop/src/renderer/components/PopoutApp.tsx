// 独立窗格窗口（#pane=<kind>[&session=<id>] 路由，蓝本 §3.4 弹出）：
// 只渲染一个窗格 + 主题跟随；数据面自拉（openSession 历史 + onEvent 增量——推送已广播所有窗口）。
// 与主窗口共用同一 preload/AgentApi；不嵌套弹出（onPopout 不传）；关闭钮 = 关窗。
import { useEffect, useState } from "react";
import type { AgentEvent } from "../../../../../src/events";
import { applyTheme, browserThemeEnv, type ThemePref } from "../theme";
import { mergeSessionSnapshot, popoutEventBelongsTo } from "../projections";
import { registerBrowserLinkFailureHandler } from "../browser-link";
import { PaneDock } from "./PaneDock";
import { paneLabel, type PaneKind } from "./panes";
import { getStrings, useLocale, type Locale } from "../state/locale";

export function formatPopoutTitle(kind: PaneKind, sessionId: string | null, locale: Locale): string {
  const STR = getStrings(locale);
  const sid = sessionId === null ? ""
    : ` · ${sessionId.length > 24 ? `${sessionId.slice(0, 24)}…` : sessionId}`;
  return `${STR.app.brand} · ${paneLabel(kind, STR)}${sid}`;
}

export function PopoutApp(props: { kind: PaneKind; sessionId: string | null; workspace?: string | null }): React.JSX.Element {
  const locale = useLocale();
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [themePref, setThemePref] = useState<ThemePref>("system");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const ws = props.workspace ?? undefined;
  useEffect(() => {
    void window.agent.getSettings().then((s) => { setThemePref(s.theme); }).catch(() => undefined);
  }, []);
  // 无宿主的链接回落（requestBrowserOpen → openExternal）失败要在这个窗里出声：popout 没有 ToastHost。
  useEffect(() => {
    registerBrowserLinkFailureHandler(({ error }) => { setLinkError(error); });
    return () => { registerBrowserLinkFailureHandler(null); };
  }, []);
  useEffect(() => applyTheme(themePref, browserThemeEnv()), [themePref]);
  // 独立窗口的标题（2026-10-18）：此前和主窗口一样叫「Cairn」，多开时在窗口列表里分不清谁是谁；
  // 再把会话名带上（同一窗格类型开两个会话时也能分）。
  useEffect(() => {
    document.title = formatPopoutTitle(props.kind, props.sessionId, locale);
  }, [props.kind, props.sessionId, locale]);
  // 通知归属：弹窗在看哪个会话也上报；卸载/无会话清掉，避免旧窗压制通知。
  useEffect(() => {
    if (props.sessionId === null) { void window.agent.reportViewing(null, ""); return; }
    void window.agent.reportViewing(props.sessionId, ws ?? "");
    return () => { void window.agent.reportViewing(null, ""); };
  }, [props.sessionId, ws]);
  useEffect(() => {
    setLoadError(null);
    // 没有 sessionId 的弹出窗**不收任何事件**：旧实现 `props.sessionId === null || …` 让第一个
    // 析取项把后面两项都变成废话 ⇒ 弹出窗会把**所有会话**的事件都吸进来（⌘N 回首页时 paneTabs
    // 不清、⧉ 传的是 undefined）。用户在这个只有「变更」两个字、空态还写着"本会话还没有文件改动"
    // 的窗格里，看到的是**另一个会话**的轮次、文件与验证状态。没有归属就不显示，不是全都显示。
    if (props.sessionId === null) return;
    void window.agent.openSession(props.sessionId, ws).then((r) => {
      // 读盘期间到达的增量不能丢：openSession 回的是**读之前**的快照，直接 setEvents 会把
      // 这窗口注册 onEvent 之后收到的那些事件盖掉（主窗口同款缺陷，那边用 openPending +
      // mergeSessionSnapshot 修过，见 App.tsx 与 projections.ts；弹出窗漏了这一手）。
      setEvents((prev) => mergeSessionSnapshot(r.events, prev));
    }).catch((err: unknown) => { setLoadError(err instanceof Error ? err.message : String(err)); });
    const off = window.agent.onEvent((e) => {
      if (e.type === "turn_boundary") return;
      if (popoutEventBelongsTo(e, props.sessionId) && popoutEventBelongsTo(e, props.sessionId, ws)) {
        setEvents((prev) => [...prev, e]);
      }
    });
    return off;
  }, [props.sessionId, ws]);
  return (
    <div className="popout-app">
      {(loadError !== null || linkError !== null) && (
        <div className="popout-notices">
          {loadError !== null && <div className="fp-note err" role="alert">会话载入失败：{loadError}</div>}
          {linkError !== null && <div className="fp-note err" role="alert">链接打开失败：{linkError}</div>}
        </div>
      )}
      <PaneDock
        tabs={[props.kind]}
        events={events}
        sessionId={props.sessionId}
        // 工作区必须跟着下来：编排窗格只用 workspace+session 寻址（缺一个就 address=null，
        // 永远停在"先选择工作区"），旁路面板缺它则回落启动工作区的单例根。
        workspace={ws}
        onClose={() => { window.close(); }}
        inPopout
      />
    </div>
  );
}
