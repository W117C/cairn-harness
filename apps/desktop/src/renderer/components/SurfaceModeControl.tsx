import { PanelLeftClose } from "lucide-react";
import type { SessionSurfaceMode } from "../../../../../src/surface-mode";
import { applyRadioNavigation } from "../radio-nav";
import { useStrings } from "../state/locale";
import "./surface-mode-control.css";

export interface SurfaceModeControlProps {
  mode: SessionSurfaceMode;
  onModeChange: (mode: SessionSurfaceMode) => void;
  onToggleSidebar: () => void;
}

/** Official Claude/Code surface switch plus the sidebar hide action. */
export function SurfaceModeControl(props: SurfaceModeControlProps): React.JSX.Element {
  const STR = useStrings();
  const modes = [
    { id: "claude" as const, label: STR.surfaceMode.claude, description: STR.surfaceMode.claudeDescription },
    { id: "code" as const, label: STR.surfaceMode.code, description: STR.surfaceMode.codeDescription },
  ];
  return (
    <div className="surface-mode-control" data-surface-mode-control="true">
      <div className="surface-mode-options" role="radiogroup" aria-label={STR.surfaceMode.label}>
        {modes.map((mode) => (
          <button
            key={mode.id}
            type="button"
            role="radio"
            aria-checked={props.mode === mode.id}
            tabIndex={props.mode === mode.id ? 0 : -1}
            className={"surface-mode-option" + (props.mode === mode.id ? " on" : "")}
            data-surface-mode={mode.id}
            title={mode.description}
            onClick={() => { props.onModeChange(mode.id); }}
            onKeyDown={(event) => {
              const current = modes.findIndex((candidate) => candidate.id === props.mode);
              applyRadioNavigation(event, current, modes.length, (index) => {
                const target = modes[index];
                if (target !== undefined) props.onModeChange(target.id);
              });
            }}
          >
            {mode.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="surface-mode-hide"
        aria-label={STR.surfaceMode.hideSidebar}
        title={STR.surfaceMode.hideSidebar}
        onClick={props.onToggleSidebar}
      >
        <PanelLeftClose size={15} aria-hidden="true" />
      </button>
    </div>
  );
}
