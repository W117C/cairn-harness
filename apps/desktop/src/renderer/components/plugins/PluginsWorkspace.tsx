import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, LoaderCircle } from "lucide-react";
import type { PluginFeatureToggles } from "../../../../../../src/main/plugin-install-registry";
import {
  curatedFallbackRow,
  filterPluginRows,
  type PluginCapabilityCategory,
  type PluginRowView,
} from "../../derived/plugins";
import {
  usePluginsMarketplace,
  type PluginsMarketplaceState,
} from "../../state/plugins-marketplace";
import { PAGE_CONTEXT_ITEMS, type PageFilterItem } from "../../navigation";
import { PageFrame } from "../PageFrame";
import { PluginDetail } from "./PluginDetail";
import { PluginDiscover } from "./PluginDiscover";
import { PluginImportMenu } from "./PluginImportMenu";
import { PluginInstalled } from "./PluginInstalled";
import { PluginReview } from "./PluginReview";
import { PluginUpdates } from "./PluginUpdates";
import "./plugins.css";

const VIEW_FILTERS = new Set(["discover", "installed", "updates"]);
// 兼容入口（2026-11-02）：命令面板/持久化筛选仍可能送来旧的视图 id（如 `updates`）。
// 视图现在归页内标签条，但旧值不能静默失效 ⇒ 收到就落到页内同一份视图状态。
function normalizeView(id: string | undefined, current: "discover" | "installed" | "updates"): "discover" | "installed" | "updates" {
  return id !== undefined && VIEW_FILTERS.has(id) ? (id as "discover" | "installed" | "updates") : current;
}
const CATEGORY_FILTERS = new Set<PluginCapabilityCategory>([
  "skills",
  "commands",
  "agents",
  "hooks",
  "mcp",
  "lsp",
]);

const JOB_LABEL = {
  queued: "等待处理",
  resolving: "正在获取来源",
  verifying: "正在扫描与校验",
  review: "等待确认",
  installing: "正在写入",
  succeeded: "已完成",
  failed: "操作失败",
  cancelled: "已取消",
} as const;

const INSTALLED_PLUGIN_FILTERS: readonly PageFilterItem[] = PAGE_CONTEXT_ITEMS.plugins.filter((item) => item.id !== "favorites");
const EMPTY_PLUGIN_FILTERS: readonly PageFilterItem[] = [];
// 参考设计（2026-12-22）：工具条三段筛选 = 全部 / 连接器(MCP) / 技能；其余分类仍走筛选下拉与左侧上下文栏。
const PLUGIN_SEGMENTS: readonly (readonly [string, string])[] = [
  ["all", "全部"],
  ["mcp", "连接器"],
  ["skills", "技能"],
];

export interface PluginsWorkspaceProps {
  readonly state: PluginsMarketplaceState;
  readonly className?: string;
  readonly activeFilter?: string;
  readonly onFilter?: (id: string) => void;
  readonly onContextItems?: (items: readonly PageFilterItem[] | null) => void;
  readonly mutationBlocked?: boolean;
  /** 打开设置·技能中心（插件里的技能分类 ≠ 独立技能；后者要去技能中心管理）。 */
  readonly onOpenSkills?: () => void;
  readonly onError?: (message: string) => void;
}

