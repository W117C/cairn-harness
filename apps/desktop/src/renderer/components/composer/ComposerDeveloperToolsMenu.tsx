import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Wrench } from "lucide-react";
import type { SessionSurfaceMode } from "../../../../../../src/surface-mode";
import { Popover, usePopoverDismiss } from "../Popover";
import { useStrings } from "../../state/locale";
import { ComposerDeveloperTools } from "./ComposerDeveloperTools";

export interface ComposerDeveloperToolsMenuProps {
  mode: SessionSurfaceMode;
  onModeChange: (mode: SessionSurfaceMode) => void;
  environment: ReactNode;
  folder: ReactNode;
  worktree: ReactNode;
  permissions: ReactNode;
  onOpen?: () => void;
}

export function ComposerDeveloperToolsMenu(props: ComposerDeveloperToolsMenuProps): React.JSX.Element {
  const STR = useStrings();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  usePopoverDismiss(open, close, wrapRef, triggerRef);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => {
      wrapRef.current?.querySelector<HTMLElement>(`[data-surface-mode="${props.mode}"]`)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, props.mode]);
  return (
    <div className="composer-tools-wrap" ref={wrapRef}>
      <button
        ref={triggerRef}
        type="button"
        className="attach-btn"
        title={STR.composer.developerToolsAria}
        aria-label={STR.composer.developerToolsAria}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) props.onOpen?.();
        }}
      >
        <Wrench size={13} aria-hidden="true" />
      </button>
      <Popover open={open} up className="composer-tools-pop">
        <ComposerDeveloperTools
          mode={props.mode}
          onModeChange={props.onModeChange}
          environment={props.environment}
          folder={props.folder}
          worktree={props.worktree}
          permissions={props.permissions}
        />
      </Popover>
    </div>
  );
}
