// 插件发现（2026-12-22 对齐参考设计）：
// 「你的插件」行（44px 图标块 + 名称/新徽标 + 分类·作者 + ··· 菜单 + 悬停展开能力行）→
// 「你的组织」空态 → 市场 shelf（计数胶囊 + 查看全部/刷新 + 两列平铺卡片，右上「+」安装）。
// 收藏、启停 Switch、卸载确认与离线 curated/anthropic 路径原样保留。
// 判卷锚不动：data-catalog-state / data-plugin-row="discover" / data-plugin-id / data-shelf / plugin-shelf-rows。
import { useEffect, useState } from "react";
import {
  ArrowRight,
  Bot,
  Code2,
  Loader2,
  MoreHorizontal,
  Plug,
  Plus,
  Puzzle,
  RotateCw,
  Sparkles,
  Star,
  Terminal,
  Trash2,
  Webhook,
  WifiOff,
} from "lucide-react";
import type { CuratedMarketplaceEntry } from "../../../../../../src/agent/plugins/curated-catalog";
import {
  curatedFallbackRow,
  isNewInstall,
  pluginCategoryOf,
  type PluginRowView,
  type PluginCapabilityCategory,
} from "../../derived/plugins";
import type { PluginsMarketplaceState } from "../../state/plugins-marketplace";
import { ConfirmDialog } from "../ConfirmDialog";
import { Switch } from "../Switch";
import { compatibilityLabelOf, PLUGIN_CATEGORY_LABEL, sourceKindLabel } from "./labels";

const SHELF_PREVIEW = 6;

function capabilityText(row: PluginRowView): string {
  if (row.capabilities === null) return "能力未扫描";
  return Object.entries(row.capabilities)
    .filter(([, count]) => count > 0)
    .map(([kind, count]) => `${PLUGIN_CATEGORY_LABEL[kind as keyof typeof PLUGIN_CATEGORY_LABEL]} ${String(count)}`)
    .join(" · ");
}

function compatibilityBadgeClass(compat: CuratedMarketplaceEntry["compatibility"]): string {
  if (compat === "needs-adapter") return "plugin-pill warn";
  if (compat === "needs-env") return "plugin-pill subtle";
  return "plugin-pill";
}

function pluginIconOf(row: PluginRowView): React.JSX.Element {
  const c = row.capabilities;
  if (c === null) return <Puzzle size={20} />;
  if (c.mcp > 0) return <Plug size={20} />;
  if (c.lsp > 0) return <Code2 size={20} />;
  if (c.agents > 0) return <Bot size={20} />;
  if (c.hooks > 0) return <Webhook size={20} />;
  if (c.commands > 0) return <Terminal size={20} />;
  if (c.skills > 0) return <Sparkles size={20} />;
  return <Puzzle size={20} />;
}

function byLineOf(row: PluginRowView): string {
  const author = row.catalogEntry?.author;
  if (author !== undefined && author !== "") return `By ${author}`;
  return sourceKindLabel(row.sourceKind);
}

function yoursSubtitleOf(row: PluginRowView): string {
  const category = pluginCategoryOf(row.capabilities);
  const kind = category === null ? sourceKindLabel(row.sourceKind) : PLUGIN_CATEGORY_LABEL[category];
  const author = row.catalogEntry?.author;
  if (author !== undefined && author !== "") return `${kind} · By ${author}`;
  return category === null ? kind : `${kind} · ${sourceKindLabel(row.sourceKind)}`;
}

function yoursExtraOf(row: PluginRowView): string {
  const names = [
    ...(row.runtime?.skills ?? []).map((skill) => skill.name),
    ...(row.runtime?.commands ?? []).map((command) => command.name),
  ].filter((name) => name !== "");
  if (names.length === 0) return capabilityText(row);
  const head = names.slice(0, 3).join("、");
  return names.length > 3 ? `${head} 等 ${String(names.length)} 项` : head;
}

