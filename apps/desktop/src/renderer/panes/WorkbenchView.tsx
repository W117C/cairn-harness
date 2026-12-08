import { runKey } from "../state/session-identity";
import { useStrings } from "../state/locale";
import type { RevertTurnTarget } from "../state/message-actions";
import type { SessionSurfaceMode } from "../../../../../src/surface-mode";
import type { SendOutcome } from "../state/run-queue";
import { composerThinking, thinkingChangeTarget } from "../state/thinking-selection";
import { dismissComposerLayers, nextComposerOverlayLayer, onComposerLayerOpen } from "../composer-overlays";
import { POST_SEND_SUGGESTION_CANDIDATES } from "../derived/post-send-candidates";
import type { OverlayLayer } from "../overlay-mutex";
import { applySessionModelPick, saveSessionPrefs } from "../state/session-prefs";
import { useMemo } from "react";
import type { Dispatch,MutableRefObject,PointerEvent,SetStateAction } from "react";
import type { GoalTrace } from "../../../../../src/agent/goal-trace";
import type { ClarifyQuestion,PlanProposal } from "../../../../../src/events";
import type { DeliveryTrailItem,RunPhase,StreamRow,UsageSummary } from "../projections";
import type { ThinkingEffort } from "../../../../../src/providers/capabilities";
import type { ComposerLockReason,SendDisposition } from "../send-queue";
import type { StickyScroll } from "../useStickyScroll";
import { renderAppToolbar } from "./AppToolbar";
import { ComposerWorktreeControl } from "../components/composer/ComposerWorkspaceControls";
import { usePopoverDismiss } from "../components/Popover";
// WorkbenchView: extracted without changing event or callback behavior.
import { ArrowDown,Check,Folder } from "lucide-react";
import { menuNavIndex } from "../components/popover-keys";
import { lazy,Suspense,useCallback,useEffect,useRef,useState } from "react";
import { useUpdateNotice } from "../state/update-notice";
import { registerBrowserLinkHandler } from "../browser-link";
import { Group,Panel,Separator,type PanelImperativeHandle } from "react-resizable-panels";
import type { AgentEvent,AskPayload,PermissionMode,ProjectDiagnosis,ProjectListEntry,ProjectRecord,ProviderInfo,RunAttachmentReference,SuggestNextResult } from "../../../../../src/main/ipc-protocol";
import type { PreviewSnapshot } from "../../../../../src/main/project-preview";
import type { TextSizeSetting,UiSizeSetting } from "../../../../../src/main/settings";
import type { AppDestination,SectionId } from "../app-controls";
const AddProjectMenu = lazy(() => import("../components/AddProjectMenu").then((m) => ({ default: m.AddProjectMenu })));
const ApprovalCard = lazy(() => import("../components/ApprovalCard").then((m) => ({ default: m.ApprovalCard })));
const BackgroundCommands = lazy(() => import("../components/BackgroundCommands").then((m) => ({ default: m.BackgroundCommands })));
const SessionDetailsDialog = lazy(() => import("../components/SessionDetailsDialog").then((m) => ({ default: m.SessionDetailsDialog })));
import type { ChangesFocus } from "../components/ChangesPane";
import { ClarifyCard } from "../components/ClarifyCard";
import type { PaletteAction } from "../components/CommandPalette";
import { Composer } from "../components/Composer";
import { routeComposerEnvironment, routeComposerWorktreeAction } from "../components/composer/composer-actions";
import { ErrorStrip } from "../components/ErrorStrip";
import { CustomProviderBrokenBanner } from "../components/CustomProviderBrokenBanner";
import { SessionLoadNotice } from "../components/SessionLoadNotice";
import { FindBar,type FindBarHandle } from "../components/FindBar";
import { ImportDiagnosisCard } from "../components/ImportDiagnosisCard";
import { WorkbenchInspector } from "./WorkbenchInspector";
import { OutlinePanel } from "../components/Outline";
import type { DetailSubTab, RightPaneTab } from "../derived/context-pane";
import { TerminalDrawer } from "../components/TerminalDrawer";
import { PlanCard } from "../components/PlanCard";
import { Popover } from "../components/Popover";
// 「没配模型」只剩一条提示（2026-12-03 任务 D）：原 ProviderBanner 是第二条长得不一样的告警条，
// 同一件事两份说法会让用户先分辨「它们是不是同一个问题」——已合并进 ErrorStrip 的 warning 语气。
import { providerNotConfiguredNotice } from "../provider-failure";
import { NewSessionHome } from "../components/NewSessionHome";
import { AmbientField } from "../components/AmbientField";
import { QueueDock } from "./QueueDock";
import { WorkProgressStrip } from "../components/WorkProgressStrip";
import { dismissedGoalAt, dismissedGoalKey, writeDismissedGoals } from "../goal-dismiss";
import { todoProjection } from "../derived/todo";
import type { StreamActions } from "../components/Stream";
import { SessionHeader } from "../components/SessionHeader";
import { type PaneKind } from "../components/panes";
import { PAGE_CONTEXT_ITEMS, localizedPageItems, pageForDestination } from "../navigation";
import { CENTER_MIN_PX } from "../derived/skeleton";
import type { QueuedSend } from "../send-queue";
import type { SurfaceError, SurfaceErrorAction } from "../surface-error";
import type { DeleteConfirmTarget, SessionConfirmTarget, SessionEditContext, WorkspaceSession } from "../sessions-view";
import type { SlashSkill } from "../slash";
import { STR } from "../strings";
import { toast } from "../toast";
import { type ThemePref } from "../theme";
import { type ViewMode } from "../view-mode";
import type { PermissionConfirmApi } from "../state/use-permission-confirm";
import type { CustomProviderBrokenView } from "../state/use-provider-catalog";
import { DestinationWorkspace } from "./DestinationWorkspace";
import { WorkbenchOverlays } from "./WorkbenchOverlays";
import { WorkbenchSidebarHost } from "./WorkbenchSidebarHost";
import type { PickedElementSignal } from "../picked-element";
const AppPageBody = lazy(() => import("../components/AppPage").then((m) => ({ default: m.AppPageBody })));
const Stream = lazy(() => import("../components/Stream").then((m) => ({ default: m.Stream })));
export interface WorkbenchViewDeps {
  activeWorkspace: string | null;
  projects: ProjectListEntry[];
  pickerValue: string | null;
  providerInfo: ProviderInfo | null;
  /** 首次目录装载是否已有结论（验收小修 4）：false 时首页不显「未选模型」。 */
  providerInfoLoaded?: boolean;
  /** 工作区 `.agent/providers.json` 的 broken 回执与关闭动作（2026-12-04）。 */
  customProviderBroken: CustomProviderBrokenView;
  settingsOpen: boolean;
  destination: AppDestination;
  pageFilter: string;
  openDestination: (destination: AppDestination) => void;
  setPageFilter: (filter: string) => void;
  activeId: string | null;
  barRenaming: { id: string; text: string; } | null;
  setBarRenaming: Dispatch<SetStateAction<{ id: string; text: string; } | null>>;
  sessions: WorkspaceSession[];
  renameSessionById: (id: string, name: string, workspace?: string) => Promise<void>;
  sessionTitle: string;
  goalTrace: GoalTrace | null;
  dismissedGoals: Map<string, number>;
  goalAct: (req: { pause?: boolean | undefined; resume?: boolean | undefined; clear?: boolean | undefined; }) => void;
  activeIdRef: MutableRefObject<string | null>;
  setDismissedGoals: Dispatch<SetStateAction<Map<string, number>>>;
  outlineTurns: { round: number; text: string; }[];
  outlineOpen: boolean;
  setOutlineOpen: Dispatch<SetStateAction<boolean>>;
  paneTabs: PaneKind[];
  togglePane: (kind: PaneKind) => void;
  fileCount: number;
  pluginSidebarOpen: boolean;
  togglePluginSidebar: () => void;
  focusMode: boolean;
  toggleFocusMode: () => void;
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  newSession: () => void;
  handleOpenPalette: () => void;
  openPane: (kind: PaneKind) => void;
  setSettingsSection: Dispatch<SetStateAction<SectionId | undefined>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  sidebarWidth: number;
  /** 在跑会话集合（run-store 的只读投影）。 */
  runningSet: { readonly current: ReadonlySet<string> };
  waitingIdSet: Set<string>;
  draftIds: Set<string>;
  pinnedRounds: ReadonlySet<number>;
  outcomes: MutableRefObject<Map<string, "ok" | "failed">>;
  registryNotice: string | null;
  /** 项目注册表读取失败后的就地重试（侧栏 notice 的出口）。 */
  retryProjects: () => void;
  sessionsLoaded: boolean;
  sessionsRefreshing: boolean;
  sessionsLoadError: boolean;
  sessionsLoadErrorDetail: string | null;
  retrySessions: () => void;
  providerOk: boolean | null;
  openSession: (id: string, workspace?: string | undefined) => void;
  /** 收口在 workbench 的切换入口：它同时把状态与窗口工作区上报发出去（只收值，不收 updater）。 */
  setActiveWorkspace: (workspace: string | null) => void;
  activeWorkspaceRef: MutableRefObject<string | null>;
  touchWorkspace: (path: string | null) => void;
  handleAddProject: (path: string) => Promise<void>;
  handleCloneProject: (url: string, parentDir: string) => Promise<void>;
  setNewProjectOpen: Dispatch<SetStateAction<boolean>>;
  handleUpdateProject: (p: ProjectRecord, patch: { name?: string | undefined; defaultLocation?: string | undefined; }) => Promise<void>;
  handleRelocateProject: (p: ProjectRecord, nextPath: string) => Promise<void>;
  handleRemoveProject: (p: ProjectRecord) => Promise<void>;
  handleRevealProject: (p: ProjectRecord) => void;
  pinSessionById: (id: string, pinned: boolean) => Promise<void>;
  forkSessionFromMenu: (s: WorkspaceSession) => Promise<void>;
  requestArchiveSession: (s: WorkspaceSession, archived: boolean) => void;
  openSessionInCli: (s: WorkspaceSession) => void;
  setWtDiscard: Dispatch<SetStateAction<WorkspaceSession | null>>;
  sessionWorktreeOp: (kind: "create" | "merge" | "discard", s: WorkspaceSession) => Promise<void>;
  requestDeleteSession: (s: WorkspaceSession) => void;
  themePref: ThemePref;
  changeTheme: (next: ThemePref) => void;
  usageStats: UsageSummary;
  startSidebarDrag: (e: PointerEvent<HTMLDivElement>) => void;
  persistSidebarWidth: (w: number) => void;
  sidebarWidthRef: MutableRefObject<number>;
  mainGroupRef: MutableRefObject<HTMLDivElement | null>;
  showEmpty: boolean;
  findRef: MutableRefObject<FindBarHandle | null>;
  findOpen: boolean;
  streamEl: HTMLDivElement | null;
  closeFind: () => void;
  /** 错误条载荷：一句话，或结构化的 SurfaceError（原因/依据/下一步，2026-11-02 真机订正）。 */
  lastError: string | SurfaceError | null;
  clearLastError: () => void;
  setLogTarget: Dispatch<SetStateAction<string | null>>;
  lastNotice: string | null;
  clearLastNotice: () => void;
  importDiagnosis: { name: string; diagnosis: ProjectDiagnosis; } | null;
  setImportDiagnosis: Dispatch<SetStateAction<{ name: string; diagnosis: ProjectDiagnosis; } | null>>;
  chipRef: MutableRefObject<HTMLDivElement | null>;
  chipOpen: boolean;
  openChipPopover: () => void;
  chipQuery: string;
  setChipQuery: Dispatch<SetStateAction<string>>;
  chipRecent: ProjectRecord[] | null;
  chipList: ProjectRecord[];
  closeChip: () => void;
  setLastError: (message: string, sessionId?: string | undefined, workspace?: string | null) => void;
  setStreamEl: Dispatch<SetStateAction<HTMLDivElement | null>>;
  stick: StickyScroll;
  streamRows: StreamRow[];
  rowRefs: ReadonlyMap<number, import("../../../../../src/events").EventRef> | null;
  inheritedSeqs: ReadonlySet<number> | null;
  viewMode: ViewMode;
  runningActive: boolean;
  modelWaiting?: boolean;
  foldedRounds: ReadonlySet<number>;
  flashRound: number | null;
  streamActions: StreamActions;
  deliveryTrailItems: DeliveryTrailItem[];
  deliveryExpandedFor: string | null;
  openPreview: (target: string) => Promise<void>;
  exportActiveProject: (projectPath: string) => Promise<void>;
  lastDeliveryRound: number | undefined;
  handleRevertTurn: (round: number) => void;
  setDeliveryExpandedFor: Dispatch<SetStateAction<string | null>>;
  outlineCurrent: number | null;
  jumpToRound: (round: number) => void;
  unfoldAllTurns: () => void;
  foldAllTurns: () => void;
  asksForActive: readonly AskPayload[];
  setMode: Dispatch<SetStateAction<PermissionMode>>;
  setLastNotice: (message: string, sessionId?: string | undefined, workspace?: string | null) => void;
  pendingClarify: { callId: string; questions: ClarifyQuestion[]; } | null;
  pendingPlan: { callId: string; plan: PlanProposal; } | null;
  composerZoneRef: MutableRefObject<HTMLDivElement | null>;
  editCtx: SessionEditContext | null;
  events: AgentEvent[];
  sendQueue: MutableRefObject<Map<string, QueuedSend[]>>;
  setEditCtx: (v: SessionEditContext | null) => void;
  setDraftRemap: (v: { from: string; to: string; seq: number; } | undefined) => void;
  draftRemapSeq: MutableRefObject<number>;
  refreshSessions: () => Promise<void>;
  setQueueFor: (sid: string, list: QueuedSend[], workspace?: string | null) => void;
  cancelRunHeal: (sid: string, workspace?: string | null) => void;
  resumeQueueFor: (sid: string, workspace?: string | null) => void;
  /** 预览/后台会话发送：与主发送共用插话与队列；`running` 由预览按目标会话事件态传入。 */
  sendTo: (sid: string, workspace: string | null, text: string, attachments?: RunAttachmentReference[], options?: { forceQueue?: boolean; running?: boolean }) => Promise<SendOutcome>;
  queueLoading: boolean;
  queueSaving: boolean;
  queueSaveFailed: boolean;
  sessionLoadError: string | null;
  retrySessionOpen: () => void;
  pendingSend: boolean;
  resumeQueue: () => void;
  skills: readonly SlashSkill[];
  composerLock: ComposerLockReason | null;
  mode: PermissionMode;
  /** 生效档（任务覆盖 ?? 默认档，对话表面强制只读）。芯片读它。 */
  effectiveMode: PermissionMode;
  permissionDeviates: boolean;
  openComposerMenu: (kind: "model" | "perm" | "effort" | "attach") => void;
  surfaceMode: SessionSurfaceMode;
  pendingSurfaceMode: SessionSurfaceMode;
  selectSurfaceMode: (next: SessionSurfaceMode) => void;
  stopped: boolean;
  usage: { inputTokens: number; outputTokens: number; usageCount: number; cacheReadTokens: number; lastInputTokens: number; };
  phaseLabel: string;
  phase: RunPhase;
  elapsedSec: number;
  steps: number;
  runSteps: number;
  chosenCtx: number | undefined;
  recentRefsBySession: MutableRefObject<Map<string, string[]>>;
  noteRecentRef: (path: string) => void;
  promptHistory: string[];
  noteDraft: (draftKey: string | null, has: boolean) => void;
  injectedText: string | undefined;
  injectedTextSeq: number;
  /** 首页快捷按钮往输入框追加 token（/ 调用技能、@ 引用文件）。 */
  injectedToken: { token: string; seq: number } | undefined;
  injectToken: (token: string) => void;
  /** 「最近环境」清单（环境下拉最上面一组）。 */
  recentEnvironmentProjects: readonly ProjectRecord[];
  draftRemap: { from: string; to: string; seq: number; } | undefined;
  draftRestore: { forSession: string | null; forWorkspace: string | null; text: string; attachments: RunAttachmentReference[]; seq: number; } | undefined;
  /** 第三参 `forceQueue`（第 9 点）：只入队、不插话（「加入队列」钮专用）。
   *  返回值只给 ⌘↩ 判打断时点：`/goal` 要先落目标再入队（Promise），普通消息同步入队（undefined）。 */
  sendWithGoal: (text: string, attachments: RunAttachmentReference[], forceQueue?: boolean, front?: boolean, forceSteer?: boolean) => void | Promise<SendDisposition>;
  configuredProviders: Set<string> | undefined;
  thinkingBySession: MutableRefObject<Map<string, string>>;
  /** 空屏上选的思考档（下一条新会话起点）；activeId 为 null 时 Composer 显示它。 */
  pendingThinking: ThinkingEffort;
  setPendingThinking: (level: ThinkingEffort) => void;
  force: Dispatch<SetStateAction<number>>;
  selections: MutableRefObject<Map<string, string | null>>;
  refreshProviderInfo: () => Promise<void>;
  compactNow: () => void;
  composerMenuSignal: { kind: "model" | "perm" | "effort" | "attach"; seq: number; } | null;
  onSuggestNext: () => Promise<SuggestNextResult>;
  /** Tab 键帽是否该出现：有上下文可依才 true（与 onSuggestNext 同判据）。 */
  suggestReady: boolean;
  injectedAttachment: { path: string; kind: "file" | "directory"; seq: number; } | undefined;
  injectedElement: PickedElementSignal | undefined;
  injectText: (text: string) => void;
  inspectorRef: MutableRefObject<PanelImperativeHandle | null>;
  inspectorDefault: number;
  inspectorRatio: number;
  persistInspectorRatio: (ratio: number) => void;
  activeRightTab: RightPaneTab;
  setActiveRightTab: Dispatch<SetStateAction<RightPaneTab>>;
  openRightTab: (tab: RightPaneTab) => void;
  inspectorCollapsed: boolean;
  /** 右栏此刻是覆盖层（宽度让路的最后一步，ADR 0021）。 */
  inspectorOverlay: boolean;
  setInspectorCollapsed: Dispatch<SetStateAction<boolean>>;
  inspectorSaveTimer: MutableRefObject<number | null>;
  inspectorColRef: MutableRefObject<HTMLDivElement | null>;
  terminalDrawer: {
    open: boolean;
    mounted: boolean;
    height: number;
    toggle: () => void;
    openDrawer: () => void;
    close: () => void;
    persistHeight: (px: number) => void;
  };
  jumpToEvent: (eventId: number) => void;
  handleRestoreSnapshot: (path: string, snapshotId: string) => void;
  toggleInspector: () => void;
  attachFromPane: (rel: string, kind: "file" | "directory") => void;
  pickSignal: number;
  handlePickResult: (r: { selector: string; snippet: string; url: string; }) => void;
  preview: PreviewSnapshot | null;
  closePane: (kind: PaneKind) => void;
  send: (text: string, attachments?: RunAttachmentReference[]) => Promise<SendDisposition>;
  setPaneTabs: Dispatch<SetStateAction<PaneKind[]>>;
  closePluginSidebar: () => void;
  fillPluginCommand: (invoke: string) => void;
  viewToast: string | null;
  cheatOpen: boolean;
  closeCheat: () => void;
  revertConfirm: RevertTurnTarget | null;
  setRevertConfirm: Dispatch<SetStateAction<RevertTurnTarget | null>>;
  doRevertTurn: (target: RevertTurnTarget) => void;
  projectRemoveConfirm: ProjectRecord | null;
  setProjectRemoveConfirm: Dispatch<SetStateAction<ProjectRecord | null>>;
  doRemoveProject: (p: ProjectRecord) => Promise<void>;
  archiveConfirm: SessionConfirmTarget | null;
  setArchiveConfirm: Dispatch<SetStateAction<SessionConfirmTarget | null>>;
  doArchiveSession: (id: string, archived: boolean, workspace?: string) => Promise<void>;
  deleteConfirm: DeleteConfirmTarget | null;
  setDeleteConfirm: Dispatch<SetStateAction<DeleteConfirmTarget | null>>;
  doDeleteSession: (id: string, target?: WorkspaceSession) => Promise<void>;
  wtDiscard: WorkspaceSession | null;
  permissionGuard: PermissionConfirmApi;
  paletteOpen: boolean;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  focusComposer: () => void;
  handlePaletteAction: (action: PaletteAction) => void;
  startBarRename: () => boolean;
  logTarget: string | null;
  settingsSection: SectionId | undefined;
  refreshProviderKeys: () => Promise<void>;
  setThemePref: Dispatch<SetStateAction<ThemePref>>;
  setTextSize: Dispatch<SetStateAction<TextSizeSetting>>;
  setUiSize: Dispatch<SetStateAction<UiSizeSetting>>;
  setCtrlTabCycle: Dispatch<SetStateAction<boolean>>;
  dragOverApp: boolean;
  newProjectOpen: boolean;
  templates: { id: string; name: string; description: string; runKind: "static" | "vite"; }[];
  handleCreateFromDialog: (input: { name: string; templateId: string; parentDir?: string | undefined; }) => Promise<void>;
}

