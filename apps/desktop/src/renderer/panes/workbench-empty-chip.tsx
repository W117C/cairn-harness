// 首页项目选择 chip（2026-12-18 从 workbench-empty.tsx 拆出）。
// 位置从「问候语下方」挪到「输入卡下方」——对照 Claude 桌面端：Project or folder 在输入框下，
// 不和 hero 争视觉重心。弹层逻辑、命名一致性、键盘导航原样保留。
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { Check, ChevronDown, Folder, SquarePen } from "lucide-react";
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import { AddProjectMenu } from "../components/AddProjectMenu";
import { Popover } from "../components/Popover";
import { menuNavIndex } from "../components/popover-keys";
import { STR } from "../strings";

export interface WorkbenchEmptyChipProps {
  chipRef: MutableRefObject<HTMLDivElement | null>;
  chipOpen: boolean;
  openChipPopover: () => void;
  projects: ProjectRecord[];
  activeWorkspace: string | null;
  chipQuery: string;
  setChipQuery: Dispatch<SetStateAction<string>>;
  chipRecent: ProjectRecord[] | null;
  chipList: ProjectRecord[];
  closeChip: () => void;
  setActiveWorkspace: Dispatch<SetStateAction<string | null>>;
  activeWorkspaceRef: MutableRefObject<string | null>;
  touchWorkspace: (path: string | null) => void;
  handleAddProject: (path: string) => Promise<void>;
  setLastError: (message: string, sessionId?: string | undefined) => void;
  setNewProjectOpen: Dispatch<SetStateAction<boolean>>;
  handleCloneProject: (url: string, parentDir: string) => Promise<void>;
}

export function WorkbenchEmptyChip(props: WorkbenchEmptyChipProps): React.JSX.Element {
  const {
    chipRef,
    chipOpen,
    openChipPopover,
    projects,
    activeWorkspace,
    chipQuery,
    setChipQuery,
    chipRecent,
    chipList,
    closeChip,
    setActiveWorkspace,
    activeWorkspaceRef,
    touchWorkspace,
    handleAddProject,
    setLastError,
    setNewProjectOpen,
    handleCloneProject,
  } = props;

  return (
      <div className="empty-chip-row" ref={chipRef}>
        <button
          className="empty-chip"
          aria-haspopup="true"
          aria-expanded={chipOpen}
          title={STR.empty.pickProject}
          onClick={openChipPopover}
        >
          <Folder size={13} aria-hidden="true" />
          <span>{activeWorkspace !== null
            ? (projects.find((p) => p.path === activeWorkspace)?.name ?? activeWorkspace.slice(activeWorkspace.lastIndexOf("/") + 1))
            : STR.empty.pickProject}</span>
          <ChevronDown size={11} aria-hidden="true" className="chip-caret" />
        </button>
        <Popover
          open={chipOpen}
          up
          className="chip-pop"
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
            {chipQuery.trim() === "" && (
              <>
                <div className="pop-label">{STR.empty.recent}</div>
                <button
                  type="button"
                  className={"menu-item" + (activeWorkspace === null ? " on" : "")}
                  onClick={() => {
                    closeChip();
                    setActiveWorkspace(null);
                    activeWorkspaceRef.current = null;
                    touchWorkspace(null);
                  }}
                >
                  <span className="mi-ico" aria-hidden="true"><SquarePen size={14} /></span>
                  <span>{STR.empty.startFromScratch}</span>
                  {activeWorkspace === null && <Check size={14} className="mi-check" aria-hidden="true" />}
                </button>
              </>
            )}
            {chipRecent === null && <div className="menu-note">{STR.common.loading}</div>}
            {chipRecent !== null && chipList.length === 0 && (
              <div className="menu-note">{projects.length === 0 ? STR.empty.pickProject : STR.empty.noProjectMatch}</div>
            )}
            {chipList.map((p) => {
              const registered = projects.some((x) => x.path === p.path);
              return (
                <button
                  type="button"
                  key={p.id}
                  className={"menu-item" + (p.path === activeWorkspace ? " on" : "")}
                  title={p.path}
                  onClick={() => {
                    closeChip();
                    if (registered) {
                      setActiveWorkspace(p.path);
                      activeWorkspaceRef.current = p.path;
                      touchWorkspace(p.path);
                    } else {
                      void handleAddProject(p.path).then(() => {
                        setActiveWorkspace(p.path);
                        activeWorkspaceRef.current = p.path;
                        touchWorkspace(p.path);
                      }).catch((err: unknown) => { setLastError(`添加项目失败：${err instanceof Error ? err.message : String(err)}`); });
                    }
                  }}
                >
                  <span className="mi-ico" aria-hidden="true"><Folder size={14} /></span>
                  <span>{p.name || p.path.slice(p.path.lastIndexOf("/") + 1)}</span>
                  {p.path === activeWorkspace && <Check size={14} className="mi-check" aria-hidden="true" />}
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
  );
}
