// 右侧单层工作台（ADR 0021）：固定 改动 / 文件 / 浏览器 + 可关临时页；只有一个内容区。
// 「概览」页已下架——它曾把四类事实（文件/子 Agent/技能/todo）各存一份，
// 现在分别归 改动页 / 详情弹窗 / 进度条。
import { lazy, Suspense, useEffect, useRef } from "react";
import type { WorkbenchViewDeps } from "./WorkbenchView";
import { ExternalLink } from "lucide-react";
import { movePane, paneAriaLabel, paneLabel, PANE_OPENABLE, type PaneKind } from "../components/panes";
import { ChangesPane, type ChangesFocus } from "../components/ChangesPane";
import { ContextPane, type ContextTempTab } from "../components/context/ContextPane";
import { ContextDeliveries } from "../components/context/ContextDeliveries";
import type { DeliveryTrailItem } from "../derived/trail";
import {
  contextTabAfterPaneRemoval,
  contextTabForPane,
  contextTabForRightTab,
  paneKindForContextTab,
  rightTabForPane,
  paneKindForRightTab,
  type ContextTab,
  type DetailSubTab,
  type RightPaneTab,
} from "../derived/context-pane";
import { RIGHT_DEFAULT_TAB, RIGHT_TEMP_TABS, type RightTempTab } from "../derived/skeleton";
import { runKey } from "../state/session-identity";
import { useContextPane } from "../state/context-pane";
import { useStrings } from "../state/locale";

const PaneDock = lazy(() => import("../components/PaneDock").then((m) => ({ default: m.PaneDock })));
/** 右栏内容区能承载的窗格（改动页自己渲染，终端是底部抽屉，方案/任务走详情弹窗）。 */
const RIGHT_PANE_KINDS: readonly PaneKind[] = ["file", "browser", "session", "team", "sidechat", "plugins"];

