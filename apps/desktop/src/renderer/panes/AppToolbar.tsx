import { isCompositionEnter } from "../ime";
import type { Dispatch,MutableRefObject,ReactNode,SetStateAction } from 'react';
// renderAppToolbar: extracted without changing event or callback behavior.
import type { GoalTrace } from "../../../../../src/agent/goal-trace";
import { GoalChip } from "../components/GoalChip";
import { commitHeaderRename } from "../components/SessionHeader";
import { HeaderQuickActions } from "../components/HeaderQuickActions";
import type { RightPaneTab } from "../derived/context-pane";
import { WorkbenchTools } from "../components/WorkbenchTools";
import { type PaneKind } from "../components/panes";
import { dismissedGoalAt, dismissedGoalKey, writeDismissedGoals } from "../goal-dismiss";
import { WorkStatusPill } from "../components/WorkStatusPanel";
import type { TodoProjection } from "../derived/todo";
import { isPlaceholderSessionTitle, type WorkspaceSession } from "../sessions-view";
import { getStrings } from "../state/locale";
import type { StringCatalog } from "../strings";
import { runKey } from "../state/session-identity";
import { ModeDot } from "../components/PermissionMenu";
import { ProjectPicker } from "../components/ProjectPicker";
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { permissionModeLabels } from "../permission-labels";
import type { PermissionMode } from "../../../../../src/permissions/modes";

interface AppToolbarProps {
  settingsOpen: boolean;
  activeId: string | null;
  activeWorkspace: string | null;
  activeProjectLabel: string | null;
  barRenaming: { id: string; text: string; } | null;
  setBarRenaming: Dispatch<SetStateAction<{ id: string; text: string; } | null>>;
  sessions: WorkspaceSession[];
  renameSessionById: (id: string, name: string, workspace?: string) => Promise<void>;
  sessionTitle: string;
  goalTrace: GoalTrace | null;
  dismissedGoals: Map<string, number>;
  goalAct: (req: { pause?: boolean | undefined; resume?: boolean | undefined; clear?: boolean | undefined; }) => void;
  activeIdRef: MutableRefObject<string | null>;
  activeWorkspaceRef: MutableRefObject<string | null>;
  setDismissedGoals: Dispatch<SetStateAction<Map<string, number>>>;
  outlineTurns: { round: number; text: string; }[];
  outlineOpen: boolean;
  setOutlineOpen: Dispatch<SetStateAction<boolean>>;
  paneTabs: PaneKind[];
  onOpenPane: (kind: PaneKind) => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  fileCount: number;
  pluginSidebarOpen: boolean;
  togglePluginSidebar: () => void;
  focusMode: boolean;
  toggleFocusMode: () => void;
  /** 演示状态（2026-12-03 业主 E 条）：**标题栏不再画胶囊**，只由输入框的模型胶囊体现。
   *  这里仍接收这两个字段：调用方（WorkbenchView）按 providerInfo 计算它们，
   *  留着是为了不让「谁是演示」出现第二处判据——将来若有别处要用，不必重新推导。 */
  demo?: boolean;
  onOpenProviderSettings?: () => void;
  /** 工作状态面板（2026-11-04 截图右上角）：运行读数 + todo_write 清单。 */
  running?: boolean;
  phaseLabel?: string;
  elapsedSec?: number;
  runSteps?: number;
  todos?: TodoProjection | null;
  /** 活动文案目录；WorkbenchView 订阅 locale 后传入，测试缺省取当前 runtime。 */
  strings?: StringCatalog;
  /** 生效档与默认档（顶栏偏离标识用）。偏离布尔由 workbench 算好传入，不在这里再算一遍。 */
  effectiveMode?: PermissionMode;
  defaultMode?: PermissionMode;
  permissionDeviates?: boolean;
  onOpenPermissionMenu?: () => void;
  /** 顶栏项目下拉（2026-12-06 第二批第 1 项）。开合状态归 WorkbenchView（本文件是纯函数，不能用 hook）。 */
  projects?: readonly ProjectRecord[];
  recentProjects?: readonly ProjectRecord[];
  onSelectProject?: (project: ProjectRecord | null) => void;
  onOpenProjectBrowser?: (anchor: HTMLButtonElement) => void;
  projectMenuOpen?: boolean;
  onToggleProjectMenu?: () => void;
  onCloseProjectMenu?: () => void;
  /** 工作树动作（第二批第 2 项：扳手移除后并入本下拉）。 */
  worktreeFooter?: ReactNode;
  /** 工具菜单受控开合（验收小修 1）：与项目下拉/Composer 层互斥的同一槽。 */
  toolsOpen?: boolean;
  onToolsOpenChange?: (next: boolean) => void;
  /** 顶栏高频直达开关（Codex 风格：改动 / 终端抽屉 / 文件 / 浏览器）。 */
  terminalOpen?: boolean;
  onToggleTerminal?: () => void;
  activeRightTab?: RightPaneTab;
  onOpenRightTab?: (tab: "changes" | "files" | "browser") => void;
  onOpenDetails?: () => void;
  onStartRename?: () => void;
  onPinSession?: (pinned: boolean) => void;
  onForkSession?: (session: WorkspaceSession) => void;
  onArchiveSession?: (session: WorkspaceSession, archived: boolean) => void;
  onOpenLog?: (id: string) => void;
  onDeleteSession?: (session: WorkspaceSession) => void;
}