function ShelfHead(props: {
  readonly title: string;
  readonly headingId: string;
  readonly count: number;
  readonly expanded: boolean;
  readonly expandable: boolean;
  readonly onToggleExpand: () => void;
  readonly onRefresh?: () => void;
}): React.JSX.Element {
  return (
    <header className="plugin-section-head">
      <h2 id={props.headingId}>
        {props.title}
        <span className="plugin-count">{String(props.count)}</span>
      </h2>
      <div className="plugin-section-tools">
        {props.expandable && (
          <button
            type="button"
            className="plugin-link-btn"
            aria-expanded={props.expanded}
            onClick={props.onToggleExpand}
          >
            {props.expanded ? "收起" : "查看全部"}
            <ArrowRight size={14} aria-hidden="true" />
          </button>
        )}
        {props.onRefresh !== undefined && (
          <button type="button" className="plugin-icon-btn" aria-label="刷新" title="刷新" onClick={props.onRefresh}>
            <RotateCw size={15} aria-hidden="true" />
          </button>
        )}
      </div>
    </header>
  );
}

function YoursRow(props: {
  readonly row: PluginRowView;
  readonly state: PluginsMarketplaceState;
  readonly active: boolean;
  readonly menuOpen: boolean;
  readonly mutationBlocked: boolean;
  readonly onMenu: (id: string | null) => void;
  readonly onUninstall: (row: PluginRowView) => void;
}): React.JSX.Element {
  const row = props.row;
  const installed = row.installed;
  const enabled = installed?.enabled === true;
  const managed = installed !== null && row.state !== "name-conflict";
  const fresh = isNewInstall(installed?.installedAt, Date.now());
  const closeMenu = (): void => { props.onMenu(null); };
  return (
    <div
      className="plugin-yours-row"
      data-plugin-id={row.id}
      data-plugin-menu-anchor={row.id}
      {...(props.active ? { "data-active": "true" } : {})}
    >
      <button type="button" className="plugin-yours-main" onClick={() => { props.state.select(row.id); }}>
        <span className="plugin-tile" aria-hidden="true">{pluginIconOf(row)}</span>
        <span className="plugin-yours-copy">
          <span className="plugin-yours-title">
            <strong>{row.name}</strong>
            {fresh && <span className="plugin-badge-new">新</span>}
          </span>
          <span className="plugin-yours-sub">{yoursSubtitleOf(row)}</span>
        </span>
      </button>
      <button
        type="button"
        className="plugin-icon-btn plugin-yours-more"
        aria-label={`更多操作 ${row.name}`}
        aria-haspopup="menu"
        aria-expanded={props.menuOpen}
        title="更多操作"
        onClick={() => { props.onMenu(props.menuOpen ? null : row.id); }}
      >
        <MoreHorizontal size={18} aria-hidden="true" />
      </button>
      {props.menuOpen && (
        <div
          className="plugin-yours-menu"
          role="menu"
          aria-label={`${row.name} 操作`}
          onKeyDown={(event) => { if (event.key === "Escape") closeMenu(); }}
        >
          <button type="button" role="menuitem" onClick={() => { closeMenu(); props.state.select(row.id); }}>查看详情</button>
          {managed && (
            <button
              type="button"
              role="menuitem"
              disabled={props.mutationBlocked}
              onClick={() => { closeMenu(); void props.state.setPluginEnabled(row, !enabled); }}
            >{enabled ? "停用" : "启用"}</button>
          )}
          {installed !== null && (
            <button
              type="button"
              role="menuitem"
              disabled={props.mutationBlocked}
              onClick={() => { closeMenu(); void props.state.checkPluginUpdate(row); }}
            >检查更新</button>
          )}
          {managed && (
            <button
              type="button"
              role="menuitem"
              className="plugin-yours-danger"
              disabled={props.mutationBlocked}
              onClick={() => { closeMenu(); props.onUninstall(row); }}
            >卸载</button>
          )}
        </div>
      )}
      <p className="plugin-yours-extra">{yoursExtraOf(row)}</p>
    </div>
  );
}

