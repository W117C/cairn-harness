import { useCallback, useState, type Dispatch, type SetStateAction } from "react";
import type { AppDestination, AppPageDestination } from "../app-controls";
import { APP_DESTINATIONS, defaultPageFilter } from "../navigation";

export type PageFilters = Record<AppPageDestination, string>;

export function createPageFilters(): PageFilters {
  // 页面目的地的清单只有一处（navigation.APP_DESTINATIONS）；漏一页就会在切页时读到 undefined。
  return Object.fromEntries(
    APP_DESTINATIONS
      .filter((destination): destination is AppPageDestination => destination !== "chat")
      .map((destination) => [destination, defaultPageFilter(destination)]),
  ) as PageFilters;
}

export function pageFilterFor(destination: AppDestination, filters: PageFilters): string {
  return destination === "chat" ? "" : filters[destination];
}

export function withPageFilter(
  filters: PageFilters,
  destination: AppPageDestination,
  filter: string,
): PageFilters {
  return { ...filters, [destination]: filter };
}

export function useWorkbenchDestination(
  setSettingsOpen: Dispatch<SetStateAction<boolean>>,
) {
  const [destination, setDestination] = useState<AppDestination>("chat");
  const [pageFilters, setPageFilters] = useState<PageFilters>(createPageFilters);

  const openDestination = useCallback((next: AppDestination): void => {
    setSettingsOpen(false);
    setDestination(next);
  }, [setSettingsOpen]);

  const pageFilter = pageFilterFor(destination, pageFilters);
  const setPageFilter = useCallback((filter: string): void => {
    if (destination === "chat") return;
    setPageFilters((current) => withPageFilter(current, destination, filter));
  }, [destination]);

  return { destination, pageFilter, openDestination, setPageFilter };
}
