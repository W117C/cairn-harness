// 应用页编排宿主（插件 / 技能 / 工作树 / 记忆 / 自动化 / 进化 / 用量）。
// 各子面板按职责独立成件；本模块只负责快照拉取（getState / scheduleSnapshot）、
// 局部错误隔离与分区派发，并保持原公开导出契约。
// 2026-12-02：页面骨架改用 ui/PageShell（列表页 960），进化 / 用量成为主窗口只读看板。
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { defaultPageFilter } from "../navigation";
import { windowWorkspaceApplied } from "../state/window-workspace";
import {
  appPageSnapshotReducer,
  createAppPageSnapshotState,
} from "../state/app-page-snapshot";
import { AutomationPane, buildSchedule, scheduleLabel, scheduleToForm } from "./AutomationPane";
import { ErrorStrip } from "./ErrorStrip";
import { MemoryPane } from "./MemoryPane";
import { PluginsPane } from "./PluginsPane";
import { PluginsDestination } from "./plugins/PluginsWorkspace";
import { PAGE_META, PAGE_ORDER, type PageId, type SectionId } from "./settings-nav";
import { EmptyState, PageShell } from "./ui";
import { SkillsPane } from "./SkillsPane";
import { WorktreesPane } from "./WorktreesPane";
import { EvolveSection } from "./settings/EvolveSection";
import { UsageSection } from "./settings/UsageSection";
import { useStrings } from "../state/locale";

export {
  AutomationPane,
  MemoryPane,
  PAGE_META,
  PAGE_ORDER,
  PluginsPane,
  SkillsPane,
  buildSchedule,
  scheduleLabel,
  scheduleToForm,
  type PageId,
};

