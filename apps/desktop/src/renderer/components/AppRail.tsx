import { useEffect } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Archive, Bot, Brain, Clock3, Ellipsis, MessageCircle, Puzzle } from "lucide-react";
import type { AppDestination } from "../app-controls";
import type { DesktopMode } from "../state/desktop-navigation";
import { APP_DESTINATION_LABEL } from "../navigation";

export interface AppRailProps {
  destination: AppDestination;
  onOpen: (destination: AppDestination) => void;
  mode: DesktopMode;
  badges?: Partial<Record<AppDestination, number>> | undefined;
  onArchive?: () => void;
  onOpenEvolve?: () => void;
}

const icons = { chat: MessageCircle, bots: Bot, plugins: Puzzle, memory: Brain, automation: Clock3 };

/** 产品主路径：Bot 是一级入口；插件、记忆、定时任务放进「更多」。 */
export function moreDestinations(_mode: DesktopMode): AppDestination[] {
  return ["plugins", "memory", "automation"];
}

export function AppRail({ destination, onOpen, mode, badges, onArchive, onOpenEvolve }: AppRailProps) {
  useEffect(() => {
    if (destination === "chat") return;
    const frame = requestAnimationFrame(() => {
      if (document.activeElement?.closest(".destination-page")) return;
      document.querySelector<HTMLButtonElement>('.app-rail-item[aria-current="page"]')?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [destination]);
  const primary: AppDestination[] = ["bots"];
  const more = moreDestinations(mode);
  function item(page: AppDestination, menu = false) {
    const Icon = icons[page];
    const label = page === "bots" ? "智能体" : page === "automation" && !menu ? "定时任务" : APP_DESTINATION_LABEL[page];
    const count = badges?.[page] ?? 0;
    const button = (
      <button key={page} type="button" className="app-rail-item" data-destination={page}
        title={label} aria-label={count > 0 ? label + "，" + String(count) + " 项" : label}
        aria-current={destination === page ? (menu ? "true" : "page") : undefined}
        onClick={() => onOpen(destination === page ? "chat" : page)}>
        <Icon size={19} aria-hidden="true" />{label}
        {count > 0 && <span className="app-rail-badge" aria-hidden="true">{count > 99 ? "99+" : count}</span>}
      </button>
    );
    return menu ? <DropdownMenu.Item key={page} asChild>{button}</DropdownMenu.Item> : button;
  }
  const inMore = more.includes(destination);
  const pluginBadge = badges?.plugins ?? 0;
  return (
    <nav className="app-rail-main" aria-label="全局功能">
      {primary.map(page => item(page))}
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button className="app-rail-item" title="更多" aria-label={inMore ? "更多 · " + APP_DESTINATION_LABEL[destination] : "更多"} data-more=""
            data-current-page={inMore ? destination : undefined} aria-current={inMore ? "page" : undefined}>
            <Ellipsis size={19} />更多
            {pluginBadge > 0 && <span className="app-rail-badge" aria-hidden="true">{pluginBadge > 99 ? "99+" : pluginBadge}</span>}
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content className="pop-rd desktop-more" align="start" sideOffset={4} collisionPadding={8}>
            {more.map(page => item(page, true))}
            {onOpenEvolve && <DropdownMenu.Item className="menu-item" onSelect={onOpenEvolve}>进化</DropdownMenu.Item>}
            {onArchive && <DropdownMenu.Item className="menu-item" onSelect={onArchive}><Archive size={16} />已归档</DropdownMenu.Item>}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </nav>
  );
}
