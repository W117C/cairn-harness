import { List, PanelRight } from "lucide-react";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { Panel, Separator, type PanelImperativeHandle } from "react-resizable-panels";
import type { AgentEvent, RunAttachmentReference } from "../../../../../src/main/ipc-protocol";
import type { PreviewSnapshot } from "../../../../../src/main/project-preview";
import type { AppDestination } from "../app-controls";
import type { ChangesFocus } from "../components/ChangesPane";
import { PaneMenu } from "../components/PaneMenu";
import { Inspector, type ActivityContext } from "../components/Inspector";
import { EnvironmentPanel } from "../components/EnvironmentPanel";
import { PaneLauncher } from "../components/PaneLauncher";
import { movePane, type PaneKind } from "../components/panes";
import { STR } from "../strings";
import type { SendOutcome } from "../state/run-queue";
import "../components/inspector-shell.css";

const PaneDock = lazy(() => import("../components/PaneDock").then((m) => ({ default: m.PaneDock })));
// ⌘⇧S 的选择信号可能早于 PaneDock 首次懒加载完成（挂载时已带新信号的会被当作旧值吃掉）⇒ 提前预热 chunk。
void import("../components/PaneDock");

/** 右栏当前展示的视图（2026-12-22 参考版式）：活动（检查器本体）/ 环境 / 窗格启动器。 */
type PanelView = "inspector" | "environment" | "launcher";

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
  /** 当前工作区是否有会话在跑：run 收束时浏览器窗格据此自动刷新预览（「改完」不用手动点刷新）。 */
  workspaceRunning?: boolean;
  browserLinkTarget: { url: string; seq: number } | null;
  destination: AppDestination;
  settingsOpen: boolean;
  send: (text: string, attachments?: RunAttachmentReference[]) => Promise<void>;
  setPaneTabs: Dispatch<SetStateAction<PaneKind[]>>;
  setActivity?: (value: boolean) => void;
  onInvokePlugin?: (invoke: string) => void;
  /** 环境视图要的 git 事实（工作区读数）；缺省 = 不摆分支那行。 */
  isGitRepo?: boolean;
  /** 本会话是否跑在独立工作区里（会话自己的字段）；只在 true 时给「独立工作区」标记。 */
  isolated?: boolean;
  /** 环境视图「记忆」那一行的去处；缺省 = 不摆那一行。 */
  onOpenDestination?: (destination: AppDestination) => void;
  /** 环境视图「自定义指令」那一行的去处（设置面）。 */
  onOpenSettingsSection?: (section: "personalization" | "mcp") => void;
  /** 环境视图「变更」行点开 = 变更窗格聚焦到那个文件（与交付卡点行同一条路）。 */
  onOpenChangesFile?: (path: string, snapshotId?: string) => void;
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
    workspaceRunning,
    browserLinkTarget,
    destination,
    settingsOpen,
    send,
    setPaneTabs,
    setActivity,
    onInvokePlugin,
    isGitRepo,
    isolated,
    onOpenDestination,
    onOpenSettingsSection,
    onOpenChangesFile,
  } = props;

  // 首页不显示右栏：Panel 必须常驻（从 Group 里摘掉会让 react-resizable-panels
  // 的约束表滞后一帧，动态挂载时直接抛 "Panel constraints not found"）。
  // 无会话时收起并置 inert；进入会话后恢复偏好里的开合状态。
  const hidden = activeId === null;
  const effectiveCollapsed = hidden || inspectorCollapsed;
  useLayoutEffect(() => {
    const apply = () => {
      const ref = inspectorRef.current;
      if (ref === null) return;
      if (effectiveCollapsed) {
        if (!ref.isCollapsed()) ref.collapse();
      } else if (ref.isCollapsed()) {
        ref.expand();
      }
    };
    // 子组件的 layout effect 先于 Group 注册约束执行，直接调 imperative handle
    // 会抛 "Group … not found"；推到微任务里，在首次绘制前完成收起/展开。
    queueMicrotask(apply);
  }, [effectiveCollapsed, inspectorRef]);

  // 覆盖层出现后焦点不能停在被挡住的输入区，切标签时保留工具内部焦点。
  useEffect(() => {
    if (hidden || !overlay || inspectorCollapsed || destination !== "chat" || settingsOpen) return;
    const frame = requestAnimationFrame(() => {
      const col = inspectorColRef.current;
      if (!col || col.contains(document.activeElement) || document.querySelector('[role="dialog"], [role="menu"]')) return;
      col.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [hidden, overlay, inspectorCollapsed, activity, inspectorColRef, destination, settingsOpen]);

  const showPanes = !hidden && !activity && paneTabs.length > 0;
  const [panelView, setPanelView] = useState<PanelView>("inspector");
  // 换会话回检查器本体；窗格一占位也回本体（不然关掉窗格会落在一个看不见的替代视图上）。
  useEffect(() => { setPanelView("inspector"); }, [activeId]);
  useEffect(() => { if (showPanes && panelView !== "inspector") setPanelView("inspector"); }, [showPanes, panelView]);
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
          if (!hidden) setInspectorCollapsed(panelSize.inPixels <= 0);
        }}
      >
        {!hidden && overlay && !inspectorCollapsed && (
          <button className="panel-shade" tabIndex={-1} aria-label="收起工作面板" onClick={closeInspectorAndRestoreFocus} />
        )}
        <div className="inspector-col" ref={inspectorColRef} inert={effectiveCollapsed} tabIndex={-1} role="region" aria-label={showPanes ? "工作面板" : "活动"} data-panes-open={showPanes ? "true" : undefined} data-no-session={hidden ? "true" : undefined}>
          {!hidden && !showPanes && (
            <div className="insp-shell-bar" aria-label="快捷工具">
              {panelView === "launcher"
                ? <PaneMenu tabs={paneTabs} onOpen={openPane} />
                : (
                  <div className="insp-view-group">
                    <button
                      type="button"
                      className="insp-view-btn"
                      aria-pressed={panelView === "inspector"}
                      onClick={() => { setPanelView("inspector"); }}
                    >{STR.envPanel.viewActivity}</button>
                    <button
                      type="button"
                      className="insp-view-btn"
                      aria-pressed={panelView === "environment"}
                      onClick={() => { setPanelView("environment"); }}
                    >{STR.envPanel.viewEnvironment}</button>
                  </div>
                )}
              <div className="insp-icon-group">
                <button
                  type="button"
                  className="insp-icon-btn"
                  aria-label={STR.envPanel.openLauncherAria}
                  aria-pressed={panelView === "launcher"}
                  onClick={() => { setPanelView((v) => (v === "launcher" ? "environment" : "launcher")); }}
                >
                  <List size={15} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="insp-icon-btn"
                  aria-label={STR.envPanel.closePanelAria}
                  onClick={() => {
                    if (closeInspectorAndRestoreFocus !== undefined) closeInspectorAndRestoreFocus();
                    else toggleInspector();
                  }}
                >
                  <PanelRight size={15} aria-hidden="true" />
                </button>
              </div>
            </div>
          )}
          {!hidden && <Inspector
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
          />}
          {/* 替代视图插槽（2026-12-22 参考版式）：环境 / 窗格启动器。
              与 .isp 二选一（CSS :has 让位）；窗格一占位就整块 hidden 且内容不挂载——
              否则启动器里那枚 ＋ 会和窗格标签栏里的 ＋ 同屏出现两个同名按钮。 */}
          {!hidden && panelView !== "inspector" && (
            <div
              className="insp-alt-slot"
              hidden={showPanes}
              onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setPanelView("inspector"); } }}
            >
              {!showPanes && panelView === "environment" && (
                <EnvironmentPanel
                  events={events}
                  project={context.project}
                  workspacePath={activeWorkspace}
                  branch={context.branch}
                  {...(isGitRepo !== undefined ? { isGitRepo } : {})}
                  {...(isolated !== undefined ? { isolated } : {})}
                  onOpenPane={openPane}
                  {...(onOpenDestination !== undefined ? { onOpenDestination } : {})}
                  {...(onOpenSettingsSection !== undefined ? { onOpenSettingsSection } : {})}
                  {...(onOpenChangesFile !== undefined ? { onOpenChangesFile } : {})}
                />
              )}
              {!showPanes && panelView === "launcher" && (
                <PaneLauncher events={events} activeId={activeId} workspace={activeWorkspace} onOpenPane={openPane} />
              )}
            </div>
          )}
          {!hidden && paneTabs.length > 0 && (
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
                  {...(workspaceRunning !== undefined ? { workspaceRunning } : {})}
                  {...(preview !== null && preview.status === "ready" && preview.url !== undefined ? { browserUrl: preview.url } : {})}
                  {...(browserLinkTarget !== null ? { browserLinkTarget } : {})}
                  browserVisible={destination === "chat" && !settingsOpen && !inspectorCollapsed && !activity}
                  onClose={closePane}
                  onOpen={openPane}
                  {...(setActivity !== undefined ? { onShowActivity: () => setActivity(true) } : {})}
                  {...(onInvokePlugin !== undefined ? { onInvokePlugin } : {})}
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