export function WorkbenchView(deps: WorkbenchViewDeps) {
  // 长会话行级 content-visibility 的**延迟武装**（2026-11-19 性能实验：全行 c-v 让流式帧
  // p95 218→145ms（−34%），但打开 400 轮会话 851→2225ms 超帽——1200 个 c-v 盒在打开滚动
  // 期间逐盒解析可见性（LayoutCount 9→403）。修法：打开路径先无 c-v 快速一次布局，
  // 挂载 800ms 后武装（行数在**开火时**查 ref——流式期间 rows.length 每帧变化，
  // 把它放进依赖会让计时器永远被清掉，第一版实测 p95 只到 210）。
  const [cvOn, setCvOn] = useState(false);
  const streamRowsRef = useRef(deps.streamRows);
  streamRowsRef.current = deps.streamRows;
  useEffect(() => { setCvOn(false); }, [deps.activeId]);
  useEffect(() => {
    if (cvOn || deps.activeId === null) return;
    const t = window.setTimeout(() => {
      if (streamRowsRef.current.length > 120) setCvOn(true);
    }, 800);
    return () => { window.clearTimeout(t); };
  }, [cvOn, deps.activeId]);
  // 命令面板快速打开的文件目标（本地信号；递增 seq 允许连续打开同一文件）。
  const [fileTarget, setFileTarget] = useState<{ path: string; seq: number; workspace: string | null } | null>(null);
  // ⌘+点击侧栏会话：右侧预览目标（可继续发送；seq 允许连续预览同一会话）。
  const [sessionPreview, setSessionPreview] = useState<{ id: string; workspace?: string; title: string; seq: number } | null>(null);
  const [paneTarget, setPaneTarget] = useState<{ kind: PaneKind; seq: number } | null>(null);
  // 聊天链接直达侧栏浏览器（2026-11-05 业主）：markdown http(s) 链接点击 → browser 窗格导航。
  // 注册收口在常驻的 WorkbenchView（PaneDock 条件挂载，paneTabs 为空时它不存在，监听放它
  // 身上会丢「窗格全关后的第一击」）；弹出窗不注册 → browser-link 自动回落系统浏览器。
  const [browserLinkTarget, setBrowserLinkTarget] = useState<{ url: string; seq: number } | null>(null);
  const browserLinkSeqRef = useRef(0);
  const [changesFocus, setChangesFocus] = useState<ChangesFocus | null>(null);
  const changesFocusSeq = useRef(0);
  const [detailsDialog, setDetailsDialog] = useState<DetailSubTab | null>(null);
  const { activeWorkspace, projects, pickerValue, providerInfo, providerInfoLoaded, settingsOpen, destination, pageFilter, openDestination, setPageFilter, activeId, barRenaming, setBarRenaming, sessions, renameSessionById, sessionTitle, goalTrace, dismissedGoals, goalAct, activeIdRef, setDismissedGoals, outlineTurns, outlineOpen, setOutlineOpen, paneTabs, fileCount, pluginSidebarOpen, togglePluginSidebar, focusMode, toggleFocusMode, sidebarCollapsed, toggleSidebar, pinnedRounds, newSession, openPane, setSettingsSection, setSettingsOpen, providerOk, openSession, setActiveWorkspace, activeWorkspaceRef, touchWorkspace, handleAddProject, handleCloneProject, setNewProjectOpen, requestArchiveSession, setWtDiscard, sessionWorktreeOp, requestDeleteSession, mainGroupRef, showEmpty, findRef, findOpen, streamEl, closeFind, lastError, clearLastError, setLogTarget, lastNotice, clearLastNotice, importDiagnosis, setImportDiagnosis, chipRef, chipOpen, openChipPopover, chipQuery, setChipQuery, chipRecent, chipList, closeChip, setLastError, setStreamEl, stick, streamRows, rowRefs, inheritedSeqs, viewMode, runningActive, foldedRounds, flashRound, streamActions, deliveryTrailItems, deliveryExpandedFor, setDeliveryExpandedFor, outlineCurrent, jumpToRound, unfoldAllTurns, foldAllTurns, asksForActive, setMode, setLastNotice, pendingClarify, pendingPlan, composerZoneRef, editCtx, events, sendQueue, setEditCtx, setDraftRemap, draftRemapSeq, refreshSessions, setQueueFor, cancelRunHeal, resumeQueueFor, queueLoading, pendingSend, skills, composerLock, mode, effectiveMode, permissionDeviates, openComposerMenu, surfaceMode, pendingSurfaceMode, stopped, usage, phaseLabel, phase, elapsedSec, steps, runSteps, chosenCtx, recentRefsBySession, noteRecentRef, promptHistory, noteDraft, injectedText, injectedTextSeq, injectedToken, injectToken, recentEnvironmentProjects, draftRemap, draftRestore, sendWithGoal, configuredProviders, thinkingBySession, pendingThinking, setPendingThinking, force, selections, refreshProviderInfo, compactNow, composerMenuSignal, onSuggestNext, injectedAttachment, injectedElement, injectText, inspectorRef, inspectorDefault, persistInspectorRatio, activeRightTab, openRightTab, setInspectorCollapsed, inspectorSaveTimer, terminalDrawer, toggleInspector, closePane, viewToast, cheatOpen, closeCheat, revertConfirm, setRevertConfirm, doRevertTurn, permissionGuard, projectRemoveConfirm, setProjectRemoveConfirm, doRemoveProject, archiveConfirm, setArchiveConfirm, doArchiveSession, deleteConfirm, setDeleteConfirm, doDeleteSession, wtDiscard, paletteOpen, setPaletteOpen, focusComposer, handlePaletteAction, startBarRename, logTarget, settingsSection, refreshProviderKeys, setThemePref, setTextSize, setUiSize, setCtrlTabCycle, dragOverApp, newProjectOpen, templates, handleCreateFromDialog, suggestReady } = deps;
  // 启动时轻量检查更新：有更新源才查，24h 一次，有可用版本才出 notice。
  useUpdateNotice(setLastNotice);
  // 回执改走 toast（ADR 0021）：提示条会在指挥台再占一层，而它只是「看过就够」的回执。
  // 一条只弹一次：弹完立刻清空状态，同一条不会因为重渲染再弹。
  useEffect(() => {
    if (lastNotice === null) return;
    toast.notice(lastNotice);
    clearLastNotice();
  }, [lastNotice, clearLastNotice]);
  // 记忆正文也复用 Markdown 链接：先露出会话工作台，浏览器不在隐藏页面后面打开。
  useEffect(() => {
    registerBrowserLinkHandler((url) => {
      browserLinkSeqRef.current += 1;
      setBrowserLinkTarget({ url, seq: browserLinkSeqRef.current });
      if (destination !== "chat") openDestination("chat");
      openPane("browser");
    });
    return () => registerBrowserLinkHandler(null);
  }, [destination, openDestination, openPane]);
  // 浏览器窗格关闭时清掉待导航目标：seq 闸只活在一次挂载内（PaneDock 重挂后 openTargetSeqRef
  // 归零），不清的话重开窗格会静默重放上一次点过的旧链接。
  useEffect(() => {
    if (!paneTabs.includes("browser") && browserLinkTarget !== null) setBrowserLinkTarget(null);
  }, [paneTabs, browserLinkTarget]);
  const { inspectorCollapsed } = deps;
  // 指挥台第 ① 层：门卡在场 ⇒ 第 ② 层（进度条）收成一行（ADR 0021）。
  const gateOpen = asksForActive.length > 0 || pendingClarify !== null || pendingPlan !== null;
  const pendingSession = pendingSend && activeId === null;
  const page = pageForDestination(destination);
  const headerStrings = useStrings();
  // 2026-12-07 试用反馈 5：此前决定「回复后暂不显示建议行」，但候选被接回了流尾。
  // 固定三行候选从数据源摘掉——projection 收到空候选即不渲染（projectPostSendSuggestions）。
  // 词表与组件保留，要恢复时把这三行加回数组即可（一处）。
  const postSendSuggestions = POST_SEND_SUGGESTION_CANDIDATES;
  // 2026-12-03 业主第 6 条：自动化页的「全部 / 已启用 / 已暂停」**只留在页内顶部那一组**。
  // 侧栏再放一份是同一件事两个入口（而且侧栏那三行比页面内容还抢眼）⇒ 这一页不往侧栏投筛选项。
  // 2026-12-04 业主第 3 条：记忆页同理 —— 「全部 / 项目层 / 全局层」只留在页内顶部那一组，
  // 侧栏再放一份就是同一件事两个入口，而且侧栏那三行比页面内容还抢眼。
  // 2026-12-04 阶段 3C-2：插件页同理 —— 页内 PageFrame 已经渲染了同一组分类标签
  // （PluginsWorkspace.tsx:126-128 → PageFrame.tsx:61-76），两处读的是**同一个常量**
  // PAGE_CONTEXT_ITEMS.plugins、落到**同一个** setPageFilter，功能完全等价（逐项核过 8 个 id）。
  // 侧栏再放一份是同一件事两个入口，还把任务列表整块挤掉。
  const pageItems = page === null || page === "automation" || page === "memory" || page === "plugins"
    ? []
    : localizedPageItems(page, PAGE_CONTEXT_ITEMS[page], headerStrings);
  const openToolbarPane = (kind: PaneKind): void => {
    openPane(kind);
    setPaneTarget(prev => ({ kind, seq: (prev?.seq ?? 0) + 1 }));
  };
  // 主区正常打开预览中的同一场会话时，预览已没有意义：两块同内容副本既占宽又像故障。
  // 「切到会话」按钮已显式收起；从侧栏直接打开同一场也走这一条。
  useEffect(() => {
    if (sessionPreview === null || activeId !== sessionPreview.id) return;
    if (sessionPreview.workspace !== undefined && activeWorkspace !== null && sessionPreview.workspace !== activeWorkspace) return;
    setSessionPreview(null);
    closePane("session");
  }, [activeId, activeWorkspace, sessionPreview, closePane]);
  // 项目弹层（2026-10-24 第二版）：向上开时按 chip 行上方的**实测空间**封顶。
  // 只给列表 240px 上限不够——搜索框 + 列表 + 页脚一起仍可能高于可用空间，弹层顶到
  // 窗口上沿（截图复现：top=0，圆角/阴影被裁）。封顶后列表自己缩，搜索与页脚始终可见。
  useEffect(() => {
    if (!chipOpen) return;
    const row = chipRef.current;
    if (row === null) return;
    const place = (): void => {
      const pop = row.querySelector<HTMLElement>(".chip-pop");
      if (pop === null) return;
      const r = row.getBoundingClientRect();
      const above = r.top - 58; // 顶栏 48 + 10 留白：弹层压到标题栏同样算被裁
      const below = window.innerHeight - r.bottom - 10;
      const down = below > above;
      pop.classList.toggle("down", down);
      pop.style.maxHeight = `${String(Math.max(160, Math.min(480, down ? below : above)))}px`;
    };
    place();
    window.addEventListener("resize", place);
    const ro = new ResizeObserver(place);
    ro.observe(row);
    return () => { window.removeEventListener("resize", place); ro.disconnect(); };
  }, [chipOpen, chipRef]);
  // 项目弹层是「搜索 + 最近项目清单」的对话框，不是纯菜单：打开时焦点进入搜索框
  // （键盘用户不必从触发按钮逐格 Tab）；关闭后焦点若仍在弹层里或掉回 body，
  // 还给触发按钮。外点关闭不抢焦点（用户点哪儿焦点就在哪儿）。
  const chipTriggerRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!chipOpen) return;
    const row = chipRef.current;
    row?.querySelector<HTMLInputElement>(".chip-search")?.focus();
    return () => {
      const active = document.activeElement;
      const lost = active === null || active === document.body || (row !== null && row.contains(active));
      if (lost) chipTriggerRef.current?.focus();
    };
  }, [chipOpen, chipRef]);
  // 统一工具栏 · 左翼工作区上下文（2026-10-21 设计重做）：会话内把工作区名从输入区
  // 搬到这里——同一语义只留一处，输入区回到纯粹的写作面。
  // 第 1163 页：工作区显示名按 projects/activeWorkspace 记忆；事件渲染不重复 find。
  const activeProjectLabel = useMemo(() => activeWorkspace === null ? null
    : (projects.find((p) => p.path === activeWorkspace)?.name ?? activeWorkspace.slice(activeWorkspace.lastIndexOf("/") + 1)), [projects, activeWorkspace]);
  // P2 环境行/worktree 行的路由输入：当前会话记录（跨工作区按 runKey 口径）。
  const activeSession = useMemo(
    () => activeId === null
      ? null
      : sessions.find((session) => session.id === activeId && session.workspace === activeWorkspace) ?? null,
    [sessions, activeId, activeWorkspace],
  );
  // 错误条上的两个就地操作（2026-12-03 任务 D）：读完了下一步就在眼前，不用再去别处找入口。
  // 「去配置」= 打开设置里的 provider 分区（与空屏横幅原先那个按钮同一个副作用）；
  // 「切换到演示」= **真的**把主进程的 provider 改成 demo（不是提示「去哪里切」），再把目录读回来。
  // 设置关掉时重读一次 provider 目录（2026-12-03 业主第 2 条）：
  // 「去配置」→ 填好 key → 保存 → 关设置，横幅必须当场消失。
  // 此前目录只在**切换工作区**时重读 ⇒ 保存完回来横幅还在，用户会以为没生效。
  useEffect(() => {
    if (!settingsOpen) void refreshProviderInfo();
  }, [settingsOpen, refreshProviderInfo]);
  const onErrorAction = (action: SurfaceErrorAction): void => {
    if (action === "retry-last") {
      // 「换个办法继续」（2026-12-07 运行状态第二批）：重发上一条输入，模型重新选路。
      streamActions.onRetryAfterDenial?.();
      return;
    }
    if (action === "open-provider-settings" || action === "open-custom-provider-settings") {
      setSettingsSection("provider");
      setSettingsOpen(true);
    } else {
      void window.agent.setSettings({ provider: "demo", model: "" })
        .then(() => refreshProviderInfo())
        .catch((err: unknown) => {
          setLastError(STR.providerFailure.switchDemoFailed.replace("{reason}", err instanceof Error ? err.message : String(err)));
        });
    }
  };
  const selectProject = (project: ProjectRecord): void => {
    closeChip();
    if (projects.some((item) => item.path === project.path)) {
      const switched = project.path !== activeWorkspace;
      setActiveWorkspace(project.path);
      activeWorkspaceRef.current = project.path;
      touchWorkspace(project.path);
      if (switched && activeId !== null) newSession();
      return;
    }
    const switched = project.path !== activeWorkspace;
    void handleAddProject(project.path).then(() => {
      setActiveWorkspace(project.path);
      activeWorkspaceRef.current = project.path;
      touchWorkspace(project.path);
      if (switched && activeId !== null) newSession();
    }).catch((err: unknown) => { setLastError(`添加项目失败：${err instanceof Error ? err.message : String(err)}`); });
  };
  // 工作状态面板（2026-11-04 截图右上角）：todo_write 清单投影 + 运行读数（阶段/耗时/步数）。
  const workTodos = useMemo(() => todoProjection(events), [events]);
  const goalVisible = activeId !== null && goalTrace !== null && (goalTrace.stopped === null || dismissedGoalAt(dismissedGoals, activeWorkspace, activeId) !== goalTrace.at);
  useEffect(() => { setDetailsDialog(null); }, [activeId, activeWorkspace]);
  // 顶栏项目下拉的开合（2026-12-06 第二批第 1 项）。AppToolbar 是纯函数，状态放这里。
  // 2026-12-06 验收小修 1：顶栏项目下拉是**被控层**，开合真相在 Composer 浮层槽（与底栏层互斥）。
  // WorkbenchView 只做投影：槽位给到 project 时才渲染菜单，关项目时回 none。
  const [toolbarLayer, setToolbarLayer] = useState<OverlayLayer>("none");
  const applyToolbarLayer = useCallback((target: Exclude<OverlayLayer, "none">, next: boolean): void => {
    setToolbarLayer((cur) => nextComposerOverlayLayer(cur, target, next));
  }, []);
  const [toolsOpen, setToolsOpen] = useState(false);
  // 订阅 Composer 层打开：顶栏两层（项目/工具）一同让路（验收小修 1）。
  useEffect(() => onComposerLayerOpen(() => {
    applyToolbarLayer("project", false);
    setToolsOpen(false);
  }), [applyToolbarLayer]);
  // 顶栏项目下拉与工具菜单同属 toolbar 带：开一个 ⇒ 另一个让路（同一张互斥表）。
  // 2026-12-07 业主抓到「点工具跳两个窗口」时一并查出：项目下拉的 toggle 此前只管自己，
  // 既不关工具菜单也不关 Composer 层 ⇒ 「项目 + 工具」「项目 + 模型」同样会同屏。
  const applyProjectOpen = useCallback((next: boolean): void => {
    if (next) {
      setToolsOpen(false);
      dismissComposerLayers();
    }
    applyToolbarLayer("project", next);
  }, [applyToolbarLayer]);
  const applyToolsOpen = useCallback((next: boolean): void => {
    if (next) {
      applyToolbarLayer("project", false);
      // 工具菜单也是浮层：开它时 Composer 侧当前层必须让路。
      // 2026-12-07 业主抓到「点工具跳两个窗口」：此前这里调 `openComposerMenu("attach")`，
      // 但那个信号的语义是**开** attach 层，不是关——于是工具菜单与「+」菜单同屏。
      // 现在走真正的关闭通道（composer-overlays 的 dismissComposerLayers）。
      dismissComposerLayers();
    }
    setToolsOpen(next);
  }, [applyToolbarLayer]);
  // 工作树动作并入顶栏项目下拉（2026-12-06 第二批第 2 项：扳手已移除）。
  const [wtMenuOpen, setWtMenuOpen] = useState(false);
  const wtHeaderRef = useRef<HTMLDivElement | null>(null);
  usePopoverDismiss(wtMenuOpen, () => { setWtMenuOpen(false); }, wtHeaderRef);
  const worktreeFooter = activeId === null ? undefined : (
    <>
      <div className="menu-sep" role="presentation" />
      <ComposerWorktreeControl
        wrapRef={wtHeaderRef}
        open={wtMenuOpen}
        isolated={activeSession?.isolated === true}
        gitRepo={activeSession?.isolated === true ? true : (projects.find((pr) => pr.path === activeWorkspace)?.gitRepo ?? (activeWorkspace === null ? undefined : false))}
        disabled={false}
        onToggle={() => { setWtMenuOpen((v) => !v); }}
        onClose={() => { setWtMenuOpen(false); }}
        onAction={(action) => { setWtMenuOpen(false); routeComposerWorktreeAction(action, activeSession, { confirm: setWtDiscard, execute: (next, session) => { void sessionWorktreeOp(next, session); } }); }}
      />
    </>
  );
  // ADR 0019 1:1 单栏化（官方首屏真机对照 2026-11-19）：侧栏 brandline 随头部行下架——
  // 品牌标只在标题栏（工作区无会话时中栏补印），不再有「侧栏在场就不印」的第二判据。
  // 第 1041 页的不变量仍成立：同屏恰好一枚品牌标（SessionHeader 单点渲染）。
  // 2026-12-06 验收小修 1：Composer 侧浮层信号（快捷键）一来，顶栏层先让路。
  useEffect(() => {
    if (composerMenuSignal !== null && composerMenuSignal.seq !== 0) applyToolbarLayer("project", false);
  }, [composerMenuSignal, applyToolbarLayer]);

  const { toolbarContext, toolbarCenter, toolbarRight } = renderAppToolbar({ strings: headerStrings, settingsOpen: settingsOpen || destination !== "chat", activeId, activeWorkspace, activeProjectLabel, barRenaming, setBarRenaming, sessions, renameSessionById, sessionTitle, goalTrace, dismissedGoals, goalAct, activeIdRef, activeWorkspaceRef, setDismissedGoals, outlineTurns, outlineOpen, setOutlineOpen, paneTabs, onOpenPane: openToolbarPane, inspectorOpen: !inspectorCollapsed, onToggleInspector: toggleInspector, fileCount, pluginSidebarOpen, togglePluginSidebar, focusMode, toggleFocusMode, demo: providerInfo?.kind === "demo", onOpenProviderSettings: () => { setSettingsSection("provider"); setSettingsOpen(true); }, running: runningActive, phaseLabel, elapsedSec, runSteps, todos: workTodos, projects, recentProjects: recentEnvironmentProjects, worktreeFooter, toolsOpen, onToolsOpenChange: applyToolsOpen, terminalOpen: terminalDrawer.open, onToggleTerminal: terminalDrawer.toggle, activeRightTab, onOpenRightTab: (tab) => { openRightTab(tab); }, onOpenDetails: () => { setDetailsDialog("timeline"); }, onStartRename: () => { startBarRename(); }, onPinSession: (pinned) => { if (activeId !== null) void deps.pinSessionById(activeId, pinned); }, onForkSession: (s) => { void deps.forkSessionFromMenu(s); }, onArchiveSession: requestArchiveSession, onOpenLog: (id) => { setLogTarget(id); }, onDeleteSession: requestDeleteSession, projectMenuOpen: toolbarLayer === "project", onToggleProjectMenu: () => { applyProjectOpen(toolbarLayer !== "project"); }, onCloseProjectMenu: () => { applyToolbarLayer("project", false); }, onOpenProjectBrowser: (trigger) => { applyToolbarLayer("project", false); chipTriggerRef.current = trigger; openChipPopover(); }, onSelectProject: (project) => { applyToolbarLayer("project", false); routeComposerEnvironment(project, { pickProject: selectProject, useThisComputer: () => { closeChip(); setActiveWorkspace(null); activeWorkspaceRef.current = null; if (activeId !== null) newSession(); } }); }, effectiveMode, defaultMode: mode, permissionDeviates, onOpenPermissionMenu: () => { openComposerMenu("perm"); } });

    return (
    <div className="app" data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}>
      <SessionHeader
        title={settingsOpen ? headerStrings.navigation.settings : sessionTitle}
        activeId={activeId}
        /* 2026-12-06 业主裁定：任务表面模式**只影响权限**，不再推导顶栏工具集。
           生产壳的右组恒由下面的 tools（WorkbenchTools）决定，这两枚窄 API 图标
           本来就不渲染；这里显式写 false，保持可见行为逐像素不变。
           将来若要恢复它们，必须由它自己的显式控件决定，不要接回 surfaceMode。 */
        showCodeTools={false}
        onRename={startBarRename}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
        showToggle={!settingsOpen}
        settingsOpen={settingsOpen}
        pageMode={destination !== "chat"}
        context={settingsOpen || destination !== "chat" ? undefined : toolbarContext ?? undefined}
        titleContent={settingsOpen || destination !== "chat" ? undefined : toolbarCenter ?? undefined}
        tools={settingsOpen ? undefined : toolbarRight}
      />
      <div className="shell">
        <WorkbenchSidebarHost
          deps={deps}
          pageItems={pageItems}
          setNewProjectOpen={setNewProjectOpen}
          setSessionPreview={setSessionPreview}
        />
        <DestinationWorkspace
          destination={destination}
          renderPage={(next) => (
            <Suspense fallback={<div className="ap-empty">正在加载页面…</div>}>
              <AppPageBody
                page={next}
                workspace={activeWorkspace}
                mutationBlocked={runningActive}
                onOpenSection={(id) => { setSettingsSection(id); setSettingsOpen(true); }}
                {...(next === destination ? { filter: pageFilter, onFilter: setPageFilter } : {})}
              />
            </Suspense>
          )}
        >
        <Group orientation="horizontal" id="cairn-main" className="main-group" elementRef={mainGroupRef}>
          <Panel minSize={CENTER_MIN_PX}>
        <main className="main" data-center-column="true" data-dsh-claude-part="center-column" data-empty={showEmpty ? "true" : "false"} data-gate-open={gateOpen ? "" : undefined}>
          {/* 氛围层（空态首页的角落辉光 + 粒子）：进会话后淡出并停循环，阅读列保持干净。 */}
          <AmbientField active={showEmpty} />
          {/* 配置类横幅（2026-12-03 业主第 1 条）：固定在顶栏下方、与输入框同宽（680）。
              此前它长在 zone-stream 里，也就是**居中的 logo 组**内部 ⇒ 把品牌字标顶下去、
              还跟着空屏一起居中，看起来像页面内容的一部分。它说的是「你现在发不出去」，
              属于壳层状态，不该参与内容排版。 */}
          {providerOk === false && providerInfo !== null && (
            <div className="main-banner">
              <ErrorStrip
                variant="banner"
                message={providerNotConfiguredNotice(providerInfo)}
                onAction={onErrorAction}
              />
            </div>
          )}
          {/* broken 的 .agent/providers.json：broken 不是 absent，全局提示必须能看见 path + 原始错误；
              关闭只记当前工作区（状态层），切项目/修好后重新评估。不参与发送预检。 */}
          <CustomProviderBrokenBanner
            broken={deps.customProviderBroken.broken}
            onDismiss={deps.customProviderBroken.dismiss}
            onAction={onErrorAction}
          />
          <FindBar
            ref={findRef}
            open={findOpen && !showEmpty}
            container={streamEl}
            rows={streamRows}
            foldedRounds={foldedRounds}
            onExpandRound={(round) => { streamActions.onToggleFold?.(round); }}
            onClose={closeFind}
          />
          {showEmpty ? (
            /* 空屏（P2-1）：品牌字标 → 问候 → 项目 chip →（输入区居中枢位见 zone-composer）→ 建议行。
               错误/提示条在这里也渲染：新建项目与预览的失败发生在"还没有任务"时，
               以前这条路径不显示 strips ⇒ 用户点了创建却看不到失败原因。 */
            <div className="zone-stream">
              <div>
                {lastError !== null && (
                <ErrorStrip
                  message={lastError}
                  onDismiss={clearLastError}
                  onAction={onErrorAction}
                  {...(activeId !== null ? { onViewLog: () => { setLogTarget(activeId); } } : {})}
                />
              )}
                {importDiagnosis !== null && (
                  <ImportDiagnosisCard
                    name={importDiagnosis.name}
                    diagnosis={importDiagnosis.diagnosis}
                    onDismiss={() => { setImportDiagnosis(null); }}
                  />
                )}
              </div>
              <NewSessionHome
                surfaceMode={activeId === null ? pendingSurfaceMode : surfaceMode}
                greeting={STR.home.greeting}
              />
            </div>
          ) : (
            <div className="zone-stream">
              {lastError !== null && <ErrorStrip message={lastError} onDismiss={clearLastError} onAction={onErrorAction} />}
              {importDiagnosis !== null && (
                <ImportDiagnosisCard
                  name={importDiagnosis.name}
                  diagnosis={importDiagnosis.diagnosis}
                  onDismiss={() => { setImportDiagnosis(null); }}
                />
              )}
              <div className="stream" id="stream" ref={setStreamEl} data-cv={cvOn ? "on" : undefined}>
                {/* 生成中细条（2026-12-07 试用反馈 7）：放滚动容器**第一层**、列外渲染，
                    宽度 = 可见宽度（不再被 .reading 列宽截成半条）。sticky 贴顶不随滚动走。 */}
                <div className="gen-bar" data-running={(runningActive || pendingSession) ? "true" : "false"} aria-hidden="true" />
                <div className="reading" id="reading">
                  <div className="stream-fade-top" data-on={!stick.atTop} aria-hidden="true" />
                  <Suspense fallback={null}>
                    <Stream
                      // 切会话重挂（2026-10-18）：行内局部状态（工具展开/思考折叠/审批卡展开）
                      // 不能跨会话复用——真机 A 展开 read_file 后切 B，B 的第一条工具行也展开；
                      // 只给行 key 加前缀会让 React 留下旧行（实测 31→57 并出现重复 event id），
                      // 重挂 Stream 本体是可靠边界（.stream 滚动容器与 sticky 观察对象都不动）。
                      key={activeId === null ? "home" : runKey(activeWorkspace, activeId)}
                      rows={streamRows}
                      refs={rowRefs}
                      inherited={inheritedSeqs}
                      view={viewMode}
                      streaming={runningActive || pendingSession}
                      waiting={deps.modelWaiting === true || pendingSession}
                      foldedRounds={foldedRounds}
                      flashRound={flashRound}
                      actions={streamActions}
                      suggestions={postSendSuggestions}
                      onSuggestionPick={injectText}
                    />
                  </Suspense>
                </div>
              </div>
              <div className="stream-fade-bottom" data-on={!stick.stuck} aria-hidden="true" />
              {outlineOpen && outlineTurns.length >= 2 && (
                <OutlinePanel
                  turns={outlineTurns}
                  pinnedRounds={pinnedRounds}
                  currentRound={outlineCurrent}
                  anyFolded={foldedRounds.size > 0}
                  onJump={jumpToRound}
                  onToggleAllFold={() => { if (foldedRounds.size > 0) unfoldAllTurns(); else foldAllTurns(); }}
                  onClose={() => setOutlineOpen(false)}
                />
              )}
              {!stick.stuck && (
                <button className="jump-latest" aria-label="回到底部" title="回到底部" onClick={() => stick.scrollToBottom("smooth")}>
                  <ArrowDown size={14} />
                </button>
              )}
            </div>
          )}
          <div className="zone-gate">
            {/* 多张待批（2026-12-07 运行状态第二批）：列表现在会同时停多张；
                先给一句计数，读者才知道列表还没完。 */}
            {asksForActive.length > 1 && (
              <div
                role="status"
                style={{ color: "var(--muted-foreground)", fontSize: "var(--text-note, 12px)", padding: "0 2px 6px" }}
              >
                还有 {asksForActive.length - 1} 张待批
              </div>
            )}
            {asksForActive.map((ask) => (
              <ApprovalCard
                key={ask.askId}
                ask={ask}
                // 连拦降级（§2.2 双向断路器）：一键落到**比当前更保守**的那一档。
                // 为什么落「需要审批」而不是再往下：auto 是「免逐笔问写」的档，
                // 连拦说明被免掉的那层正在出事，退回逐笔审批就是这副断路器要说的话。
                // 2026-12-06 业主裁：**写本任务覆盖，不再动全局**。
                onDowngrade={() => { permissionGuard.apply("default"); }}
                onDecide={(approved, scope) => {
                  void window.agent.decide(ask.askId, approved, scope).then((ok) => {
                    if (!ok) setLastError("审批提交失败");
                  }).catch((err: unknown) => {
                    setLastError(`审批提交失败：${err instanceof Error ? err.message : String(err)}`);
                  });
                }}
              />
            ))}
            {asksForActive.length === 0 && pendingClarify !== null && (
              <ClarifyCard
                key={pendingClarify.callId}
                callId={pendingClarify.callId}
                questions={pendingClarify.questions}
                onSubmit={(callId, answers) => {
                  void window.agent.submitClarify(callId, answers).then((ok) => {
                    if (!ok) setLastError("澄清提交失败");
                  }).catch((err: unknown) => {
                    setLastError(`澄清提交失败：${err instanceof Error ? err.message : String(err)}`);
                  });
                }}
              />
            )}
            {asksForActive.length === 0 && pendingClarify === null && pendingPlan !== null && (
              <PlanCard
                key={pendingPlan.callId}
                callId={pendingPlan.callId}
                plan={pendingPlan.plan}
                onDecide={(approved, callId) => {
                  void window.agent.decidePlan(approved, callId).then((ok) => {
                    if (!ok) setLastError("方案决议失败");
                  }).catch((err: unknown) => {
                    setLastError(`方案决议失败：${err instanceof Error ? err.message : String(err)}`);
                  });
                }}
              />
            )}
          </div>
          <div className="zone-composer" ref={composerZoneRef}>
            {editCtx !== null && activeId === editCtx.forkId && activeWorkspace === editCtx.workspace && (
              <div className="notice-strip" role="status">
                <span className="msg">正在新分支里编辑第 {editCtx.round} 轮消息；原会话「{editCtx.originTitle}」不动。</span>
                <button
                  className="btn-ghost"
                  onClick={() => {
                    const ctx = editCtx;
                    if (ctx === null || activeWorkspaceRef.current !== ctx.workspace) return;
                    // 2026-10-20 真机：旧实现只 activate(originId)，只换标题不载入原会话转录——
                    // 回到原会话后屏上是空流（rows=0）。必须走 openSession 重新载入。
                    const emptyBranch = activeIdRef.current === ctx.forkId
                      && events.length === 0
                      && (sendQueue.current.get(runKey(activeWorkspace, ctx.forkId))?.length ?? 0) === 0;
                    setEditCtx(null);
                    openSession(ctx.originId, ctx.workspace ?? undefined);
                    // 第 1 轮编辑建的空分支：回到原会话即无内容，顺手清掉，别留 0 字节会话。
                    // 删除与 openSession 谁先落都收敛到 origin（openSession 会写 currentSession）。
                    if (emptyBranch) {
                      // 删之前先把**用户还没发出去的编辑稿**搬到 origin（2026-10-20 独立评审追出，
                      // LOW-MEDIUM）：那份稿存在空分支的草稿键下 ⇒ 删会话不删草稿 ⇒ 稿子变孤儿
                      // （那条会话没了，谁也读不到它）⇒ 用户以为写的字还在，其实没了。
                      // 走**既有的草稿搬家通道**（draftRemap）：Composer 那侧是草稿桶的**唯一写手**，
                      // 另起一条直写 localStorage 的路会被它的内存桶盖回去（等于没搬）。
                      setDraftRemap({ from: ctx.forkId, to: ctx.originId, seq: ++draftRemapSeq.current });
                      void window.agent.deleteSession(ctx.forkId, ctx.workspace ?? undefined).then(() => { void refreshSessions(); }, (err: unknown) => {
                        setLastError(`空分支清理失败：${err instanceof Error ? err.message : String(err)}`, ctx.originId, ctx.workspace);
                      });
                    }
                  }}
                >回到原会话</button>
              </div>
            )}
            {activeId !== null && (
              <BackgroundCommands key={runKey(activeWorkspace, activeId)} sessionId={activeId} workspace={activeWorkspace ?? undefined} />
            )}
            {activeId !== null && <SessionLoadNotice loading={queueLoading} error={deps.sessionLoadError} onRetry={deps.retrySessionOpen} />}
            {/* 运行状态只有一个主场（ADR 0021）：输入区上方的进度条。以前右栏「概览」也画一份，
                两边各有自己的数字口径；概览页下架后就剩下这一处。 */}
            {activeId !== null && !showEmpty && (
              <WorkProgressStrip
                compact={gateOpen}
                running={runningActive}
                elapsedSec={elapsedSec}
                steps={runSteps}
                todos={workTodos}
                goalVisible={goalVisible}
                goalTrace={goalTrace}
                onPauseGoal={() => { goalAct({ pause: true }); }}
                onResumeGoal={() => { goalAct({ resume: true }); }}
                onClearGoal={() => { goalAct({ clear: true }); }}
                onDismissGoal={() => {
                  const sid = activeIdRef.current;
                  if (sid === null || goalTrace === null) return;
                  const ws = activeWorkspaceRef.current;
                  setDismissedGoals((prev) => {
                    const next = new Map(prev).set(dismissedGoalKey(ws, sid), goalTrace.at);
                    writeDismissedGoals(next);
                    return next;
                  });
                }}
              />
            )}
            <Composer
              skills={skills}
              disabled={composerLock !== null}
              {...(composerLock !== null ? { disabledReason: composerLock } : {})}
              mode={effectiveMode}
              defaultMode={mode}
              surfaceMode={surfaceMode}
              onSurfaceModeChange={deps.selectSurfaceMode}
              running={runningActive}
              stopped={stopped}
              activeId={activeId}
              queued={activeId !== null ? (
                <QueueDock
                  activeId={activeId} activeWorkspace={activeWorkspace} queue={sendQueue} running={runningActive}
                  queueLoading={queueLoading || deps.sessionLoadError !== null} pendingSend={pendingSend} pendingClarify={pendingClarify} pendingPlan={pendingPlan}
                  queueSaving={deps.queueSaving} queueSaveFailed={deps.queueSaveFailed}
                  setQueueFor={setQueueFor} cancelRunHeal={cancelRunHeal} resumeQueueFor={resumeQueueFor}
                  onFocusFallback={focusComposer}
                />
              ) : null}
              providerInfo={providerInfo}
              pickerValue={pickerValue} providerInfoLoaded={providerInfoLoaded}
              usage={usage}
              events={events}
              phaseLabel={phaseLabel}
              phase={phase}
              elapsedSec={elapsedSec}
              steps={steps}
              runSteps={runSteps}
              {...(chosenCtx !== undefined ? { ctxWindow: chosenCtx } : {})}
              workspacePath={activeWorkspace}
              environmentProjects={projects}
              recentEnvironmentProjects={recentEnvironmentProjects}
              onOpenProjectBrowser={(trigger) => { chipTriggerRef.current = trigger; openChipPopover(); }}
              activeEnvironmentPath={activeWorkspace}
              onSelectEnvironment={(project) => {
                routeComposerEnvironment(project, {
                  pickProject: selectProject,
                  useThisComputer: () => {
                    closeChip();
                    setActiveWorkspace(null);
                    activeWorkspaceRef.current = null;
                    if (activeId !== null) newSession();
                  },
                });
              }}
              onWorktreeAction={(action) => {
                routeComposerWorktreeAction(action, activeSession, {
                  confirm: setWtDiscard,
                  execute: (next, session) => { void sessionWorktreeOp(next, session); },
                });
              }}
              worktreeIsolated={activeSession?.isolated === true}
              recentRefs={activeId !== null ? recentRefsBySession.current.get(runKey(activeWorkspace, activeId)) ?? [] : []}
              onReferenceAdded={noteRecentRef}
              promptHistory={promptHistory}
              onDraftPresence={noteDraft}
              injectedText={injectedText}
              injectedTextSeq={injectedTextSeq}
              injectedToken={injectedToken}
              draftRemap={draftRemap}
              {...(draftRestore !== undefined ? { restoreDraft: draftRestore } : {})}
              onSend={(t, attachments, forceQueue, front, forceSteer) => sendWithGoal(t, attachments, forceQueue ?? false, front ?? false, forceSteer ?? false)}
              onCancel={() => { if (activeId !== null) cancelRunHeal(activeId); }}
              onPickDirectory={() => window.agent.pickDirectory()}
              onPickFiles={() => window.agent.pickFiles()}
              configuredProviders={configuredProviders}
              onModeChange={permissionGuard.apply}
              thinking={composerThinking(activeId, pendingThinking, thinkingBySession.current, activeWorkspace)}
              onThinkingChange={(level) => {
                const change = thinkingChangeTarget(activeId, level);
                if (change === null) return; // 非法档位不猜、不夹紧
                if (change.kind === "pending") { setPendingThinking(change.level); return; }
                thinkingBySession.current.set(runKey(activeWorkspace, change.sessionId), change.level);
                force((n) => n + 1);
                // v35：会话级思考档落 sidecar（重启/切回仍生效）。
                void saveSessionPrefs(change.sessionId, { thinking: change.level }, activeWorkspace ?? undefined).catch((err: unknown) => {
                  setLastError(`会话思考档保存失败：${err instanceof Error ? err.message : String(err)}`);
                });
              }}
              onModelChange={(registryId) => applySessionModelPick({
                activeId, activeWorkspace, registryId, selections, force, providerInfo, refreshProviderInfo, setLastError,
              })}
              onOpenSettings={() => setSettingsOpen(true)}
              modelSessionOverride={activeId !== null && selections.current.has(runKey(activeWorkspace, activeId))}
              onCompact={() => { compactNow(); }}
              menuSignal={composerMenuSignal} onComposerLayersOpened={() => { applyToolbarLayer("project", false); setToolsOpen(false); }}
              onSuggestNext={onSuggestNext}
              suggestReady={suggestReady}
              injectedAttachment={injectedAttachment}
              injectedElement={injectedElement}
            />
            {/* 2026-12-01 业主：快捷按钮不再单独占一行 —— 「开启自动模式」挪进输入框底部那一行
                （ComposerChin 的 auto 槽位），「/ 调用技能」「@ 引用文件」由输入框内的控件承担。
                injectToken 通道仍保留（Composer 的 slash/mention 菜单与外部注入都走它），
                只是这里不再有按钮直接调它。 */}
            {void injectToken}
          </div>
            {/* 「全部项目」弹层（2026-12-01 规范）：环境下拉底部的二级入口。
                  容器带 chipRef —— 弹层的定位（翻转/限高）与焦点归还都靠它。
                  带搜索 + 添加项目（打开文件夹 / 新建项目 / 克隆 / 最近打开）。
                  挂在页面级而非首页内 —— 会话页也要能选环境。
                  向上开：选项目时仍能看到 composer。 */}
            <div ref={chipRef} className="chip-pop-anchor">
            <Popover
              open={chipOpen}
              up
              className="chip-pop"
              id="project-picker"
              role="dialog"
              aria-label={STR.empty.projectsLabel}
              onKeyDown={(e) => {
                const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(".chip-list .menu-item:not(:disabled)"));
                if (items.length === 0) return;
                const current = items.indexOf(document.activeElement as HTMLButtonElement);
                if (current < 0 && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
                const next = menuNavIndex(e.key, current, items.length);
                if (next === null) return;
                e.preventDefault();
                items[next]?.focus();
              }}
            >
              <input
                className="chip-search"
                aria-label={STR.empty.searchProjects}
                placeholder={STR.empty.searchProjects}
                value={chipQuery}
                onChange={(e) => { setChipQuery(e.target.value); }}
              />
              <div className="chip-list">
                {chipRecent === null && <div className="menu-note">{STR.common.loading}</div>}
                {chipRecent !== null && chipList.length === 0 && (
                  <div className="menu-note">{projects.length === 0 ? STR.empty.pickProject : STR.empty.noProjectMatch}</div>
                )}
                {chipList.map((p) => {
                  return (
                    <button
                      key={p.id}
                      className={"menu-item" + (p.path === activeWorkspace ? " on" : "")}
                      title={p.path}
                      aria-current={p.path === activeWorkspace ? true : undefined}
                      onClick={() => { selectProject(p); }}
                    >
                      <span className="mi-ico" aria-hidden="true"><Folder size={12} /></span>
                      <span>{p.name || p.path.slice(p.path.lastIndexOf("/") + 1)}</span>
                      <span className="sub">{p.path}</span>
                      {p.path === activeWorkspace && <Check size={12} className="mi-check" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
              <div className="chip-foot">
                <AddProjectMenu
                  onPickDirectory={() => window.agent.pickDirectory()}
                  onAddProject={handleAddProject}
                  onOpenNewProjectDialog={() => { closeChip(); setNewProjectOpen(true); }}
                  onCloneProject={handleCloneProject}
                  activePaths={projects.map((p) => p.path)}
                />
                <div className="menu-note">{STR.empty.dropHint}</div>
              </div>
            </Popover>
            </div>
          <TerminalDrawer
            open={terminalDrawer.open}
            mounted={terminalDrawer.mounted}
            height={terminalDrawer.height}
            onHeightChange={terminalDrawer.persistHeight}
            onClose={terminalDrawer.close}
            onPopout={() => { void window.agent.panePopout("terminal", activeId ?? undefined); }}
          />
        </main>
          </Panel>
          <Separator className="pane-handle" aria-label="调整检查器宽度" />
          <Panel
            panelRef={inspectorRef}
            collapsible
            collapsedSize={0}
            defaultSize={inspectorDefault}
            minSize={340}
            maxSize="55%"
            className="pane-panel"
            onResize={(panelSize) => {
              // 覆盖层模式下这一列本来就是 0 宽（内容在固定浮层里），别把状态判成「收起」。
              if (!deps.inspectorOverlay) setInspectorCollapsed(panelSize.inPixels <= 0);
              const px = Math.round(panelSize.inPixels);
              if (px < 340) return;
              const winW = typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : 1280;
              if (inspectorSaveTimer.current !== null) window.clearTimeout(inspectorSaveTimer.current);
              inspectorSaveTimer.current = window.setTimeout(() => {
                persistInspectorRatio(px / winW);
              }, 300);
            }}
          >
            {/* 收起态用 inert 而不是 hidden（2026-10-18）：
                · hidden={inspectorCollapsed} → display:none，会把 react-resizable-panels
                  正在做的宽度收起动画一刀砍掉，⌘⌥I 开合退化成硬切；
                · inert 同样把内部控件移出 Tab 序与无障碍树（屏外不劫持键盘、不被读屏念到），
                  但保留布局，宽度过渡照常播完。
                实现走 setAttribute（同 ModalSurface 的 imperative 口径）：@types/react 18.3
                的 HTMLAttributes 还没有 inert 这个 prop，写成 JSX 属性会直接编译红。
                收起瞬间若仍能 Tab 进检查器，是因为过渡还在跑（width > 0）——此刻控件在屏上，
                可聚焦是正确的；inert 在宽度归 0 的那一刻由 onResize 置上。 */}
            {/* 单窗格占满侧栏（2026-10-24 业主）：开着窗格 → 栏内检查器内容让位（CSS 隐藏 .isp），
                  窗格独占整条侧栏；全关 → 检查器内容回位。⌘⌥I 的整栏开合不受影响。 */}
            {!deps.inspectorOverlay && <WorkbenchInspector
              deps={deps}
              paneTarget={paneTarget}
              changesFocus={changesFocus}
              fileTarget={fileTarget}
              sessionPreview={sessionPreview}
              setSessionPreview={setSessionPreview}
              browserLinkTarget={browserLinkTarget}
              deliveryTrailItems={deliveryTrailItems}
              deliveryExpandedFor={deliveryExpandedFor}
              setDeliveryExpandedFor={setDeliveryExpandedFor}
              onOpenChanges={(round, path) => {
                changesFocusSeq.current += 1;
                const file = deliveryTrailItems.find((item) => item.delivery.round === round)?.delivery.files.find((item) => item.path === path);
                setChangesFocus({ round, path, snapshotId: file?.snapshotId, seq: changesFocusSeq.current });
                openToolbarPane("changes");
              }}
              onOpenDetails={(sub) => { setDetailsDialog(sub ?? "timeline"); }}
            />}
          </Panel>
        </Group>
        </DestinationWorkspace>
        {/* 宽度让路最后一步（ADR 0021）：连左侧栏都让开也放不下 ⇒ 右栏改覆盖层，不再挤中栏。 */}
        {deps.inspectorOverlay && !inspectorCollapsed && (
          <div className="inspector-overlay" data-inspector-overlay="true">
            <WorkbenchInspector
              deps={deps}
              paneTarget={paneTarget}
              changesFocus={changesFocus}
              fileTarget={fileTarget}
              sessionPreview={sessionPreview}
              setSessionPreview={setSessionPreview}
              browserLinkTarget={browserLinkTarget}
              deliveryTrailItems={deliveryTrailItems}
              deliveryExpandedFor={deliveryExpandedFor}
              setDeliveryExpandedFor={setDeliveryExpandedFor}
              onOpenChanges={(round, path) => {
                changesFocusSeq.current += 1;
                const file = deliveryTrailItems.find((item) => item.delivery.round === round)?.delivery.files.find((item) => item.path === path);
                setChangesFocus({ round, path, snapshotId: file?.snapshotId, seq: changesFocusSeq.current });
                openToolbarPane("changes");
              }}
              onOpenDetails={(sub) => { setDetailsDialog(sub ?? "timeline"); }}
            />
          </div>
        )}
      </div>
      {/* 视图三档 toast（§3.4）：Ctrl+O 切换时一闪即走 */}
      {viewToast !== null && (
        <div className="view-toast" role="status">{viewToast}</div>
      )}
      <WorkbenchOverlays
        cheatOpen={cheatOpen}
        closeCheat={closeCheat}
        revertConfirm={revertConfirm}
        setRevertConfirm={setRevertConfirm}
        doRevertTurn={doRevertTurn}
        projectRemoveConfirm={projectRemoveConfirm}
        setProjectRemoveConfirm={setProjectRemoveConfirm}
        doRemoveProject={doRemoveProject}
        archiveConfirm={archiveConfirm}
        setArchiveConfirm={setArchiveConfirm}
        doArchiveSession={doArchiveSession}
        deleteConfirm={deleteConfirm}
        setDeleteConfirm={setDeleteConfirm}
        doDeleteSession={doDeleteSession}
        wtDiscard={wtDiscard}
        setWtDiscard={setWtDiscard}
        sessionWorktreeOp={sessionWorktreeOp}
        permissionGuard={permissionGuard}
        paletteOpen={paletteOpen}
        setPaletteOpen={setPaletteOpen}
        activeWorkspace={activeWorkspace}
        focusComposer={focusComposer}
        sessions={sessions}
        projects={projects}
        openSession={openSession}
        setActiveWorkspace={setActiveWorkspace}
        activeWorkspaceRef={activeWorkspaceRef}
        touchWorkspace={touchWorkspace}
        newSession={newSession}
        setSettingsSection={setSettingsSection}
        setSettingsOpen={setSettingsOpen}
        openDestination={openDestination}
        openPane={openPane}
        setFileTarget={setFileTarget}
        handlePaletteAction={handlePaletteAction}
        skills={skills}
        injectText={injectText}
        activeId={activeId}
        startBarRename={startBarRename}
        requestArchiveSession={requestArchiveSession}
        requestDeleteSession={requestDeleteSession}
        logTarget={logTarget}
        setLogTarget={setLogTarget}
        settingsOpen={settingsOpen}
        settingsSection={settingsSection}
        refreshProviderInfo={refreshProviderInfo}
        refreshProviderKeys={refreshProviderKeys}
        mode={mode}
        setMode={setMode}
        setLastNotice={setLastNotice}
        setThemePref={setThemePref}
        setTextSize={setTextSize}
        setUiSize={setUiSize}
        setCtrlTabCycle={setCtrlTabCycle}
        dragOverApp={dragOverApp}
        newProjectOpen={newProjectOpen}
        setNewProjectOpen={setNewProjectOpen}
        templates={templates}
        handleCreateFromDialog={handleCreateFromDialog}
      />
      {detailsDialog !== null && activeId !== null && (
        <Suspense fallback={null}>
          <SessionDetailsDialog
            sessionKey={runKey(activeWorkspace, activeId)}
            initialSubTab={detailsDialog}
            events={events}
            usage={usage}
            steps={steps}
            {...(chosenCtx !== undefined ? { chosenCtx } : {})}
            workspace={activeWorkspace}
            isolated={activeSession?.isolated === true}
            onJump={deps.jumpToEvent}
            onOpenPane={openPane}
            onRestore={deps.handleRestoreSnapshot}
            onCompact={compactNow}
            onClose={() => { setDetailsDialog(null); }}
          />
        </Suspense>
      )}
    </div>
  );
}
