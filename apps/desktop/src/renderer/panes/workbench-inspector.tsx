import { X } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { Panel, Separator, type PanelImperativeHandle } from "react-resizable-panels";
import type { AgentEvent, RunAttachmentReference } from "../../../../../src/main/ipc-protocol";
import type { PreviewSnapshot } from "../../../../../src/main/project-preview";
import type { AppDestination } from "../app-controls";
import type { ChangesFocus } from "../components/ChangesPane";
import { PaneMenu, paneIcons } from "../components/PaneMenu";
import { Inspector, type ActivityContext } from "../components/Inspector";
import { PANE_META, movePane, type PaneKind } from "../components/panes";
import { paneShortcutKeys } from "../pane-shortcuts";
import type { SendOutcome } from "../state/run-queue";

const PaneDock = lazy(() => import("../components/PaneDock").then((m) => ({ default: m.PaneDock })));

export interface WorkbenchInspectorProps {
  inspectorRef: MutableRefObject<PanelImperativeHandle | null>;
  inspectorDefault: number;
  activity: boolean;
  inspectorCollapsed: boolean;
  setInspectorCollapsed: Dispatch<SetStateAction<boolean>>;
  overlay: boolean;
  context: ActivityContext;
  inspectorColRef: MutableRefObject<HTMLDivElement | null>;
  inspectorTriggerRef?: MutableRefObject<HTMLElement | null>;
  closeInspectorAndRestoreFocus?: () => void;
  paneTabs: PaneKind[];
  activeId: string | null;
  events: AgentEvent[];
  jumpToEvent: (eventId: number) => void;
  openPane: (kind: PaneKind) => void;
  handleRestoreSnapshot: (path: string, snapshotId: string) => void;
  toggleInspector: () => void;
  paneTarget: { kind: PaneKind; seq: number } | null;
  changesFocus: ChangesFocus | null;
  activeWorkspace: string | null;
  fileTarget: { path: string; seq: number } | null;
  sessionPreview: { id: string; workspace?: string; title: string; seq: number } | null;
  setSessionPreview: Dispatch<SetStateAction<{ id: string; workspace?: string; title: string; seq: number } | null>>;
  openSession: (id: string, workspace?: string | undefined) => void;
  closePane: (kind: PaneKind) => void;
  sendTo: (sid: string, workspace: string | null, text: string, attachments?: RunAttachmentReference[], options?: { forceQueue?: boolean; running?: boolean }) => Promise<SendOutcome>;
  cancelRunHeal: (sid: string, workspace?: string | null) => void;
  resumeQueueFor: (sid: string, workspace?: string | null) => void;
  attachFromPane: (rel: string, kind: "file" | "directory") => void;
  pickSignal: number;
  handlePickResult: (r: { selector: string; snippet: string; url: string; }) => void;
  preview: PreviewSnapshot | null;
  browserLinkTarget: { url: string; seq: number } | null;
  destination: AppDestination;
  settingsOpen: boolean;
  send: (text: string, attachments?: RunAttachmentReference[]) => Promise<void>;
  setPaneTabs: Dispatch<SetStateAction<PaneKind[]>>;
}

