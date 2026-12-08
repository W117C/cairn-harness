// 右侧单层工作台：改动 / 文件 / 浏览器 / 详情（时间线、计划、用量、环境、连接器）。
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import type { WorkbenchViewDeps } from "./WorkbenchView";
import { Inspector } from "../components/Inspector";
import { movePane, type PaneKind } from "../components/panes";
import { ChangesPane, type ChangesFocus } from "../components/ChangesPane";
import { UsageMeter } from "../components/UsageMeter";
import { ContextPane } from "../components/context/ContextPane";
import { ContextEnvironment } from "../components/context/ContextEnvironment";
import { ContextConnectors } from "../components/context/ContextConnectors";
import { ContextDeliveries } from "../components/context/ContextDeliveries";
import type { DeliveryTrailItem } from "../derived/trail";
import {
  contextTabAfterPaneRemoval,
  contextTabForPane,
  paneKindForContextTab,
  rightTabForPane,
  type ContextTab,
  type DetailSubTab,
  type RightPaneTab,
} from "../derived/context-pane";
import { runKey } from "../state/session-identity";
import { useContextConnections, useContextPane } from "../state/context-pane";
import { useStrings } from "../state/locale";

const PaneDock = lazy(() => import("../components/PaneDock").then((m) => ({ default: m.PaneDock })));
const EMBEDDED_TABS = ["file", "browser"] as const;
const CONTEXT_TABS = ["changes", "plan"] as const;

