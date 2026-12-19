import { ChevronLeft, ChevronRight, CodeXml, MessageCircle, PanelLeft } from "lucide-react";
import type { DesktopNavigation } from "../state/desktop-navigation";

/** 侧栏折叠时导航仍在标题栏，避免额外占用一列。 */
export function SidebarRail({ collapsed, toggle, navigation }: {
  collapsed: boolean;
  toggle: () => void;
  navigation: DesktopNavigation;
}) {
  const label = collapsed ? "展开侧栏" : "折叠侧栏";
  return <>
    <button className="iconbtn" aria-label={label} title={label + "（⌘B）"} aria-expanded={!collapsed} onClick={toggle}><PanelLeft /></button>
    <button className="iconbtn" aria-label="后退" title="后退" disabled={!navigation.back} onClick={navigation.back}><ChevronLeft /></button>
    <button className="iconbtn" aria-label="前进" title="前进" disabled={!navigation.forward} onClick={navigation.forward}><ChevronRight /></button>
    <div className="desktop-mode" role="group" aria-label="工作模式">
      <button aria-label="Cairn" title="Cairn · 通用" aria-pressed={navigation.mode === "cairn"} onClick={() => navigation.switchMode("cairn")}><MessageCircle size={19} /></button>
      <button aria-label="Code" title="Code · 编程" aria-pressed={navigation.mode === "code"} onClick={() => navigation.switchMode("code")}><CodeXml size={19} /></button>
    </div>
  </>;
}