export function PluginsWorkspace(props: PluginsWorkspaceProps): React.JSX.Element {
  const { state } = props;
  const [toggleError, setToggleError] = useState<string | null>(null);
  const externalCategory = props.activeFilter !== undefined && CATEGORY_FILTERS.has(props.activeFilter as PluginCapabilityCategory)
    ? props.activeFilter as PluginCapabilityCategory
    : null;
  const effectiveCategory = props.activeFilter === "all" || props.activeFilter === "favorites"
    ? "all"
    : externalCategory ?? state.category;
  const favoriteOnly = props.activeFilter === undefined ? state.favoriteOnly : props.activeFilter === "favorites";
  // 2026-11-02：视图只由页内标签条决定 —— 页头筛选与左侧上下文栏都不再间接切视图
  // （此前三处入口互相改写同一个筛选值，用户点「已安装」后再点分类会被弹回发现页）。
  const effectiveView = normalizeView(props.activeFilter, state.view);
  useEffect(() => {
    if (props.onContextItems === undefined) return;
    if (effectiveView === "discover") props.onContextItems(null);
    else if (effectiveView === "installed") props.onContextItems(INSTALLED_PLUGIN_FILTERS);
    else props.onContextItems(EMPTY_PLUGIN_FILTERS);
  }, [effectiveView, props.onContextItems]);
  // 分类筛选里没有视图项了：`all` = 全部能力，`favorites` = 精选。
  const activeFilter = props.activeFilter ?? (
    favoriteOnly ? "favorites" : effectiveCategory !== "all" ? effectiveCategory : "all"
  );
  const busy = state.activeJob !== null
    && state.activeJob.state !== "review"
    && state.activeJob.state !== "succeeded"
    && state.activeJob.state !== "failed"
    && state.activeJob.state !== "cancelled";
  const mutationBlocked = props.mutationBlocked === true || busy;
  const visibleRows = useMemo(
    () => filterPluginRows(state.rows, state.query, effectiveCategory)
      .filter((row) => !favoriteOnly || row.favorite),
    [state.rows, state.query, effectiveCategory, favoriteOnly],
  );
  const discoverRows = useMemo(
    () => visibleRows.filter((row) => row.catalogEntry !== null),
    [visibleRows],
  );
  const installedRows = useMemo(
    () => state.rows.filter((row) => row.installed !== null),
    [state.rows],
  );
  const yourRows = useMemo(
    () => visibleRows.filter((row) => row.installed !== null || row.runtime !== null),
    [visibleRows],
  );
  const curatedSelectedEntry = state.selectedId !== null && state.catalog.curated !== undefined
    ? state.catalog.curated.entries.find((entry) => entry.id === state.selectedId) ?? null
    : null;
  const curatedFallbackSelection = curatedSelectedEntry === null
    ? null
    : curatedFallbackRow(curatedSelectedEntry, state.installed, state.runtime, state.favorites);
  const selected = useMemo(
    () => (state.selectedId === null
      ? null
      : state.rows.find((row) => row.id === state.selectedId) ?? curatedFallbackSelection),
    [state.rows, state.selectedId, curatedFallbackSelection],
  );

  const setPluginFeatureToggles = async (row: PluginRowView, toggles: PluginFeatureToggles): Promise<void> => {
    const installed = row.installed;
    if (installed === null) return;
    setToggleError(null);
    const workspace = installed.scope === "project" ? (installed.workspace ?? state.workspace ?? null) : null;
    try {
      const result = await window.agent.setPluginFeatureToggles(
        installed.entryId,
        installed.scope,
        workspace,
        toggles,
      );
      if (!result.ok) {
        const message = result.error ?? "插件能力开关更新失败";
        setToggleError(message);
        props.onError?.(message);
        return;
      }
      state.refresh();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setToggleError(message);
      props.onError?.(message);
    }
  };

  const selectFilter = (id: string): void => {
    props.onFilter?.(id);
    if (id === "all") {
      state.setFavoriteOnly(false);
      state.setCategory("all");
      return;
    }
    if (id === "favorites") {
      state.setFavoriteOnly(true);
      state.setCategory("all");
      return;
    }
    if (CATEGORY_FILTERS.has(id as PluginCapabilityCategory)) {
      state.setFavoriteOnly(false);
      state.setCategory(id as PluginCapabilityCategory);
    }
  };

  const closeDetail = (): void => { state.select(null); };

  return (
    <div className={`plugins-workspace${props.className === undefined ? "" : ` ${props.className}`}`} data-marketplace-view={effectiveView}>
      <PageFrame
        title="插件"
        views={effectiveView === "discover" ? (
          <div className="plugin-segments" role="group" aria-label="按能力筛选">
            {PLUGIN_SEGMENTS.map(([id, label]) => (
              <button
                key={id}
                type="button"
                className={"plugin-segment" + (activeFilter === id ? " on" : "")}
                aria-pressed={activeFilter === id}
                onClick={() => { selectFilter(id); }}
              >{label}</button>
            ))}
          </div>
        ) : undefined}
        actions={(
          <PluginImportMenu
            workspaceAvailable={state.workspace !== null}
            disabled={mutationBlocked}
            onImport={(request, scope) => state.importPlugin(request, scope)}
          />
        )}
        search={{ label: "搜索插件", value: state.query, onChange: state.setQuery }}
        onRefresh={state.refresh}
        filters={effectiveView === "discover" ? PAGE_CONTEXT_ITEMS.plugins : undefined}
        activeFilter={activeFilter}
        onFilter={selectFilter}
      >
        <nav className="plugin-tabs" aria-label="插件视图">
          {([
            ["discover", "发现"],
            ["installed", `已安装${installedRows.length > 0 ? ` ${String(installedRows.length)}` : ""}`],
            ["updates", `可更新${state.updates.length > 0 ? ` ${String(state.updates.length)}` : ""}`],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-current={effectiveView === id ? "page" : undefined}
              onClick={() => { state.setView(id); }}
            >
              {label}
            </button>
          ))}
          {props.onOpenSkills !== undefined && (
            <button
              type="button"
              className="plugin-tabs-link"
              onClick={props.onOpenSkills}
              title="管理独立技能（不随插件安装）"
            >
              技能中心 →
            </button>
          )}
        </nav>

        {state.notice !== null && (
          <div className="plugin-notice" role="status">
            <span>{state.notice}</span>
            <button type="button" className="plugin-text-btn" onClick={state.dismissNotice}>关闭</button>
          </div>
        )}

        {toggleError !== null && (
          <div className="plugin-inline-state plugin-inline-error" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>{toggleError}</span>
            <button type="button" className="plugin-text-btn" onClick={() => { setToggleError(null); }}>关闭</button>
          </div>
        )}

        {state.installedStatus === "error" && (
          <div className="plugin-inline-state plugin-inline-error" role="alert">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>已安装列表读取失败</span>
            {state.installedError !== null && <span className="plugin-muted">{state.installedError}</span>}
            <button type="button" className="plugin-text-btn" onClick={state.refresh}>重试</button>
          </div>
        )}
        {state.runtimeStatus === "error" && (
          <div className="plugin-inline-state" role="status">
            <AlertTriangle size={15} aria-hidden="true" />
            <span>运行时扫描不可用</span>
            {state.runtimeError !== null && <span className="plugin-muted">{state.runtimeError}</span>}
          </div>
        )}

        {state.activeJob !== null && state.review === null && (
          <div className="plugin-job" data-plugin-job-state={state.activeJob.state} role="status">
            {state.activeJob.state === "failed" ? <AlertTriangle size={15} aria-hidden="true" />
              : state.activeJob.state === "succeeded" ? <CheckCircle2 size={15} aria-hidden="true" />
                : <LoaderCircle className="plugin-spin" size={15} aria-hidden="true" />}
            <span>{JOB_LABEL[state.activeJob.state]}</span>
            {state.activeJob.error !== undefined && <span className="plugin-muted">{state.activeJob.error}</span>}
            {state.activeJob.state === "review" && (
              <button type="button" className="plugin-text-btn" onClick={state.reopenReview}>继续审查</button>
            )}
          </div>
        )}

        <div className="plugin-view-body">
          {effectiveView === "discover" && (
            <PluginDiscover
              state={state}
              rows={discoverRows}
              yourRows={yourRows}
              category={effectiveCategory}
              favoriteOnly={favoriteOnly}
              showShelves={state.query.trim() === "" && effectiveCategory === "all" && !favoriteOnly}
              mutationBlocked={mutationBlocked}
              busy={busy}
            />
          )}
          {effectiveView === "installed" && (
            <PluginInstalled
              state={state}
              rows={visibleRows}
              busy={busy}
              mutationBlocked={props.mutationBlocked === true}
              onFeatureToggles={setPluginFeatureToggles}
            />
          )}
          {effectiveView === "updates" && (
            <PluginUpdates
              state={state}
              updates={state.updates}
              installedRows={installedRows}
              busy={busy}
              mutationBlocked={props.mutationBlocked === true}
            />
          )}
        </div>
      </PageFrame>

      {state.review !== null ? (
        <PluginReview
          state={state.review}
          busy={props.mutationBlocked === true}
          onCommit={state.commitReview}
          onClose={state.closeReview}
          onCancel={state.cancelReview}
        />
      ) : selected !== null ? (
        <PluginDetail
          row={selected}
          mutationBlocked={mutationBlocked}
          onClose={closeDetail}
          onFavorite={() => { state.toggleFavorite(selected.id); }}
          onInstall={() => state.installPlugin(selected.id, state.workspace === null ? "user" : "project")}
          onUpdate={() => state.updatePlugin(selected)}
          onEnabled={(enabled) => state.setPluginEnabled(selected, enabled)}
          onUninstall={() => state.uninstallPlugin(selected)}
          onConfigure={(values) => state.configurePlugin(selected, values)}
          onFeatureToggles={(toggles) => setPluginFeatureToggles(selected, toggles)}
          onImportLocal={(sourcePath) => { void state.importPlugin({ kind: "local", sourcePath }, state.workspace === null ? "user" : "project"); }}
        />
      ) : null}
    </div>
  );
}

