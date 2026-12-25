import { useEffect, useRef, useState } from "react";
import {
  ArrowUpCircle,
  Download,
  Power,
  PowerOff,
  Star,
  Trash2,
  X,
} from "lucide-react";
import type { CuratedMarketplaceEntry } from "../../../../../../src/agent/plugins/curated-catalog";
import type { PluginFeatureToggles } from "../../../../../../src/main/plugin-install-registry";
import type { PluginRowView } from "../../derived/plugins";
import { ConfirmDialog } from "../ConfirmDialog";
import { PluginCapabilities } from "./PluginCapabilities";
import { compatibilityLabelOf } from "./labels";

export interface PluginDetailProps {
  readonly row: PluginRowView;
  readonly mutationBlocked?: boolean;
  readonly onClose: () => void;
  readonly onFavorite: () => void;
  readonly onInstall: () => Promise<void> | void;
  readonly onUpdate: () => Promise<void> | void;
  readonly onEnabled: (enabled: boolean) => Promise<void> | void;
  readonly onUninstall: () => Promise<void> | void;
  /** 未托管插件的出路（2026-11-05 业主裁）：一键按 runtime.root 导入为托管插件（走既有审查流）。
   *  缺席 = 不出这一格（旧调用面不受影响）。 */
  readonly onImportLocal?: (sourcePath: string) => void;
  readonly onConfigure: (values: Record<string, string>) => Promise<void> | void;
  readonly onFeatureToggles?: (toggles: PluginFeatureToggles) => Promise<void> | void;
}

