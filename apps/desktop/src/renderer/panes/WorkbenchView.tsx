import { useInspectorLayout } from "../state/inspector-layout";
import { runKey, workspaceForNewChat, workspaceHasRunning } from "../state/session-identity";
import { composerThinking, thinkingChangeTarget } from "../state/thinking-selection";
import { applySessionModelPick, saveSessionPrefs } from "../state/session-prefs";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { renderAppToolbar } from "./AppToolbar";
import { ArrowDown } from "lucide-react";
import { useUpdateNotice } from "../state/update-notice";
import { registerBrowserLinkHandler } from "../browser-link";
import { Group, Panel } from "react-resizable-panels";
import { BackgroundCommands } from "../components/BackgroundCommands";
import { useDesktopNavigation } from "../state/desktop-navigation";
import { WaitingForModel } from "../components/CairnLoader";
import { ChangeSummaryCard } from "../components/ChangeSummaryCard";
import type { ChangesFocus } from "../components/ChangesPane";
import { Composer } from "../components/Composer";
import { TurnDiffChips } from "../components/DiffFileChip";
import { ErrorStrip } from "../components/ErrorStrip";
import { FindBar } from "../components/FindBar";
import { ImportDiagnosisCard } from "../components/ImportDiagnosisCard";
import { NoticeStrip } from "../components/NoticeStrip";
import { OutlinePanel } from "../components/Outline";
import { MODE_LABEL } from "../components/PermissionMenu";
import { QuickStarts } from "../components/QuickStarts";
import { ShareDialog } from "../components/ShareDialog";
import { SessionLoadNotice } from "../components/SessionLoadNotice";
import { TitleBar } from "../components/TitleBar";
import { type PaneKind } from "../components/panes";
import { TurnProgress } from "../components/WorkStatusPanel";
import { WorkProductBar, WorkProgressStrip } from "../components/WorkProductBar";
import { BotGroupChat } from "../components/bots/BotGroupChat";
import { lastTeamDispatchOf, productKind, progressVisible, showAcceptanceBar, showWorkProductBar, teamActivityOf } from "../derived/work-surface";
import { useWorkDiagnosis } from "../state/work-diagnosis";
import { todoProjection } from "../derived/todo";
import { turnStartedAtOf } from "../derived/run-status";
import { roundOfEvent } from "../derived/session";
import { APP_DESTINATION_LABEL, PAGE_CONTEXT_ITEMS, pageForDestination, type PageFilterItem } from "../navigation";
import { STR } from "../strings";
import { toast } from "../toast";
import { DestinationWorkspace } from "./DestinationWorkspace";
import { QueueDock } from "./QueueDock";
import { WorkbenchSidebar } from "./WorkbenchSidebar";
import { WorkbenchEmptySurface } from "./workbench-empty";
import { WorkbenchEmptyChip } from "./workbench-empty-chip";
import { WorkbenchGate } from "./workbench-gate";
import { WorkbenchInspector } from "./workbench-inspector";
import { WorkbenchModals } from "./workbench-modals";
import type { WorkbenchViewDeps } from "./workbench-types";

const AppPageBody = lazy(() => import("../components/AppPage").then((m) => ({ default: m.AppPageBody })));
const BotsPage = lazy(() => import("../components/bots/BotsPage").then((m) => ({ default: m.BotsPage })));
const Stream = lazy(() => import("../components/Stream").then((m) => ({ default: m.Stream })));

