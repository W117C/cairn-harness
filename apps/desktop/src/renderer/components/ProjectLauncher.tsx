import { Check, ChevronDown, Folder, Monitor, Zap } from "lucide-react";
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import type { SessionSurfaceMode } from "../../../../../src/surface-mode";
import { getStrings } from "../state/locale";
import "./project-launcher.css";

export interface ProjectLauncherProps {
  projects: readonly ProjectRecord[];
  activeWorkspace: string | null;
  autoMode: boolean;
  surfaceMode: SessionSurfaceMode;
  onPickProject: (project: ProjectRecord) => void;
  onToggleAuto: () => void;
  onOpenProjectPicker: () => void;
  onPickerTrigger?: (trigger: HTMLButtonElement) => void;
  pickerTriggerRef?: React.Ref<HTMLButtonElement>;
  pickerOpen?: boolean;
  pickerDialogId?: string;
}

function projectName(project: ProjectRecord): string {
  return project.name || project.path.slice(project.path.lastIndexOf("/") + 1);
}

export function ProjectLauncher(props: ProjectLauncherProps): React.JSX.Element {
  const strings = getStrings();
  const visibleProjects = props.projects.slice(0, 3);
  const pickerAttributes = {
    "aria-haspopup": "dialog" as const,
    "aria-expanded": props.pickerOpen ?? false,
    "aria-controls": props.pickerDialogId ?? "project-picker",
  };
  return (
    <section className="project-launcher" aria-label={strings.home.projectsAria}>
      {props.surfaceMode === "code" && (
        <div className="launch-card project-card" data-cds="Card">
          <div className="cds-card-fill" aria-hidden="true" />
          <div className="cds-card-body">
            <h2 className="launch-title">{strings.home.recentEnvironments}</h2>
            {visibleProjects.map((project) => {
              const active = project.path === props.activeWorkspace;
              return (
                <button
                  key={project.id}
                  type="button"
                  className="launch-row project-row"
                  data-cds="CardLink"
                  aria-current={active ? true : undefined}
                  title={project.path}
                  onClick={() => { props.onPickProject(project); }}
                >
                  <Folder size={16} strokeWidth={1.7} aria-hidden="true" />
                  <span className="launch-label">{projectName(project)}</span>
                  {active ? <Check size={15} strokeWidth={1.8} className="launch-check" aria-hidden="true" /> : <span />}
                </button>
              );
            })}
            <button
              ref={props.pickerTriggerRef}
              type="button"
              className="launch-row environment-row"
              data-cds="CardLink"
              aria-label={strings.home.environmentAria}
              {...pickerAttributes}
              onClick={(event) => { props.onPickerTrigger?.(event.currentTarget); props.onOpenProjectPicker(); }}
            >
              <Monitor size={16} strokeWidth={1.7} aria-hidden="true" />
              <span className="launch-label">{strings.home.chooseEnvironment}</span>
              <ChevronDown size={14} strokeWidth={1.7} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <div className="launch-card action-card" data-cds="Card">
        <div className="cds-card-fill" aria-hidden="true" />
        <div className="cds-card-body">
          <h2 className="launch-title">{strings.home.nextSteps}</h2>
          <button
            type="button"
            className="launch-row action-row"
            data-cds="CardLink"
            aria-label={strings.home.autoModeAria}
            aria-pressed={props.autoMode}
            onClick={props.onToggleAuto}
          >
            <Zap size={16} strokeWidth={1.7} aria-hidden="true" />
            <span className="launch-label">{props.autoMode ? strings.home.autoEnabled : strings.home.enableAuto}</span>
            <span className="launch-auto-dot" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
}