export function PluginDetail(props: PluginDetailProps): React.JSX.Element {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [confirmUninstall, setConfirmUninstall] = useState(false);
  const [toggleError, setToggleError] = useState<string | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const closeHandler = useRef(props.onClose);
  closeHandler.current = props.onClose;
  const installed = props.row.installed;
  const curated = props.row.catalogEntry as Partial<CuratedMarketplaceEntry> | null;
  const configFields = props.row.runtime?.userConfig ?? [];
  const disabled = props.mutationBlocked === true || props.row.state === "name-conflict";
  const installBlocked = props.row.installBlockedReason;
  const installDisabled = disabled || props.row.state === "unmanaged" || installBlocked !== undefined;
  const mcpEnabled = installed?.mcpEnabled !== false;
  const hooksEnabled = installed?.hooksEnabled !== false;
  const revokedPermissions = installed?.revokedPermissions ?? [];
  const knownPermissions = [...new Set([
    ...(props.row.catalogEntry?.permissions ?? []),
    ...revokedPermissions,
    ...(props.row.capabilities !== null && props.row.capabilities.mcp > 0 ? ["mcp"] : []),
    ...(props.row.capabilities !== null && props.row.capabilities.hooks > 0 ? ["hooks"] : []),
  ])];

  const applyToggles = (toggles: PluginFeatureToggles): void => {
    setToggleError(null);
    if (props.onFeatureToggles !== undefined) {
      void props.onFeatureToggles(toggles);
      return;
    }
    if (installed === null) return;
    const workspace = installed.scope === "project" ? (installed.workspace ?? null) : null;
    void window.agent.setPluginFeatureToggles(
      installed.entryId,
      installed.scope,
      workspace,
      toggles,
    ).then((result) => {
      if (!result.ok) {
        setToggleError(result.error ?? "插件能力开关更新失败");
      }
    }).catch((error: unknown) => {
      setToggleError(error instanceof Error ? error.message : String(error));
    });
  };

  useEffect(() => {
    returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      closeHandler.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      returnFocus.current?.focus({ preventScroll: true });
    };
  }, []);

  return (
    <>
      <aside className="plugin-detail plugin-sheet" role="dialog" aria-label={`${props.row.name} 详情`} data-plugin-state="detail">
        <header className="plugin-sheet-head">
          <div>
            <h2>{props.row.name}</h2>
            <div>{props.row.summary}</div>
          </div>
          <div className="plugin-head-actions">
            <button
              type="button"
              className="plugin-icon-btn plugin-favorite"
              aria-label={props.row.favorite ? `取消收藏 ${props.row.name}` : `收藏 ${props.row.name}`}
              title={props.row.favorite ? "取消收藏" : "收藏"}
              aria-pressed={props.row.favorite}
              onClick={props.onFavorite}
            >
              <Star size={15} fill={props.row.favorite ? "currentColor" : "none"} aria-hidden="true" />
            </button>
            <button ref={closeRef} type="button" className="plugin-icon-btn" aria-label="关闭详情" title="关闭" onClick={props.onClose}>
              <X size={15} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="plugin-sheet-body">
          {installed === null && installBlocked !== undefined && (
            <div className="plugin-inline-state" role="note">
              <span>{installBlocked}</span>
            </div>
          )}
          {installed === null && props.row.catalogEntry === null && props.row.runtime !== null && props.onImportLocal !== undefined && (
            /* 2026-11-05 业主裁「这个很丑」：主动作沉在满高抽屉的底部 = 上面一屏空白。
               导入是未托管插件的唯一出路 ⇒ 提到正文顶部，主行动作先行。 */
            <div className="plugin-import-cta">
              <button
                type="button"
                className="plugin-primary"
                disabled={disabled}
                title={`把 ${props.row.runtime.root} 导入为托管插件（走同一道审查流）`}
                onClick={() => { props.onImportLocal?.(props.row.runtime!.root); }}
              >
                <Download size={15} aria-hidden="true" />
                导入为托管插件
              </button>
              <span className="plugin-muted">导入后才有启停 / 更新 / 卸载；未托管态只有读取面。</span>
            </div>
          )}
          {props.row.catalogEntry !== null && (
            <section className="plugin-review-section">
              <h3>概述</h3>
              <dl className="plugin-facts">
                <dt>作者</dt><dd>{props.row.catalogEntry.author}</dd>
                <dt>许可证</dt><dd>{props.row.catalogEntry.license}</dd>
                <dt>兼容性</dt><dd>Cairn {props.row.catalogEntry.minAppVersion}+</dd>
                {curated?.compatibility !== undefined && (
                  <>
                    <dt>适配状态</dt>
                    <dd>
                      <span className={`plugin-compat-badge plugin-compat-${curated.compatibility}`}>
                        {compatibilityLabelOf(curated.compatibility)}
                      </span>
                    </dd>
                  </>
                )}
                {curated?.readWriteScope !== undefined && (
                  <>
                    <dt>读写范围</dt>
                    <dd>{curated.readWriteScope.join("、")}</dd>
                  </>
                )}
              </dl>
            </section>
          )}

          <section className="plugin-review-section">
            <h3>来源</h3>
            <dl className="plugin-facts">
              {installed?.source.kind === "git" ? (
                <>
                  <dt>类型</dt><dd>Git</dd>
                  <dt>仓库</dt><dd className="plugin-break">{installed.source.repositoryUrl}</dd>
                  {installed.source.subdir && <><dt>子目录</dt><dd className="plugin-break">{installed.source.subdir}</dd></>}
                  <dt>Ref</dt><dd>{installed.source.ref}</dd>
                  <dt>Commit</dt><dd className="plugin-mono plugin-break">{installed.source.commit}</dd>
                </>
              ) : installed?.source.kind === "local" ? (
                <><dt>类型</dt><dd>本地</dd><dt>目录</dt><dd className="plugin-break">{installed.source.sourcePath}</dd></>
              ) : (
                <>
                  <dt>类型</dt><dd>{installed?.source.kind === "catalog" || props.row.catalogEntry !== null ? "官方目录" : "手动"}</dd>
                  <dt>版本</dt><dd>{props.row.version ?? "未声明版本"}</dd>
                  {props.row.catalogEntry !== null && <><dt>地址</dt><dd className="plugin-break">{props.row.catalogEntry.sourceUrl}</dd></>}
                </>
              )}
              {props.row.runtime !== null && <><dt>目录</dt><dd className="plugin-break">{props.row.runtime.root}</dd></>}
              {installed !== null && <><dt>作用域</dt><dd>{installed.scope === "user" ? "全局" : "当前项目"}</dd></>}
            </dl>
          </section>

          <section className="plugin-review-section">
            <h3>能力</h3>
            {props.row.capabilities === null ? (
              <div className="plugin-muted">未扫描</div>
            ) : (
              /* 2026-11-05 业主裁「设计有问题」：六格大卡零值也占一格 = 空壳泛滥。
                 改紧凑徽标行——非零能力出徽标，全零收成一行小字（不摆空壳）。
                 与安装审查共用 PluginCapabilities，避免同一组数字两套形状。 */
              <PluginCapabilities capabilities={props.row.capabilities} />
            )}
          </section>

          <section className="plugin-review-section">
            <h3>权限</h3>
            {props.row.catalogEntry !== null ? (
              props.row.catalogEntry.permissions.length === 0
                ? <div className="plugin-muted">无需额外权限，安装后即可使用</div>
                : (
                  <ul className="plugin-plain-list">
                    {props.row.catalogEntry.permissions.map((permission) => {
                      const human = permission === "filesystem:read" ? "读取项目文件（只读，不会修改或删除）"
                        : permission === "filesystem:write" ? "修改或新建项目文件"
                        : permission === "network" || permission === "network:outbound" ? "访问外部网络服务"
                        : permission === "shell" || permission === "process:exec" ? "运行本地命令"
                        : permission === "mcp" ? "接入外部工具连接（MCP）"
                        : permission === "hooks" ? "监听并响应会话事件（自动触发）"
                        : permission;
                      return (
                        <li key={permission}>
                          <span>{human}</span>
                          {human !== permission && <span className="plugin-muted" style={{ marginLeft: 6, fontSize: "var(--fs-caption-xs)" }}>({permission})</span>}
                        </li>
                      );
                    })}
                  </ul>
                )
            ) : (
              /* 2026-11-05 业主裁「这个很丑」：目录外来源本就没有签名清单，这是常态不是告警。 */
              <div className="plugin-muted">未声明权限清单（目录外来源为常态）</div>
            )}
          </section>

          {installed !== null && (
            <section className="plugin-review-section" data-feature-controls="true">
              <h3>功能与权限控制</h3>
              {toggleError !== null && (
                <div className="plugin-inline-state plugin-inline-error" role="alert">
                  <span>{toggleError}</span>
                </div>
              )}
              <div className="plugin-feature-controls">
                <button
                  type="button"
                  className="plugin-secondary"
                  disabled={disabled || installed.enabled !== true}
                  title={installed.enabled !== true ? "请先启用插件后再调整子能力" : undefined}
                  onClick={() => { applyToggles({ mcpEnabled: !mcpEnabled }); }}
                >
                  {mcpEnabled ? "禁用 MCP" : "启用 MCP"}
                </button>
                <button
                  type="button"
                  className="plugin-secondary"
                  disabled={disabled || installed.enabled !== true}
                  title={installed.enabled !== true ? "请先启用插件后再调整子能力" : undefined}
                  onClick={() => { applyToggles({ hooksEnabled: !hooksEnabled }); }}
                >
                  {hooksEnabled ? "禁用 Hooks" : "启用 Hooks"}
                </button>
              </div>
              {knownPermissions.length > 0 ? (
                <ul className="plugin-plain-list">
                  {knownPermissions.map((permission) => {
                    const revoked = revokedPermissions.includes(permission);
                    return (
                      <li key={permission}>
                        <span>{permission}{revoked ? "（已撤销）" : ""}</span>
                        <button
                          type="button"
                          className="plugin-text-btn"
                          disabled={disabled}
                          onClick={() => {
                            const next = revoked
                              ? revokedPermissions.filter((item) => item !== permission)
                              : [...revokedPermissions, permission];
                            applyToggles({ revokedPermissions: next });
                          }}
                        >
                          {revoked ? "恢复权限" : "撤销权限"}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="plugin-feature-controls">
                  <button
                    type="button"
                    className="plugin-secondary"
                    disabled={disabled || revokedPermissions.includes("all")}
                    onClick={() => {
                      applyToggles({ revokedPermissions: [...revokedPermissions, "all"] });
                    }}
                  >
                    {revokedPermissions.includes("all") ? "已撤销权限" : "撤销权限"}
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="plugin-review-section">
            <h3>配置</h3>
            {configFields.length === 0 ? (
              <div className="plugin-muted">无需额外配置，安装后即可使用</div>
            ) : (
              <form
                className="plugin-config-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  const values = Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== ""));
                  if (Object.keys(values).length === 0) return;
                  void props.onConfigure(values);
                  setDraft({});
                }}
              >
                {configFields.map((field) => (
                  <label key={field.key}>
                    <span>{field.title ?? field.key}{field.required ? " *" : ""}</span>
                    <input
                      type={field.sensitive ? "password" : "text"}
                      autoComplete="off"
                      value={draft[field.key] ?? ""}
                      placeholder={field.hasValue ? "已设置" : field.required ? "必填" : "未设置"}
                      onChange={(event) => { setDraft((current) => ({ ...current, [field.key]: event.target.value })); }}
                    />
                  </label>
                ))}
                <button type="submit" className="plugin-secondary" disabled={props.mutationBlocked === true}>保存配置</button>
              </form>
            )}
          </section>

          {(props.row.warnings.length > 0 || props.row.errors.length > 0) && (
            <section className="plugin-review-section">
              <h3>风险</h3>
              <ul className="plugin-risk-list">
                {props.row.errors.map((message, index) => <li key={`error:${String(index)}`}>{message}</li>)}
                {props.row.warnings.map((message, index) => <li key={`warning:${String(index)}`}>{message}</li>)}
              </ul>
            </section>
          )}
        </div>

        {(installed !== null || props.row.catalogEntry !== null) && (
        <footer className="plugin-sheet-footer plugin-detail-actions">
          {installed === null && props.row.catalogEntry !== null && (
            <button
              type="button"
              className="plugin-primary"
              disabled={installDisabled}
              title={installBlocked}
              onClick={() => { if (!installDisabled) { void props.onInstall(); } }}
            >
              <Download size={15} aria-hidden="true" />
              {installBlocked !== undefined ? "暂不可安装" : "安装"}
            </button>
          )}
          {installed !== null && (
            <>
              <button type="button" className="plugin-secondary" disabled={disabled} onClick={() => { void props.onUpdate(); }}>
                <ArrowUpCircle size={15} aria-hidden="true" />
                更新
              </button>
              <button type="button" className="plugin-secondary" disabled={disabled} onClick={() => { void props.onEnabled(!installed.enabled); }}>
                {installed.enabled ? <PowerOff size={15} aria-hidden="true" /> : <Power size={15} aria-hidden="true" />}
                {installed.enabled ? "停用" : "启用"}
              </button>
              <button type="button" className="plugin-danger-text" disabled={disabled} onClick={() => { setConfirmUninstall(true); }}>
                <Trash2 size={15} aria-hidden="true" />
                卸载
              </button>
            </>
          )}
        </footer>
        )}
      </aside>
      {confirmUninstall && (
        <ConfirmDialog
          title={`卸载「${props.row.name}」？`}
          note="将删除插件包、信任记录、配置和已保存的敏感值。"
          confirmLabel="卸载"
          danger
          onClose={() => { setConfirmUninstall(false); }}
          onConfirm={() => {
            setConfirmUninstall(false);
            void props.onUninstall();
          }}
        />
      )}
    </>
  );
}
