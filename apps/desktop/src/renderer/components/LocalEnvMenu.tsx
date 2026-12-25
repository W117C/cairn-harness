import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch, GitFork, Laptop, Monitor } from "lucide-react";
import { Popover, usePopoverDismiss } from "./Popover";
import { STR } from "../strings";

export interface LocalEnvMenuProps {
  branch?: string | null;
  isGitRepo?: boolean;
  isolated?: boolean;
  canToggleWorktree?: boolean;
  worktreeTip?: string;
  onToggleWorktree?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function LocalEnvMenu(props: LocalEnvMenuProps): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [up, setUp] = useState(false);
  const [popStyle, setPopStyle] = useState<React.CSSProperties>({ minWidth: 232, left: 0 });
  const close = useCallback(() => { props.onOpenChange(false); }, [props.onOpenChange]);
  usePopoverDismiss(props.open, close, wrapRef);

  useLayoutEffect(() => {
    if (!props.open || wrapRef.current === null || typeof window === "undefined") return;
    const slotRect = wrapRef.current.getBoundingClientRect();
    const cardEl = wrapRef.current.closest(".row3")?.parentElement?.querySelector<HTMLElement>("[data-composer-card]");
    const cardRect = cardEl?.getBoundingClientRect();
    const below = Math.max(0, Math.floor(window.innerHeight - slotRect.bottom - 8));
    const above = Math.max(0, Math.floor((cardRect?.top ?? slotRect.top) - 44));
    const isHero = cardEl?.dataset.phase === "hero";
    const openDown = isHero ? below >= 200 || below >= above : below > above;
    setUp(!openDown);
    if (openDown) {
      setPopStyle({ minWidth: 232, left: 0, top: "calc(100% + 6px)", bottom: "auto", maxHeight: Math.max(120, below - 4) });
    } else if (cardRect !== undefined) {
      setPopStyle({
        minWidth: 232,
        left: 0,
        top: "auto",
        bottom: `calc(100% + ${Math.max(8, Math.round(slotRect.top - cardRect.top) + 8)}px)`,
      });
    } else {
      setPopStyle({ minWidth: 232, left: 0, top: "auto", bottom: "calc(100% + 6px)" });
    }
  }, [props.open]);

  const canToggle = props.canToggleWorktree === true && props.onToggleWorktree !== undefined;
  const isolated = props.isolated === true;

  return (
    <div className="env-slot" ref={wrapRef}>
      <button
        type="button"
        className="workspace-info local env-trigger"
        aria-haspopup="menu"
        aria-expanded={props.open}
        title={props.branch ? `${STR.empty.local} · ${props.branch}` : STR.empty.local}
        onClick={() => props.onOpenChange(!props.open)}
      >
        <Laptop size={15} aria-hidden="true" />
        <span>{STR.empty.local}</span>
        <ChevronDown size={11} className="env-caret" aria-hidden="true" />
      </button>
      <Popover open={props.open} up={up} role="menu" className="env-pop" style={popStyle}>
        {props.open && (
          <>
            <div className="pop-label">{STR.empty.runsOn}</div>
            <div className="menu-item env-row" role="menuitemradio" aria-checked="true">
              <span className="mi-ico" aria-hidden="true"><Monitor size={14} /></span>
              <span className="env-name">{STR.empty.local}</span>
              <Check size={14} className="check" aria-hidden="true" />
            </div>
            {props.isGitRepo === true && (
              <>
                <div className="menu-sep" role="separator" />
                <div className="env-meta-row" title={props.branch ?? undefined}>
                  <span className="mi-ico" aria-hidden="true"><GitBranch size={14} /></span>
                  <span className="env-name">{STR.empty.branch}</span>
                  <span className="env-val">{props.branch ?? STR.composer.dash}</span>
                </div>
                <button
                  type="button"
                  className="menu-item env-switch-row"
                  role="menuitemcheckbox"
                  aria-checked={isolated}
                  disabled={!canToggle}
                  title={props.worktreeTip}
                  onClick={() => {
                    props.onToggleWorktree?.();
                    close();
                  }}
                >
                  <span className="mi-ico" aria-hidden="true"><GitFork size={14} /></span>
                  <span className="env-name">{STR.empty.isolatedTree}</span>
                  <span className={"env-switch" + (isolated ? " on" : "")} aria-hidden="true">
                    <span className="env-switch-thumb" />
                  </span>
                </button>
              </>
            )}
          </>
        )}
      </Popover>
    </div>
  );
}
