import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { projectContextConnections, type ConnectionState, type ContextSection, type ContextTab } from "../derived/context-pane";

export interface ContextPaneControl {
  open: boolean;
  onOpenChange(open: boolean): void;
}

/** 只持有 Context 的 section/tab UI 状态；开合权仍属于 chrome.ts 的唯一检查器状态。 */
export function useContextPane(control: ContextPaneControl): {
  section: ContextSection;
  setSection: Dispatch<SetStateAction<ContextSection>>;
  tab: ContextTab;
  setTab: Dispatch<SetStateAction<ContextTab>>;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
} {
  const [section, setSection] = useState<ContextSection>("context");
  const [tab, setTab] = useState<ContextTab>("changes");
  const setOpen: Dispatch<SetStateAction<boolean>> = useCallback((next) => {
    const value = typeof next === "function" ? next(control.open) : next;
    control.onOpenChange(value);
  }, [control.open, control.onOpenChange]);
  return { section, setSection, tab, setTab, open: control.open, setOpen };
}

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/** 只读连接面：配置从不冒充 live；工作区变化后旧请求不得回写。 */
export function useContextConnections(workspace: string | null): {
  connections: ConnectionState[];
  loading: boolean;
  error: string | null;
  retry(): void;
} {
  const [connections, setConnections] = useState<ConnectionState[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const retry = useCallback(() => { setRevision((value) => value + 1); }, []);
  useEffect(() => {
    const current = ++generation.current;
    setLoading(true);
    setError(null);
    void Promise.allSettled([
      window.agent.getState(),
      window.agent.pluginsInstalled(),
      window.agent.imList(),
    ]).then(([stateResult, pluginsResult, channelsResult]) => {
      if (generation.current !== current) return;
      const issues: string[] = [];
      const runtime = stateResult.status === "fulfilled" ? stateResult.value.plugins : undefined;
      if (stateResult.status === "rejected") issues.push(stateResult.reason);
      const installed = pluginsResult.status === "fulfilled" ? pluginsResult.value : [];
      if (pluginsResult.status === "rejected") issues.push(pluginsResult.reason);
      const channels = channelsResult.status === "fulfilled" && channelsResult.value.ok === true
        ? channelsResult.value.connections ?? []
        : [];
      if (channelsResult.status === "rejected") issues.push(channelsResult.reason);
      else if (channelsResult.value.ok !== true) issues.push(channelsResult.value.error ?? "channel-status-unavailable");
      setConnections(projectContextConnections(runtime, installed, channels, workspace));
      setError(issues.length === 0 ? null : issues.map(errorText).join("; "));
      setLoading(false);
    });
    return () => { generation.current += 1; };
  }, [workspace, revision]);
  return { connections, loading, error, retry };
}