export function WorkbenchView(deps: WorkbenchViewDeps) {
  const [pluginUpdateCount, setPluginUpdateCount] = useState(0);
  const [contextItemsByPage, setContextItemsByPage] = useState<Partial<Record<string, readonly PageFilterItem[] | null>>>({});
  const [shareOpen, setShareOpen] = useState(false);
  const [fileTarget, setFileTarget] = useState<{ path: string; seq: number } | null>(null);
  const [sessionPreview, setSessionPreview] = useState<{ id: string; workspace?: string; title: string; seq: number } | null>(null);
  const [paneTarget, setPaneTarget] = useState<{ kind: PaneKind; seq: number } | null>(null);
  const [browserLinkTarget, setBrowserLinkTarget] = useState<{ url: string; seq: number } | null>(null);
  const browserLinkSeqRef = useRef(0);
  const [changesFocus, setChangesFocus] = useState<ChangesFocus | null>(null);
  const changesFocusSeq = useRef(0);
  const {
    activeWorkspace, projects, pickerValue, providerInfo, settingsOpen, onboarded, finishOnboarding, destination, pageFilter,
    openDestination, setPageFilter, activeId, barRenaming, setBarRenaming, sessions, renameSessionById,
    sessionTitle, goalTrace, dismissedGoals, goalAct, activeIdRef, setDismissedGoals, outlineTurns,
    outlineOpen, setOutlineOpen, paneTabs, fileCount, pluginSidebarOpen, togglePluginSidebar,
    focusMode, toggleFocusMode, sidebarCollapsed, toggleSidebar, newSession, handleOpenPalette, openPane,
    setSettingsSection, setSettingsOpen, sidebarWidth, runningSet, waitingIdSet, draftIds, outcomes,
    registryNotice, retryProjects, sessionsLoaded, sessionsLoadError, sessionsLoadErrorDetail, retrySessions,
    providerOk, openSession, setActiveWorkspace, activeWorkspaceRef, touchWorkspace, handleAddProject,
    handleCloneProject, setNewProjectOpen, handleUpdateProject, handleRelocateProject, handleRemoveProject,
    handleRevealProject, pinSessionById, forkSessionFromMenu, requestArchiveSession, openSessionInCli,
    setWtDiscard, sessionWorktreeOp, requestDeleteSession, themePref, changeTheme, startSidebarDrag,
    persistSidebarWidth, sidebarWidthRef, mainGroupRef, showEmpty, findRef, findOpen, streamEl, closeFind,
    lastError, clearLastError, setLogTarget, lastNotice, clearLastNotice, importDiagnosis, setImportDiagnosis,
    chipRef, chipOpen, openChipPopover, emptyData, chipQuery, setChipQuery, chipRecent, chipList, closeChip,
    setLastError, setStreamEl, stick, streamRows, rowRefs, inheritedSeqs, viewMode, runningActive,
    foldedRounds, flashRound, streamActions, deliveryTrailItems, deliveryExpandedFor, setDeliveryExpandedFor,
    outlineCurrent, jumpToRound, unfoldAllTurns, foldAllTurns, askForActive, setMode, setLastNotice,
    pendingClarify, pendingPlan, composerZoneRef, editCtx, events, sendQueue, setEditCtx, setDraftRemap,
    draftRemapSeq, refreshSessions, setQueueFor, cancelRunHeal, resumeQueueFor, sendTo, queueLoading,
    pendingSend, skills, commands, composerLock, mode, stopped, usage, phaseLabel, phase, steps,
    runSteps, chosenCtx, recentRefsBySession, noteRecentRef, promptHistory, noteDraft, injectedText,
    injectedTextSeq, draftRemap, draftRestore, sendWithGoal, configuredProviders, thinkingBySession,
    pendingThinking, setPendingThinking, force, selections, refreshProviderInfo, compactNow,
    composerMenuSignal, onSuggestNext, injectedAttachment, injectedElement, injectText, inspectorRef,
    setInspectorCollapsed, inspectorColRef, inspectorTriggerRef,
    closeInspectorAndRestoreFocus, jumpToEvent,
    handleRestoreSnapshot, toggleInspector, attachFromPane, pickSignal, handlePickResult, preview,
    openPreview, exportActiveProject, requestPickElement,
    closePane, send, setPaneTabs, pluginSidebarWidth, setPluginSidebarWidthPersist, closePluginSidebar,
    fillPluginCommand, viewToast, cheatOpen, closeCheat, revertConfirm, setRevertConfirm, doRevertTurn,
    permissionGuard, projectRemoveConfirm, setProjectRemoveConfirm, doRemoveProject, archiveConfirm,
    setArchiveConfirm, doArchiveSession, deleteConfirm, setDeleteConfirm, doDeleteSession, wtDiscard,
    paletteOpen, setPaletteOpen, focusComposer, handlePaletteAction, startBarRename, logTarget,
    settingsSection, refreshProviderKeys, setThemePref, setTextSize, setUiSize, setCtrlTabCycle,
    dragOverApp, newProjectOpen, templates, handleCreateFromDialog,
  } = deps;

  useUpdateNotice(setLastNotice);
  const workDiagnosis = useWorkDiagnosis(runningActive || activeId === null ? null : activeWorkspace);
  const workKind = productKind(
    workDiagnosis === null ? null : { verdict: workDiagnosis.verdict, runKind: workDiagnosis.runKind },
    workDiagnosis?.verdict === "supported",
  );
  const acceptVisible = showAcceptanceBar({ running: runningActive, hasSession: activeId !== null, events });
  const teamChat = lastTeamDispatchOf(events);
  const teamActivity = teamActivityOf(events);
  useEffect(() => {
    if (runningActive || workKind !== "webpage" || activeWorkspace === null) return;
    void openPreview(activeWorkspace);
  }, [runningActive, workKind, activeWorkspace, openPreview]);
  const navigation = useDesktopNavigation(destination, activeId, activeWorkspace, sessions, target => {
    if (target.page !== "chat") { openDestination(target.page); return; }
    if (target.id !== null) { openSession(target.id, target.workspace ?? undefined); return; }
    setActiveWorkspace(target.workspace);
    activeWorkspaceRef.current = target.workspace;
    newSession();
  });

  useEffect(() => {
    registerBrowserLinkHandler((url) => {
      browserLinkSeqRef.current += 1;
      setBrowserLinkTarget({ url, seq: browserLinkSeqRef.current });
      if (destination !== "chat") openDestination("chat");
      openPane("browser");
    });
    return () => registerBrowserLinkHandler(null);
  }, [destination, openDestination, openPane]);

  useEffect(() => {
    if (!paneTabs.includes("browser") && browserLinkTarget !== null) setBrowserLinkTarget(null);
  }, [paneTabs, browserLinkTarget]);

  const { inspectorCollapsed, activity, setActivity } = deps;
  const { inspectorDefault, overlay, rememberWidth } = useInspectorLayout(mainGroupRef, inspectorRef, inspectorCollapsed);
  const covering = activeId !== null && overlay && !inspectorCollapsed && destination === "chat" && !settingsOpen;
  const togglePanel = (showActivity: boolean) => {
    if (inspectorCollapsed || activity === showActivity) toggleInspector();
    if (!inspectorCollapsed && activity !== showActivity && inspectorTriggerRef && document.activeElement instanceof HTMLElement) {
      inspectorTriggerRef.current = document.activeElement;
    }
    setActivity(showActivity);
  };
  const pendingSession = pendingSend && activeId === null;
  const page = pageForDestination(destination);
  const pageItems = page === null ? [] : (contextItemsByPage[page] ?? PAGE_CONTEXT_ITEMS[page]);
  const handlePageContextItems = useCallback((targetPage: string, items: readonly PageFilterItem[] | null): void => {
    setContextItemsByPage((prev) => (prev[targetPage] === items ? prev : { ...prev, [targetPage]: items }));
  }, []);
  const openToolbarPane = (kind: PaneKind): void => {
    openPane(kind);
    setPaneTarget(prev => ({ kind, seq: (prev?.seq ?? 0) + 1 }));
  };

  useEffect(() => {
    if (sessionPreview === null || activeId !== sessionPreview.id) return;
    if (sessionPreview.workspace !== undefined && activeWorkspace !== null && sessionPreview.workspace !== activeWorkspace) return;
    setSessionPreview(null);
    closePane("session");
  }, [activeId, activeWorkspace, sessionPreview, closePane]);

  useEffect(() => {
    if (!chipOpen) return;
    const row = chipRef.current;
    if (row === null) return;
    const place = (): void => {
      const pop = row.querySelector<HTMLElement>(".chip-pop");
      if (pop === null) return;
      const r = row.getBoundingClientRect();
      const above = r.top - 58;
      const below = window.innerHeight - r.bottom - 10;
      const down = below >= 260 || below > above;
      pop.classList.toggle("down", down);
      pop.style.maxHeight = `${String(Math.max(160, Math.min(480, down ? below : above)))}px`;
    };
    place();
    window.addEventListener("resize", place);
    const ro = new ResizeObserver(place);
    ro.observe(row);
    return () => { window.removeEventListener("resize", place); ro.disconnect(); };
  }, [chipOpen, chipRef]);

  const onPreviewSession = useCallback((s: { id: string; workspace?: string; title?: string }) => {
    if (s.id === activeIdRef.current) return;
    openPane("session");
    setSessionPreview((prev) => ({
      id: s.id,
      ...(s.workspace !== undefined ? { workspace: s.workspace } : {}),
      title: s.title ?? s.id,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, [activeIdRef, openPane]);
  const onSwitchWorkspace = useCallback((p: string) => {
    setActiveWorkspace(p);
    activeWorkspaceRef.current = p;
    touchWorkspace(p);
  }, [setActiveWorkspace, activeWorkspaceRef, touchWorkspace]);
  const onOpenNewProjectDialog = useCallback(() => { setNewProjectOpen(true); }, [setNewProjectOpen]);
  const onAssignSessionProject = useCallback((id: string, projectId: string | null) => {
    void window.agent.assignSessionProject(id, projectId).then(
      () => { void refreshSessions(); },
      (err: unknown) => { toast.error("归项目失败：" + (err instanceof Error ? err.message : String(err))); },
    );
  }, [refreshSessions]);
  const onSessionWorktree = useCallback((kind: "create" | "merge" | "discard", s: (typeof sessions)[number]) => {
    if (kind === "discard") setWtDiscard(s);
    else void sessionWorktreeOp(kind, s);
  }, [setWtDiscard, sessionWorktreeOp]);
  const onPickDirectory = useCallback(() => window.agent.pickDirectory(), []);
  const onOpenSettingsDefault = useCallback(() => { setSettingsSection(undefined); setSettingsOpen(true); }, [setSettingsSection, setSettingsOpen]);
  const onOpenAbout = useCallback(() => { setSettingsSection("about"); setSettingsOpen(true); }, [setSettingsSection, setSettingsOpen]);
  const onOpenUsage = useCallback(() => { setSettingsSection("usage"); setSettingsOpen(true); }, [setSettingsSection, setSettingsOpen]);
  const onOpenShare = useCallback(() => { setShareOpen(true); }, []);
  const onSidebarKeyResize = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    persistSidebarWidth(sidebarWidthRef.current + (e.key === "ArrowRight" ? 16 : -16));
  }, [persistSidebarWidth, sidebarWidthRef]);
  const sidebarLoading = !sessionsLoaded && !sessionsLoadError;
  const providerDemo = providerInfo?.kind === "demo";
  const runningSetVal = runningSet.current;
  // 预览自动刷新按「工作区里有没有会话在跑」判（不是只看当前会话）：切走会话不算收束，后台会话跑完也要刷。
  const workspaceRunning = workspaceHasRunning(runningSetVal, activeWorkspace);
  const outcomesVal = outcomes.current;
  const handleOpenSessionFromSidebar = useCallback((id: string, workspace?: string) => {
    openSession(id, workspace);
    if (destination !== "chat") openDestination("chat");
  }, [openSession, destination, openDestination]);
  const handleNewSessionFromSidebar = useCallback(() => {
    newSession();
    if (destination !== "chat") openDestination("chat");
  }, [newSession, destination, openDestination]);
  const chatSidebar = useMemo(() => ({
    projects,
    sessions,
    activeId,
    activeWorkspace,
    running: runningSetVal,
    waitingIds: waitingIdSet,
    draftIds,
    outcomes: outcomesVal,
    notice: registryNotice,
    onRetryNotice: retryProjects,
    loading: sidebarLoading,
    refreshing: deps.sessionsRefreshing,
    loadError: sessionsLoadError,
    loadErrorDetail: sessionsLoadErrorDetail,
    onRetryLoad: retrySessions,
    providerOk,
    providerDemo,
    onOpen: handleOpenSessionFromSidebar,
    onPreviewSession,
    onNewTask: handleNewSessionFromSidebar,
    onOpenPalette: handleOpenPalette,
    onSwitchWorkspace,
    onAddProject: handleAddProject,
    onCloneProject: handleCloneProject,
    onOpenNewProjectDialog,
    onUpdateProject: handleUpdateProject,
    onRelocateProject: handleRelocateProject,
    onRemoveProject: handleRemoveProject,
    onRevealProject: handleRevealProject,
    onRenameSession: renameSessionById,
    onPinSession: pinSessionById,
    onForkSession: forkSessionFromMenu,
    onArchiveSession: requestArchiveSession,
    onOpenInCliSession: openSessionInCli,
    onAssignSessionProject,
    onSessionWorktree,
    onDeleteSession: requestDeleteSession,
    onPickDirectory,
  }), [
    projects, sessions, activeId, activeWorkspace, runningSetVal, waitingIdSet, draftIds, outcomesVal,
    registryNotice, retryProjects, sidebarLoading, deps.sessionsRefreshing, sessionsLoadError,
    sessionsLoadErrorDetail, retrySessions, providerOk, providerDemo, handleOpenSessionFromSidebar, onPreviewSession,
    handleNewSessionFromSidebar, handleOpenPalette, onSwitchWorkspace, handleAddProject, handleCloneProject,
    onOpenNewProjectDialog, handleUpdateProject, handleRelocateProject, handleRemoveProject,
    handleRevealProject, renameSessionById, pinSessionById, forkSessionFromMenu, requestArchiveSession,
    openSessionInCli, onAssignSessionProject, onSessionWorktree, requestDeleteSession, onPickDirectory,
  ]);
  const sidebarAccount = useMemo(() => ({
    onOpenSettings: onOpenSettingsDefault,
    onOpenAbout,
    onOpenUpdateSettings: onOpenAbout,
    onOpenUsage,
    onOpenShare,
    theme: themePref,
    onThemeChange: changeTheme,
  }), [onOpenSettingsDefault, onOpenAbout, onOpenUsage, onOpenShare, themePref, changeTheme]);

  const activeProjectLabel = activeWorkspace === null ? null
    : workspaceForNewChat(activeWorkspace, projects) === null ? STR.workProduct.folder
    : (projects.find((p) => p.path === activeWorkspace)?.name ?? activeWorkspace.slice(activeWorkspace.lastIndexOf("/") + 1));
  const revealWorkspace = activeWorkspace === null ? undefined : () => handleRevealProject({ path: activeWorkspace });
  const workTodos = useMemo(() => todoProjection(events, runningActive ? "turn" : "session"), [events, runningActive]);
  // 本轮起点（运行状态行的已运行时长读数）：事件流里最后一条主会话 user_message 的 ts。
  const turnStartedAt = useMemo(() => turnStartedAtOf(events), [events]);
  // 发送和收到本轮首条事件之间，上一轮交付仍是已完成状态。
  const currentTurn = runningActive && turnStartedAt !== null && turnStartedAt >= (deps.runStartedAt ?? 0);
  const runningRound = useMemo(() => currentTurn && deliveryTrailItems.length > 0
    ? roundOfEvent(events, events.length) : null, [currentTurn, deliveryTrailItems, events]);
  // 当前会话记录（同工作区优先，退化为按 id 找）：输入区与环境视图都读它的「独立工作区」标记。
  const curSession = useMemo(() => activeId === null
    ? null
    : sessions.find((s) => s.id === activeId && (s.workspace ?? null) === (activeWorkspace ?? null))
      ?? sessions.find((s) => s.id === activeId)
      ?? null, [sessions, activeId, activeWorkspace]);
  const { toolbarContext, toolbarCenter, toolbarAside, toolbarRight } = renderAppToolbar({ settingsOpen: settingsOpen || destination !== "chat", activeId, activeWorkspace, activeProjectLabel, barRenaming, setBarRenaming, sessions, renameSessionById, sessionTitle, goalTrace, dismissedGoals, goalAct, activeIdRef, setDismissedGoals, outlineTurns, outlineOpen, setOutlineOpen, paneTabs, onOpenPane: openToolbarPane, inspectorOpen: !inspectorCollapsed, activity, togglePanel, onToggleInspector: toggleInspector, fileCount, pluginSidebarOpen, togglePluginSidebar, focusMode, toggleFocusMode, desktopMode: navigation.mode, running: runningActive, phaseLabel, runSteps, todos: workTodos });

  return (
    <div className="app" data-desktop-mode={navigation.mode}
      style={{ "--sidebar-width": sidebarWidth + "px" } as React.CSSProperties} data-sidebar={sidebarCollapsed ? "collapsed" : "expanded"}>
      <TitleBar
        navigation={navigation}
        center={settingsOpen ? <span className="tb-brand">设置</span> : destination !== "chat" ? <span className="tb-brand">{APP_DESTINATION_LABEL[destination]}</span> : activeId === null ? <span className="tb-brand">{navigation.mode === "code" ? "新会话" : "新对话"}</span> : toolbarCenter}
        aside={settingsOpen || destination !== "chat" ? undefined : toolbarAside}
        context={settingsOpen || destination !== "chat" ? undefined : toolbarContext ?? undefined}
        sidebarCollapsed={sidebarCollapsed}
        onToggleSidebar={toggleSidebar}
        showToggle={!settingsOpen}
        right={toolbarRight}
      />
      <div className="shell">
        <WorkbenchSidebar
          mode={navigation.mode}
          destination={destination}
          sidebarCollapsed={sidebarCollapsed}
          focusMode={focusMode}
          sidebarWidth={sidebarWidth}
          chatSidebar={chatSidebar}
          badges={pluginUpdateCount > 0 ? { plugins: pluginUpdateCount } : {}}
          pageItems={pageItems}
          activeFilter={pageFilter}
          onFilter={setPageFilter}
          onOpenDestination={openDestination}
          onSettings={onOpenSettingsDefault}
          onOpenEvolve={() => { setSettingsSection("evolve"); setSettingsOpen(true); }}
          account={sidebarAccount}
          onStartResize={startSidebarDrag}
          onPersistWidth={persistSidebarWidth}
          onKeyResize={onSidebarKeyResize}
        />
        <DestinationWorkspace
          destination={destination}
          renderPage={(next) => (
            <Suspense fallback={<div className="ap-empty">正在加载页面…</div>}>
              {next === "bots" ? (
                <BotsPage
                  onUseBot={(handle) => {
                    newSession();
                    injectText(`@${handle} `);
                    openDestination("chat");
                  }}
                  onOpenSchedules={() => { openDestination("automation"); }}
                />
              ) : (
                <AppPageBody
                  page={next}
                  workspace={activeWorkspace}
                  mutationBlocked={runningActive}
                  onPluginUpdateCount={(count) => { setPluginUpdateCount(count); }}
                  onOpenSection={(id) => { setSettingsSection(id); setSettingsOpen(true); }}
                  onContextItems={(items) => { handlePageContextItems(next, items); }}
                  {...(next === destination ? { filter: pageFilter, onFilter: setPageFilter } : {})}
                />
              )}
            </Suspense>
          )}
        >
        <Group orientation="horizontal" id="cairn-main" className="main-group" elementRef={mainGroupRef}
          data-overlay={overlay || undefined}
          onLayoutChanged={(layout, meta) => { if (meta.isUserInteraction) rememberWidth(layout.inspector); }}
        >
          <Panel minSize={overlay ? 0 : 420}>
            <main className="main" inert={covering} data-dsh-claude-part="center-column" data-empty={showEmpty ? "true" : "false"}
              data-gate={askForActive !== null || pendingClarify !== null || pendingPlan !== null ? "true" : undefined}>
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
                <WorkbenchEmptySurface
                  greeting={STR.empty.greetingAsk}
                  lastError={lastError}
                  clearLastError={clearLastError}
                  activeId={activeId}
                  setLogTarget={setLogTarget}
                  lastNotice={lastNotice}
                  clearLastNotice={clearLastNotice}
                  providerOk={providerOk}
                  setSettingsSection={setSettingsSection}
                  setSettingsOpen={setSettingsOpen}
                  importDiagnosis={importDiagnosis}
                  setImportDiagnosis={setImportDiagnosis}
                />
              ) : (
                <div className="zone-stream">
                  {lastError !== null && <ErrorStrip message={lastError} onDismiss={clearLastError} />}
                  {lastNotice !== null && <NoticeStrip message={lastNotice} onDismiss={clearLastNotice} />}
                  {importDiagnosis !== null && (
                    <ImportDiagnosisCard
                      name={importDiagnosis.name}
                      diagnosis={importDiagnosis.diagnosis}
                      onDismiss={() => { setImportDiagnosis(null); }}
                    />
                  )}
                  <div className="stream" id="stream" ref={setStreamEl}>
                    <div className="reading" id="reading">
                      <div className="stream-fade-top" data-on={!stick.atTop} aria-hidden="true" />
                      <Suspense fallback={pendingSession ? <WaitingForModel /> : null}>
                        <Stream
                          key={activeId ?? "home"}
                          rows={streamRows}
                          refs={rowRefs}
                          inherited={inheritedSeqs}
                          view={viewMode}
                          streaming={runningActive || pendingSession}
                          waiting={deps.modelWaiting === true || pendingSession}
                          foldedRounds={foldedRounds}
                          flashRound={flashRound}
                          actions={streamActions}
                        />
                      </Suspense>
                      {progressVisible(runningActive) && (
                        <WorkProgressStrip running={runningActive} phaseLabel={phaseLabel} />
                      )}
                      {teamChat !== null && (
                        <BotGroupChat
                          teamName={teamChat.handle}
                          activity={teamActivity}
                          onApprove={() => { void send(`@${teamChat.handle} 同意，按刚才的分工继续`); }}
                          onStop={() => { if (activeId !== null) cancelRunHeal(activeId, activeWorkspace); }}
                        />
                      )}
                      {runningActive && workTodos !== null && workTodos.total > 0 && (
                        <TurnProgress key={activeId} todos={workTodos} />
                      )}
                      {(() => {
                        const lastIdx = deliveryTrailItems.length - 1;
                        const tailItems = lastIdx >= 0 ? deliveryTrailItems.slice(lastIdx) : [];
                        const olderItems = lastIdx >= 0 ? deliveryTrailItems.slice(0, lastIdx) : [];
                        const showEarlier = activeId !== null && deliveryExpandedFor === activeId;
                        const renderItem = ({ delivery }: (typeof deliveryTrailItems)[number]): React.ReactNode => {
                          const openFile = (path: string) => {
                            changesFocusSeq.current += 1;
                            const file = delivery.files.find((f) => f.path === path);
                            setChangesFocus({ round: delivery.round, path, snapshotId: file?.snapshotId, seq: changesFocusSeq.current });
                            openToolbarPane("changes");
                          };
                          return delivery.round === runningRound
                            ? <TurnDiffChips key={delivery.round} files={delivery.files} onOpenFile={openFile} onOpenAll={() => openToolbarPane("changes")} />
                            : <ChangeSummaryCard key={delivery.round} delivery={delivery} onOpenChanges={openFile} />;
                        };
                        return (
                          <>
                            {olderItems.length > 0 && (
                              <button
                                type="button"
                                className="delivery-earlier"
                                aria-expanded={showEarlier}
                                onClick={() => { setDeliveryExpandedFor(showEarlier ? null : activeId); }}
                              >
                                {showEarlier
                                  ? "收起早期交付"
                                  : `查看早期交付（${String(olderItems.length)} 张卡）`}
                              </button>
                            )}
                            {showEarlier && olderItems.map(renderItem)}
                            {tailItems.map(renderItem)}
                          </>
                        );
                      })()}
                      {activeId !== null && !runningActive && showWorkProductBar(workKind, acceptVisible) && (
                        <WorkProductBar
                          kind={workKind}
                          summary={workDiagnosis?.summary ?? ""}
                          {...(workDiagnosis?.hint !== undefined ? { hint: workDiagnosis.hint } : {})}
                          showAccept={acceptVisible}
                          onPreview={() => { if (activeWorkspace !== null) void openPreview(activeWorkspace); }}
                          onPick={() => { requestPickElement(); }}
                          onTryRun={() => { if (activeWorkspace !== null) void openPreview(activeWorkspace); }}
                          onReveal={revealWorkspace}
                          onAccept={() => { setLastNotice(STR.workProduct.accepted); }}
                          onRevise={() => { focusComposer(); }}
                        />
                      )}
                    </div>
                  </div>
                  <div className="stream-fade-bottom" data-on={!stick.stuck} aria-hidden="true" />
                  {outlineOpen && outlineTurns.length >= 2 && (
                    <OutlinePanel
                      turns={outlineTurns}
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
              <WorkbenchGate
                askForActive={askForActive}
                pendingClarify={pendingClarify}
                pendingPlan={pendingPlan}
                setMode={setMode}
                setLastNotice={setLastNotice}
                setLastError={setLastError}
              />
              <div className="zone-composer" ref={composerZoneRef}>
                {editCtx !== null && activeId === editCtx.forkId && activeWorkspace === editCtx.workspace && (
                  <div className="notice-strip" role="status">
                    <span className="msg">正在新分支里编辑第 {editCtx.round} 轮消息；原会话「{editCtx.originTitle}」不动。</span>
                    <button
                      className="btn-ghost"
                      onClick={() => {
                        const ctx = editCtx;
                        if (ctx === null || activeWorkspaceRef.current !== ctx.workspace) return;
                        const emptyBranch = activeIdRef.current === ctx.forkId
                          && events.length === 0
                          && (sendQueue.current.get(runKey(activeWorkspace, ctx.forkId))?.length ?? 0) === 0;
                        setEditCtx(null);
                        openSession(ctx.originId, ctx.workspace ?? undefined);
                        if (emptyBranch) {
                          setDraftRemap({ from: ctx.forkId, to: ctx.originId, seq: ++draftRemapSeq.current });
                          void window.agent.deleteSession(ctx.forkId, ctx.workspace ?? undefined).then(() => { void refreshSessions(); }, (err: unknown) => {
                            setLastError(`空分支清理失败：${err instanceof Error ? err.message : String(err)}`, ctx.originId);
                          });
                        }
                      }}
                    >回到原会话</button>
                  </div>
                )}
                {activeId !== null && (
                  <QueueDock
                    activeId={activeId} activeWorkspace={activeWorkspace} queue={sendQueue} running={runningActive}
                    queueLoading={queueLoading || deps.sessionLoadError !== null} pendingSend={pendingSend} pendingClarify={pendingClarify} pendingPlan={pendingPlan}
                    queueSaving={deps.queueSaving} queueSaveFailed={deps.queueSaveFailed}
                    setQueueFor={setQueueFor} cancelRunHeal={cancelRunHeal} resumeQueueFor={resumeQueueFor}
                  />
                )}
                {activeId !== null && (
                  <BackgroundCommands key={runKey(activeWorkspace, activeId)} sessionId={activeId} workspace={activeWorkspace ?? undefined} />
                )}
                {activeId !== null && <SessionLoadNotice loading={queueLoading} error={deps.sessionLoadError} onRetry={deps.retrySessionOpen} />}
                <Composer
                  home={showEmpty}
                  desktopMode={navigation.mode}
                  project={showEmpty ? (
                    <WorkbenchEmptyChip
                      chipRef={chipRef}
                      chipOpen={chipOpen}
                      openChipPopover={openChipPopover}
                      projects={projects}
                      activeWorkspace={activeWorkspace}
                      chipQuery={chipQuery}
                      setChipQuery={setChipQuery}
                      chipRecent={chipRecent}
                      chipList={chipList}
                      closeChip={closeChip}
                      setActiveWorkspace={setActiveWorkspace}
                      activeWorkspaceRef={activeWorkspaceRef}
                      touchWorkspace={touchWorkspace}
                      handleAddProject={handleAddProject}
                      setLastError={setLastError}
                      setNewProjectOpen={setNewProjectOpen}
                      handleCloneProject={handleCloneProject}
                    />
                  ) : undefined}
                  projectLabel={activeProjectLabel}
                  onRevealWorkspace={revealWorkspace}
                  branch={emptyData?.branch ?? null}
                  isGitRepo={emptyData?.isGitRepo === true}
                  {...(() => {
                    if (curSession === null || activeWorkspace === null) return {};
                    return {
                      isolated: curSession.isolated === true,
                      onToggleWorktree: () => {
                        if (curSession.isolated === true) setWtDiscard(curSession);
                        else void sessionWorktreeOp("create", curSession);
                      },
                    };
                  })()}
                  skills={skills}
                  commands={commands}
                  disabled={composerLock !== null}
                  {...(composerLock !== null ? { disabledReason: composerLock } : {})}
                  mode={mode}
                  running={runningActive}
                  stopped={stopped}
                  activeId={activeId}
                  providerInfo={providerInfo}
                  pickerValue={pickerValue}
                  usage={usage}
                  events={events}
                  phaseLabel={phaseLabel}
                  phase={phase}
                  steps={steps}
                  runSteps={runSteps}
                  turnStartedAt={turnStartedAt}
                  onOpenActivity={() => { if (inspectorCollapsed) toggleInspector(); setActivity(true); }}
                  {...(chosenCtx !== undefined ? { ctxWindow: chosenCtx } : {})}
                  workspacePath={activeWorkspace}
                  recentRefs={activeId !== null ? recentRefsBySession.current.get(activeId) ?? [] : []}
                  onReferenceAdded={noteRecentRef}
                  promptHistory={promptHistory}
                  onDraftPresence={noteDraft}
                  injectedText={injectedText}
                  injectedTextSeq={injectedTextSeq}
                  draftRemap={draftRemap}
                  {...(draftRestore !== undefined ? { restoreDraft: draftRestore } : {})}
                  onSend={sendWithGoal}
                  onCancel={() => { if (activeId !== null) cancelRunHeal(activeId); }}
                  onPickDirectory={() => window.agent.pickDirectory()}
                  onPickFiles={() => window.agent.pickFiles()}
                  configuredProviders={configuredProviders}
                  onModeChange={(m) => {
                    void window.agent.setSettings({ mode: m }).then(() => {
                      setMode(m);
                      const info = MODE_LABEL[m];
                      setLastNotice(
                        runningActive
                          ? `权限档已切到「${info.label}」（已立即生效）`
                          : `权限档已切到「${info.label}」`,
                      );
                    }).catch((err: unknown) => {
                      setLastError(`权限档保存失败：${err instanceof Error ? err.message : String(err)}`);
                    });
                  }}
                  thinking={composerThinking(activeId, pendingThinking, thinkingBySession.current, activeWorkspace)}
                  onThinkingChange={(level) => {
                    const change = thinkingChangeTarget(activeId, level);
                    if (change === null) return;
                    if (change.kind === "pending") { setPendingThinking(change.level); return; }
                    thinkingBySession.current.set(runKey(activeWorkspace, change.sessionId), change.level);
                    force((n) => n + 1);
                    void saveSessionPrefs(change.sessionId, { thinking: change.level }, activeWorkspace ?? undefined).catch((err: unknown) => {
                      setLastError(`会话思考档保存失败：${err instanceof Error ? err.message : String(err)}`);
                    });
                  }}
                  onModelChange={(registryId) => applySessionModelPick({
                    activeId, activeWorkspace, registryId, selections, force, providerInfo, refreshProviderInfo, setLastError,
                  })}
                  onOpenSettings={() => setSettingsOpen(true)}
                  onOpenPlugins={() => openDestination("plugins")}
                  modelSessionOverride={activeId !== null && selections.current.has(runKey(activeWorkspace, activeId))}
                  onCompact={() => { compactNow(); }}
                  menuSignal={composerMenuSignal}
                  onSuggestNext={onSuggestNext}
                  injectedAttachment={injectedAttachment}
                  injectedElement={injectedElement}
                />
              </div>
              {showEmpty && (
                <>
                  <QuickStarts
                    items={STR.quickStarts.everyday}
                    firstRunSub={null}
                    onPick={(t) => { injectText(t); }}
                  />
                  <div className="empty-tail" aria-hidden="true" />
                </>
              )}
            </main>
          </Panel>
          <WorkbenchInspector
            activity={activity}
            inspectorRef={inspectorRef}
            inspectorDefault={inspectorDefault}
            inspectorCollapsed={inspectorCollapsed}
            setInspectorCollapsed={setInspectorCollapsed}
            overlay={overlay}
            context={{
              project: activeProjectLabel, branch: emptyData?.branch ?? null,
              phase: runningActive ? phaseLabel : null,
              queued: activeId === null || queueLoading ? [] : sendQueue.current.get(runKey(activeWorkspace, activeId)) ?? [],
            }}
            inspectorColRef={inspectorColRef}
            {...(inspectorTriggerRef !== undefined ? { inspectorTriggerRef } : {})}
            {...(closeInspectorAndRestoreFocus !== undefined ? { closeInspectorAndRestoreFocus } : {})}
            paneTabs={paneTabs}
            activeId={activeId}
            events={events}
            jumpToEvent={jumpToEvent}
            openPane={openToolbarPane}
            handleRestoreSnapshot={handleRestoreSnapshot}
            toggleInspector={toggleInspector}
            paneTarget={paneTarget}
            changesFocus={changesFocus}
            activeWorkspace={activeWorkspace}
            fileTarget={fileTarget}
            sessionPreview={sessionPreview}
            setSessionPreview={setSessionPreview}
            openSession={openSession}
            closePane={closePane}
            sendTo={sendTo}
            cancelRunHeal={cancelRunHeal}
            resumeQueueFor={resumeQueueFor}
            attachFromPane={attachFromPane}
            pickSignal={pickSignal}
            handlePickResult={handlePickResult}
            preview={preview}
            workspaceRunning={workspaceRunning}
            browserLinkTarget={browserLinkTarget}
            destination={destination}
            settingsOpen={settingsOpen}
            send={send}
            setPaneTabs={setPaneTabs}
            setActivity={setActivity}
            onInvokePlugin={fillPluginCommand}
            isGitRepo={emptyData?.isGitRepo === true}
            isolated={curSession?.isolated === true}
            onOpenDestination={openDestination}
            onOpenSettingsSection={(section) => { setSettingsSection(section); setSettingsOpen(true); }}
            onOpenChangesFile={(path, snapshotId) => {
              changesFocusSeq.current += 1;
              const round = deliveryTrailItems.find((it) => it.delivery.files.some((f) => f.path === path))?.delivery.round
                ?? deliveryTrailItems[deliveryTrailItems.length - 1]?.delivery.round ?? 1;
              setChangesFocus({
                round, path,
                ...(snapshotId !== undefined ? { snapshotId } : {}),
                seq: changesFocusSeq.current,
              });
              openToolbarPane("changes");
            }}
          />
        </Group>
        </DestinationWorkspace>
      </div>
      <WorkbenchModals
        viewToast={viewToast}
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
        commands={commands}
        injectText={injectText}
        activeId={activeId}
        startBarRename={startBarRename}
        requestArchiveSession={requestArchiveSession}
        requestDeleteSession={requestDeleteSession}
        logTarget={logTarget}
        setLogTarget={setLogTarget}
        settingsOpen={settingsOpen}
        onboarded={onboarded}
        finishOnboarding={finishOnboarding}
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
      {shareOpen && <ShareDialog onClose={() => { setShareOpen(false); }} />}
    </div>
  );
}
