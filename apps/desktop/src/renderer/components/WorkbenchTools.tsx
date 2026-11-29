import * as DropdownMenu from "./ui/dropdown-menu";
import { ChevronDown, File, Terminal } from "lucide-react";
import { paneAriaLabel, type PaneKind } from "../pane-registry";
import { paneShortcutKeys } from "../pane-shortcuts";
import { useStrings } from "../state/locale";

export interface WorkbenchToolsProps {
  hasSession: boolean;
  showCodeTools: boolean;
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

/** 工具只在需要时出现；改动是直接导航，已挂载的窗格也应切到前台。
 *
 *  2026-11-04 业主两件事：
 *  ① 显示缺陷（截图：菜单被裁成一条灰边）——内容此前内联渲染在工具栏里，被 overflow:hidden
 *     的祖先裁掉（DOM 里 220×351/9 项俱全、画面上没有）。修法 = 包 `DropdownMenu.Portal`
 *     （PaneDock 的菜单包了所以没事）。
 *  ② 「做的太复杂了，容纳的东西太多了」——菜单从 9 项砍到两段：窗格只留文件/终端/浏览器
 *     （改动走顶栏「改动」钮），方案/任务/旁路窗格走右栏「＋」菜单与既有快捷键（⌘⇧P 等
 *     判卷在 pane-shortcuts），这里不再复述一遍。 */
export function WorkbenchTools(props: WorkbenchToolsProps) {
  const STR = useStrings();
  const menuPanes = props.showCodeTools && props.hasSession ? ["browser"] as const : [];
  return <>
    {props.showCodeTools && props.hasSession && (
      <button className="tb-btn" data-code-tool="terminal" aria-label={STR.sessionHeader.terminal} title={STR.sessionHeader.terminal} onClick={() => props.onOpenPane("terminal")}>
        <Terminal size={14} aria-hidden="true" />
      </button>
    )}
    {props.showCodeTools && props.hasSession && (
      <button className="tb-btn" data-code-tool="file" aria-label={STR.sessionHeader.files} title={STR.sessionHeader.files} onClick={() => props.onOpenPane("file")}>
        <File size={14} aria-hidden="true" />
      </button>
    )}
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="tb-btn tb-action" data-workbench-tools-trigger="true" aria-label={STR.sessionHeader.workbenchTools} title={STR.sessionHeader.workbenchTools}>
          <span>{STR.sessionHeader.toolsShort}</span><ChevronDown size={12} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="pop-rd" data-workbench-menu="true" side="bottom" align="end" sideOffset={4}>
          {props.hasSession && props.showCodeTools && (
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
          <DropdownMenu.Separator className="menu-sep" />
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
  </>;
}
