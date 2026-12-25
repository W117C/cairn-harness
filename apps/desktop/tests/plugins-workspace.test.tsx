import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { readAppSurface } from "./helpers/app-surface";
import { curatedMarketplaceCatalog } from "../../../src/agent/plugins/curated-catalog";
import type { MarketplaceEntry } from "../../../src/agent/plugins/marketplace";
import type {
  InstalledPluginRecord,
  MarketplaceCatalogReadout,
} from "../../../src/main/ipc-protocol";
import {
  CURATED_FALLBACK_INSTALL_BLOCKED_REASON,
  isNewInstall,
  mergePluginRows,
  pluginUpdateRows,
} from "../src/renderer/derived/plugins";
import {
  createPluginsMarketplaceSnapshot,
  type PluginsMarketplaceState,
} from "../src/renderer/state/plugins-marketplace";
import { PluginsWorkspace } from "../src/renderer/components/plugins/PluginsWorkspace";

const ZERO = { skills: 0, commands: 0, agents: 0, hooks: 0, mcp: 0, lsp: 0 } as const;

function entry(
  id: string,
  summary: string,
  capabilities: MarketplaceEntry["capabilities"] = ZERO,
): MarketplaceEntry {
  return {
    id,
    name: id,
    summary,
    author: "Cairn",
    sourceUrl: `https://plugins.example.com/${id}`,
    license: "MIT",
    version: "1.2.0",
    publishedAt: "2026-10-29T00:00:00.000Z",
    packageUrl: `https://plugins.example.com/${id}.tgz`,
    sha256: "a".repeat(64),
    sizeBytes: 1024,
    capabilities,
    permissions: ["filesystem:read"],
    minAppVersion: "0.1.0",
  };
}

function liveCatalog(entries: readonly MarketplaceEntry[]): MarketplaceCatalogReadout {
  return {
    status: "ready",
    origin: "live",
    catalog: {
      schemaVersion: 1,
      revision: "catalog-1",
      generatedAt: "2026-10-29T00:00:00.000Z",
      expiresAt: "2026-11-05T00:00:00.000Z",
      packageHosts: ["plugins.example.com"],
      entries,
      shelves: [
        { id: "featured", title: "精选", entryIds: entries.slice(0, 1).map((item) => item.id) },
        { id: "recent", title: "最近上架", entryIds: entries.slice(1).map((item) => item.id) },
      ],
    },
    fetchedAt: "2026-10-29T00:00:00.000Z",
    expiresAt: "2026-11-05T00:00:00.000Z",
    stale: false,
  };
}

function record(): InstalledPluginRecord {
  return {
    entryId: "git-plugin",
    manifestName: "git-plugin",
    version: null,
    sha256: "b".repeat(64),
    fingerprint: "c".repeat(32),
    source: {
      kind: "git",
      repositoryUrl: "https://github.com/example/git-plugin",
      ref: "main",
      commit: "1".repeat(40),
    },
    scope: "project",
    workspace: "/workspace",
    enabled: true,
    installedAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z",
  };
}

function curatedRecord(id: string): InstalledPluginRecord {
  return {
    entryId: id,
    manifestName: id,
    version: "1.0.0",
    sha256: "d".repeat(64),
    fingerprint: "e".repeat(32),
    source: {
      kind: "catalog",
      catalogId: "cairn",
      entryId: id,
      sourceUrl: "https://github.com/cairn-agent/curated-plugins",
      revision: "curated-2026-11-01",
    },
    scope: "user",
    workspace: null,
    enabled: true,
    installedAt: "2026-10-28T00:00:00.000Z",
    updatedAt: "2026-10-29T00:00:00.000Z",
  };
}

function offlineCuratedCatalog(remoteStatus: "unconfigured" | "unavailable"): MarketplaceCatalogReadout {
  return {
    status: "unavailable",
    origin: "none",
    catalog: null,
    fetchedAt: null,
    expiresAt: null,
    stale: false,
    note: "远程插件市场未配置或不可用",
    curated: curatedMarketplaceCatalog(),
    remoteStatus,
  };
}

function buttonOpeningTag(html: string, ariaLabel: string): string {
  const marker = `aria-label="${ariaLabel}"`;
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) return "";
  const start = html.lastIndexOf("<button", markerIndex);
  const end = html.indexOf(">", markerIndex);
  if (start === -1 || end === -1) return "";
  return html.slice(start, end + 1);
}

