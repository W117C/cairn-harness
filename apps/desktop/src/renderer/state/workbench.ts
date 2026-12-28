// ── I2 Fix: type extracted outside components/ so state/ never imports components/ ──
export type OnboardingProviderId = "deepseek" | "anthropic" | "openai" | "gemini" | "glm";
import { useAppCommands } from "./app-commands";
import { useConversationNavigation } from "./conversation-navigation";
import { useEmptySurfaceEffects } from "./empty-surface";
import { useProjectActions } from "./projects";
import { useRunQueue } from "./run-queue";
import { useSessionPrefsHydration } from "./session-prefs";
import { useRunReadings } from "./run-readings";
import type { SessionView } from "../../../../../src/events";
import { useSessionSubscription } from "./session-subscription";
import { useWorkbenchSessionOpen } from "./workbench-session-open";
import { useWorkbenchActions } from "./workbench-actions";
import { useWorkbenchStream } from "./workbench-stream";

import type { ThinkingEffort } from "../../../../../src/providers/capabilities";
// App 根（Claude 蓝本 v1 重建）：外壳（TitleBar + Sidebar + Main）+ 覆盖层（设置页）。
// 逻辑拆分至 workbench-session-open / workbench-actions / workbench-stream（保持每文件 ≤ 900 行）。
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AgentEvent, AskPayload, PermissionMode, ProjectDiagnosis, ProjectRecord, ProviderInfo } from "../../../../../src/main/ipc-protocol";
import type { SectionId, PaletteAction } from "../app-controls";
import { type FindBarHandle } from "../app-controls";
import { readDismissedGoals } from "../goal-dismiss";
import { nextPermissionMode } from "../permission-labels";
import { type ThemePref } from "../theme";
import { usePermissionConfirm } from "./use-permission-confirm";
import type { SurfaceError } from "../surface-error";
import { composerLockReason, type QueuedSend } from "../send-queue";
import type { DeleteConfirmTarget, SessionConfirmTarget, WorkspaceSession } from "../sessions-view";
import type { SlashSkill } from "../slash";
import { STR } from "../strings";
import { toast } from "../toast";
import { useMessageAnnotations } from "../useMessageAnnotations";
import { usePopoverDismiss } from "../usePopoverDismiss";
import { useStickyScroll } from "../useStickyScroll";
import { relInWorkspace } from "../workspace-rel";
import type { PaneKind } from "../pane-registry";
import { useChrome } from "./chrome";
import { useWorkbenchDestination } from "./app-destination";
import { useComposerDrafts } from "./drafts";
import { useMessageActions } from "./message-actions";
import { useSessionOps } from "./sessions";
import { workspaceForNewChat } from "./session-identity";
import { useSessionList } from "./session-list";

declare global { interface Window { agent: import("../../../../../src/main/ipc-protocol").AgentApi } }

// SEMA §3.5/§12：构建期注入的期望协议版本（vite define 换字面量——产物零运行时 import src）。
declare const __IPC_PROTOCOL_VERSION__: number;

/** P2-1 空屏建议面（App 装配数据 → quick-starts 纯函数出题；缓存单位=项目路径）。 */
interface EmptySurface {
  quickStarts: string[];
  branch: string | null;
  isGitRepo?: boolean;
}

