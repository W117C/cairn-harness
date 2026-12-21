import { memo, useCallback, useMemo, type ComponentProps, type KeyboardEvent, type PointerEvent } from "react";
import type { AppDestination } from "../app-controls";
import { AccountMenu, type AccountMenuProps } from "../components/AccountMenu";
import { AppRail } from "../components/AppRail";
import { PageContextSidebar } from "../components/PageContextSidebar";
import { Sidebar } from "../components/Sidebar";
import type { DesktopMode } from "../state/desktop-navigation";
import type { PageFilterItem } from "../navigation";
import { SIDEBAR_DEFAULT, SIDEBAR_MAX, SIDEBAR_MIN } from "../state/chrome";

export interface WorkbenchSidebarProps {
  destination: AppDestination;
  mode: DesktopMode;
  sidebarCollapsed: boolean;
  focusMode: boolean;
  sidebarWidth: number;
  chatSidebar: ComponentProps<typeof Sidebar>;
  badges?: Partial<Record<AppDestination, number>>;
  pageItems: readonly PageFilterItem[];
  activeFilter: string;
  onFilter: (filter: string) => void;
  onOpenDestination: (destination: AppDestination) => void;
  onSettings: () => void;
  /** 底部头像菜单的完整配置（设置/外观/用量/关于）。缺省时只给一个「设置」入口，
   *  让纯导航/单元测试面不必构造整套回调。 */
  account?: AccountMenuProps;
  onStartResize: (event: PointerEvent<HTMLDivElement>) => void;
  onPersistWidth: (width: number) => void;
  onKeyResize: (event: KeyboardEvent<HTMLDivElement>) => void;
}

function sameBadges(a: WorkbenchSidebarProps["badges"], b: WorkbenchSidebarProps["badges"]): boolean {
  if (a === b) return true;
  const ka = a ? Object.keys(a) : [];
  const kb = b ? Object.keys(b) : [];
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (a?.[k as keyof typeof a] !== b?.[k as keyof typeof b]) return false;
  }
  return true;
}

export const WorkbenchSidebar = memo(function WorkbenchSidebar(props: WorkbenchSidebarProps): React.JSX.Element {
  const { mode, destination, badges, onOpenDestination } = props;
  const navigation = useMemo(
    () => ({ mode, destination, badges, onOpen: onOpenDestination }),
    [mode, destination, badges, onOpenDestination],
  );
  const onDoubleClick = useCallback(() => { props.onPersistWidth(SIDEBAR_DEFAULT); }, [props.onPersistWidth]);
  return (
    <div className="workbench-sidebar" inert={props.sidebarCollapsed || props.focusMode}>
      <div className="side-wrap">
        <div className="app-rail" data-dsh-claude-part="sidebar-column">
          {destination === "chat" ? (
            <Sidebar {...props.chatSidebar} navigation={navigation} />
          ) : (
            <>
              <div className="side-head"><AppRail {...navigation} /></div>
              {destination !== "bots" && (
                <PageContextSidebar destination={destination} items={props.pageItems}
                  activeFilter={props.activeFilter} onFilter={props.onFilter} />
              )}
            </>
          )}
          <AccountMenu {...(props.account ?? { onOpenSettings: props.onSettings })} />
        </div>
        <div
          className="side-handle"
          role="separator"
          aria-orientation="vertical"
          aria-label={`调整侧栏宽度（${SIDEBAR_MIN}–${SIDEBAR_MAX}px）`}
          aria-valuemin={SIDEBAR_MIN}
          aria-valuemax={SIDEBAR_MAX}
          aria-valuenow={props.sidebarWidth}
          title={`拖动调整侧栏宽度；双击回到 ${SIDEBAR_DEFAULT}px`}
          tabIndex={0}
          onPointerDown={props.onStartResize}
          onDoubleClick={onDoubleClick}
          onKeyDown={props.onKeyResize}
        />
      </div>
    </div>
  );
}, (prev, next) => (
  prev.destination === next.destination
  && prev.mode === next.mode
  && prev.sidebarCollapsed === next.sidebarCollapsed
  && prev.focusMode === next.focusMode
  && prev.sidebarWidth === next.sidebarWidth
  && prev.chatSidebar === next.chatSidebar
  && sameBadges(prev.badges, next.badges)
  && prev.pageItems === next.pageItems
  && prev.activeFilter === next.activeFilter
  && prev.onFilter === next.onFilter
  && prev.onOpenDestination === next.onOpenDestination
  && prev.onSettings === next.onSettings
  && prev.account === next.account
  && prev.onStartResize === next.onStartResize
  && prev.onPersistWidth === next.onPersistWidth
  && prev.onKeyResize === next.onKeyResize
));