export function renderAppToolbar(deps: AppToolbarProps) {
  const STR = deps.strings ?? getStrings();
  const { settingsOpen, activeId, activeWorkspace, activeProjectLabel, barRenaming, setBarRenaming, sessions, renameSessionById, sessionTitle, goalTrace, dismissedGoals, goalAct, activeIdRef, activeWorkspaceRef, setDismissedGoals, outlineTurns, outlineOpen, setOutlineOpen, paneTabs, onOpenPane, inspectorOpen, onToggleInspector, fileCount, pluginSidebarOpen, togglePluginSidebar, focusMode, toggleFocusMode } = deps;
  // 第 1156 页：重命名提交/失焦共用同一原始标题，别在两次事件里各 find 一遍会话表。
  const currentSession = activeId === null ? undefined : sessions.find((x) => x.id === activeId && (activeWorkspace === null || x.workspace === activeWorkspace));
  const renameOriginalTitle = barRenaming === null ? "" : sessions.find((s) => s.id === barRenaming.id)?.title ?? "";
  // 重命名输入框的初值（2026-12-03 任务 B）：占位名不进输入框——否则用户一按 F2 就先得删掉
  // 「会话 2026-12-02 22:06:27 #1」。空串提交会被 commitHeaderRename 当作「没改」。
  const renameStartText = (): string => {
    return currentSession !== undefined && isPlaceholderSessionTitle(currentSession.id, currentSession.title) ? "" : sessionTitle;
  };
  // 2026-12-06（第二批第 1 项）：顶栏项目芯片从**只读 span** 升级为下拉。
  // 改前同一个「任务在哪个项目里跑」的事实，底栏能选、顶栏只能看。
  // 现在两处共用 ProjectPicker；菜单内容与选中判据只有一份。
  // 进入任务后项目芯片**只放顶栏**（Composer 那边 activeId !== null 就不渲染）。
  const toolbarContext = !settingsOpen && activeId !== null && activeProjectLabel !== null && deps.onSelectProject !== undefined ? (
    <ProjectPicker
      variant="header"
      label={activeProjectLabel}
      activePath={activeWorkspace}
      {...(deps.projects !== undefined ? { projects: deps.projects } : {})}
      {...(deps.recentProjects !== undefined ? { recent: deps.recentProjects } : {})}
      onSelect={deps.onSelectProject}
      open={deps.projectMenuOpen === true}
      onToggle={() => { deps.onToggleProjectMenu?.(); }}
      onClose={() => { deps.onCloseProjectMenu?.(); }}
      {...(deps.onOpenProjectBrowser !== undefined ? { onOpenBrowser: deps.onOpenProjectBrowser } : {})}
      {...(deps.worktreeFooter !== undefined ? { footer: deps.worktreeFooter } : {})}
    />
  ) : null;

  // 官方左标题区：首页标题由 SessionHeader 单点渲染；已有会话沿用原重命名状态与行为。
  const toolbarCenter = activeId === null ? null : (
    <>
      {/* 会话名可点重命名（蓝本 §2.1「点工具栏会话名可重命名」）：Enter/失焦提交，Esc 取消。 */}
      {barRenaming !== null ? (
        <input
          className="tb-rename"
          autoFocus
          value={barRenaming.text}
          aria-label={STR.sessionHeader.renameAria}
          onFocus={(e) => {
            // 业主四图批：开态从串首读起——全选（键入即替换整名）并回卷视口到串首
            // （长标题此前停在串尾，只露中段碎片）。rAF 让浏览器先完成首次滚动再回卷。
            const el = e.target;
            el.select();
            requestAnimationFrame(() => { el.scrollLeft = 0; });
          }}
          onChange={(e) => setBarRenaming({ ...barRenaming, text: e.target.value })}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !isCompositionEnter(e, null)) {
              e.preventDefault();
              // 提交给**绑定的那条会话**（不是 activeId）：会话切换过也不能改名改到别人头上。
              commitHeaderRename({
                id: barRenaming.id,
                text: barRenaming.text,
                originalTitle: renameOriginalTitle,
                onRename: renameSessionById,
                onDone: () => setBarRenaming(null),
              });
            } else if (e.key === "Escape") {
              e.preventDefault();
              setBarRenaming(null);
            }
          }}
          onBlur={() => {
            commitHeaderRename({
              id: barRenaming.id,
              text: barRenaming.text,
              originalTitle: renameOriginalTitle,
              onRename: renameSessionById,
              onDone: () => setBarRenaming(null),
            });
          }}
        />
      ) : (
        <button className="tb-title" title={STR.sessionHeader.renameHint.replace("{title}", sessionTitle)} aria-keyshortcuts="F2" onClick={() => { if (activeId !== null) setBarRenaming({ id: activeId, text: renameStartText() }); }}>
          {sessionTitle}
        </button>
      )}
      {/* 偏离标识（2026-12-06 业主）：生效档 ≠ 默认档时才出现。
          相等时不渲染——常驻一枚「当前档」会把底栏芯片已经说过的事再说一遍。
          点它直接开底栏权限菜单（与 ⌘⇧M 同一个入口）。 */}
      {deps.permissionDeviates === true && deps.effectiveMode !== undefined && (
        <button
          type="button"
          className="tb-perm-flag"
          data-perm-flag="true"
          title={STR.permissionMenu.deviationTip
            .replace("{mode}", permissionModeLabels(STR)[deps.effectiveMode].label)
            .replace("{default}", permissionModeLabels(STR)[deps.defaultMode ?? deps.effectiveMode].label)}
          onClick={deps.onOpenPermissionMenu}
        >
          <ModeDot mode={deps.effectiveMode} />
          <span>{permissionModeLabels(STR)[deps.effectiveMode].label}</span>
        </button>
      )}
    </>
  );

  // Cairn 私有状态收进 SessionHeader 的详情弹层，不占永久 pill。
  const goalVisible = goalTrace !== null && (goalTrace.stopped === null || dismissedGoalAt(dismissedGoals, activeWorkspace, activeId) !== goalTrace.at);
  const workVisible = deps.running === true || deps.todos !== null && deps.todos !== undefined;
  const toolbarAside = activeId !== null && (goalVisible || workVisible) ? (
    <>
      {goalVisible && (
        <GoalChip
          trace={goalTrace}
          onPause={() => { goalAct({ pause: true }); }}
          onResume={() => { goalAct({ resume: true }); }}
          onClear={() => { goalAct({ clear: true }); }}
          onDismiss={() => {
            const sid = activeIdRef.current;
            if (sid === null) return;
            const ws = activeWorkspaceRef.current;
            setDismissedGoals((prev) => {
              const next = new Map(prev).set(dismissedGoalKey(ws, sid), goalTrace.at);
              writeDismissedGoals(next);
              return next;
            });
          }}
        />
      )}
      {workVisible && (
        <WorkStatusPill
          key={runKey(activeWorkspace, activeId)}
          embedded
          running={deps.running === true}
          phaseLabel={deps.phaseLabel ?? ""}
          elapsedSec={deps.elapsedSec ?? 0}
          steps={deps.runSteps ?? 0}
          todos={deps.todos ?? null}
        />
      )}
    </>
  ) : null;

  const toolbarRight = !settingsOpen && (
    <HeaderQuickActions
      hasSession={activeId !== null}
      fileCount={fileCount}
      activeRightTab={deps.activeRightTab ?? null}
      inspectorOpen={inspectorOpen}
      terminalOpen={deps.terminalOpen === true}
      outlineTurnsCount={outlineTurns.length}
      outlineOpen={outlineOpen}
      onToggleOutline={() => setOutlineOpen((v) => !v)}
      onOpenRightTab={(tab) => {
        if (deps.onOpenRightTab !== undefined) deps.onOpenRightTab(tab);
        else onOpenPane(tab === "files" ? "file" : tab);
      }}
      onToggleTerminal={() => {
        if (deps.onToggleTerminal !== undefined) deps.onToggleTerminal();
        else onOpenPane("terminal");
      }}
      onToggleInspector={onToggleInspector}
      moreMenu={(
        <WorkbenchTools
          open={deps.toolsOpen}
          onOpenChange={deps.onToolsOpenChange}
          hasSession={activeId !== null}
          paneTabs={paneTabs}
          fileCount={fileCount}
          inspectorOpen={inspectorOpen}
          pluginSidebarOpen={pluginSidebarOpen}
          focusMode={focusMode}
          isPinned={currentSession?.pinned === true}
          isArchived={currentSession?.archived === true}
          onOpenPane={onOpenPane}
          onToggleInspector={onToggleInspector}
          onTogglePluginSidebar={togglePluginSidebar}
          onToggleFocusMode={toggleFocusMode}
          {...(deps.onOpenDetails !== undefined ? { onOpenDetails: deps.onOpenDetails } : {})}
          {...(deps.onStartRename !== undefined ? { onRenameSession: deps.onStartRename } : {})}
          {...(deps.onPinSession !== undefined ? { onPinSession: () => { deps.onPinSession?.(currentSession?.pinned !== true); } } : {})}
          {...(currentSession !== undefined && deps.onArchiveSession !== undefined ? { onArchiveSession: () => { deps.onArchiveSession?.(currentSession, currentSession.archived !== true); } } : {})}
          {...(currentSession !== undefined && deps.onForkSession !== undefined ? { onForkSession: () => { deps.onForkSession?.(currentSession); } } : {})}
          {...(activeId !== null && deps.onOpenLog !== undefined ? { onOpenLog: () => { deps.onOpenLog?.(activeId); } } : {})}
          {...(currentSession !== undefined && deps.onDeleteSession !== undefined ? { onDeleteSession: () => { deps.onDeleteSession?.(currentSession); } } : {})}
        />
      )}
    />
  );


  return { toolbarContext, toolbarCenter, toolbarAside, toolbarRight };
}
