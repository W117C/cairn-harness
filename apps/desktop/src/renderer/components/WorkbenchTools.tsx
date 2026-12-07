import { useRef, useState } from "react";
import * as DropdownMenu from "./ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import { paneAriaLabel, type PaneKind } from "../pane-registry";
import { paneShortcutKeys } from "../pane-shortcuts";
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
}

export function WorkbenchTools(props: WorkbenchToolsProps) {
  const STR = useStrings();
  const menuPanes = props.hasSession ? ["terminal", "file", "browser"] as const : [];
  // 分割线上方有没有菜单项：无会话时 hasSession=false，「变更」不渲染且 menuPanes 为空，
  // 无条件画分割线会在菜单顶部留一条无内容空线（bug 7）。
  const hasItemsAboveSeparator = props.hasSession;

  /* 2026-12-04（bug 6）：标题栏上的「工具」触发器**拖动不应打开菜单**。
     根因：Radix DropdownMenu.Trigger 在 **pointerdown** 就 toggle（不是 click），
     所以「按下 → 移动 → 抬起」这串拖动会被当成一次点击。
     `.session-header button { -webkit-app-region: no-drag }` 只挡住了窗口移动，
     挡不住 Radix 的 pointerdown —— 实测拖动触发器 120px 后菜单被打开。
     修法：受控 open + 自己在 pointerup 上按位移判定。
     `e.preventDefault()` 让 Radix 自己的 pointerdown handler 跳过（Slot 的
     composeEventHandlers 默认 checkForDefaultPrevented），于是开合只由这里决定。
     preventDefault 会连带压掉 mousedown 的默认聚焦，所以 pointerup 里显式 focus。
     键盘路径不动：Radix 的 onKeyDown（Enter / Space / ArrowDown）仍负责开菜单。 */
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
          className="tb-btn tb-action"
          data-workbench-tools-trigger="true"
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
          <span>{STR.sessionHeader.toolsShort}</span><ChevronDown size={12} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="pop-rd" data-workbench-menu="true" side="bottom" align="end" sideOffset={4}>
          {props.hasSession && (
            <DropdownMenu.Item className="menu-item" onSelect={() => props.onOpenPane("changes")}>
              <span>{STR.sessionHeader.changesMenu.replace("{count}", String(props.fileCount))}</span>
              <span className="sub">{paneShortcutKeys("changes")}</span>
            </DropdownMenu.Item>
          )}
          {menuPanes.map(kind => (
            <DropdownMenu.Item key={kind} className="menu-item" onSelect={() => props.onOpenPane(kind)}>
              <span>{paneAriaLabel(kind, props.paneTabs.includes(kind) ? "view" : "open", STR)}</span>
              <span className="sub">{paneShortcutKeys(kind)}</span>
            </DropdownMenu.Item>
          ))}
          {hasItemsAboveSeparator && <DropdownMenu.Separator className="menu-sep" />}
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
