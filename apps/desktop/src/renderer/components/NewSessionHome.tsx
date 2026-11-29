import type { ReactNode } from "react";
import { CairnMark } from "./CairnMark";
import { ProjectLauncher, type ProjectLauncherProps } from "./ProjectLauncher";
import "./new-session-home.css";

export interface NewSessionHomeProps extends ProjectLauncherProps {
  children?: ReactNode;
  containerRef?: React.Ref<HTMLDivElement>;
}

export function NewSessionHome({ children, containerRef, ...launcherProps }: NewSessionHomeProps): React.JSX.Element {
  return (
    <div ref={containerRef} className="new-session-home" data-new-session-home="true" data-surface-mode={launcherProps.surfaceMode}>
      <CairnMark className="new-session-home-mark" />
      <ProjectLauncher {...launcherProps} />
      {children}
    </div>
  );
}
