import type { ReactNode } from "react";
import type { DesktopNavigation } from "../state/desktop-navigation";
import { SidebarRail } from "./SidebarRail";

export function TitleBar(props: {
  center: ReactNode;
  aside?: ReactNode;
  context?: ReactNode;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  navigation: DesktopNavigation;
  showToggle?: boolean;
  right?: ReactNode;
}) {
  return (
    <header className="titlebar" data-cds="Toolbar">
      <div className="tb-left">
        <div className="traffic" aria-hidden="true" />
        {props.showToggle !== false && (
          <SidebarRail collapsed={props.sidebarCollapsed} toggle={props.onToggleSidebar} navigation={props.navigation} />
        )}
      </div>
      <div className="tb-center">
        <div className="tb-title-slot">{props.center}</div>
        {props.aside}
        {props.sidebarCollapsed && props.context}
      </div>
      <div className="tb-right">{props.right}</div>
    </header>
  );
}
