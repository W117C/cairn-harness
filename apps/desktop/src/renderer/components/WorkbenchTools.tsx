import * as DropdownMenu from "./ui/dropdown-menu";
import { ChevronDown } from "lucide-react";
import { paneAriaLabel, type PaneKind } from "../pane-registry";
import { paneShortcutKeys } from "../pane-shortcuts";
import { useStrings } from "../state/locale";

export interface WorkbenchToolsProps {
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
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="tb-btn tb-action" data-workbench-tools-trigger="true" aria-label={STR.sessionHeader.workbenchTools} title={STR.sessionHeader.workbenchTools}>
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
