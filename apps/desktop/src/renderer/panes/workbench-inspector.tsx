import { lazy, Suspense } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { Panel, Separator, type PanelImperativeHandle } from "react-resizable-panels";
import type { AgentEvent, RunAttachmentReference } from "../../../../../src/main/ipc-protocol";
import type { PreviewSnapshot } from "../../../../../src/main/project-preview";
import type { AppDestination } from "../app-controls";
import type { ChangesFocus } from "../components/ChangesPane";
import { Inspector } from "../components/Inspector";
import { movePane, type PaneKind } from "../components/panes";
import type { SendOutcome } from "../state/run-queue";

const PaneDock = lazy(() => import("../components/PaneDock").then((m) => ({ default: m.PaneDock })));

export interface WorkbenchInspectorProps {
  inspectorRef: MutableRefObject<PanelImperativeHandle | null>;
  inspectorDefault: number;
  inspectorCollapsed: boolean;
  setInspectorCollapsed: Dispatch<SetStateAction<boolean>>;
  inspectorSaveTimer: MutableRefObject<number | null>;
  inspectorColRef: MutableRefObject<HTMLDivElement | null>;
  inspectorTriggerRef?: MutableRefObject<HTMLElement | null>;
  closeInspectorAndRestoreFocus?: () => void;
  paneTabs: PaneKind[];
  activeId: string | null;
  events: AgentEvent[];
  jumpToEvent: (eventId: number) => void;
  openPane: (kind: PaneKind) => void;
  togglePane: (kind: PaneKind) => void;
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
    inspectorCollapsed,
    setInspectorCollapsed,
    inspectorSaveTimer,
    inspectorColRef,
    inspectorTriggerRef,
    closeInspectorAndRestoreFocus,
    paneTabs,
    activeId,
    events,
    jumpToEvent,
    openPane,
    togglePane,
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

  return (
    <>
      <Separator className="pane-handle" aria-label="调整检查器宽度" />
      <Panel
        panelRef={inspectorRef}
        collapsible
        collapsedSize={0}
        defaultSize={inspectorDefault}
        minSize={320}
        maxSize={420}
        className="pane-panel"
        onResize={(panelSize) => {
          setInspectorCollapsed(panelSize.inPixels <= 0);
          const px = Math.round(panelSize.inPixels);
          if (px < 320 || px > 420) return;
          if (inspectorSaveTimer.current !== null) window.clearTimeout(inspectorSaveTimer.current);
          inspectorSaveTimer.current = window.setTimeout(() => {
            try { window.localStorage.setItem("cairn.inspector.width", String(px)); } catch { /* 存不下则忽略 */ }
          }, 300);
        }}
      >
        <div className="inspector-col" ref={inspectorColRef} {...(paneTabs.length > 0 ? { "data-panes-open": "true" } : {})}>
          <Inspector
            key={activeId ?? "home"}
            events={events}
            workspace={activeWorkspace}
            onJump={jumpToEvent}
            onOpenPane={openPane}
            onTogglePane={togglePane}
            onRestore={handleRestoreSnapshot}
            onClose={toggleInspector}
            {...(inspectorTriggerRef !== undefined ? { triggerRef: inspectorTriggerRef } : {})}
          />
          {paneTabs.length > 0 && (
            <div className="pane-dock-zone">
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
                  browserVisible={destination === "chat" && !settingsOpen && !inspectorCollapsed}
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
