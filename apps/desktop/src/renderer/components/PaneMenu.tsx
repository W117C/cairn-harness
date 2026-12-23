import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, ClipboardList, Folder, GitCompare, Globe, ListChecks, MessageCircle, MessagesSquare, Plus, Puzzle, SquareTerminal } from "lucide-react";
import { PANE_META, WORKBENCH_PANES, type PaneKind } from "../pane-registry";

export const paneIcons = {
  changes: GitCompare, browser: Globe, file: Folder, terminal: SquareTerminal, plan: ClipboardList,
  tasks: ListChecks, sidechat: MessagesSquare, session: MessageCircle, plugins: Puzzle,
};

export function PaneMenu({ tabs, onOpen, hideTerminal }: { tabs: readonly PaneKind[]; onOpen: (kind: PaneKind) => void; hideTerminal?: boolean }) {
  return <DropdownMenu.Root>
    <DropdownMenu.Trigger asChild><button className="iconbtn sm" aria-label="添加面板" title="添加面板"><Plus size={17} /></button></DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content className="pop-rd" sideOffset={5} align="end">
        {WORKBENCH_PANES.filter((kind) => hideTerminal !== true || kind !== "terminal").map(kind => {
          const Icon = paneIcons[kind];
          return <DropdownMenu.Item key={kind} className="menu-item" onSelect={() => onOpen(kind)}>
            <Icon size={16} /><span>{PANE_META[kind].label}</span>{tabs.includes(kind) && <Check size={13} />}
          </DropdownMenu.Item>;
        })}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>;
}
