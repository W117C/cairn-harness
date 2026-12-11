import { lazy, Suspense, useEffect, useRef, type PointerEvent } from "react";
import { ExternalLink, TerminalSquare, X } from "lucide-react";
import { useStrings } from "../state/locale";
import "./terminal-drawer.css";

const TerminalPane = lazy(() => import("./TerminalPane").then((m) => ({ default: m.TerminalPane })));

export const TERMINAL_DRAWER_MIN = 140;
export const TERMINAL_DRAWER_MAX = 520;
export const TERMINAL_DRAWER_DEFAULT = 240;

export function clampTerminalDrawerHeight(px: number): number {
  if (!Number.isFinite(px) || px <= 0) return TERMINAL_DRAWER_DEFAULT;
  return Math.min(TERMINAL_DRAWER_MAX, Math.max(TERMINAL_DRAWER_MIN, Math.round(px)));
}

export interface TerminalDrawerProps {
  open: boolean;
  mounted: boolean;
  height: number;
  onHeightChange: (px: number) => void;
  onClose: () => void;
  onPopout?: () => void;
}

/** 底部终端抽屉：首次展开后保持挂载以维持 PTY 存活；收起时用 CSS 隐藏 + inert 移出 Tab 序。 */
export function TerminalDrawer(props: TerminalDrawerProps): React.JSX.Element | null {
  const strings = useStrings();
  const rootRef = useRef<HTMLElement | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const el = rootRef.current;
    if (el === null) return;
    if (props.open) el.removeAttribute("inert");
    else el.setAttribute("inert", "");
  }, [props.open, props.mounted]);

  if (!props.mounted && !props.open) return null;

  const startResize = (e: PointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    draggingRef.current = true;
    document.body.dataset.resizing = "terminal";
    const startY = e.clientY;
    const startH = props.height;
    const onMove = (ev: globalThis.PointerEvent): void => {
      if (!draggingRef.current) return;
      props.onHeightChange(clampTerminalDrawerHeight(startH + (startY - ev.clientY)));
    };
    const onUp = (): void => {
      draggingRef.current = false;
      delete document.body.dataset.resizing;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <section
      ref={rootRef}
      className="terminal-drawer"
      data-terminal-drawer="true"
      data-open={props.open ? "true" : "false"}
      aria-hidden={props.open ? "false" : "true"}
      aria-label={strings.contextPane.terminal}
      style={{ height: props.open ? `${props.height}px` : "0px" }}
    >
      <div
        className="terminal-drawer-handle"
        role="separator"
        aria-orientation="horizontal"
        aria-label={strings.contextPane.terminal}
        aria-valuemin={TERMINAL_DRAWER_MIN}
        aria-valuemax={TERMINAL_DRAWER_MAX}
        aria-valuenow={props.height}
        tabIndex={props.open ? 0 : -1}
        onPointerDown={startResize}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp") { e.preventDefault(); props.onHeightChange(clampTerminalDrawerHeight(props.height + 24)); }
          if (e.key === "ArrowDown") { e.preventDefault(); props.onHeightChange(clampTerminalDrawerHeight(props.height - 24)); }
        }}
      />
      <header className="terminal-drawer-head">
        <div className="terminal-drawer-title">
          <TerminalSquare size={13} aria-hidden="true" />
          <span>{strings.contextPane.terminal}</span>
        </div>
        <div className="terminal-drawer-actions">
          {props.onPopout !== undefined && (
            <button
              type="button"
              className="iconbtn sm"
              aria-label={strings.tools.panePopoutTitle}
              title={strings.tools.panePopoutTitle}
              onClick={props.onPopout}
            >
              <ExternalLink size={12} aria-hidden="true" />
            </button>
          )}
          <button
            type="button"
            className="iconbtn sm"
            data-terminal-drawer-close="true"
            aria-label={strings.contextPane.close}
            title={strings.contextPane.close}
            onClick={props.onClose}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      </header>
      <div className="terminal-drawer-body">
        <Suspense fallback={<div className="ap-empty">{strings.common.loading}</div>}>
          <TerminalPane />
        </Suspense>
      </div>
    </section>
  );
}