export function useWorkbenchModel() {
  const { sessions, sessionsLoaded, sessionsLoadError, sessionsLoadErrorDetail, sessionsRefreshing, refreshSessions, retrySessions } = useSessionList();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  const [sessionView, setSessionView] = useState<SessionView | null>(null);
  const eventsRef = useRef(events);
  useLayoutEffect(() => { eventsRef.current = events; }, [events]);

  const [askBySid, setAskBySid] = useState<ReadonlyMap<string, AskPayload>>(new Map());
  const askById = useRef(new Map<string, AskPayload>());
  const runningSet = useRef(new Set<string>());
  const runGen = useRef(new Map<string, number>());
  const sendQueue = useRef(new Map<string, QueuedSend[]>());
  const queueWrites = useRef(new Map<string, Promise<unknown>>());
  const queueDirty = useRef(new Set<string>());
  const queueRevision = useRef(new Map<string, number>());
  const queueSeq = useRef(0);
  const thinkingBySession = useRef(new Map<string, string>());
  const [pendingThinking, setPendingThinking] = useState<ThinkingEffort>("off");
  const activeIdRef = useRef<string | null>(null);
  const [, force] = useState(0);
  const setQueueLocal = useCallback((sid: string, list: QueuedSend[]) => {
    queueRevision.current.set(sid, (queueRevision.current.get(sid) ?? 0) + 1);
    if (list.length === 0) sendQueue.current.delete(sid); else sendQueue.current.set(sid, list);
    force((n) => n + 1);
  }, []);

  const selections = useRef(new Map<string, string | null>());
  const [providerInfo, setProviderInfo] = useState<ProviderInfo | null>(null);
  const [providerKeys, setProviderKeys] = useState<{ available: boolean; stored: string[]; envActive: boolean; envProviders: string[] } | null>(null);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [registryNotice, setRegistryNotice] = useState<string | null>(null);
  const [activeWorkspace, setActiveWorkspace] = useState<string | null>(null);
  const [importDiagnosis, setImportDiagnosis] = useState<{ path?: string; name: string; diagnosis: ProjectDiagnosis } | null>(null);
  const waitingByAsk = useRef(new Map<string, string>());
  const waitingCounts = useRef(new Map<string, number>());
  const outcomes = useRef(new Map<string, "ok" | "failed">());
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [dragOverApp, setDragOverApp] = useState(false);
  const [emptyData, setEmptyData] = useState<EmptySurface | null>(null);
  const emptyCache = useRef(new Map<string, EmptySurface>());
  const [chipOpen, setChipOpen] = useState(false);
  const [chipQuery, setChipQuery] = useState("");
  const [chipRecent, setChipRecent] = useState<ProjectRecord[] | null>(null);
  const chipRef = useRef<HTMLDivElement | null>(null);
  const closeChip = useCallback(() => { setChipOpen(false); }, []);
  usePopoverDismiss(chipOpen, closeChip, chipRef);
  const composerZoneRef = useRef<HTMLDivElement | null>(null);
  const prevEmptyRect = useRef<DOMRect | null>(null);
  const [templates, setTemplates] = useState<{ id: string; name: string; description: string; runKind: "static" | "vite" }[]>([]);
  const activeWorkspaceRef = useRef<string | null>(null);
  const projectsRef = useRef<ProjectRecord[]>([]);
  projectsRef.current = projects;
  const sessionsRef = useRef<WorkspaceSession[]>([]);
  sessionsRef.current = sessions;
  const openSeq = useRef(0);
  const openPending = useRef<{ id: string; events: AgentEvent[] } | null>(null);

  const [sessionErrors, setSessionErrors] = useState<ReadonlyMap<string, string | SurfaceError>>(new Map());
  const setLastError = useCallback((message: string | SurfaceError, sessionId?: string) => {
    setSessionErrors((prev) => new Map(prev).set(sessionId ?? activeIdRef.current ?? "", message));
  }, []);
  const clearLastError = useCallback(() => {
    setSessionErrors((prev) => {
      const key = activeIdRef.current ?? "";
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);
  const { feedback, feedbackBusy, onFeedback: handleFeedback, pinnedEventIds, pinBusy, annotationPending, onPin: handlePin } = useMessageAnnotations(activeId, setLastError);

  const openAttachment = useCallback((path: string): void => {
    const rel = relInWorkspace(activeWorkspace, path);
    if (rel === null) {
      toast.error("该附件不在当前工作区内，无法从界面打开");
      return;
    }
    void window.agent.workspacePathAction(rel, "open").then((r) => {
      if (!r.ok) toast.error(r.error ?? "打开失败");
    }, (err: unknown) => {
      toast.error(`打开失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [activeWorkspace, toast]);

  const handleCopyText = useCallback((text: string): Promise<boolean> => {
    return navigator.clipboard.writeText(text).then(() => {
      toast.success(STR.toast.copied);
      return true;
    }, (err: unknown) => {
      setLastError(`复制失败：${err instanceof Error ? err.message : String(err)}`);
      return false;
    });
  }, [setLastError]);

  const [sessionNotices, setSessionNotices] = useState<ReadonlyMap<string, string>>(new Map());
  const setLastNotice = useCallback((message: string, sessionId?: string) => {
    setSessionNotices((prev) => new Map(prev).set(sessionId ?? activeIdRef.current ?? "", message));
  }, []);
  const clearLastNotice = useCallback(() => {
    setSessionNotices((prev) => {
      const key = activeIdRef.current ?? "";
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const {
    injectedText, injectedTextSeq, injectText, setInjectedText, setInjectedTextSeq,
    draftRemap, draftRemapSeq, setDraftRemap,
    draftRestore, draftRestoreSeq, setDraftRestore,
    draftIds, noteDraft,
    editCtx, editCtxRef, setEditCtx,
    injectedAttachment, attachFromPane,
    pickSignal, setPickSignal,
    injectedElement, handlePickResult,
    composerMenuSignal, openComposerMenu,
  } = useComposerDrafts({ setLastError, setLastNotice });

  const {
    sidebarCollapsed, sidebarWidth, sidebarWidthRef, persistSidebarWidth, startSidebarDrag, toggleSidebar,
    pluginSidebarOpen, pluginSidebarWidth, setPluginSidebarWidthPersist, togglePluginSidebar, closePluginSidebar,
    themePref, setThemePref, changeTheme, setTextSize, setUiSize,
    viewMode, setViewMode, viewToast, setViewToast, viewRef, viewToastTimer,
    focusMode, toggleFocusMode,
    activity, setActivity, inspectorCollapsed, setInspectorCollapsed, inspectorRef, inspectorColRef,
    mainGroupRef, toggleInspector: rawToggleInspector,
    paneTabs, setPaneTabs, togglePane: rawTogglePane, closePane, closeLastPane, openPane: rawOpenPane, requestPickElement,
    preview, openPreview, exportActiveProject,
  } = useChrome({ setLastError, setLastNotice, setPickSignal, activeWorkspace, activeId, activeWorkspaceRef });

  const inspectorTriggerRef = useRef<HTMLElement | null>(null);
  const captureInspectorTrigger = useCallback((): void => {
    if (typeof document === "undefined") return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest(".inspector-col") === null) {
      if (active.closest('[role="menu"]') !== null) {
        inspectorTriggerRef.current =
          document.querySelector<HTMLElement>('[aria-label="工作台工具"]')
          ?? document.querySelector<HTMLElement>('[data-workbench-changes="true"]')
          ?? active;
      } else {
        inspectorTriggerRef.current = active;
      }
    }
  }, []);
  const restoreInspectorTriggerFocus = useCallback((): void => {
    const target = inspectorTriggerRef.current;
    inspectorTriggerRef.current = null;
    if (target !== null && target.isConnected !== false) {
      target.focus();
      requestAnimationFrame(() => { if (target.isConnected !== false) target.focus(); });
      return;
    }
    const fallback = document.querySelector<HTMLElement>('[data-workbench-changes="true"]')
      ?? document.querySelector<HTMLElement>('[aria-label="工作台工具"]')
      ?? document.querySelector<HTMLElement>(".composer-card textarea");
    fallback?.focus();
  }, []);
  const toggleInspector = useCallback((): void => {
    const collapsedNow = inspectorRef.current?.isCollapsed() ?? inspectorCollapsed;
    if (collapsedNow) {
      captureInspectorTrigger();
      rawToggleInspector();
      return;
    }
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const fromInspector = active instanceof HTMLElement && active.closest(".inspector-col") !== null;
    rawToggleInspector();
    if (fromInspector) restoreInspectorTriggerFocus();
  }, [captureInspectorTrigger, inspectorCollapsed, inspectorRef, rawToggleInspector, restoreInspectorTriggerFocus]);
  const syncTempWorkspaceForPane = useCallback((kind: PaneKind): void => {
    if (activeWorkspaceRef.current === null && (kind === "file" || kind === "terminal" || kind === "changes")) {
      void window.agent.ensureTempWorkspace().then((res) => {
        if (res.ok && activeWorkspaceRef.current === null) {
          setActiveWorkspace(res.workspace);
          activeWorkspaceRef.current = res.workspace;
        }
      }).catch(() => undefined);
    }
  }, []);
  const openPane = useCallback((kind: PaneKind): void => {
    captureInspectorTrigger();
    syncTempWorkspaceForPane(kind);
    rawOpenPane(kind);
  }, [captureInspectorTrigger, rawOpenPane, syncTempWorkspaceForPane]);
  const togglePane = useCallback((kind: PaneKind): void => {
    if (!paneTabs.includes(kind)) {
      captureInspectorTrigger();
      syncTempWorkspaceForPane(kind);
    }
    rawTogglePane(kind);
  }, [captureInspectorTrigger, paneTabs, rawTogglePane, syncTempWorkspaceForPane]);
  const closeInspectorAndRestoreFocus = useCallback((): void => {
    if (!(inspectorRef.current?.isCollapsed() ?? inspectorCollapsed)) {
      rawToggleInspector();
    }
    restoreInspectorTriggerFocus();
  }, [inspectorCollapsed, inspectorRef, rawToggleInspector, restoreInspectorTriggerFocus]);

  const fillPluginCommand = useCallback((invoke: string): void => {
    setInjectedText(`/${invoke.replace(/^\/+/, "")} `);
    setInjectedTextSeq((seq) => seq + 1);
  }, []);

  const [mode, setMode] = useState<PermissionMode>("default");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [onboarded, setOnboarded] = useState<boolean | null>(null);

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [logTarget, setLogTarget] = useState<string | null>(null);
  const [ctrlTabCycle, setCtrlTabCycle] = useState(true);
  const [pendingSend, setPendingSend] = useState(false);
  const showEmpty = activeId === null && events.length === 0 && !pendingSend;
  const [stoppedIds, setStoppedIds] = useState<ReadonlySet<string>>(new Set());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { destination, pageFilter, openDestination, setPageFilter } = useWorkbenchDestination(setSettingsOpen);
  const [settingsSection, setSettingsSection] = useState<SectionId | undefined>(undefined);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlineCurrent, setOutlineCurrent] = useState<number | null>(null);
  const [flashRound, setFlashRound] = useState<number | null>(null);
  const [foldedRounds, setFoldedRounds] = useState<ReadonlySet<number>>(new Set<number>());
  const [dismissedGoals, setDismissedGoals] = useState<Map<string, number>>(() => readDismissedGoals());
  const [deliveryExpandedFor, setDeliveryExpandedFor] = useState<string | null>(null);
  const foldedBySession = useRef(new Map<string, ReadonlySet<number>>());
  const [cheatOpen, setCheatOpen] = useState(false);
  const [archiveConfirm, setArchiveConfirm] = useState<SessionConfirmTarget | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmTarget | null>(null);
  const [wtDiscard, setWtDiscard] = useState<WorkspaceSession | null>(null);
  const [projectRemoveConfirm, setProjectRemoveConfirm] = useState<ProjectRecord | null>(null);
  const [barRenaming, setBarRenaming] = useState<{ id: string; text: string } | null>(null);
  const runStartBySession = useRef(new Map<string, number>());
  const lastDeltaAt = useRef(new Map<string, number>());
  const [streamEl, setStreamEl] = useState<HTMLDivElement | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [skills, setSkills] = useState<readonly SlashSkill[]>([]);
  const [commands, setCommands] = useState<readonly SlashSkill[]>([]);
  const findRef = useRef<FindBarHandle | null>(null);
  const stick = useStickyScroll(streamEl);

  useEffect(() => {
    void window.agent.getSettings().then((s) => {
      setMode(s.mode);
      setThemePref(s.theme);
      setCtrlTabCycle(s.ctrlTabCycle);
      setTextSize(s.textSize);
      setUiSize(s.uiSize);
      setOnboarded(s.onboarded);
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    void window.agent.projectTemplates().then(
      (list) => { setTemplates(list.map((t) => ({ ...t, runKind: t.runKind as "static" | "vite" }))); },
      () => { setTemplates([]); },
    );
  }, []);

  const [protocolMismatch, setProtocolMismatch] = useState<string | null>(null);
  useEffect(() => {
    void window.agent.protocolVersion().then(
      (live) => {
        if (live !== __IPC_PROTOCOL_VERSION__) {
          setProtocolMismatch(
            `IPC 协议版本失配：渲染层期望 ${__IPC_PROTOCOL_VERSION__}，主进程实况 ${live}——渲染层与主进程必须同源构建，请整包重启应用。`,
          );
        }
      },
      (err: unknown) => {
        setProtocolMismatch(`IPC 协议版本查询失败：${err instanceof Error ? err.message : String(err)}`);
      },
    );
  }, []);

  const knownSessionIds = useRef<ReadonlySet<string>>(new Set());
  const refetching = useRef(false);

  useEffect(() => {
    if (settingsOpen) return;
    let alive = true;
    void window.agent.listSkills(activeWorkspace ?? "").then((r) => {
      if (!alive) return;
      setSkills(r.skills);
      setCommands(r.commands);
    }).catch(() => {
      if (alive) {
        setSkills([]);
        setCommands([]);
      }
    });
    return () => { alive = false; };
  }, [activeWorkspace, settingsOpen]);

  useEffect(() => { setFindOpen(false); }, [activeId, showEmpty]);
  useEffect(() => {
    knownSessionIds.current = new Set(sessions.map((s) => s.id));
  }, [sessions]);

  useEmptySurfaceEffects({ showEmpty, activeWorkspace, setEmptyData, emptyCache, sessionsLoaded, sessions, composerZoneRef, prevEmptyRect });

  const refreshProviderInfo = useCallback(() => {
    return window.agent.getProviderInfo().then(setProviderInfo).catch((err: unknown) => {
      setProviderInfo(null);
      setLastNotice(`主会话模型目录不可用：${err instanceof Error ? err.message : String(err)}`);
    });
  }, []);

  const refreshProviderKeys = useCallback(() => {
    return window.agent.providerKeyStatus().then(setProviderKeys).catch(() => setProviderKeys(null));
  }, []);

  const finishOnboarding = useCallback(async (
    chosen: PermissionMode,
    provider: OnboardingProviderId = "deepseek",
    model = "deepseek-flash",
  ): Promise<void> => {
    const next = await window.agent.setSettings({
      provider,
      model,
      mode: chosen,
      onboarded: true,
    });
    setMode(next.mode);
    setOnboarded(true);
    void refreshProviderInfo();
    void refreshProviderKeys();
  }, [refreshProviderInfo, refreshProviderKeys]);

  const configuredProviders = useMemo(
    () => (providerKeys === null ? undefined : new Set<string>([...providerKeys.stored, ...providerKeys.envProviders])),
    [providerKeys],
  );

  const { retryProjects } = useSessionSubscription({ refreshSessions, refreshProviderInfo, refreshProviderKeys, setProjects, setRegistryNotice, knownSessionIds, refetching, openPending, activeIdRef, activeWorkspaceRef, lastDeltaAt, runningSet, outcomes, force, setEvents, sendQueue, setLastNotice, askById, setAskBySid, waitingByAsk, waitingCounts });

  const activate = useCallback((id: string | null) => {
    if (id === null) {
      const workspace = workspaceForNewChat(activeWorkspaceRef.current, projectsRef.current);
      activeWorkspaceRef.current = workspace;
      setActiveWorkspace(workspace);
    }
    activeIdRef.current = id;
    setActiveId(id);
  }, []);

  const touchWorkspace = useCallback((path: string | null): void => {
    if (path === null) return;
    const project = projectsRef.current.find((p) => p.path === path);
    if (project === undefined) return;
    void window.agent.touchProject(project.id).catch((err: unknown) => {
      console.warn("最近打开上报失败（不影响主路径）", err);
    });
  }, []);

  const openChipPopover = useCallback((): void => {
    setChipOpen((v) => {
      const next = !v;
      if (next) {
        setChipQuery("");
        setChipRecent(null);
        void window.agent.listProjects({ includeRemoved: true, recentFirst: true }).then(
          (all) => { setChipRecent(all.slice(0, 8)); },
          () => { setChipRecent([]); },
        );
      }
      return next;
    });
  }, []);

  const recentRefsBySession = useRef(new Map<string, string[]>());
  const noteRecentRef = useCallback((path: string): void => {
    const sid = activeIdRef.current;
    if (sid === null) return;
    const prev = recentRefsBySession.current.get(sid) ?? [];
    recentRefsBySession.current.set(sid, [path, ...prev.filter((p) => p !== path)].slice(0, 8));
    force((n) => n + 1);
  }, []);

  const { queueLoading, setQueueLoading, sessionLoadError, openSession, retrySessionOpen } = useWorkbenchSessionOpen({
    activeId,
    activeIdRef,
    activeWorkspace,
    activeWorkspaceRef,
    sessions,
    sessionsLoaded,
    sessionsRef,
    openSeq,
    openPending,
    runningSet,
    runStartBySession,
    queueRevision,
    queueDirty,
    queueSeq,
    activate,
    openDestination,
    touchWorkspace,
    setActiveWorkspace,
    setEvents,
    setSessionView,
    setQueueLocal,
    force,
  });

  const {
    newSession, newSessionRef, cycleSession, cycleSessionOrToast, closeSessionToHome,
    renameSessionById, pinSessionById, forkSessionFromMenu, openSessionInCli, sessionWorktreeOp,
    doArchiveSession, requestArchiveSession, requestDeleteSession, doDeleteSession,
  } = useSessionOps({
    activeId, activeIdRef, sessions, refreshSessions, activate, openSession,
    setLastError, setLastNotice, setDraftRemap, draftRemapSeq, setEvents, setSessionView, setQueueLoading,
    openSeq, activeWorkspaceRef, touchWorkspace, runningSet, setArchiveConfirm, setDeleteConfirm,
  });

  const newSessionInChat = useCallback(() => {
    openDestination("chat");
    newSession();
  }, [newSession, openDestination]);
  newSessionRef.current = newSessionInChat;

  const cancelRunHealRef = useRef<((sid: string) => void) | null>(null);
  const {
    speakingEventId, handleBranch, compactNow, goalAct,
    handleEditUser, handleRestoreSnapshot, handleSpeak,
  } = useMessageActions({
    activeIdRef, eventsRef, sessions, activeWorkspaceRef, refreshSessions, openSession, cancelRunHealRef,
    injectText, setEditCtx, setLastError, setEvents,
  });

  const { handleAddProject, handleCloneProject, handleUpdateProject, doRemoveProject, handleRemoveProject, handleRevealProject, handleRelocateProject, handleCreateFromDialog } = useProjectActions({ setProjects, projectsRef, setRegistryNotice, setImportDiagnosis, setLastError, refreshSessions, setActiveWorkspace, activeWorkspaceRef, setProjectRemoveConfirm, newSessionRef });

  const permissionGuard = usePermissionConfirm({ mode, setMode, activeId, activeWorkspace, runningSet, setLastNotice, setLastError });

  const {
    revertConfirm, setRevertConfirm, doRevertTurn, handleRevertTurn,
    handleOpenPalette, focusComposer, closeFind, closeCheat, toggleCheat,
    pickAndAddProject, copyTranscript, exportTranscriptFile,
    startBarRename, findStep, openFindBar,
  } = useWorkbenchActions({
    activeId, activeIdRef, activeWorkspace, activeWorkspaceRef, events, sessions,
    findOpen, cheatOpen, findRef,
    setLastError, setLastNotice, setFindOpen, setCheatOpen, setPaletteOpen,
    setBarRenaming, handleAddProject,
  });

  const handlePaletteAction = useCallback((action: PaletteAction): void => {
    switch (action) {
      case "new-session":
        newSessionRef.current?.();
        break;
      case "open-folder":
        void pickAndAddProject();
        break;
      case "new-project":
        setNewProjectOpen(true);
        break;
      case "toggle-theme": {
        const next: ThemePref = themePref === "light" ? "dark" : "light";
        void window.agent.setSettings({ theme: next }).then(() => {
          setThemePref(next);
        }).catch((err: unknown) => {
          toast.error(`主题切换失败：${err instanceof Error ? err.message : String(err)}`);
        });
        break;
      }
      case "cycle-perm":
        permissionGuard.cycle(nextPermissionMode(mode));
        break;
      case "toggle-inspector":
        toggleInspector();
        break;
      case "toggle-sidebar":
        toggleSidebar();
        break;
      case "copy-transcript":
        copyTranscript();
        break;
      case "export-transcript":
        exportTranscriptFile();
        break;
      case "find-in-session":
        if (activeId === null) { toast.error("先打开一个会话再查找"); return; }
        setFindOpen(true);
        findRef.current?.focus();
        break;
      case "compact":
        compactNow();
        break;
      case "view-log":
        if (activeId === null) { toast.error("先打开一个会话再查看日志"); return; }
        setLogTarget(activeId);
        break;
    }
  }, [pickAndAddProject, setNewProjectOpen, themePref, setThemePref, permissionGuard, mode, toggleInspector, toggleSidebar, copyTranscript, exportTranscriptFile, activeId, setFindOpen, compactNow, setLogTarget]);

  const { queueSaving, queueSaveFailed, setQueueFor, send, sendTo, sendWithGoal, handleRetryLast, resumeQueue, resumeQueueFor, cancelRunHeal } = useRunQueue({ setQueueLocal, queueWrites, queueDirty, setLastError, sendQueue, setStoppedIds, runningSet, lastDeltaAt, runGen, runStartBySession, force, thinkingBySession, pendingThinking, modeRef, selections, activeId, editCtxRef, setEditCtx, askById, setLastNotice, queueSeq, setPendingSend, activeWorkspace, setActiveWorkspace, activate, refreshSessions, setDraftRestore, draftRestoreSeq, compactNow, activeIdRef, eventsRef });
  cancelRunHealRef.current = cancelRunHeal;

  const { lastError, lastNotice, runningActive, modelWaiting, pendingClarify, pendingPlan, askForActive, phase, stopped, phaseLabel, chosen, pickerValue, chosenCtx, steps, runSteps } = useRunReadings({ sessionErrors, activeId, sessionNotices, runningSet, runStartBySession, events, askBySid, stoppedIds, selections, providerInfo, activeWorkspace });
  useSessionPrefsHydration({ sessions, selections, thinking: thinkingBySession, force });

  const toggleFoldRoundRef = useRef<(round: number) => void>(() => undefined);
  const toggleFoldRoundForward = useCallback((round: number) => {
    toggleFoldRoundRef.current(round);
  }, []);

  const {
    usage, usageStats, fileCount, rowRefs, inheritedSeqs, streamRows, goalTrace,
    promptHistory, onSuggestNext, outlineTurns, hasThinking, sessionTitle,
    lastDeliveryRound, deliveryTrailItems, streamActions,
  } = useWorkbenchStream({
    events, sessionView, runningActive, chosen, activeId, activeWorkspace, sessions,
    feedback, feedbackBusy, pinBusy, annotationPending, pinnedEventIds, speakingEventId,
    handlePin, handleFeedback, handleRevertTurn, handleCopyText, openAttachment,
    handleBranch, handleEditUser, handleSpeak, toggleFoldRound: toggleFoldRoundForward, handleRetryLast, openPreview,
  });

  const { cycleView, toggleFoldRound, foldAllTurns, unfoldAllTurns, jumpToRound, jumpToEvent } = useConversationNavigation({ viewRef, hasThinking, setViewMode, setViewToast, viewToastTimer, foldedBySession, activeId, setFoldedRounds, outlineTurns, setFlashRound, streamEl, flashRound, events, activeIdRef, stick, setOutlineOpen, setOutlineCurrent, outlineOpen, streamRows, foldedRounds });
  toggleFoldRoundRef.current = toggleFoldRound;

  useEffect(() => {
    setBarRenaming(null);
  }, [activeId, activeWorkspace]);

  const composerLock = composerLockReason({
    queueLoading,
    sessionLoadFailed: sessionLoadError !== null,
    creating: pendingSend && activeId === null,
    gateActive: pendingClarify !== null || pendingPlan !== null,
  });
  const composerMenuBlock = composerLock === "queue"
    ? STR.shortcut.menuLockedQueue
    : composerLock === "session"
      ? STR.shortcut.menuLockedSession
    : composerLock === "creating"
      ? STR.shortcut.menuLockedCreating
      : composerLock === "gate"
        ? STR.shortcut.menuLockedGate
        : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || active.closest(".inspector-col, [aria-label='活动面板'], [aria-label='侧面板']") === null) return;
      if (active.closest('.pane-workbench[data-maximized="true"]') !== null) return;
      if (document.querySelector('.bp-permit[role="alertdialog"], .pop-rd, [role="menu"][data-state="open"], [role="dialog"], [role="alertdialog"]') !== null) return;
      if (inspectorRef.current?.isCollapsed() ?? inspectorCollapsed) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      closeInspectorAndRestoreFocus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [closeInspectorAndRestoreFocus, inspectorCollapsed, inspectorRef]);

  useAppCommands({ togglePane, closeLastPane, newSession: newSessionInChat, cycleSession, cycleView, openComposerMenu, toggleSidebar, togglePluginSidebar, closePluginSidebar, pluginSidebarOpen, cancelRunHeal, runningActive, activeId, cheatOpen, toggleCheat, closeCheat, ctrlTabCycle, composerMenuBlock, askForActive, pendingClarify, pendingPlan, requestPickElement, outlineOpen, setOutlineOpen, stick, toggleInspector, toggleFocusMode, handleOpenPalette, pickAndAddProject, setSettingsSection, setSettingsOpen, paletteOpen, findOpen, setFindOpen, closeFind, startBarRename, findStep, closeSessionToHome, cycleSessionOrToast, handlePaletteAction, openFindBar, findRef, setDragOverApp, projectsRef, handleAddProject });

  const waitingIdSetRef = useRef<Set<string>>(new Set());
  const waitingKeys = waitingCounts.current;
  let waitingSame = waitingIdSetRef.current.size === waitingKeys.size;
  if (waitingSame) {
    for (const key of waitingKeys.keys()) {
      if (!waitingIdSetRef.current.has(key)) { waitingSame = false; break; }
    }
  }
  if (!waitingSame) {
    waitingIdSetRef.current = new Set(waitingKeys.keys());
  }
  const waitingIdSet = waitingIdSetRef.current;
  const providerOk = providerInfo === null ? null : (providerInfo.kind === "demo" || providerInfo.keyConfigured);
  const chipList = useMemo(() => {
    const chipQueryNorm = chipQuery.trim().toLowerCase();
    return (chipRecent ?? []).filter((p) =>
      chipQueryNorm === "" || p.name.toLowerCase().includes(chipQueryNorm) || p.path.toLowerCase().includes(chipQueryNorm),
    );
  }, [chipQuery, chipRecent]);

  return {
    protocolMismatch,
    activeWorkspace,
    projects,
    pickerValue,
    providerInfo,
    settingsOpen,
    onboarded,
    finishOnboarding,
    destination,
    pageFilter,
    openDestination,
    setPageFilter,
    activeId,
    barRenaming,
    setBarRenaming,
    sessions,
    renameSessionById,
    sessionTitle,
    goalTrace,
    dismissedGoals,
    goalAct,
    activeIdRef,
    setDismissedGoals,
    outlineTurns,
    outlineOpen,
    setOutlineOpen,
    paneTabs,
    togglePane,
    fileCount,
    pluginSidebarOpen,
    togglePluginSidebar,
    focusMode,
    toggleFocusMode,
    sidebarCollapsed,
    toggleSidebar,
    newSession: newSessionInChat,
    handleOpenPalette,
    openPane,
    setSettingsSection,
    setSettingsOpen,
    sidebarWidth,
    runningSet,
    waitingIdSet,
    draftIds,
    outcomes,
    registryNotice,
    retryProjects,
    sessionsLoaded,
    sessionsRefreshing,
    sessionsLoadError,
    sessionsLoadErrorDetail,
    retrySessions,
    providerOk,
    openSession,
    setActiveWorkspace,
    activeWorkspaceRef,
    touchWorkspace,
    handleAddProject,
    handleCloneProject,
    setNewProjectOpen,
    handleUpdateProject, handleRelocateProject,
    handleRemoveProject,
    handleRevealProject,
    pinSessionById,
    forkSessionFromMenu,
    requestArchiveSession,
    openSessionInCli,
    setWtDiscard,
    sessionWorktreeOp,
    requestDeleteSession,
    themePref,
    changeTheme,
    usageStats,
    startSidebarDrag,
    persistSidebarWidth,
    sidebarWidthRef,
    mainGroupRef,
    showEmpty,
    findRef,
    findOpen,
    streamEl,
    closeFind,
    lastError,
    clearLastError,
    setLogTarget,
    lastNotice,
    clearLastNotice,
    importDiagnosis: importDiagnosis?.path === activeWorkspace ? importDiagnosis : null,
    setImportDiagnosis,
    chipRef,
    chipOpen,
    openChipPopover,
    emptyData,
    chipQuery,
    setChipQuery,
    chipRecent,
    chipList,
    closeChip,
    setLastError,
    setStreamEl,
    stick,
    streamRows,
    rowRefs,
    inheritedSeqs,
    viewMode,
    runningActive,
    runStartedAt: runStartBySession.current.get(activeId ?? ""),
    modelWaiting,
    foldedRounds,
    flashRound,
    streamActions,
    deliveryTrailItems,
    deliveryExpandedFor,
    openPreview,
    exportActiveProject,
    requestPickElement,
    lastDeliveryRound,
    handleRevertTurn,
    setDeliveryExpandedFor,
    outlineCurrent,
    jumpToRound,
    unfoldAllTurns,
    foldAllTurns,
    askForActive,
    setMode,
    setLastNotice,
    pendingClarify,
    pendingPlan,
    composerZoneRef,
    editCtx,
    events,
    sendQueue,
    setEditCtx,
    setDraftRemap,
    draftRemapSeq,
    refreshSessions,
    setQueueFor,
    queueSaving,
    queueSaveFailed,
    cancelRunHeal,
    queueLoading,
    sessionLoadError,
    retrySessionOpen,
    pendingSend,
    resumeQueue,
    resumeQueueFor,
    sendTo,
    skills,
    commands,
    composerLock,
    mode,
    permissionGuard,
    stopped,
    usage,
    phaseLabel,
    phase,
    steps,
    runSteps,
    chosenCtx,
    recentRefsBySession,
    noteRecentRef,
    promptHistory,
    noteDraft,
    injectedText,
    injectedTextSeq,
    draftRemap,
    draftRestore,
    sendWithGoal,
    configuredProviders,
    thinkingBySession,
    pendingThinking,
    setPendingThinking,
    force,
    selections,
    refreshProviderInfo,
    compactNow,
    composerMenuSignal,
    onSuggestNext,
    injectedAttachment,
    injectedElement,
    injectText,
    activity, setActivity, inspectorCollapsed,
    inspectorRef,
    setInspectorCollapsed,
    inspectorColRef,
    inspectorTriggerRef,
    closeInspectorAndRestoreFocus,
    jumpToEvent,
    handleRestoreSnapshot,
    toggleInspector,
    attachFromPane,
    pickSignal,
    handlePickResult,
    preview,
    closePane,
    send,
    setPaneTabs,
    pluginSidebarWidth,
    setPluginSidebarWidthPersist,
    closePluginSidebar,
    fillPluginCommand,
    viewToast,
    cheatOpen,
    closeCheat,
    revertConfirm,
    setRevertConfirm,
    doRevertTurn,
    projectRemoveConfirm,
    setProjectRemoveConfirm,
    doRemoveProject,
    archiveConfirm,
    setArchiveConfirm,
    doArchiveSession,
    deleteConfirm,
    setDeleteConfirm,
    doDeleteSession,
    wtDiscard,
    paletteOpen,
    setPaletteOpen,
    focusComposer,
    handlePaletteAction,
    startBarRename,
    logTarget,
    settingsSection,
    refreshProviderKeys,
    setThemePref,
    setTextSize,
    setUiSize,
    setCtrlTabCycle,
    dragOverApp,
    newProjectOpen,
    templates,
    handleCreateFromDialog,
  };
}