export function WorkbenchInspector({ deps, paneTarget, changesFocus, fileTarget, sessionPreview, setSessionPreview, browserLinkTarget, deliveryTrailItems, deliveryExpandedFor, setDeliveryExpandedFor, onOpenChanges, onOpenDetails }: {
  deps: WorkbenchViewDeps;
  paneTarget: { kind: PaneKind; seq: number } | null;
  changesFocus: ChangesFocus | null;
  fileTarget: { path: string; seq: number; workspace: string | null } | null;
  sessionPreview: { id: string; workspace?: string; title: string; seq: number } | null;
  setSessionPreview: React.Dispatch<React.SetStateAction<{ id: string; workspace?: string; title: string; seq: number } | null>>;
  browserLinkTarget: { url: string; seq: number } | null;
  deliveryTrailItems: DeliveryTrailItem[];
  deliveryExpandedFor: string | null;
  setDeliveryExpandedFor: React.Dispatch<React.SetStateAction<string | null>>;
  onOpenChanges(round: number, path: string): void;
  onOpenDetails?(subTab?: DetailSubTab): void;
}): React.JSX.Element {
  const {
    activeId, events, toggleInspector,
    paneTabs, activeWorkspace,
    openSession, openPane, closePane, sendTo, cancelRunHeal, resumeQueueFor,
    attachFromPane, pickSignal, handlePickResult, preview,
    destination, settingsOpen, inspectorCollapsed, setPaneTabs, send, inspectorColRef,
    activeRightTab, setActiveRightTab,
  } = deps;
  const strings = useStrings();
  const context = useContextPane({ open: !inspectorCollapsed, onOpenChange: (open) => { if (!open) toggleInspector(); } });
  const previousTabs = useRef(paneTabs);
  useEffect(() => {
    const previous = previousTabs.current;
    previousTabs.current = paneTabs;
    const added = paneTabs.find((kind) => !previous.includes(kind));
    if (added !== undefined) {
      const rt = rightTabForPane(added);
      if (rt !== null) setActiveRightTab(rt);
      if (added === "plan") onOpenDetails?.("plan");
      const tab = contextTabForPane(added);
      if (tab !== null) {
        context.setSection("context");
        context.setTab(tab);
      }
      return;
    }
    const removed = previous.find((kind) => !paneTabs.includes(kind));
    if (removed !== undefined && rightTabForPane(removed) === activeRightTab) setActiveRightTab(RIGHT_DEFAULT_TAB);
    const nextTab = contextTabAfterPaneRemoval(previous, paneTabs, context.tab);
    if (nextTab !== context.tab) {
      context.setTab(nextTab);
      if (nextTab === "changes" || nextTab === "files" || nextTab === "browser") setActiveRightTab(nextTab);
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>(`[data-context-tab="${nextTab}"]`)?.focus();
      });
    }
  }, [paneTabs, context.tab, context.setSection, context.setTab, onOpenDetails, setActiveRightTab, activeRightTab]);
  useEffect(() => {
    if (paneTarget === null) return;
    const rt = rightTabForPane(paneTarget.kind);
    if (rt !== null) setActiveRightTab(rt);
    if (paneTarget.kind === "plan") onOpenDetails?.("plan");
    const tab = contextTabForPane(paneTarget.kind);
    if (tab !== null) {
      context.setSection("context");
      context.setTab(tab);
    }
  }, [paneTarget, context.setSection, context.setTab, onOpenDetails, setActiveRightTab]);
  useEffect(() => {
    if (browserLinkTarget !== null) {
      setActiveRightTab("browser");
      context.setSection("context");
      context.setTab("browser");
    }
  }, [browserLinkTarget, context.setSection, context.setTab, setActiveRightTab]);

  const handleRightTabChange = (next: RightPaneTab): void => {
    setActiveRightTab(next);
    context.setSection("context");
    const tab = contextTabForRightTab(next);
    if (tab !== null) context.setTab(tab);
    if (next === "files") openPane("file");
    else if (next === "browser") openPane("browser");
    else if (next !== "changes") openPane(next);
  };

  // 关掉一条临时页：插件页关的是插件侧栏状态，其余关的是窗格本身；
  // 关的就是当前页时退回默认页，不留一个「选中着不存在的内容」的页签条。
  const closeRightTempTab = (kind: PaneKind): void => {
    if (kind === "plugins") deps.closePluginSidebar();
    else closePane(kind);
    // 关掉的就是当前页 ⇒ 退回默认页（file→files 这类映射也要认，否则关文件页后会停在空页签）。
    if (rightTabForPane(kind) === activeRightTab) setActiveRightTab(RIGHT_DEFAULT_TAB);
  };

  const selectContextTab = (tab: ContextTab): void => {
    context.setTab(tab);
    const kind = paneKindForContextTab(tab);
    if (kind !== null) openPane(kind);
  };
  const tempTabs: ContextTempTab[] = [
    ...paneTabs.filter((kind): kind is RightTempTab => RIGHT_TEMP_TABS.includes(kind as RightTempTab) && kind !== "plugins"),
    ...(deps.pluginSidebarOpen ? (["plugins"] as const) : []),
  ].map((kind) => ({
    kind,
    label: paneLabel(kind, strings),
    onClose: () => { closeRightTempTab(kind); },
  }));
  // 单一内容区（ADR 0021）：右栏只有一个 PaneDock，页集合 = 开着的窗格。
  const dockTabs = RIGHT_PANE_KINDS.filter((kind) => (kind === "plugins" ? deps.pluginSidebarOpen : paneTabs.includes(kind)));
  const desired = paneKindForRightTab(activeRightTab);
  const activeKind = desired !== null && dockTabs.includes(desired) ? desired : dockTabs[0] ?? null;
  const dockActive = activeRightTab !== "changes" && activeKind !== null;
  const popoutKind: PaneKind | null = activeRightTab === "changes" ? "changes" : activeKind;
  const sessionKey = activeId === null ? "home" : runKey(activeWorkspace, activeId);
  return (
    <div className="inspector-col" ref={inspectorColRef} {...(paneTabs.length > 0 || deps.pluginSidebarOpen ? { "data-panes-open": "true" } : {})}>
      <ContextPane
        open={!inspectorCollapsed}
        title={strings.contextPane.title}
        loading={false}
        error={deps.sessionLoadError}
        {...(deps.retrySessionOpen !== undefined ? { onRetry: deps.retrySessionOpen } : {})}
        onClose={toggleInspector}
        section={context.section}
        tab={context.tab}
        onSectionChange={context.setSection}
        onTabChange={selectContextTab}
        rightTab={activeRightTab}
        onRightTabChange={handleRightTabChange}
        tempTabs={tempTabs}
        headerActions={popoutKind !== null && PANE_OPENABLE.includes(popoutKind) ? (
          <button
            type="button"
            className="iconbtn sm"
            data-context-popout
            aria-label={paneAriaLabel(popoutKind, "popout", strings)}
            title={paneAriaLabel(popoutKind, "popout", strings)}
            onClick={() => { void window.agent.panePopout(popoutKind, activeId ?? undefined); }}
          ><ExternalLink size={13} aria-hidden="true" /></button>
        ) : null}
      >
        <div className="context-sections-content">
          <div hidden={activeRightTab !== "changes"} className="context-details-content">
            {activeRightTab === "changes" && (
              <div className="context-changes" data-pane="changes" data-active="true">
                <ContextDeliveries
                  items={deliveryTrailItems}
                  activeId={activeId}
                  activeWorkspace={activeWorkspace}
                  expandedFor={deliveryExpandedFor}
                  onExpandedFor={setDeliveryExpandedFor}
                  onOpenChanges={onOpenChanges}
                />
                <ChangesPane
                  key={sessionKey}
                  events={events}
                  {...(changesFocus !== null ? { focus: changesFocus } : {})}
                  {...(deps.send !== undefined ? { onReview: (text) => { void send(text); } } : {})}
                />
              </div>
            )}
          </div>
          <div hidden={!dockActive} className="context-embedded-dock">
            <Suspense fallback={null}>
              <PaneDock
                tabs={dockTabs}
                inPopout
                {...(activeKind !== null ? { activeKind } : {})}
                {...(paneTarget !== null ? { paneTarget } : {})}
                {...(changesFocus !== null ? { changesFocus } : {})}
                events={events}
                sessionId={activeId}
                workspace={activeWorkspace}
                {...(fileTarget !== null ? { fileTarget } : {})}
                {...(sessionPreview !== null ? { sessionPreview } : {})}
                onSwitchSession={(id, workspace) => {
                  openSession(id, workspace);
                  setSessionPreview(null);
                  closePane("session");
                }}
                {...(sessionPreview !== null
                  ? {
                      onSessionPreviewSend: (text: string, running: boolean) =>
                        sendTo(sessionPreview.id, sessionPreview.workspace ?? activeWorkspace, text, [], { running }),
                      onSessionPreviewStop: () =>
                        cancelRunHeal(sessionPreview.id, sessionPreview.workspace ?? activeWorkspace),
                      onSessionPreviewResume: () =>
                        resumeQueueFor(sessionPreview.id, sessionPreview.workspace ?? activeWorkspace),
                    }
                  : {})}
                onPluginInvoke={deps.fillPluginCommand}
                onAttach={attachFromPane}
                pickSignal={pickSignal}
                onPickResult={handlePickResult}
                {...(preview !== null && preview.status === "ready" && preview.url !== undefined ? { browserUrl: preview.url } : {})}
                {...(browserLinkTarget !== null ? { browserLinkTarget } : {})}
                browserVisible={activeRightTab === "browser" && destination === "chat" && !settingsOpen && !inspectorCollapsed}
                onClose={closeRightTempTab}
                onOpen={openPane}
                onReview={(text) => { void send(text); }}
                onReorder={(from, to) => setPaneTabs((tabs) => movePane(tabs, from, to))}
              />
            </Suspense>
          </div>
        </div>
      </ContextPane>
    </div>
  );
}
