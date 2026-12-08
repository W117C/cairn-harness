import { ChevronRight, Folder, MoreHorizontal, Plus } from "lucide-react";
import type { ReactNode } from "react";
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { isCompositionEnter } from "../ime";
import { withKeys } from "../shortcuts";
import {
  OTHER_WORKSPACE,
  workspaceLabel,
  type SessionSection,
  type TimeBucket,
  type WorkspaceGroup,
  type WorkspaceSession,
} from "../sessions-view";
import { runKey } from "../state/session-identity";
import { useStrings } from "../state/locale";

export type ProjectWithMissing = ProjectRecord & { missing?: boolean };

type CappedSection = { sec: SessionSection; rows: readonly WorkspaceSession[]; hidden: number };

export interface SidebarProjectGroupProps {
  group: WorkspaceGroup;
  project: ProjectWithMissing | null;
  activeWorkspace: string | null;
  showWorkspaceHeading: boolean;
  isCollapsed: boolean;
  searchOpen: boolean;
  collapsed: ReadonlySet<string>;
  showAllRows: ReadonlySet<string>;
  capMode: "group" | "bucket" | null;
  groupRowLimit: number;
  sections: readonly SessionSection[];
  capped: { sections: CappedSection[]; hidden: number };
  running: ReadonlySet<string>;
  waitingIds: ReadonlySet<string>;
  renamingProject: { id: string; value: string } | null;
  onRenamingProjectChange: (next: { id: string; value: string } | null) => void;
  onRenameProject: (project: ProjectRecord, nextName: string) => void;
  onToggleGroup: (key: string) => void;
  onOpenCtxMenu: (ctx: { x: number; y: number; project: ProjectRecord }) => void;
  onNewThreadInProject: (projectPath: string) => void;
  rowFor: (session: WorkspaceSession) => ReactNode;
  moreRowsFor: (capKey: string, hidden: number) => ReactNode;
  bucketLabel: Record<TimeBucket, string>;
}

/** 侧栏单个项目分组（Codex 风格：文件夹标题 + hover `+` 直接新建线程 + 时间桶线程列表）。 */
export function SidebarProjectGroup(props: SidebarProjectGroupProps): React.JSX.Element {
  const STR = useStrings();
  const { group: g, project, isCollapsed, searchOpen, collapsed, showAllRows, capMode, groupRowLimit } = props;
  const key = g.workspace === OTHER_WORKSPACE ? "\u0000temp" : g.workspace;
  const isTemp = project === null;
  const activeGroup = !isTemp && g.workspace === props.activeWorkspace;
  const busyDot = g.sessions.some((s) => {
    const rk = runKey(s.workspace ?? g.workspace, s.id);
    return props.running.has(rk) || props.waitingIds.has(rk);
  });
  const sectionKeyOf = (sec: SessionSection): string => (sec.kind === "time" ? `${key}#${sec.bucket}` : `${key}#pinned`);
  const groupRowCount = props.sections.reduce((n, sec) => n + sec.sessions.length, 0);
  const groupMore = capMode === "group" && (props.capped.hidden > 0 || (showAllRows.has(key) && groupRowCount > groupRowLimit));
  const isRenaming = props.renamingProject !== null && project !== null && props.renamingProject.id === project.id;

  return (
    <div className="group" data-active={activeGroup} data-collapsed={isCollapsed} data-sentinel={isTemp}>
      {props.showWorkspaceHeading && (
        <div
          className="group-head"
          title={isTemp ? undefined : g.workspace}
          onContextMenu={project === null ? undefined : (e) => {
            e.preventDefault();
            props.onOpenCtxMenu({ x: e.clientX, y: e.clientY, project });
          }}
        >
          <button
            className="group-toggle"
            aria-expanded={!isCollapsed}
            title={STR.sidebar.collapseTip}
            onClick={() => props.onToggleGroup(key)}
          >
            {!isTemp && <Folder size={13} className="g-folder" aria-hidden="true" />}
            {isRenaming && project !== null ? (
              <input
                className="s-rename"
                autoFocus
                value={props.renamingProject!.value}
                aria-label={STR.projectRename.label}
                onClick={(e) => { e.stopPropagation(); }}
                onChange={(e) => { props.onRenamingProjectChange({ id: project.id, value: e.target.value }); }}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter" && !isCompositionEnter(e, null)) {
                    e.preventDefault();
                    const v = props.renamingProject!.value.trim();
                    if (v !== "" && v !== project.name) props.onRenameProject(project, v);
                    props.onRenamingProjectChange(null);
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    props.onRenamingProjectChange(null);
                  }
                }}
                onBlur={() => {
                  const v = props.renamingProject!.value.trim();
                  if (v !== "" && project !== null && v !== project.name) props.onRenameProject(project, v);
                  props.onRenamingProjectChange(null);
                }}
              />
            ) : (
              <span className="g-name">{isTemp ? STR.sidebar.tempChats : (project?.name ?? workspaceLabel(g.workspace))}</span>
            )}
            {project?.missing === true && (
              <span className="g-missing" title={STR.sidebar.missingBadgeTip}>
                {STR.sidebar.missingBadge}
              </span>
            )}
            {busyDot && <span className="g-dot" aria-hidden="true" title={STR.sidebar.projectDotTip} />}
          </button>
          <span className="g-chev" aria-hidden="true">
            <ChevronRight size={11} />
          </span>
          {project !== null && (
            <div className="g-actions">
              <button
                className="g-more"
                aria-label={STR.sidebar.projectMoreTip}
                title={STR.sidebar.projectMoreTip}
                onClick={(e) => { e.stopPropagation(); props.onOpenCtxMenu({ x: e.clientX, y: e.clientY + 8, project }); }}
              >
                <MoreHorizontal size={13} />
              </button>
              <button
                className="g-new"
                title={withKeys(STR.sidebar.newTaskTip, "new-session")}
                aria-label={STR.sidebar.newTask}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onNewThreadInProject(project.path);
                }}
              >
                <Plus size={12} />
              </button>
            </div>
          )}
        </div>
      )}
      <div className="group-body">
        <div className="group-body-inner">
          {props.capped.sections.map(({ sec, rows, hidden }) => {
            const bucketKey = sec.kind === "time" ? `${key}#${sec.bucket}` : null;
            const bucketCollapsed = bucketKey !== null && !searchOpen && collapsed.has(bucketKey);
            const sectionKey = sectionKeyOf(sec);
            const sectionMore = capMode === "bucket"
              && (hidden > 0 || (showAllRows.has(sectionKey) && sec.sessions.length > groupRowLimit));
            return (
              <div key={sec.kind === "pinned" ? "pinned" : sec.bucket} className="sess-section">
                {sec.kind === "time" && (
                  <button
                    className="s-bucket"
                    aria-expanded={!bucketCollapsed}
                    title={STR.sidebar.collapseTip}
                    onClick={() => { if (bucketKey !== null) props.onToggleGroup(bucketKey); }}
                  >
                    <span>{props.bucketLabel[sec.bucket]}</span>
                    {bucketCollapsed && <span className="s-bucket-count">{sec.sessions.length}</span>}
                    <ChevronRight size={10} className="s-bucket-chev" aria-hidden="true" />
                  </button>
                )}
                {!bucketCollapsed && rows.map((s) => props.rowFor(s))}
                {!bucketCollapsed && sectionMore && props.moreRowsFor(sectionKey, hidden)}
              </div>
            );
          })}
          {groupMore && props.moreRowsFor(key, props.capped.hidden)}
        </div>
      </div>
    </div>
  );
}