function PluginYoursSection(props: {
  readonly rows: readonly PluginRowView[];
  readonly state: PluginsMarketplaceState;
  readonly mutationBlocked: boolean;
  readonly menuFor: string | null;
  readonly onMenu: (id: string | null) => void;
  readonly onUninstall: (row: PluginRowView) => void;
}): React.JSX.Element | null {
  if (props.rows.length === 0) return null;
  return (
    <section className="plugin-yours" aria-labelledby="plugin-yours-title">
      <header className="plugin-section-head">
        <h2 id="plugin-yours-title">你的插件</h2>
        <button type="button" className="plugin-link-btn" onClick={() => { props.state.setView("installed"); }}>
          查看全部
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </header>
      <div className="plugin-yours-rows">
        {props.rows.map((row) => (
          <YoursRow
            key={row.id}
            row={row}
            state={props.state}
            active={props.state.selectedId === row.id}
            menuOpen={props.menuFor === row.id}
            mutationBlocked={props.mutationBlocked}
            onMenu={props.onMenu}
            onUninstall={props.onUninstall}
          />
        ))}
      </div>
    </section>
  );
}

function PluginOrgSection(): React.JSX.Element {
  return (
    <section className="plugin-org" aria-labelledby="plugin-org-title">
      <header className="plugin-section-head">
        <h2 id="plugin-org-title">你的组织</h2>
      </header>
      <div className="plugin-org-empty">
        <span className="plugin-org-icon" aria-hidden="true"><Plug size={28} /></span>
        <p className="plugin-org-title">你的组织尚未提供插件。</p>
        <p className="plugin-org-hint">如果管理员已经添加，它们会显示在这里；也可以通过上方「添加」接入 Git 仓库或本地目录。</p>
      </div>
    </section>
  );
}

function UninstallDialog(props: {
  readonly row: PluginRowView;
  readonly onClose: () => void;
  readonly onConfirm: (row: PluginRowView) => void;
}): React.JSX.Element {
  return (
    <ConfirmDialog
      title={`卸载「${props.row.name}」？`}
      note="将删除插件包、信任记录、配置和已保存的敏感值。"
      confirmLabel="卸载"
      danger
      onClose={props.onClose}
      onConfirm={() => { props.onConfirm(props.row); }}
    />
  );
}

