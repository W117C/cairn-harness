import { isCompositionEnter } from "../ime";
import type { Dispatch,MutableRefObject,SetStateAction } from 'react';
// renderAppToolbar: extracted without changing event or callback behavior.
import { Folder,List } from "lucide-react";
import type { GoalTrace } from "../../../../../src/agent/goal-trace";
import { GoalChip } from "../components/GoalChip";
import { commitHeaderRename } from "../components/SessionHeader";
import { WorkbenchTools } from "../components/WorkbenchTools";
import { type PaneKind } from "../components/panes";
import { dismissedGoalAt, dismissedGoalKey, writeDismissedGoals } from "../goal-dismiss";
import { WorkStatusPill } from "../components/WorkStatusPanel";
import type { TodoProjection } from "../derived/todo";
import type { WorkspaceSession } from "../sessions-view";
import { getStrings } from "../state/locale";
import type { StringCatalog } from "../strings";
import type { SessionSurfaceMode } from "../../../../../src/surface-mode";
import { runKey } from "../state/session-identity";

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
  /** demo provider：标题栏常驻「演示模式」小胶囊，点开模型设置。 */
  demo?: boolean;
  onOpenProviderSettings?: () => void;
  /** 工作状态面板（2026-11-04 截图右上角）：运行读数 + todo_write 清单。 */
  running?: boolean;
  phaseLabel?: string;
  elapsedSec?: number;
  runSteps?: number;
  todos?: TodoProjection | null;
  /** 会话表面模式；Code 才展示开发者工具。 */
  surfaceMode?: SessionSurfaceMode;
  /** 活动文案目录；WorkbenchView 订阅 locale 后传入，测试缺省取当前 runtime。 */
  strings?: StringCatalog;
}

export function renderAppToolbar(deps: AppToolbarProps) {
  const STR = deps.strings ?? getStrings();
  const { settingsOpen, activeId, activeWorkspace, activeProjectLabel, barRenaming, setBarRenaming, sessions, renameSessionById, sessionTitle, goalTrace, dismissedGoals, goalAct, activeIdRef, activeWorkspaceRef, setDismissedGoals, outlineTurns, outlineOpen, setOutlineOpen, paneTabs, onOpenPane, inspectorOpen, onToggleInspector, fileCount, pluginSidebarOpen, togglePluginSidebar, focusMode, toggleFocusMode, demo, onOpenProviderSettings, surfaceMode } = deps;
  // 第 1156 页：重命名提交/失焦共用同一原始标题，别在两次事件里各 find 一遍会话表。
  const renameOriginalTitle = barRenaming === null ? "" : sessions.find((s) => s.id === barRenaming.id)?.title ?? "";
  const toolbarContext = !settingsOpen && activeId !== null && activeWorkspace !== null && activeProjectLabel !== null ? (
    <span className="tb-workspace" title={activeWorkspace} aria-label={STR.sessionHeader.workspaceAria.replace("{workspace}", STR.composer.workspaceAria).replace("{label}", activeProjectLabel)}>
      <Folder size={12} aria-hidden="true" />
      <span className="tb-workspace-name">{activeProjectLabel}</span>
    </span>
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
        <button className="tb-title" title={STR.sessionHeader.renameHint.replace("{title}", sessionTitle)} aria-keyshortcuts="F2" onClick={() => { if (activeId !== null) setBarRenaming({ id: activeId, text: sessionTitle }); }}>
          {sessionTitle}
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

  // 右组：对话目录按内容出现，改动直达，其余工具按需打开；窄窗保留文字入口。
  const toolbarRight = !settingsOpen && (
    <>
      {demo === true && (
        <button
          className="tb-demo"
          title={STR.demoBanner.tip}
          aria-label={STR.demoBanner.tip}
          onClick={onOpenProviderSettings}
        >
          <span className="tb-demo-dot" aria-hidden="true" />
          {STR.demoBanner.chip}
        </button>
      )}
      {activeId !== null && (
        <div className="tb-cluster">
          {/* 对话目录（v7.2 长对话导航）：2026-10-17 从流内浮片迁入会话条
              （真机目验：absolute 浮片压住第一条工具行）。批 129 起随会话条并入工具栏。 */}
          {outlineTurns.length >= 2 && (
            <button
              className="tb-btn"
              aria-label={STR.sessionHeader.outlineAria}
              aria-expanded={outlineOpen}
              title={STR.sessionHeader.outlineTitle}
              data-on={outlineOpen}
              onClick={() => setOutlineOpen((v) => !v)}
            >
              <List size={13} />
            </button>
          )}
        </div>
      )}
      <WorkbenchTools
        hasSession={activeId !== null}
        showCodeTools={surfaceMode === "code"}
        paneTabs={paneTabs}
        fileCount={fileCount}
        inspectorOpen={inspectorOpen}
        pluginSidebarOpen={pluginSidebarOpen}
        focusMode={focusMode}
        onOpenPane={onOpenPane}
        onToggleInspector={onToggleInspector}
        onTogglePluginSidebar={togglePluginSidebar}
        onToggleFocusMode={toggleFocusMode}
      />
    </>
  );


  return { toolbarContext, toolbarCenter, toolbarAside, toolbarRight };
}