export function WorkbenchInspector({ deps, paneTarget, changesFocus, fileTarget, sessionPreview, setSessionPreview, browserLinkTarget, deliveryTrailItems, deliveryExpandedFor, setDeliveryExpandedFor, onOpenChanges }: {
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
}): React.JSX.Element {
  const {
    activeId, events, jumpToEvent, openPane, handleRestoreSnapshot, toggleInspector,
    paneTabs, activeWorkspace,
    openSession, closePane, sendTo, cancelRunHeal, resumeQueueFor,
    attachFromPane, pickSignal, handlePickResult, preview,
    destination, settingsOpen, inspectorCollapsed, setPaneTabs, send, inspectorColRef,
    sessions, compactNow, activeRightTab, setActiveRightTab,
  } = deps;
  const strings = useStrings();
  const context = useContextPane({ open: !inspectorCollapsed, onOpenChange: (open) => { if (!open) toggleInspector(); } });
  const connections = useContextConnections(activeWorkspace);
  const [usageOpen, setUsageOpen] = useState(true);
  const [detailSubTab, setDetailSubTab] = useState<DetailSubTab>("timeline");
  const activeSession = useMemo(
    () => activeId === null ? null : sessions.find((session) => session.id === activeId && session.workspace === activeWorkspace) ?? null,
    [sessions, activeId, activeWorkspace],
  );
  const previousTabs = useRef(paneTabs);
  useEffect(() => {
    const previous = previousTabs.current;
    previousTabs.current = paneTabs;
    const added = paneTabs.find((kind) => !previous.includes(kind));
    if (added !== undefined) {
      const rt = rightTabForPane(added);
      if (rt !== null) setActiveRightTab(rt);
      if (added === "plan") setDetailSubTab("plan");
      const tab = contextTabForPane(added);
      if (tab !== null) {
        context.setSection("context");
        context.setTab(tab);
      }
      return;
    }
    const nextTab = contextTabAfterPaneRemoval(previous, paneTabs, context.tab);
    if (nextTab !== context.tab) {
      context.setTab(nextTab);
      if (nextTab === "changes" || nextTab === "files" || nextTab === "browser") setActiveRightTab(nextTab);
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>(`[data-context-tab="${nextTab}"]`)?.focus();
      });
    }
  }, [paneTabs, context.tab, context.setSection, context.setTab, setActiveRightTab]);
  useEffect(() => {
    if (paneTarget === null) return;
    const rt = rightTabForPane(paneTarget.kind);
    if (rt !== null) setActiveRightTab(rt);
    if (paneTarget.kind === "plan") setDetailSubTab("plan");
    const tab = contextTabForPane(paneTarget.kind);
    if (tab !== null) {
      context.setSection("context");
      context.setTab(tab);
    }
  }, [paneTarget, context.setSection, context.setTab, setActiveRightTab]);
  useEffect(() => {
    if (browserLinkTarget !== null) {
      setActiveRightTab("browser");
      context.setSection("context");
      context.setTab("browser");
    }
  }, [browserLinkTarget, context.setSection, context.setTab, setActiveRightTab]);

  const handleRightTabChange = (next: RightPaneTab): void => {
    setActiveRightTab(next);
    if (next === "files") {
      context.setSection("context");
      context.setTab("files");
      openPane("file");
    } else if (next === "browser") {
      context.setSection("context");
      context.setTab("browser");
      openPane("browser");
    } else if (next === "changes") {
      context.setSection("context");
      context.setTab("changes");
      openPane("changes");
    } else {
      if (detailSubTab === "environment" || detailSubTab === "connectors") {
        context.setSection(detailSubTab);
      } else {
        context.setSection("context");
        context.setTab(detailSubTab);
      }
    }
  };

  const handleDetailSubChange = (sub: DetailSubTab): void => {
    setDetailSubTab(sub);
    if (sub === "environment" || sub === "connectors") {
      context.setSection(sub);
    } else {
      context.setSection("context");
      context.setTab(sub);
    }
  };

  const selectContextTab = (tab: ContextTab): void => {
    context.setTab(tab);
    const kind = paneKindForContextTab(tab);
    if (kind !== null) openPane(kind);
  };
  const embeddedKind = activeRightTab === "files" ? "file" : activeRightTab === "browser" ? "browser" : null;
  const embeddedActive = embeddedKind !== null;
  const externalTabs = paneTabs.filter((kind) => kind !== "terminal" && !EMBEDDED_TABS.includes(kind as typeof EMBEDDED_TABS[number]) && !CONTEXT_TABS.includes(kind as typeof CONTEXT_TABS[number]));
  const sessionKey = activeId === null ? "home" : runKey(activeWorkspace, activeId);
  return (
    <div className="inspector-col" ref={inspectorColRef} {...(paneTabs.length > 0 ? { "data-panes-open": "true" } : {})}>
      <ContextPane
        open={!inspectorCollapsed}
        title={strings.contextPane.title}
        loading={false}
        error={deps.sessionLoadError}
        {...(deps.retrySessionOpen !== undefined ? { onRetry: deps.retrySessionOpen } : {})}
        onClose={() => { if (!inspectorCollapsed) toggleInspector(); }}
        section={context.section}
        tab={context.tab}
        onSectionChange={context.setSection}
        onTabChange={selectContextTab}
        rightTab={activeRightTab}
        onRightTabChange={handleRightTabChange}
        detailSubTab={detailSubTab}
        onDetailSubTabChange={handleDetailSubChange}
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
          <div hidden={!embeddedActive} className="context-embedded-dock">
            <Suspense fallback={null}>
              <PaneDock
                tabs={["file", "browser"]}
                inPopout
                showActiveActions
                activeKind={embeddedKind ?? "file"}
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
                onAttach={attachFromPane}
                pickSignal={pickSignal}
                onPickResult={handlePickResult}
                {...(preview !== null && preview.status === "ready" && preview.url !== undefined ? { browserUrl: preview.url } : {})}
                {...(browserLinkTarget !== null ? { browserLinkTarget } : {})}
                browserVisible={activeRightTab === "browser" && destination === "chat" && !settingsOpen && !inspectorCollapsed}
                onClose={closePane}
                onOpen={openPane}
                onReview={(text) => { void send(text); }}
                onReorder={(from, to) => setPaneTabs((tabs) => movePane(tabs, from, to))}
                onPopout={(kind) => { void window.agent.panePopout(kind, activeId ?? undefined); }}
              />
            </Suspense>
          </div>
          <div hidden={activeRightTab !== "details"} className="context-details-content">
            {activeRightTab === "details" && (detailSubTab === "timeline" || detailSubTab === "plan") && (
              <Inspector
                key={sessionKey}
                events={events}
                onJump={jumpToEvent}
                onOpenPane={openPane}
                onRestore={handleRestoreSnapshot}
                onClose={toggleInspector}
                embedded
                activeTab={detailSubTab}
                onTabChange={(t) => { if (t === "timeline" || t === "plan") setDetailSubTab(t); }}
              />
            )}
            {activeRightTab === "details" && detailSubTab === "usage" && (
              <UsageMeter
                usage={deps.usage}
                steps={deps.steps}
                {...(deps.chosenCtx !== undefined ? { ctxWindow: deps.chosenCtx } : {})}
                events={events}
                open={usageOpen}
                onOpenChange={setUsageOpen}
                onCompact={compactNow}
              />
            )}
            {activeRightTab === "details" && detailSubTab === "environment" && (
              <ContextEnvironment workspace={activeWorkspace} isolated={activeSession?.isolated === true} />
            )}
            {activeRightTab === "details" && detailSubTab === "connectors" && (
              <ContextConnectors
                connections={connections.connections}
                loading={connections.loading}
                error={connections.error}
                onRetry={connections.retry}
              />
            )}
          </div>
        </div>
      </ContextPane>
      {externalTabs.length > 0 && (
        <div className="pane-dock-zone">
          <Suspense fallback={null}>
            <PaneDock
              tabs={externalTabs}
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
              onAttach={attachFromPane}
              pickSignal={pickSignal}
              onPickResult={handlePickResult}
              {...(preview !== null && preview.status === "ready" && preview.url !== undefined ? { browserUrl: preview.url } : {})}
              {...(browserLinkTarget !== null ? { browserLinkTarget } : {})}
              browserVisible={destination === "chat" && !settingsOpen && !inspectorCollapsed}
              onClose={closePane}
              onOpen={openPane}
              onReview={(text) => { void send(text); }}
              onReorder={(from, to) => setPaneTabs((tabs) => movePane(tabs, from, to))}
              onPopout={(kind) => { void window.agent.panePopout(kind, activeId ?? undefined); }}
            />
          </Suspense>
        </div>
      )}
    </div>
  );
}