const noop = (): void => undefined;
const asyncNoop = async (): Promise<void> => undefined;

function state(overrides: Partial<PluginsMarketplaceState> = {}): PluginsMarketplaceState {
  const catalog = overrides.catalog ?? liveCatalog([
    entry("mcp-plugin", "把项目工具接入模型", { ...ZERO, mcp: 2 }),
    entry("skills-plugin", "复用团队工作流", { ...ZERO, skills: 3 }),
  ]);
  const installed = overrides.installed ?? [record()];
  const base = createPluginsMarketplaceSnapshot({ workspace: "/workspace" });
  const rows = mergePluginRows(catalog, installed, base.runtime, base.favorites);
  return {
    ...base,
    ...overrides,
    catalog,
    catalogStatus: overrides.catalogStatus ?? "ready",
    installed,
    installedStatus: overrides.installedStatus ?? "ready",
    runtimeStatus: overrides.runtimeStatus ?? "ready",
    rows: overrides.rows ?? rows,
    updates: overrides.updates ?? pluginUpdateRows(rows, overrides.updateChecks ?? {}),
    visibleRows: overrides.visibleRows ?? rows,
    refresh: noop,
    installPlugin: asyncNoop,
    importPlugin: asyncNoop,
    checkPluginUpdate: asyncNoop,
    updatePlugin: asyncNoop,
    setPluginEnabled: asyncNoop,
    uninstallPlugin: asyncNoop,
    configurePlugin: asyncNoop,
    toggleFavorite: noop,
    commitReview: asyncNoop,
    closeReview: noop,
    reopenReview: noop,
    cancelReview: asyncNoop,
    dismissNotice: noop,
    setView: noop,
    setQuery: noop,
    setCategory: noop,
    setFavoriteOnly: noop,
    select: noop,
    setScrollTop: noop,
  };
}