export function WorkbenchInspector(props: WorkbenchInspectorProps): React.JSX.Element {
  const {
    inspectorRef,
    inspectorDefault,
    activity, inspectorCollapsed,
    setInspectorCollapsed,
    overlay, context,
    inspectorColRef,
    inspectorTriggerRef,
    closeInspectorAndRestoreFocus,
    paneTabs,
    activeId,
    events,
    jumpToEvent,
    openPane,
    handleRestoreSnapshot,
    toggleInspector,
    paneTarget,
    changesFocus,
    activeWorkspace,
    fileTarget,
    sessionPreview,
    setSessionPreview,
    openSession,
    closePane,
    sendTo,
    cancelRunHeal,
    resumeQueueFor,
    attachFromPane,
    pickSignal,
    handlePickResult,
    preview,
    browserLinkTarget,
    destination,
    settingsOpen,
    send,
    setPaneTabs,
  } = props;

  // 首页不挂载本组件（没有对话不显示右栏）；进入会话后按当前偏好收起/展开。
  useLayoutEffect(() => {
    if (inspectorCollapsed) inspectorRef.current?.collapse();
  }, []);

  // 覆盖层出现后焦点不能停在被挡住的输入区，切标签时保留工具内部焦点。
  useEffect(() => {
    if (!overlay || inspectorCollapsed || destination !== "chat" || settingsOpen) return;
    const frame = requestAnimationFrame(() => {
      const col = inspectorColRef.current;
      if (!col || col.contains(document.activeElement) || document.querySelector('[role="dialog"], [role="menu"]')) return;
      col.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [overlay, inspectorCollapsed, activity, inspectorColRef, destination, settingsOpen]);

  return (
    <>
      <Separator className="pane-handle" aria-label="调整检查器宽度" />
      <Panel
        id="inspector"
        panelRef={inspectorRef}
        collapsible
        collapsedSize={0}
        defaultSize={inspectorDefault}
        minSize={320}
        maxSize={650}
        groupResizeBehavior="preserve-pixel-size"
        className="pane-panel"
        onResize={(panelSize) => {
          setInspectorCollapsed(panelSize.inPixels <= 0);
        }}
      >
        {overlay && !inspectorCollapsed && (
          <button className="panel-shade" tabIndex={-1} aria-label="收起工作面板" onClick={closeInspectorAndRestoreFocus} />
        )}
        <div className="inspector-col" ref={inspectorColRef} inert={inspectorCollapsed} tabIndex={-1} role="region" aria-label={activity ? "活动" : "工作面板"} data-panes-open={!activity ? "true" : undefined}>
          <Inspector
            preferActivity
            context={context}
            key={activeId ?? "home"}
            events={events}
            workspace={activeWorkspace}
            onJump={jumpToEvent}
            onOpenPane={openPane}
            onRestore={handleRestoreSnapshot}
            onClose={toggleInspector}
            {...(inspectorTriggerRef !== undefined ? { triggerRef: inspectorTriggerRef } : {})}
          />
          {!activity && paneTabs.length === 0 && (
            <section className="panel-launcher" aria-label="侧面板工具">
              <header className="workspace-header panel-launcher-head">
                <PaneMenu tabs={paneTabs} onOpen={openPane} />
                <button className="iconbtn" aria-label="关闭侧面板" onClick={toggleInspector}><X size={16} /></button>
              </header>
              <div className="panel-choices">
                {(["changes", "file", "terminal", "browser"] as const).map(kind => {
                  const Icon = paneIcons[kind];
                  return <button key={kind} onClick={() => openPane(kind)}>
                    <Icon size={17} /><span>{PANE_META[kind].label}</span>
                    <span className="panel-shortcut">{paneShortcutKeys(kind)}</span>
                  </button>;
                })}
              </div>
            </section>
          )}
          {paneTabs.length > 0 && (
            <div className="pane-dock-zone" hidden={activity}>
              <Suspense fallback={null}>
                <PaneDock
                  tabs={paneTabs}
                  {...(inspectorTriggerRef !== undefined ? { triggerRef: inspectorTriggerRef } : {})}
                  {...(closeInspectorAndRestoreFocus !== undefined ? { onEscapeClose: closeInspectorAndRestoreFocus } : {})}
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
                  browserVisible={destination === "chat" && !settingsOpen && !inspectorCollapsed && !activity}
                  onClose={closePane}
                  onOpen={openPane}
                  onReview={(text) => void send(text)}
                  onReorder={(from, to) => setPaneTabs((tabs) => movePane(tabs, from, to))}
                  onPopout={(kind) => { void window.agent.panePopout(kind, activeId ?? undefined); }}
                />
              </Suspense>
            </div>
          )}
        </div>
      </Panel>
    </>
  );
}
