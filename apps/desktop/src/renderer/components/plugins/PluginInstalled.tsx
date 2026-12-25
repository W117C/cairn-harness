import { useState } from "react";
import {
  ArrowUpCircle,
  Puzzle,
  RefreshCw,
  ShieldOff,
  Trash2,
} from "lucide-react";
import type { PluginFeatureToggles } from "../../../../../../src/main/plugin-install-registry";
import type { PluginRowView } from "../../derived/plugins";
import type { PluginsMarketplaceState } from "../../state/plugins-marketplace";
import { ConfirmDialog } from "../ConfirmDialog";
import { Switch } from "../Switch";
import { scopeLabelOf, sourceKindLabel } from "./labels";

function stateLabel(row: PluginRowView): string {
  if (row.state === "enabled") return "已启用";
  if (row.state === "disabled") return "已停用";
  if (row.state === "unmanaged") return "未托管";
  if (row.state === "name-conflict") return "名称冲突";
  return "已安装";
}

async function applyFeatureTogglesFallback(
  row: PluginRowView,
  toggles: PluginFeatureToggles,
  refresh: () => void,
  onError: (message: string) => void,
): Promise<void> {
  const installed = row.installed;
  if (installed === null) return;
  const workspace = installed.scope === "project" ? (installed.workspace ?? null) : null;
  try {
    const result = await window.agent.setPluginFeatureToggles(
      installed.entryId,
      installed.scope,
      workspace,
      toggles,
    );
    if (!result.ok) {
      onError(result.error ?? "插件能力开关更新失败");
      return;
    }
    refresh();
  } catch (error) {
    onError(error instanceof Error ? error.message : String(error));
  }
}