describe("PluginsWorkspace", () => {
  it("sidebar all overrides a category retained from the narrow-window filter", () => {
    const html = renderToStaticMarkup(<PluginsWorkspace state={state({ category: "mcp" })} activeFilter="all" />);
    expect(html).toContain("mcp-plugin");
    expect(html).toContain("skills-plugin");
  });

  it("renders the three real marketplace views without marketing chrome", () => {
    const html = renderToStaticMarkup(<PluginsWorkspace state={state()} />);

    expect(html).toContain("发现");
    expect(html).toContain("已安装");
    // 2026-11-02：措辞与左侧上下文栏/页头筛选统一为「可更新」（此前 tabs 只写「更新」）。
    expect(html).toContain("可更新");
    expect(html).toContain("mcp-plugin");
    expect(html).not.toMatch(/下载量|评分|热门/u);
  });

  it("视图只有页内标签条一处入口：分类筛选不再改写视图", () => {
    const src = readFileSync(
      fileURLToPath(new URL("../src/renderer/components/plugins/PluginsWorkspace.tsx", import.meta.url)),
      "utf8",
    );
    // 标签条直写视图状态，不吃筛选回调；筛选只碰分类 / 精选。
    expect(src).toContain("onClick={() => { state.setView(id); }}");
    expect(src).not.toContain("state.setView(id as \"discover\" | \"installed\" | \"updates\")");
    // 旧视图 id 仍被兼容（命令面板 / 持久化筛选可能送来），但不参与筛选显示。
    expect(src).toContain("normalizeView(props.activeFilter, state.view)");
  });

  it("keeps cache, corrupt, empty, and registry error states distinct", () => {
    const cached = { ...liveCatalog([]), origin: "cache" as const, stale: true };
    const cacheHtml = renderToStaticMarkup(<PluginsWorkspace state={state({ catalog: cached })} />);
    expect(cacheHtml).toContain("离线缓存");

    const corrupt: MarketplaceCatalogReadout = {
      status: "unavailable",
      origin: "none",
      catalog: null,
      fetchedAt: null,
      expiresAt: null,
      stale: false,
      note: "缓存损坏",
    };
    expect(renderToStaticMarkup(<PluginsWorkspace state={state({ catalog: corrupt })} />)).toContain("缓存损坏");
    expect(renderToStaticMarkup(<PluginsWorkspace state={state({ catalog: liveCatalog([]) })} />)).toContain("目录为空");
    expect(renderToStaticMarkup(
      <PluginsWorkspace
        state={state({
          installedStatus: "error",
          installedError: "read installed.json failed",
        })}
      />,
    )).toContain("已安装列表读取失败");
    // 2026-11-02：空态不只是一个标题，要说清下一步去哪（目录为空 / 无匹配 / 未安装）。
    expect(renderToStaticMarkup(<PluginsWorkspace state={state({ catalog: liveCatalog([]) })} />)).toContain("先导入本地插件");
    expect(renderToStaticMarkup(
      <PluginsWorkspace state={state({ view: "installed", activeJob: null })} />,
    )).toMatch(/到「发现」里挑一个|导入/);
  });

  it("shows operational rows and accessible icon actions on demand", () => {
    const html = renderToStaticMarkup(
      <PluginsWorkspace
        state={state({ view: "installed", activeJob: null })}
        activeFilter="installed"
      />,
    );

    expect(html).toContain("git-plugin");
    expect(html).toContain("Git");
    expect(html).toContain('aria-label="停用 git-plugin"');
    expect(html).toContain('aria-label="卸载 git-plugin"');
    expect(html).toContain('data-plugin-row="installed"');
  });

  it("offers reviewed Git imports separately from offline signed catalog entries", () => {
    const catalog = { ...offlineCuratedCatalog("unconfigured"), anthropic: [{ name: "code-review", description: "Review a PR" }] };
    const html = renderToStaticMarkup(<PluginsWorkspace state={state({ catalog, installed: [], query: "code-review" })} />);
    expect(html).toContain('data-catalog-state="anthropic"');
    expect(html).not.toContain("远程市场未配置");
    expect(buttonOpeningTag(html, "审查安装 code-review")).toMatch(/^<button(?!.*disabled)/);
    const filtered = renderToStaticMarkup(<PluginsWorkspace state={state({ catalog })} activeFilter="agents" />);
    expect(filtered).not.toContain("Office XLSX");
    expect(filtered).not.toContain("审查安装 code-review");
  });

  it("keeps offline curated entries browsable but blocks direct install with an explanation", () => {
    for (const remoteStatus of ["unconfigured", "unavailable"] as const) {
      const html = renderToStaticMarkup(
        <PluginsWorkspace
          state={state({
            catalog: offlineCuratedCatalog(remoteStatus),
            installed: [],
          })}
        />,
      );

      expect(html).toContain(`data-catalog-state="${remoteStatus === "unconfigured" ? "curated-offline" : "unavailable"}"`);
      expect(html).toContain("结构化代码审查工作流");
      expect(html).toContain(CURATED_FALLBACK_INSTALL_BLOCKED_REASON);
      const blocked = buttonOpeningTag(html, "暂不可安装 结构化代码审查工作流");
      expect(blocked).not.toBe("");
      expect(blocked).toContain("disabled");
      expect(blocked).toContain(`title="${CURATED_FALLBACK_INSTALL_BLOCKED_REASON}"`);
      expect(buttonOpeningTag(html, "安装 结构化代码审查工作流")).toBe("");
    }
  });

  it("shows the blocked install reason in the curated detail sheet", () => {
    const html = renderToStaticMarkup(
      <PluginsWorkspace
        state={state({
          catalog: offlineCuratedCatalog("unconfigured"),
          installed: [],
          selectedId: "code-review-workflow",
        })}
      />,
    );

    expect(html).toContain('aria-label="结构化代码审查工作流 详情"');
    expect(html).toContain('role="note"');
    expect(html).toContain(CURATED_FALLBACK_INSTALL_BLOCKED_REASON);
    const footer = html.slice(html.indexOf("plugin-detail-actions"));
    expect(footer).toContain("暂不可安装");
    const installButton = footer.match(/<button[^>]*class="plugin-primary"[^>]*>/)?.[0] ?? "";
    expect(installButton).toContain("disabled");
    expect(installButton).toContain(`title="${CURATED_FALLBACK_INSTALL_BLOCKED_REASON}"`);
    expect(footer).not.toMatch(/>\s*安装\s*<\/button>/);
  });

  it("keeps installed curated entries manageable when the remote catalog is offline", () => {
    const html = renderToStaticMarkup(
      <PluginsWorkspace
        state={state({
          catalog: offlineCuratedCatalog("unconfigured"),
          installed: [curatedRecord("code-review-workflow")],
        })}
      />,
    );

    expect(html).toContain('aria-label="启用 结构化代码审查工作流"');
    const uninstall = buttonOpeningTag(html, "卸载 结构化代码审查工作流");
    expect(uninstall).not.toBe("");
    expect(uninstall).not.toContain("disabled");
    expect(buttonOpeningTag(html, "暂不可安装 结构化代码审查工作流")).toBe("");
  });

  it("keeps live verified catalog installs enabled even when curated entries are present", () => {
    const live = liveCatalog([entry("mcp-plugin", "把项目工具接入模型", { ...ZERO, mcp: 2 })]);
    const html = renderToStaticMarkup(
      <PluginsWorkspace
        state={state({
          catalog: {
            ...live,
            curated: curatedMarketplaceCatalog(),
            remoteStatus: "ready",
          },
          installed: [],
        })}
      />,
    );

    const install = buttonOpeningTag(html, "安装 mcp-plugin");
    expect(install).not.toBe("");
    expect(install).not.toContain("disabled");
    expect(buttonOpeningTag(html, "暂不可安装 mcp-plugin")).toBe("");
  });

  it("shows installed plugins and the organization empty state above the shelves", () => {
    const html = renderToStaticMarkup(<PluginsWorkspace state={state()} />);

    expect(html).toContain("你的插件");
    expect(html).toContain("你的组织");
    expect(html).toContain("你的组织尚未提供插件。");
    expect(html).toContain("查看全部");
    expect(html).toContain('aria-label="更多操作 git-plugin"');
    expect(html).toContain("plugin-count");
    const install = buttonOpeningTag(html, "安装 mcp-plugin");
    expect(install).toContain("plugin-plus-btn");
    expect(install).not.toContain("disabled");
    expect(html).not.toContain('aria-label="更多操作 mcp-plugin"');
  });

  it("marks installations from the last 30 days as new", () => {
    const now = Date.parse("2026-12-22T00:00:00.000Z");
    expect(isNewInstall("2026-12-01T00:00:00.000Z", now)).toBe(true);
    expect(isNewInstall("2026-10-28T00:00:00.000Z", now)).toBe(false);
    expect(isNewInstall("2026-12-23T00:00:00.000Z", now)).toBe(false);
    expect(isNewInstall(null, now)).toBe(false);

    const fresh = { ...record(), installedAt: new Date(Date.now() - 60_000).toISOString() };
    expect(renderToStaticMarkup(<PluginsWorkspace state={state({ installed: [fresh] })} />))
      .toContain("plugin-badge-new");
    const old = { ...record(), installedAt: new Date(Date.now() - 40 * 24 * 60 * 60 * 1000).toISOString() };
    expect(renderToStaticMarkup(<PluginsWorkspace state={state({ installed: [old] })} />))
      .not.toContain("plugin-badge-new");
  });

  it("previews long shelves and offers a show-all toggle", () => {
    const many = Array.from(
      { length: 8 },
      (_, index) => entry(`plugin-${String(index)}`, `能力 ${String(index)}`),
    );
    const html = renderToStaticMarkup(
      <PluginsWorkspace state={state({ catalog: liveCatalog(many), installed: [] })} />,
    );

    expect(html).toContain("查看全部");
    expect(html).toContain('data-plugin-id="plugin-6"');
    expect(html).not.toContain('data-plugin-id="plugin-7"');
    expect(html).not.toContain("收起");
  });

  it("passes the real workspace and update count into the plugin destination", () => {
    const workbench = readAppSurface();
    const appPage = readFileSync(
      fileURLToPath(new URL("../src/renderer/components/AppPage.tsx", import.meta.url)),
      "utf8",
    );
    expect(workbench).toContain("const [pluginUpdateCount, setPluginUpdateCount] = useState(0)");
    expect(workbench).toContain("badges={pluginUpdateCount > 0 ? { plugins: pluginUpdateCount } : {}}");
    expect(workbench).toContain("workspace={activeWorkspace}");
    expect(workbench).toContain("onPluginUpdateCount={(count) => { setPluginUpdateCount(count); }}");
    expect(appPage).toContain("<PluginsDestination");
    expect(appPage).toContain("workspace={props.workspace ?? null}");
    expect(appPage).toContain("onUpdateCount: props.onPluginUpdateCount");
  });
});