/** 页体：按 page 自取一份 getState() 快照并渲染对应面板（宿主只管分区切换，不管数据）。 */
export function AppPageBody(props: {
  page: PageId;
  filter?: string;
  onFilter?: (filter: string) => void;
  workspace?: string | null;
  mutationBlocked?: boolean;
  /** 打开设置并落到某个分区（记忆页的「记忆设置…」用它；不给 = 不显示该入口）。 */
  onOpenSection?: (id: SectionId) => void;
}): React.JSX.Element {
  const STR = useStrings();
  const [snapshotState, dispatch] = useReducer(
    appPageSnapshotReducer,
    props.page,
    (page) => createAppPageSnapshotState(page, props.workspace),
  );
  const [operationError, setOperationError] = useState<string | null>(null);
  const requestGeneration = useRef(0);
  const [fallbackFilters, setFallbackFilters] = useState<Partial<Record<PageId, string>>>({});
  const activeFilter = props.filter ?? fallbackFilters[props.page] ?? defaultPageFilter(props.page);
  const setFallbackFilter = useCallback((filter: string): void => {
    setFallbackFilters((current) => ({ ...current, [props.page]: filter }));
  }, [props.page]);
  const setActiveFilter = props.onFilter ?? setFallbackFilter;
  // 目的地内的操作失败只落在本页的 error strip：不能同时写工作台的 lastError，
  // 否则切回对话会看到一条属于自动化/记忆页的错误（第 815 页 app-shell 冒烟发现）。
  const reportError = useCallback((message: string): void => {
    setOperationError(message);
  }, []);

  const refresh = useCallback(() => {
    const page = props.page;
    const generation = ++requestGeneration.current;
    dispatch({ type: "start", page, generation, workspace: props.workspace });
    const resolve = (snapshot: Parameters<typeof appPageSnapshotReducer>[0]["snapshot"]): void => {
      if (snapshot !== null) dispatch({ type: "resolve", page, generation, snapshot });
    };
    const reject = (message: string): void => {
      dispatch({ type: "reject", page, generation, message });
    };
    // 快照读的是窗口工作区指针（getState / scheduleSnapshot）：切换与读常在同一拍发出。
    void windowWorkspaceApplied().then(() => {
      if (requestGeneration.current !== generation) return;
      if (page === "automation") {
        void window.agent.scheduleSnapshot().then((schedule) => resolve({ schedule })).catch((err: unknown) => {
          reject(`调度快照读取失败：${err instanceof Error ? err.message : String(err)}`);
        });
        return;
      }
      void window.agent.getState().then((snapshot) => resolve(snapshot)).catch((err: unknown) => {
        reject(`快照读取失败：${err instanceof Error ? err.message : String(err)}`);
      });
    });
  }, [props.page, props.workspace]);

  // 进化 / 用量是自取数的只读看板，不读 getState 快照（也不该等它）。
  const snapshotless = props.page === "evolve" || props.page === "usage";
  useEffect(() => {
    if (props.page === "plugins" || snapshotless) return;
    refresh();
    return () => { requestGeneration.current += 1; };
  }, [props.page, props.workspace, refresh, snapshotless]);
  useEffect(() => { setOperationError(null); }, [props.page]);

  const currentSurface = snapshotState.page === props.page && snapshotState.workspace === props.workspace;
  const snapshot = currentSurface ? snapshotState.snapshot : null;
  const loadError = currentSurface ? snapshotState.loadError : null;

  const title = props.page === "evolve" ? STR.sidebar.pageEvolve : props.page === "usage" ? STR.sidebar.pageUsage : PAGE_META[props.page].label;
  const stateFrame = (message: string, error = false): React.JSX.Element => (
    <PageShell
      title={title}
      width="list"
      actions={<button type="button" className="ui-btn" onClick={refresh}>{STR.common.retry}</button>}
    >
      <div className="ap-empty" role={error ? "alert" : "status"}>{message}</div>
    </PageShell>
  );

  if (props.page === "evolve" || props.page === "usage") {
    return (
      <div className="ap-body" aria-label={PAGE_META[props.page].label}>
        {operationError !== null && (
          <div className="ap-error-host">
            <ErrorStrip message={operationError} onDismiss={() => { setOperationError(null); }} />
          </div>
        )}
        {props.page === "evolve" ? <EvolveSection /> : <UsageSection />}
      </div>
    );
  }

  return (
    <div className="ap-body" aria-label={PAGE_META[props.page].label}>
      {operationError !== null && (
        <div className="ap-error-host">
          <ErrorStrip message={operationError} onDismiss={() => { setOperationError(null); }} />
        </div>
      )}
      {props.page === "plugins" ? (
        <PluginsDestination
          workspace={props.workspace ?? null}
          onError={reportError}
          filter={activeFilter}
          onFilter={setActiveFilter}
          mutationBlocked={props.mutationBlocked === true}
        />
      ) : (
        <>
          {loadError !== null
            ? stateFrame(loadError, true)
            : snapshot === null && stateFrame("正在读取…")}
          {loadError === null && snapshot !== null && props.page === "automation" && (
            snapshot.schedule === undefined
              ? stateFrame("调度器未初始化")
              : <AutomationPane snap={snapshot.schedule} onError={reportError} refresh={refresh} filter={activeFilter} onFilter={setActiveFilter}
                  {...(props.workspace === undefined ? {} : { workspace: props.workspace })} />
          )}
          {loadError === null && snapshot !== null && props.page === "skills" && (
            snapshot.plugins === undefined
              ? stateFrame("插件运行时未加载")
              : <SkillsPane snap={snapshot.plugins} onError={reportError} refresh={refresh} workspace={props.workspace ?? null} filter={activeFilter} onFilter={setActiveFilter} />
          )}
          {loadError === null && snapshot !== null && props.page === "memory" && (
            snapshot.memory === undefined
              ? stateFrame("记忆层未初始化")
              : <MemoryPane
                snap={snapshot.memory}
                onError={reportError}
                refresh={refresh}
                filter={activeFilter}
                onFilter={setActiveFilter}
                {...(props.onOpenSection !== undefined ? { onOpenMemorySettings: () => { props.onOpenSection?.("advanced"); } } : {})}
              />
          )}
          {loadError === null && snapshot !== null && props.page === "worktrees" && (
            snapshot.worktree === undefined
              ? (
                <PageShell title={PAGE_META.worktrees.label} width="list">
                  <EmptyState text="先在侧栏打开一个文件夹，工作树会列出它的隔离分支与残留。" />
                </PageShell>
              )
              : <WorktreesPane snap={snapshot.worktree} onError={reportError} refresh={refresh} />
          )}
        </>
      )}
    </div>
  );
}
