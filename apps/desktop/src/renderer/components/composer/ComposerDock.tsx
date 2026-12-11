import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import "./composer.css";

export interface ComposerDockProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  notices?: ReactNode;
  queued?: ReactNode;
  running: boolean;
}

export const ComposerDock = forwardRef<HTMLDivElement, ComposerDockProps>(function ComposerDock({ children, notices, queued, running, className, ...props }, ref): React.JSX.Element {
  return (
    <div
      {...props}
      ref={ref}
      className={["composer-card", "composer-dock", className].filter(Boolean).join(" ")}
      data-cds="ChatComposerDock"
      data-cds-part="composer-card"
      data-running={running}
    >
      {queued}
      <div className="composer-editor-slot">{children}</div>
      {notices !== undefined && notices !== null && notices !== false && <div data-cds="ChatComposerNotices">{notices}</div>}
    </div>
  );
});
