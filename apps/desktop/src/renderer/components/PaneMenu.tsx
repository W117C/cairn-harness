import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ClipboardList, Folder, GitCompare, Globe, ListChecks, MessageCircle, MessagesSquare, Plus, Puzzle, SquareTerminal } from "lucide-react";
import { PANE_META, WORKBENCH_PANES, type PaneKind } from "../pane-registry";
import { paneShortcutKeys } from "../pane-shortcuts";

export const paneIcons = {
  changes: GitCompare, browser: Globe, file: Folder, terminal: SquareTerminal, plan: ClipboardList,
  tasks: ListChecks, sidechat: MessagesSquare, session: MessageCircle, plugins: Puzzle,
};

export function PaneMenu({ tabs, onOpen }: { tabs: readonly PaneKind[]; onOpen: (kind: PaneKind) => void }) {
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild><button className="iconbtn sm" aria-label="添加面板" title="添加面板"><Plus size={17} /></button></DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="pop-rd" sideOffset={5} align="end">
        {WORKBENCH_PANES.map(kind => {
          const Icon = paneIcons[kind];
          const keys = paneShortcutKeys(kind);
          return <DropdownMenu.Item key={kind} className="menu-item pane-menu-item" onSelect={() => onOpen(kind)}>
            <Icon size={16} /><span>{PANE_META[kind].label}</span>
            {keys !== "" && <span className="sub">{keys}</span>}
            {tabs.includes(kind) && <Check size={13} />}
          </DropdownMenu.Item>;
        })}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