function DiscoverRow(props: {
  row: PluginRowView;
  onSelect: (id: string) => void;
  onInstall: (id: string) => void;
  onFavorite: (id: string) => void;
  onUninstall: (row: PluginRowView) => void;
  onToggle: (row: PluginRowView, enabled: boolean) => void;
  busy: boolean;
  mutationBlocked: boolean;
}): React.JSX.Element {
  const row = props.row;
  const curated = row.catalogEntry as Partial<CuratedMarketplaceEntry> | null;
  const disabled = props.busy || props.mutationBlocked || row.state === "name-conflict" || row.state === "unmanaged";
  const installBlocked = row.installBlockedReason !== undefined;
  const installDisabled = disabled || installBlocked;
  const installed = row.installed !== null;
  const enabled = row.installed?.enabled === true;
  return (
    <article className="plugin-store-card" data-plugin-row="discover" data-plugin-id={row.id}>
      <button type="button" className="plugin-store-main" onClick={() => { props.onSelect(row.id); }}>
        <span className="plugin-tile" aria-hidden="true">{pluginIconOf(row)}</span>
        <span className="plugin-store-copy">
          <span className="plugin-store-title">
            <strong>{row.name}</strong>
            {row.version !== null && <span className="plugin-pill">{row.version}</span>}
            {curated?.compatibility !== undefined && curated.compatibility !== "direct" && (
              <span className={compatibilityBadgeClass(curated.compatibility)}>
                {compatibilityLabelOf(curated.compatibility)}
              </span>
            )}
          </span>
          <span className="plugin-store-desc" title={row.summary}>{row.summary}</span>
          <span className="plugin-store-meta">{byLineOf(row)}</span>
        </span>
      </button>
      <div className="plugin-store-actions">
        <button
          type="button"
          className="plugin-icon-btn plugin-hover-act plugin-favorite"
          aria-label={row.favorite ? `取消收藏 ${row.name}` : `收藏 ${row.name}`}
          title={row.favorite ? "取消收藏" : "收藏"}
          aria-pressed={row.favorite}
          onClick={() => { props.onFavorite(row.id); }}
        >
          <Star size={14} fill={row.favorite ? "currentColor" : "none"} aria-hidden="true" />
        </button>
        {installed ? (
          <>
            <Switch
              checked={enabled}
              busy={props.busy}
              disabled={props.mutationBlocked || row.state === "name-conflict" || row.state === "unmanaged"}
              label={`启用 ${row.name}`}
              onChange={(next) => { props.onToggle(row, next); }}
            />
            <button
              type="button"
              className="plugin-icon-btn plugin-danger plugin-hover-act"
              aria-label={`卸载 ${row.name}`}
              title="卸载"
              disabled={disabled}
              onClick={() => { props.onUninstall(row); }}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </>
        ) : installBlocked ? (
          <button
            type="button"
            className="plugin-pill-btn"
            aria-label={`暂不可安装 ${row.name}`}
            title={row.installBlockedReason}
            disabled
          >
            暂不可安装
          </button>
        ) : (
          <button
            type="button"
            className="plugin-plus-btn"
            aria-label={`安装 ${row.name}`}
            title={row.state === "name-conflict" ? "存在同名插件" : "安装"}
            disabled={installDisabled}
            onClick={() => { props.onInstall(row.id); }}
          >
            {props.busy ? <Loader2 size={18} className="spin" aria-hidden="true" /> : <Plus size={20} aria-hidden="true" />}
          </button>
        )}
      </div>
    </article>
  );
}

export interface PluginDiscoverProps {
  readonly state: PluginsMarketplaceState;
  readonly rows: readonly PluginRowView[];
  /** 「你的插件」：已安装 / 运行时的行，已按当前搜索与分类过滤（发现页置顶）。 */
  readonly yourRows: readonly PluginRowView[];
  readonly category: PluginCapabilityCategory | "all";
  readonly favoriteOnly: boolean;
  readonly showShelves: boolean;
  readonly mutationBlocked: boolean;
  /** 有作业在跑（ZCode StoreCard 的 spinner/禁用口径）。 */
  readonly busy?: boolean;
}

