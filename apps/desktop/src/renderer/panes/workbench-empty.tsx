import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { Check, ChevronDown, Folder, GitBranch } from "lucide-react";
import type { ProjectDiagnosis, ProjectRecord } from "../../../../../src/main/ipc-protocol";
import type { SectionId } from "../app-controls";
import { AddProjectMenu } from "../components/AddProjectMenu";
import { CairnMark } from "../components/CairnMark";
import { ErrorStrip } from "../components/ErrorStrip";
import { ImportDiagnosisCard } from "../components/ImportDiagnosisCard";
import { NoticeStrip } from "../components/NoticeStrip";
import { Popover } from "../components/Popover";
import { ProviderBanner } from "../components/ProviderBanner";
import { menuNavIndex } from "../components/popover-keys";
import { STR } from "../strings";
import type { SurfaceError } from "../surface-error";
import type { EmptySurface } from "./workbench-types";

export interface WorkbenchEmptySurfaceProps {
  greeting: string;
  lastError: string | SurfaceError | null;
  clearLastError: () => void;
  activeId: string | null;
  setLogTarget: Dispatch<SetStateAction<string | null>>;
  lastNotice: string | null;
  clearLastNotice: () => void;
  providerOk: boolean | null;
  setSettingsSection: Dispatch<SetStateAction<SectionId | undefined>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  importDiagnosis: { name: string; diagnosis: ProjectDiagnosis } | null;
  setImportDiagnosis: Dispatch<SetStateAction<{ name: string; diagnosis: ProjectDiagnosis } | null>>;
  chipRef: MutableRefObject<HTMLDivElement | null>;
  chipOpen: boolean;
  openChipPopover: () => void;
  projects: ProjectRecord[];
  activeWorkspace: string | null;
  emptyData: EmptySurface | null;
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

export function WorkbenchEmptySurface(props: WorkbenchEmptySurfaceProps): React.JSX.Element {
  const {
    greeting,
    lastError,
    clearLastError,
    activeId,
    setLogTarget,
    lastNotice,
    clearLastNotice,
    providerOk,
    setSettingsSection,
    setSettingsOpen,
    importDiagnosis,
    setImportDiagnosis,
    chipRef,
    chipOpen,
    openChipPopover,
    projects,
    activeWorkspace,
    emptyData,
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
    <div className="zone-stream">
      <div>
        {lastError !== null && (
          <ErrorStrip
            message={lastError}
            onDismiss={clearLastError}
            {...(activeId !== null ? { onViewLog: () => { setLogTarget(activeId); } } : {})}
          />
        )}
        {lastNotice !== null && <NoticeStrip message={lastNotice} onDismiss={clearLastNotice} />}
        {providerOk === false && (
          <ProviderBanner onOpenSettings={() => { setSettingsSection("provider"); setSettingsOpen(true); }} />
        )}
        {importDiagnosis !== null && (
          <ImportDiagnosisCard
            name={importDiagnosis.name}
            diagnosis={importDiagnosis.diagnosis}
            onDismiss={() => { setImportDiagnosis(null); }}
          />
        )}
      </div>
      <div className="empty" {...(chipOpen ? { "data-picking": "true" } : {})}>
        <h1 className="empty-greet" data-dsh-claude-part="hero-headline" data-dsh-claude-holds="hero-mark">
          <CairnMark className="empty-greet-mark" />
          <span><span className="empty-greet-period">{greeting}，</span>{STR.empty.greetingAsk}</span>
        </h1>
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
            {emptyData !== null && emptyData.branch !== null && emptyData.branch !== "" && (
              <>
                <span className="chip-sep" aria-hidden="true">·</span>
                <GitBranch size={11} aria-hidden="true" />
                <span>{emptyData.branch}</span>
              </>
            )}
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
              {chipRecent === null && <div className="menu-note">{STR.common.loading}</div>}
              {chipRecent !== null && chipList.length === 0 && (
                <div className="menu-note">{projects.length === 0 ? STR.empty.pickProject : STR.empty.noProjectMatch}</div>
              )}
              {chipList.map((p) => {
                const registered = projects.some((x) => x.path === p.path);
                return (
                  <button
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
      </div>
    </div>
  );
}
