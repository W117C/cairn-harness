import type { ReactNode } from "react";
import type { SessionSurfaceMode } from "../../../../../../src/surface-mode";
import { SurfaceModeControl } from "../SurfaceModeControl";
import { useStrings } from "../../state/locale";

export interface ComposerDeveloperToolsProps {
  mode: SessionSurfaceMode;
  onModeChange: (mode: SessionSurfaceMode) => void;
  environment: ReactNode;
  folder: ReactNode;
  worktree: ReactNode;
  permissions: ReactNode;
}

export function ComposerDeveloperTools(props: ComposerDeveloperToolsProps): React.JSX.Element {
  const STR = useStrings();
  return (
    <div className="composer-developer-tools" data-composer-developer-tools="true" role="dialog" tabIndex={-1} aria-label={STR.composer.developerToolsAria}>
      <SurfaceModeControl mode={props.mode} onModeChange={props.onModeChange} />
      <div className="composer-developer-controls">
        {props.environment}
        {props.folder}
        {props.worktree}
        {props.permissions}
      </div>
    </div>
  );
}
