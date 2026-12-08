import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Activity, File, PanelLeft, Terminal } from "lucide-react";
import { CairnMark } from "./CairnMark";
import { Popover, usePopoverDismiss } from "./Popover";
import { fitPopover } from "./popover-bounds";
import { useStrings } from "../state/locale";

export interface SessionHeaderProps {
  title: string;
  activeId: string | null;
  /** 窄 API 渲染时要不要补「终端 / 文件」两枚图标。**由调用方显式决定**，
   *  不再由任务表面模式推导（2026-12-06 业主裁定：表面模式只影响权限）。
   *  生产壳恒传 WorkbenchTools，这一格不参与渲染。 */
  showCodeTools: boolean;
  onRename: () => void;
  onOpenTerminal?: () => void;
  onOpenFiles?: () => void;
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  showToggle?: boolean;
  settingsOpen?: boolean;
  pageMode?: boolean;
  context?: ReactNode;
  /** 已有会话的重命名输入/按钮由 AppToolbar 提供，状态所有权不搬家。 */
  titleContent?: ReactNode;
  /** GoalChip 与 WorkStatusPill 在同一个详情弹层里展示。 */
  details?: ReactNode;
  /** 生产壳传入 WorkbenchTools；窄 API 渲染只提供 Code 主图标。 */
  tools?: ReactNode;
}

/** Enter 与 blur 共用的绑定会话提交；空值/未变不写，结束后一律退出编辑态。 */
export function commitHeaderRename(input: {
  id: string;
  text: string;
  originalTitle: string;
  onRename: (id: string, name: string) => void | Promise<void>;
  onDone: () => void;
}): boolean {
  const value = input.text.trim();
  const changed = value !== "" && value !== input.originalTitle;
  if (changed) void input.onRename(input.id, value);
  input.onDone();
  return changed;
}

const DETAILS_POPOVER_WIDTH = 360;

function HeaderDetails(props: { children: ReactNode }): React.JSX.Element {
  const STR = useStrings();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const close = useCallback(() => setOpen(false), []);
  usePopoverDismiss(open, close, rootRef, triggerRef);
  const [fit, setFit] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) { setFit(null); return; }
    const update = (): void => { setFit(fitPopover(triggerRef.current, DETAILS_POPOVER_WIDTH)); };
    update();
    window.addEventListener("resize", update);
    return () => { window.removeEventListener("resize", update); };
  }, [open]);
  return (
    <div className="sh-details" ref={rootRef} data-session-header-details="true">
      <button
        ref={triggerRef}
        className="tb-btn"
        aria-label={STR.sessionHeader.details}
        title={STR.sessionHeader.details}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <Activity size={14} aria-hidden="true" />
      </button>
      <Popover
        open={open}
        id={id}
        role="dialog"
        aria-label={STR.sessionHeader.details}
        className="sh-details-pop"
        style={fit === null ? undefined : { left: fit.left, right: "auto", width: fit.width }}
      >
        {props.children}
      </Popover>
    </div>
  );
}

/** P1 官方会话头：52px、左标题、右工具；主壳实色，不实例官方 Toolbar 毛玻璃 ground。 */
export function SessionHeader(props: SessionHeaderProps): React.JSX.Element {
  const STR = useStrings();
  const collapsed = props.sidebarCollapsed === true;
  const toggleLabel = collapsed ? STR.sessionHeader.expandSidebar : STR.sessionHeader.collapseSidebar;
  const session = props.activeId !== null;
  const page = props.pageMode === true;
  const title = props.settingsOpen === true
    ? props.title
    : page
      ? <span className="tb-brand"><CairnMark />{STR.app.brand}</span>
      : session
        ? (props.titleContent ?? <button
        className="tb-title"
        title={`${props.title} · ${STR.sessionHeader.rename}`}
        aria-keyshortcuts="F2"
        onClick={props.onRename}
      >{props.title}</button>)
      : <span className="tb-brand"><CairnMark />{STR.sessionHeader.newSession}</span>;
  const fallbackTools = props.showCodeTools && session ? <>
    <button className="tb-btn" data-code-tool="terminal" aria-label={STR.sessionHeader.terminal} title={STR.sessionHeader.terminal} onClick={props.onOpenTerminal}>
      <Terminal size={14} aria-hidden="true" />
    </button>
    <button className="tb-btn" data-code-tool="file" aria-label={STR.sessionHeader.files} title={STR.sessionHeader.files} onClick={props.onOpenFiles}>
      <File size={14} aria-hidden="true" />
    </button>
  </> : null;
  return (
    <header className="session-header" data-session-header="true" data-session-active={session ? "true" : "false"} data-cds="Toolbar">
      <div className="sh-left">
        <div className="traffic" aria-hidden="true" />
        {props.showToggle !== false && props.settingsOpen !== true && (
          <button className="iconbtn sm" data-sidebar-toggle="true" title={toggleLabel} aria-label={toggleLabel} onClick={props.onToggleSidebar}>
            <PanelLeft size={14} aria-hidden="true" />
          </button>
        )}
        {props.settingsOpen !== true && props.context}
      </div>
      <div className="sh-title" data-header-title="true">{title}</div>
      {props.settingsOpen !== true && !page && (
        <div className="sh-tools" data-header-tools="true">
          {props.details !== undefined && <HeaderDetails>{props.details}</HeaderDetails>}
          {props.tools ?? fallbackTools}
        </div>
      )}
    </header>
  );
}