function InstalledRow(props: {
  row: PluginRowView;
  state: PluginsMarketplaceState;
  busy: boolean;
  mutationBlocked: boolean;
  onConfirmUninstall: (row: PluginRowView) => void;
  onFeatureToggles?: (row: PluginRowView, toggles: PluginFeatureToggles) => Promise<void> | void;
  onToggleError?: (message: string) => void;
}): React.JSX.Element {
  const installed = props.row.installed;
  const unmanaged = installed === null;
  const conflict = props.row.state === "name-conflict";
  const disabled = props.busy || props.mutationBlocked || unmanaged || conflict;
  const enabled = installed?.enabled === true;
  const mcpEnabled = installed?.mcpEnabled !== false;
  const hooksEnabled = installed?.hooksEnabled !== false;
  const revokedCount = installed?.revokedPermissions?.length ?? 0;
  const updateToggles = (toggles: PluginFeatureToggles): void => {
    if (props.onFeatureToggles !== undefined) {
      void props.onFeatureToggles(props.row, toggles);
      return;
    }
    void applyFeatureTogglesFallback(
      props.row,
      toggles,
      props.state.refresh,
      (message) => { props.onToggleError?.(message); },
    );
  };
  return (
    <article
      className="plugin-store-card"
      data-plugin-row="installed"
      data-plugin-id={props.row.id}
      data-plugin-state={props.row.state}
    >
      <button type="button" className="plugin-store-main" onClick={() => { props.state.select(props.row.id); }}>
        <span className="plugin-mark lg" aria-hidden="true"><Puzzle size={20} /></span>
        <span className="plugin-store-copy">
          <span className="plugin-store-title">
            <strong>{props.row.name}</strong>
            {props.row.version !== null && <span className="plugin-pill">{props.row.version}</span>}
            {!unmanaged && <span className="plugin-pill subtle">{scopeLabelOf(props.row.installed?.scope === "project" ? "project" : "user")}</span>}
            <span className={"plugin-pill subtle" + (enabled ? "" : " warn")}>{stateLabel(props.row)}</span>
            {!unmanaged && !mcpEnabled && <span className="plugin-pill warn">MCP 已禁用</span>}
            {!unmanaged && !hooksEnabled && <span className="plugin-pill warn">Hooks 已禁用</span>}
            {!unmanaged && revokedCount > 0 && <span className="plugin-pill warn">已撤销权限 {String(revokedCount)}</span>}
          </span>
          <span className="plugin-store-desc">{props.row.summary}</span>
          {unmanaged && <span className="plugin-store-meta">{sourceKindLabel(props.row.sourceKind)}</span>}
        </span>
      </button>
      <div className="plugin-store-actions">
        {!unmanaged && !conflict && (
          <>
            <Switch
              checked={enabled}
              busy={props.busy}
              disabled={props.mutationBlocked}
              label={`${enabled ? "停用" : "启用"} ${props.row.name}`}
              onChange={(next) => { void props.state.setPluginEnabled(props.row, next); }}
            />
            <button
              type="button"
              className="plugin-secondary plugin-feature-btn"
              aria-label={`${mcpEnabled ? "禁用 MCP" : "启用 MCP"} ${props.row.name}`}
              title={!enabled ? "请先启用插件后再调整子能力" : undefined}
              disabled={disabled || !enabled}
              onClick={() => { updateToggles({ mcpEnabled: !mcpEnabled }); }}
            >
              {mcpEnabled ? "禁用 MCP" : "启用 MCP"}
            </button>
            <button
              type="button"
              className="plugin-secondary plugin-feature-btn"
              aria-label={`${hooksEnabled ? "禁用 Hooks" : "启用 Hooks"} ${props.row.name}`}
              title={!enabled ? "请先启用插件后再调整子能力" : undefined}
              disabled={disabled || !enabled}
              onClick={() => { updateToggles({ hooksEnabled: !hooksEnabled }); }}
            >
              {hooksEnabled ? "禁用 Hooks" : "启用 Hooks"}
            </button>
            <button
              type="button"
              className="plugin-icon-btn plugin-hover-act"
              aria-label={`撤销权限 ${props.row.name}`}
              title="权限控制"
              disabled={disabled}
              onClick={() => { props.state.select(props.row.id); }}
            >
              <ShieldOff size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="plugin-icon-btn plugin-hover-act"
              aria-label={`检查更新 ${props.row.name}`}
              title="检查更新"
              disabled={disabled}
              onClick={() => { void props.state.checkPluginUpdate(props.row); }}
            >
              <RefreshCw size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="plugin-icon-btn plugin-hover-act"
              aria-label={`更新 ${props.row.name}`}
              title="更新"
              disabled={disabled}
              onClick={() => { void props.state.updatePlugin(props.row); }}
            >
              <ArrowUpCircle size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="plugin-icon-btn plugin-danger plugin-hover-act"
              aria-label={`卸载 ${props.row.name}`}
              title="卸载"
              disabled={disabled}
              onClick={() => { props.onConfirmUninstall(props.row); }}
            >
              <Trash2 size={14} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </article>
  );
}

export interface PluginInstalledProps {
  readonly state: PluginsMarketplaceState;
  readonly rows: readonly PluginRowView[];
  readonly busy: boolean;
  readonly mutationBlocked: boolean;
  readonly onFeatureToggles?: (row: PluginRowView, toggles: PluginFeatureToggles) => Promise<void> | void;
}

export function PluginInstalled(props: PluginInstalledProps): React.JSX.Element {
  const [uninstall, setUninstall] = useState<PluginRowView | null>(null);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const installed = props.rows.filter((row) => row.installed !== null);
  const unmanaged = props.rows.filter((row) => row.installed === null && row.runtime !== null);
  return (
    <section className="plugin-installed" data-marketplace-view="installed">
      {toggleError !== null && (
        <div className="plugin-inline-state plugin-inline-error" role="alert">
          <span>{toggleError}</span>
          <button type="button" className="plugin-text-btn" onClick={() => { setToggleError(null); }}>关闭</button>
        </div>
      )}
      {installed.length === 0 && unmanaged.length === 0 ? (
        <div className="plugin-state-block">
          <strong>还没有插件</strong>
          <span>到「发现」里挑一个，或用页头的「导入」接入本地插件。</span>
        </div>
      ) : (
        <>
          {Array.from(new Set(installed.map((row) => row.sourceKind)), (source) => (
            <section key={source} className="plugin-operational-list" aria-label={sourceKindLabel(source)}>
              <h2>{sourceKindLabel(source)}</h2>
              {installed.filter((row) => row.sourceKind === source).map((row) => (
                <InstalledRow
                  key={row.id}
                  row={row}
                  state={props.state}
                  busy={props.busy}
                  mutationBlocked={props.mutationBlocked}
                  onConfirmUninstall={setUninstall}
                  onToggleError={setToggleError}
                  {...(props.onFeatureToggles === undefined ? {} : { onFeatureToggles: props.onFeatureToggles })}
                />
              ))}
            </section>
          ))}
          {unmanaged.length > 0 && (
            <section className="plugin-operational-list" aria-labelledby="plugin-unmanaged-title">
              <h2 id="plugin-unmanaged-title">未托管（{String(unmanaged.length)} · 不计入已安装）</h2>
              <p className="plugin-muted" style={{ margin: "0 0 8px", fontSize: "var(--fs-caption-sm)" }}>手动放入的本地目录；点开该行并在详情里点击「导入为托管插件」，即可启停、更新或卸载。</p>
              {unmanaged.map((row) => (
                <InstalledRow
                  key={row.id}
                  row={row}
                  state={props.state}
                  busy={props.busy}
                  mutationBlocked={props.mutationBlocked}
                  onConfirmUninstall={setUninstall}
                />
              ))}
            </section>
          )}
        </>
      )}
      {uninstall !== null && (
        <ConfirmDialog
          title={`卸载「${uninstall.name}」？`}
          note="将删除插件包、信任记录、配置和已保存的敏感值。"
          confirmLabel="卸载"
          danger
          onClose={() => { setUninstall(null); }}
          onConfirm={() => {
            const row = uninstall;
            setUninstall(null);
            void props.state.uninstallPlugin(row);
          }}
        />
      )}
    </section>
  );
}
