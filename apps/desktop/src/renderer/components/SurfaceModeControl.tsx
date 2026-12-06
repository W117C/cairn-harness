import type { SessionSurfaceMode } from "../../../../../src/surface-mode";
import { applyRadioNavigation } from "../radio-nav";
import { useStrings } from "../state/locale";
import "./surface-mode-control.css";

export interface SurfaceModeControlProps {
  mode: SessionSurfaceMode;
  onModeChange: (mode: SessionSurfaceMode) => void;
  /** 标题覆写（2026-12-06 · 1.5-7）。给了就**可见**渲染，不只进 aria-label。
   *  首页传「新任务起始模式」：此前这里只有两个裸按钮，读者不知道它控制什么。
   *  缺席（任务态）保持原外观，不动。 */
  label?: string;
}

/** Contextual permission surface switch used inside Composer developer tools. */
export function SurfaceModeControl(props: SurfaceModeControlProps): React.JSX.Element {
  const STR = useStrings();
  const modes = [
    { id: "claude" as const, label: STR.surfaceMode.claude, description: STR.surfaceMode.claudeDescription },
    { id: "code" as const, label: STR.surfaceMode.code, description: STR.surfaceMode.codeDescription },
  ];
  return (
    <div className="surface-mode-control" data-surface-mode-control="true">
      {props.label !== undefined && <div className="surface-mode-label">{props.label}</div>}
      <div className="surface-mode-options" role="radiogroup" aria-label={props.label ?? STR.surfaceMode.label}>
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
    </div>
  );
}