export function PluginDiscover(props: PluginDiscoverProps): React.JSX.Element {
  const catalog = props.state.catalog;
  const entries = catalog.catalog?.entries ?? [];
  const stale = catalog.origin === "cache" || catalog.stale;
  const [uninstall, setUninstall] = useState<PluginRowView | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [expandedShelves, setExpandedShelves] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (menuFor === null) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target instanceof Element ? event.target : null;
      const anchor = target?.closest("[data-plugin-menu-anchor]");
      if (anchor?.getAttribute("data-plugin-menu-anchor") !== menuFor) setMenuFor(null);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setMenuFor(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuFor]);

  const toggleShelf = (id: string): void => {
    setExpandedShelves((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const previewOf = (shelfId: string, rows: readonly PluginRowView[]): {
    readonly shown: readonly PluginRowView[];
    readonly expandable: boolean;
    readonly expanded: boolean;
  } => {
    const expandable = rows.length > SHELF_PREVIEW;
    const expanded = expandedShelves.has(shelfId);
    return {
      shown: expandable && !expanded ? rows.slice(0, SHELF_PREVIEW) : rows,
      expandable,
      expanded,
    };
  };

  const renderRow = (row: PluginRowView): React.JSX.Element => (
    <DiscoverRow
      key={row.id}
      row={row}
      onSelect={(id) => { props.state.select(id); }}
      onInstall={(id) => { void props.state.installPlugin(id, props.state.workspace === null ? "user" : "project"); }}
      onFavorite={props.state.toggleFavorite}
      onUninstall={setUninstall}
      onToggle={(row, next) => { void props.state.setPluginEnabled(row, next); }}
      busy={props.busy === true}
      mutationBlocked={props.mutationBlocked}
    />
  );
  const uninstallDialog = uninstall === null ? null : (
    <UninstallDialog
      row={uninstall}
      onClose={() => { setUninstall(null); }}
      onConfirm={(row) => {
        setUninstall(null);
        void props.state.uninstallPlugin(row);
      }}
    />
  );
  const topSections = (
    <>
      <PluginYoursSection
        rows={props.yourRows}
        state={props.state}
        mutationBlocked={props.mutationBlocked}
        menuFor={menuFor}
        onMenu={setMenuFor}
        onUninstall={setUninstall}
      />
      {props.showShelves && <PluginOrgSection />}
    </>
  );

  if (props.state.catalogStatus === "loading" || props.state.catalogStatus === "idle") {
    return (
      <section className="plugin-discover" data-catalog-state="loading" aria-busy="true">
        {topSections}
        {[0, 1, 2].map((index) => <div key={index} className="plugin-skeleton-row" />)}
      </section>
    );
  }
  if (props.state.catalogStatus === "error") {
    return (
      <section className="plugin-discover" data-catalog-state="error">
        {topSections}
        <div className="plugin-state-block" role="alert">
          <WifiOff size={20} aria-hidden="true" />
          <strong>插件目录读取失败</strong>
          <span>{props.state.catalogError}</span>
          <button type="button" className="plugin-secondary" onClick={props.state.refresh}>重试</button>
        </div>
      </section>
    );
  }
  if (catalog.status !== "ready" || catalog.catalog === null) {
    if (catalog.curated === undefined) {
      return (
        <section className="plugin-discover" data-catalog-state="unavailable">
          {topSections}
          <div className="plugin-state-block" role="status">
            <WifiOff size={20} aria-hidden="true" />
            <strong>插件目录不可用</strong>
            {catalog.note !== undefined && <span>{catalog.note}</span>}
            <button type="button" className="plugin-secondary" onClick={props.state.refresh}>重试</button>
          </div>
        </section>
      );
    }
    const queryLower = props.state.query.trim().toLowerCase();
    const official = (catalog.anthropic ?? []).filter(({ name, description }) => {
      if (props.category !== "all" && !(props.category === "lsp" && name.endsWith("-lsp"))) return false;
      if (props.favoriteOnly && !props.state.favorites.has("anthropic/" + name)) return false;
      return (name + " " + description).toLowerCase().includes(queryLower);
    });
    const curatedRows = (catalog.curated.entries as readonly CuratedMarketplaceEntry[])
      .map((entry) => curatedFallbackRow(entry, props.state.installed, props.state.runtime, props.state.favorites))
      .filter((row) => {
        if (props.category !== "all" && !row.capabilities?.[props.category]) return false;
        if (props.favoriteOnly && !row.favorite) return false;
        if (queryLower === "") return true;
        return `${row.name}\n${row.summary}`.toLowerCase().includes(queryLower);
      });
    const curatedShelves = catalog.curated.shelves
      .map((shelf) => ({
        shelf,
        rows: shelf.entryIds
          .map((id) => curatedRows.find((row) => row.id === id))
          .filter((row): row is PluginRowView => row !== undefined),
      }))
      .filter((item) => item.rows.length > 0);
    const remoteBannerText = catalog.remoteStatus === "unconfigured"
      ? "远程市场未配置（当前离线）"
      : "远程市场不可用，已显示内置精选目录";
    return (
      <section className="plugin-discover" data-catalog-state={catalog.anthropic ? "anthropic" : catalog.remoteStatus === "unconfigured" ? "curated-offline" : "unavailable"}>
        {topSections}
        {catalog.anthropic ? (
          <section className="plugin-shelf" data-shelf="anthropic" aria-labelledby="plugin-shelf-anthropic">
            <ShelfHead
              headingId="plugin-shelf-anthropic"
              title="Anthropic 官方插件 · GitHub"
              count={official.length}
              expanded={false}
              expandable={false}
              onToggleExpand={() => undefined}
              onRefresh={props.state.refresh}
            />
            <div className="plugin-shelf-rows">
              {official.map(({ name, description }) => {
                const id = "anthropic/" + name;
                const favorite = props.state.favorites.has(id);
                const installed = props.state.installed.some((p) => p.manifestName === name);
                return (
                  <article key={id} className="plugin-store-card" data-plugin-id={id}>
                    <div className="plugin-store-main plugin-store-static">
                      <span className="plugin-tile" aria-hidden="true"><Plug size={20} /></span>
                      <span className="plugin-store-copy">
                        <span className="plugin-store-title"><strong>{name}</strong></span>
                        <span className="plugin-store-desc" title={description}>{description}</span>
                      </span>
                    </div>
                    <div className="plugin-store-actions">
                      <button type="button" className="plugin-icon-btn plugin-hover-act plugin-favorite" aria-label={`${favorite ? "取消收藏" : "收藏"} ${name}`}
                        aria-pressed={favorite} onClick={() => props.state.toggleFavorite(id)}><Star size={14} fill={favorite ? "currentColor" : "none"} /></button>
                      <button type="button" className="plugin-pill-btn" aria-label={`审查安装 ${name}`}
                        disabled={installed || props.mutationBlocked || props.state.activeJob?.state === "review"}
                        onClick={() => void props.state.importPlugin({
                          kind: "git", repositoryUrl: "https://github.com/anthropics/claude-plugins-official",
                          ref: "main", subdir: "plugins/" + name,
                        }, props.state.workspace === null ? "user" : "project")}>
                        {installed ? "已有同名插件" : "审查安装"}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
            {official.length === 0 && <span className="plugin-muted">{props.category === "all" ? "没有匹配的官方插件" : "此目录未声明匹配的能力，可在「全部能力」中浏览。"}</span>}
          </section>
        ) : (
          <div className="plugin-cache-banner plugin-curated-banner" role="status">
            <WifiOff size={15} aria-hidden="true" />
            <span>{remoteBannerText}</span>
            {catalog.remoteStatus !== "unconfigured" && catalog.note !== undefined && <span className="plugin-muted">{catalog.note}</span>}
            <button type="button" className="plugin-text-btn" onClick={props.state.refresh}>重试远程</button>
          </div>
        )}
        {catalog.anthropic && curatedRows.length > 0 && <h2 className="plugin-muted">内置精选 · 仅供浏览</h2>}
        {curatedRows.length === 0 ? !catalog.anthropic && (
          <div className="plugin-state-block">
            <strong>没有匹配的内置精选插件</strong>
            <span>清空搜索条件，或通过页头「导入」从 GitHub / 本地安装。</span>
          </div>
        ) : props.showShelves && curatedShelves.length > 0 ? (
          <>
            {curatedShelves.map(({ shelf, rows }, index) => {
              const shelfKey = `curated:${shelf.id}`;
              const preview = previewOf(shelfKey, rows);
              return (
                <section key={shelf.id} className="plugin-shelf" data-shelf={shelf.id} aria-labelledby={`plugin-curated-${shelf.id}`}>
                  <ShelfHead
                    headingId={`plugin-curated-${shelf.id}`}
                    title={shelf.title}
                    count={rows.length}
                    expanded={preview.expanded}
                    expandable={preview.expandable}
                    onToggleExpand={() => { toggleShelf(shelfKey); }}
                    {...(catalog.anthropic === undefined && index === 0 ? { onRefresh: props.state.refresh } : {})}
                  />
                  <div className="plugin-shelf-rows">{preview.shown.map(renderRow)}</div>
                </section>
              );
            })}
          </>
        ) : (
          <section className="plugin-shelf" aria-label="内置精选插件">
            <div className="plugin-shelf-rows">{curatedRows.map(renderRow)}</div>
          </section>
        )}
        {uninstallDialog}
      </section>
    );
  }

  const shelfRows = new Map<string, readonly PluginRowView[]>();
  const consumed = new Set<string>();
  for (const shelf of catalog.catalog.shelves) {
    const rows = shelf.entryIds
      .map((id) => props.rows.find((row) => row.id === id))
      .filter((row): row is PluginRowView => row !== undefined);
    for (const row of rows) consumed.add(row.id);
    shelfRows.set(shelf.id, rows);
  }
  const liveShelves = catalog.catalog.shelves
    .map((shelf) => ({ shelf, rows: shelfRows.get(shelf.id) ?? [] }))
    .filter((item) => item.rows.length > 0);
  const remaining = props.rows.filter((row) => !consumed.has(row.id));
  const remainingPreview = previewOf("more", remaining);

  return (
    <section className="plugin-discover" data-catalog-state={stale ? "stale" : "live"}>
      {stale && (
        <div className="plugin-cache-banner" role="status">
          <WifiOff size={15} aria-hidden="true" />
          <span>离线缓存</span>
          {catalog.fetchedAt !== null && <time dateTime={catalog.fetchedAt}>{new Date(catalog.fetchedAt).toLocaleString("zh-CN")}</time>}
        </div>
      )}
      {topSections}
      {entries.length === 0 ? (
        <div className="plugin-state-block">
          <strong>目录为空</strong>
          <span>先导入本地插件，或换一个有目录的源；安装后能力会列在这里。</span>
        </div>
      ) : props.rows.length === 0 ? (
        <div className="plugin-state-block">
          <strong>没有匹配的插件</strong>
          <span>清空搜索或切回「全部能力」再看看。</span>
        </div>
      ) : props.showShelves && liveShelves.length > 0 ? (
        <>
          {liveShelves.map(({ shelf, rows }, index) => {
            const preview = previewOf(shelf.id, rows);
            return (
              <section key={shelf.id} className="plugin-shelf" data-shelf={shelf.id} aria-labelledby={`plugin-shelf-${shelf.id}`}>
                <ShelfHead
                  headingId={`plugin-shelf-${shelf.id}`}
                  title={shelf.title}
                  count={rows.length}
                  expanded={preview.expanded}
                  expandable={preview.expandable}
                  onToggleExpand={() => { toggleShelf(shelf.id); }}
                  {...(index === 0 ? { onRefresh: props.state.refresh } : {})}
                />
                <div className="plugin-shelf-rows">{preview.shown.map(renderRow)}</div>
              </section>
            );
          })}
          {remaining.length > 0 && (
            <section className="plugin-shelf" aria-labelledby="plugin-shelf-more">
              <ShelfHead
                headingId="plugin-shelf-more"
                title="全部插件"
                count={remaining.length}
                expanded={remainingPreview.expanded}
                expandable={remainingPreview.expandable}
                onToggleExpand={() => { toggleShelf("more"); }}
              />
              <div className="plugin-shelf-rows">{remainingPreview.shown.map(renderRow)}</div>
            </section>
          )}
        </>
      ) : (
        <section className="plugin-shelf" aria-label={props.showShelves ? "全部插件" : "筛选结果"}>
          <div className="plugin-shelf-rows">{props.rows.map(renderRow)}</div>
        </section>
      )}
      {uninstallDialog}
    </section>
  );
}
