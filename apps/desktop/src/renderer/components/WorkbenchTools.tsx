import { useRef, useState } from "react";
import * as DropdownMenu from "./ui/dropdown-menu";
import { MoreHorizontal } from "lucide-react";
import type { PaneKind } from "../pane-registry";
import { useStrings } from "../state/locale";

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
  onOpenPane: (kind: PaneKind) => void;
  onToggleInspector: () => void;
  onTogglePluginSidebar: () => void;
  onToggleFocusMode: () => void;
  onOpenDetails?: () => void;
}

export function WorkbenchTools(props: WorkbenchToolsProps) {
  const STR = useStrings();
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = props.open ?? uncontrolledOpen;
  const setOpen = props.onOpenChange ?? setUncontrolledOpen;
  const downAt = useRef<{ x: number; y: number } | null>(null);
  const DRAG_THRESHOLD_PX = 4;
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
          <MoreHorizontal size={15} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="pop-rd" data-workbench-menu="true" side="bottom" align="end" sideOffset={4}>
          {props.hasSession && props.onOpenDetails !== undefined && (
            <>
              <DropdownMenu.Item className="menu-item" onSelect={props.onOpenDetails}>
                <span>{STR.sessionHeader.details}</span>
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="menu-sep" />
            </>
          )}
          {props.hasSession && (
            <DropdownMenu.CheckboxItem className="menu-item" checked={props.inspectorOpen} onCheckedChange={props.onToggleInspector}>
              <span>{props.inspectorOpen ? STR.sessionHeader.inspectorHide : STR.sessionHeader.inspectorShow}</span><span className="sub">⌘⌥I</span>
            </DropdownMenu.CheckboxItem>
          )}
          <DropdownMenu.CheckboxItem className="menu-item" aria-label={STR.sessionHeader.pluginsAria} aria-controls="mod-sidebar" checked={props.pluginSidebarOpen} onCheckedChange={props.onTogglePluginSidebar}>
            <span>{props.pluginSidebarOpen ? STR.sessionHeader.pluginsHide : STR.sessionHeader.pluginsShow}</span><span className="sub">⌘⌥B</span>
          </DropdownMenu.CheckboxItem>
          <DropdownMenu.CheckboxItem className="menu-item" aria-label={props.focusMode ? STR.sessionHeader.focusExit : STR.sessionHeader.focusEnter} checked={props.focusMode} onCheckedChange={props.onToggleFocusMode}>
            <span>{props.focusMode ? STR.sessionHeader.focusExit : STR.sessionHeader.focusEnter}</span><span className="sub">⌘⌥F</span>
          </DropdownMenu.CheckboxItem>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
