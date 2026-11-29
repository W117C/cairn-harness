// 右侧官方 Context 面：Environment / Context / Connectors。
// 外层可调宽 Panel 与唯一开合状态仍由 WorkbenchView / chrome.ts 持有。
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
import { contextTabAfterPaneRemoval, contextTabForPane, paneKindForContextTab, type ContextTab } from "../derived/context-pane";
import { runKey } from "../state/session-identity";
import { useContextConnections, useContextPane } from "../state/context-pane";
import { useStrings } from "../state/locale";

const PaneDock = lazy(() => import("../components/PaneDock").then((m) => ({ default: m.PaneDock })));
const EMBEDDED_TABS = ["file", "terminal", "browser"] as const;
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
    sessions, compactNow,
  } = deps;
  const strings = useStrings();
  const context = useContextPane({ open: !inspectorCollapsed, onOpenChange: (open) => { if (!open) toggleInspector(); } });
  const connections = useContextConnections(activeWorkspace);
  const [usageOpen, setUsageOpen] = useState(true);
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
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>(`[data-context-tab="${nextTab}"]`)?.focus();
      });
    }
  }, [paneTabs, context.tab, context.setSection, context.setTab]);
  useEffect(() => {
    const tab = paneTarget === null ? null : contextTabForPane(paneTarget.kind);
    if (tab !== null) {
      context.setSection("context");
      context.setTab(tab);
    }
  }, [paneTarget, context.setSection, context.setTab]);
  useEffect(() => {
    if (browserLinkTarget !== null) {
      context.setSection("context");
      context.setTab("browser");
    }
  }, [browserLinkTarget, context.setSection, context.setTab]);
  const selectContextTab = (tab: ContextTab): void => {
    context.setTab(tab);
    const kind = paneKindForContextTab(tab);
    if (kind !== null) openPane(kind);
  };
  const embeddedKind = context.tab === "files" ? "file" : context.tab === "terminal" || context.tab === "browser" ? context.tab : null;
  const embeddedActive = embeddedKind !== null;
  const externalTabs = paneTabs.filter((kind) => !EMBEDDED_TABS.includes(kind as typeof EMBEDDED_TABS[number]) && !CONTEXT_TABS.includes(kind as typeof CONTEXT_TABS[number]));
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
      >
        <div className="context-sections-content">
          <div hidden={context.section !== "environment"}>
            <ContextEnvironment workspace={activeWorkspace} isolated={activeSession?.isolated === true} />
          </div>
          <div hidden={context.section !== "context"} className="context-details-content">
            {context.tab === "changes" && (
              <div className="context-changes" data-pane="changes" data-active={context.tab === "changes"}>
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
            <div hidden={!embeddedActive} className="context-embedded-dock">
              <Suspense fallback={null}>
                <PaneDock
                  tabs={["file", "terminal", "browser"]}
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
                  browserVisible={context.tab === "browser" && destination === "chat" && !settingsOpen && !inspectorCollapsed}
                  onClose={closePane}
                  onOpen={openPane}
                  onReview={(text) => { void send(text); }}
                  onReorder={(from, to) => setPaneTabs((tabs) => movePane(tabs, from, to))}
                  onPopout={(kind) => { void window.agent.panePopout(kind, activeId ?? undefined); }}
                />
              </Suspense>
            </div>
            {(context.tab === "timeline" || context.tab === "plan") && (
              <Inspector
                key={sessionKey}
                events={events}
                onJump={jumpToEvent}
                onOpenPane={openPane}
                onRestore={handleRestoreSnapshot}
                onClose={toggleInspector}
                embedded
                activeTab={context.tab}
                onTabChange={context.setTab}
              />
            )}
            {context.tab === "usage" && (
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
          </div>
          <div hidden={context.section !== "connectors"}>
            <ContextConnectors
              connections={connections.connections}
              loading={connections.loading}
              error={connections.error}
              onRetry={connections.retry}
            />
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
