import { useRef, useState } from "react";
import * as DropdownMenu from "./ui/dropdown-menu";
import {
  Archive,
  FileSearch,
  GitFork,
  Maximize2,
  MoreVertical,
  PanelRight,
  Pencil,
  Pin,
  Puzzle,
  ScrollText,
  Trash2,
} from "lucide-react";
import type { PaneKind } from "../pane-registry";
import { useStrings } from "../state/locale";
import "./workbench-tools.css";

export interface WorkbenchToolsProps {
  /** 受控开合（2026-12-06 验收小修 1）：给定时由调用方槽位决定开合，内部状态让路。 */
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  hasSession: boolean;
  paneTabs: readonly PaneKind[];
  fileCount: number;
  inspectorOpen: boolean;
  pluginSidebarOpen: boolean;
  focusMode: boolean;
  isPinned?: boolean;
  isArchived?: boolean;
  onOpenPane: (kind: PaneKind) => void;
  onToggleInspector: () => void;
  onTogglePluginSidebar: () => void;
  onToggleFocusMode: () => void;
  onOpenDetails?: () => void;
  onRenameSession?: () => void;
  onPinSession?: () => void;
  onArchiveSession?: () => void;
  onForkSession?: () => void;
  onOpenLog?: () => void;
  onDeleteSession?: () => void;
}

export function WorkbenchTools(props: WorkbenchToolsProps) {
  const STR = useStrings();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = props.open ?? uncontrolledOpen;
  const setOpen = props.onOpenChange ?? setUncontrolledOpen;
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const DRAG_THRESHOLD_PX = 4;
  const hasSessionActions = props.hasSession && (
    props.onRenameSession !== undefined
    || props.onPinSession !== undefined
    || props.onArchiveSession !== undefined
  );
  const hasSessionSecondary = props.hasSession && (
    props.onForkSession !== undefined
    || props.onOpenLog !== undefined
  );
  return (
    // modal={false}（2026-12-07）：Radix 默认 modal 会给页面盖一层不可见屏障，
    // **外部点击全被吞掉**——实测「工具」菜单开着时点「＋」/模型芯片，点击不生效、
    // 菜单也不关，用户以为按钮坏了。浮层互斥由我们自己的槽管（开别的 ⇒ 工具收起），
    // 不需要 Radix 再叠一层模态隔离。
    <DropdownMenu.Root open={open} onOpenChange={setOpen} modal={false}>
      <DropdownMenu.Trigger asChild>
        <button
          className="sh-quick-btn tb-action"
          data-workbench-tools-trigger="true"
          data-short-label={STR.sessionHeader.toolsShort}
          aria-label={STR.sessionHeader.workbenchTools}
          title={STR.sessionHeader.workbenchTools}
          onPointerDown={(e) => {
            downAt.current = { x: e.clientX, y: e.clientY };
            e.preventDefault();
          }}
          onPointerUp={(e) => {
            const start = downAt.current;
            downAt.current = null;
            e.currentTarget.focus();
            if (start === null) return;
            // 位移超过阈值 = 拖动（用户想拖窗口），不是点击 —— 不开菜单。
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > DRAG_THRESHOLD_PX) return;
            setOpen(!open);
          }}
          onPointerCancel={() => { downAt.current = null; }}
        >
          <MoreVertical size={15} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="pop-rd wt-menu" data-workbench-menu="true" side="bottom" align="end" sideOffset={6}>
          {hasSessionActions && (
            <>
              {props.onRenameSession !== undefined && (
                <DropdownMenu.Item className="menu-item" onSelect={props.onRenameSession}>
                  <span className="wt-ico" aria-hidden="true"><Pencil size={14} /></span>
                  <span>{STR.sessionMenu.rename}</span>
                </DropdownMenu.Item>
              )}
              {props.onPinSession !== undefined && (
                <DropdownMenu.Item className="menu-item" onSelect={props.onPinSession}>
                  <span className="wt-ico" aria-hidden="true"><Pin size={14} /></span>
                  <span>{props.isPinned === true ? STR.sessionMenu.unpin : STR.sessionMenu.pin}</span>
                </DropdownMenu.Item>
              )}
              {props.onArchiveSession !== undefined && (
                <DropdownMenu.Item className="menu-item" onSelect={props.onArchiveSession}>
                  <span className="wt-ico" aria-hidden="true"><Archive size={14} /></span>
                  <span>{props.isArchived === true ? STR.sessionMenu.unarchive : STR.sessionMenu.archive}</span>
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Separator className="menu-sep" />
            </>
          )}
          {props.hasSession && props.onOpenDetails !== undefined && (
            <DropdownMenu.Item className="menu-item" onSelect={props.onOpenDetails}>
              <span className="wt-ico" aria-hidden="true"><FileSearch size={14} /></span>
              <span>{STR.sessionHeader.details}</span>
            </DropdownMenu.Item>
          )}
          {props.hasSession && (
            <DropdownMenu.CheckboxItem className="menu-item" checked={props.inspectorOpen} onCheckedChange={props.onToggleInspector}>
              <span className="wt-ico" aria-hidden="true"><PanelRight size={14} /></span>
              <span>{props.inspectorOpen ? STR.sessionHeader.inspectorHide : STR.sessionHeader.inspectorShow}</span>
              <span className="sub">⌘⌥I</span>
            </DropdownMenu.CheckboxItem>
          )}
          <DropdownMenu.CheckboxItem className="menu-item" aria-label={props.focusMode ? STR.sessionHeader.focusExit : STR.sessionHeader.focusEnter} checked={props.focusMode} onCheckedChange={props.onToggleFocusMode}>
            <span className="wt-ico" aria-hidden="true"><Maximize2 size={14} /></span>
            <span>{props.focusMode ? STR.sessionHeader.focusExit : STR.sessionHeader.focusEnter}</span>
            <span className="sub">⌘⌥F</span>
          </DropdownMenu.CheckboxItem>
          <DropdownMenu.Separator className="menu-sep" />
          {hasSessionSecondary && props.onForkSession !== undefined && (
            <DropdownMenu.Item className="menu-item" onSelect={props.onForkSession}>
              <span className="wt-ico" aria-hidden="true"><GitFork size={14} /></span>
              <span>{STR.sessionMenu.fork}</span>
            </DropdownMenu.Item>
          )}
          {hasSessionSecondary && props.onOpenLog !== undefined && (
            <DropdownMenu.Item className="menu-item" onSelect={props.onOpenLog}>
              <span className="wt-ico" aria-hidden="true"><ScrollText size={14} /></span>
              <span>{STR.logViewer.open}</span>
            </DropdownMenu.Item>
          )}
          <DropdownMenu.CheckboxItem className="menu-item" aria-label={STR.sessionHeader.pluginsAria} aria-controls="context-right-pane" checked={props.pluginSidebarOpen} onCheckedChange={props.onTogglePluginSidebar}>
            <span className="wt-ico" aria-hidden="true"><Puzzle size={14} /></span>
            <span>{props.pluginSidebarOpen ? STR.sessionHeader.pluginsHide : STR.sessionHeader.pluginsShow}</span>
            <span className="sub">⌘⌥B</span>
          </DropdownMenu.CheckboxItem>
          {props.hasSession && props.onDeleteSession !== undefined && (
            <>
              <DropdownMenu.Separator className="menu-sep" />
              <DropdownMenu.Item className="menu-item danger-text" onSelect={props.onDeleteSession}>
                <span className="wt-ico" aria-hidden="true"><Trash2 size={14} /></span>
                <span>{STR.sessionMenu.delete}</span>
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