export function PluginsDestination(props: {
  readonly workspace: string | null;
  readonly onError: (message: string) => void;
  readonly filter?: string;
  readonly onFilter?: (id: string) => void;
  readonly onContextItems?: (items: readonly PageFilterItem[] | null) => void;
  readonly onUpdateCount?: (count: number) => void;
  readonly mutationBlocked?: boolean;
  readonly className?: string;
  readonly onOpenSkills?: () => void;
}): React.JSX.Element {
  const state = usePluginsMarketplace({ workspace: props.workspace, onError: props.onError });
  useEffect(() => {
    props.onUpdateCount?.(state.updates.length);
  }, [props.onUpdateCount, state.updates.length]);
  return (
    <PluginsWorkspace
      state={state}
      {...(props.filter !== undefined ? { activeFilter: props.filter } : {})}
      {...(props.onFilter !== undefined ? { onFilter: props.onFilter } : {})}
      {...(props.onContextItems !== undefined ? { onContextItems: props.onContextItems } : {})}
      {...(props.mutationBlocked !== undefined ? { mutationBlocked: props.mutationBlocked } : {})}
      {...(props.className !== undefined ? { className: props.className } : {})}
      {...(props.onOpenSkills !== undefined ? { onOpenSkills: props.onOpenSkills } : {})}
      onError={props.onError}
    />
  );
}
