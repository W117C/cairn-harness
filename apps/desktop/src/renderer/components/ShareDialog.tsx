// Stage 6 脱敏分享对话框：导出预览（先看范围与剔除计数）→ 导出；选择分享包 → 导入预览 → 导入；
// 访问令牌/授权列表可撤销（share-grants.json 只存 token 哈希）。所有用户可见文案走 STR。
import { useCallback, useEffect, useState } from "react";
import { Loader2, X } from "lucide-react";
import type { ShareExportPreview, ShareGrant, ShareImportPreview, ShareScope } from "../../../../../src/main/ipc-protocol";
import { STR } from "../strings";
import { ModalSurface } from "./ModalSurface";
import "./share-dialog.css";

const SCOPE_KEYS: readonly ShareScope[] = ["workflows", "bots", "artifacts", "sessions"];

function scopeLabel(scope: ShareScope): string {
  switch (scope) {
    case "workflows": return STR.share.scopeWorkflows;
    case "bots": return STR.share.scopeBots;
    case "artifacts": return STR.share.scopeArtifacts;
    case "sessions": return STR.share.scopeSessions;
  }
}

function format(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => String(vars[key] ?? ""));
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface PreviewListProps {
  preview: ShareExportPreview | ShareImportPreview;
  inventory?: { workflows: number; bots: number; teams: number; artifacts: number; sessions: number } | null;
}

function PreviewList(props: PreviewListProps): React.JSX.Element {
  const preview = props.preview;
  const importPreview = "inventory" in preview ? preview : null;
  return (
    <div className="share-group" aria-label={STR.share.previewHeading}>
      <h3>{STR.share.previewHeading}</h3>
      <div className="share-meta">
        {format(STR.share.previewSummary, {
          items: preview.totals.items,
          secrets: preview.totals.secretsStripped,
          paths: preview.totals.pathsStripped,
          sessions: Math.max(preview.totals.sessionLogsBlocked, preview.scopes.find((s) => s.scope === "sessions")?.blockedSessionLogs ?? 0),
        })}
      </div>
      <ul className="share-list">
        {preview.scopes.map((entry) => (
          <li key={entry.scope}>
            {scopeLabel(entry.scope)}: {entry.included ? format(STR.share.previewIncluded, { count: entry.count }) : STR.share.previewExcluded}
            {entry.reason !== undefined ? ` · ${entry.reason}` : ""}
          </li>
        ))}
      </ul>
      {importPreview?.inventory !== undefined && (
        <div className="share-meta">
          {format(STR.share.importPreviewSummary, {
            workflows: importPreview.inventory.workflows,
            bots: importPreview.inventory.bots,
            teams: importPreview.inventory.teams,
            artifacts: importPreview.inventory.artifacts,
            sessions: importPreview.inventory.sessions,
          })}
        </div>
      )}
      {preview.warnings.length > 0 && (
        <ul className="share-list">
          {preview.warnings.map((warning) => <li className="share-warning" key={warning}>{warning}</li>)}
        </ul>
      )}
    </div>
  );
}

export function ShareDialog(props: { onClose: () => void }): React.JSX.Element {
  const [selected, setSelected] = useState<Record<ShareScope, boolean>>({
    workflows: true, bots: true, artifacts: true, sessions: false,
  });
  const [sessionIds, setSessionIds] = useState("");
  const [issueGrant, setIssueGrant] = useState(false);
  const [preview, setPreview] = useState<ShareExportPreview | null>(null);
  const [grants, setGrants] = useState<ShareGrant[]>([]);
  const [importPath, setImportPath] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ShareImportPreview | null>(null);
  const [accessToken, setAccessToken] = useState("");
  const [grantToken, setGrantToken] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const scopes = SCOPE_KEYS.filter((scope) => selected[scope]);
  const authorizedSessionIds = sessionIds.split(/[,\s]+/).map((id) => id.trim()).filter((id) => id !== "");
  const scopesKey = scopes.join(",");
  const sessionIdsKey = authorizedSessionIds.join(",");

  const refreshGrants = useCallback(async (): Promise<void> => {
    const result = await window.agent.shareGrants();
    if (result.ok) setGrants(result.grants);
    else setError(result.error ?? STR.share.failed);
  }, []);

  useEffect(() => {
    void refreshGrants().catch((err: unknown) => { setError(format(STR.share.failed, { error: errorText(err) })); });
  }, [refreshGrants]);

  useEffect(() => {
    let alive = true;
    if (scopes.length === 0) {
      setPreview(null);
      return;
    }
    void window.agent.sharePreview({
      scopes: scopes as ShareScope[],
      authorizedSessionIds,
    }).then((next) => {
      if (alive) setPreview(next);
    }).catch((err: unknown) => {
      if (alive) setError(format(STR.share.failed, { error: errorText(err) }));
    });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 由稳定字符串键驱动，避免每次渲染重请求
  }, [scopesKey, sessionIdsKey]);

  const run = (key: string, task: () => Promise<void>): void => {
    setBusy(key);
    setError(null);
    setMessage(null);
    void task().catch((err: unknown) => {
      setError(format(STR.share.failed, { error: errorText(err) }));
    }).finally(() => { setBusy(null); });
  };

  const onExport = (): void => {
    if (scopes.length === 0) {
      setError(STR.share.selectNone);
      return;
    }
    run("export", async () => {
      const result = await window.agent.shareExport({
        scopes: scopes as ShareScope[],
        authorizedSessionIds,
        issueGrant,
      });
      if (result.canceled === true) {
        setMessage(STR.share.exportCanceled);
        return;
      }
      if (!result.ok) {
        setError(result.error ?? STR.share.failed);
        return;
      }
      if (result.preview !== undefined) setPreview(result.preview);
      if (result.grantToken !== undefined) setGrantToken(result.grantToken);
      setMessage(result.path !== undefined ? format(STR.share.exported, { path: result.path }) : null);
      await refreshGrants();
    });
  };

  const onPickImport = (): void => {
    run("pick", async () => {
      const token = accessToken.trim();
      const result = await window.agent.shareImportPreview(token === "" ? undefined : token);
      if (result.canceled === true) return;
      if (!result.ok) {
        setError(result.error ?? STR.share.failed);
        if (result.preview !== undefined) setImportPreview(result.preview);
        setImportPath(result.path ?? null);
        return;
      }
      setImportPath(result.path ?? null);
      setImportPreview(result.preview ?? null);
    });
  };

  const onImport = (): void => {
    if (importPath === null) return;
    run("import", async () => {
      const token = accessToken.trim();
      const result = await window.agent.shareImport({
        path: importPath,
        scopes: (importPreview?.scopes.filter((entry) => entry.included).map((entry) => entry.scope) ?? scopes) as ShareScope[],
        ...(token === "" ? {} : { accessToken: token }),
      });
      if (!result.ok) {
        setError(result.error ?? STR.share.failed);
        return;
      }
      setImportPreview(result.preview ?? null);
      const applied = result.applied;
      setMessage(applied !== undefined ? format(STR.share.imported, applied) : null);
    });
  };

  const onRevoke = (grant: ShareGrant): void => {
    run(`revoke:${grant.id}`, async () => {
      const result = await window.agent.shareRevokeGrant(grant.id);
      if (!result.ok) {
        setError(result.error ?? STR.share.failed);
        return;
      }
      setMessage(STR.share.revoked);
      await refreshGrants();
    });
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={props.onClose}>
      <ModalSurface
        className="modal-card modal-wide share-dialog"
        label={STR.share.title}
        onClose={props.onClose}
        onClick={(event) => { event.stopPropagation(); }}
      >
        <div className="modal-head">
          <span>{STR.share.title}</span>
          <button type="button" className="iconbtn sm" aria-label={STR.share.close} title={STR.share.close} onClick={props.onClose}>
            <X size={13} />
          </button>
        </div>

        {error !== null && <div className="share-error" role="alert">{error}</div>}
        {message !== null && <div className="share-meta" role="status">{message}</div>}

        <div className="share-group">
          <h3>{STR.share.scopeHeading}</h3>
          <div className="share-scopes">
            {SCOPE_KEYS.map((scope) => (
              <label className="share-scope" key={scope}>
                <input
                  type="checkbox"
                  checked={selected[scope]}
                  onChange={(event) => {
                    const checked = event.target.checked;
                    setSelected((prev) => ({ ...prev, [scope]: checked }));
                  }}
                />
                {scopeLabel(scope)}
              </label>
            ))}
          </div>
          {selected.sessions && (
            <input
              className="share-input"
              type="text"
              value={sessionIds}
              placeholder={STR.share.sessionsPlaceholder}
              aria-label={STR.share.sessionsPlaceholder}
              onChange={(event) => { setSessionIds(event.target.value); }}
            />
          )}
          {preview !== null ? <PreviewList preview={preview} /> : <div className="share-meta">{STR.share.previewEmpty}</div>}
          <label className="share-scope">
            <input type="checkbox" checked={issueGrant} onChange={(event) => { setIssueGrant(event.target.checked); }} />
            {STR.share.issueGrant}
          </label>
          <div className="share-input-row">
            <button type="button" className="mini-btn primary" disabled={busy !== null} title={STR.share.exportAction} onClick={onExport}>
              {STR.share.exportAction}
            </button>
            {busy === "export" && <Loader2 size={12} className="s-spin" aria-hidden="true" />}
          </div>
          {grantToken !== null && (
            <div className="share-token" role="status">{format(STR.share.grantToken, { token: grantToken })}</div>
          )}
        </div>

        <div className="share-group">
          <h3>{STR.share.importHeading}</h3>
          <div className="share-input-row">
            <input
              className="share-input"
              type="text"
              value={accessToken}
              placeholder={STR.share.accessTokenPlaceholder}
              aria-label={STR.share.accessTokenPlaceholder}
              onChange={(event) => { setAccessToken(event.target.value); }}
            />
            <button type="button" className="mini-btn" disabled={busy !== null} title={STR.share.pickImport} onClick={onPickImport}>
              {STR.share.pickImport}
            </button>
          </div>
          {importPreview !== null && <PreviewList preview={importPreview} />}
          {importPath !== null && importPreview?.ok === true && (
            <button type="button" className="mini-btn primary" disabled={busy !== null} title={STR.share.importAction} onClick={onImport}>
              {STR.share.importAction}
            </button>
          )}
        </div>

        <div className="share-group">
          <h3>{STR.share.grantsHeading}</h3>
          {grants.length === 0 ? (
            <div className="share-meta">{STR.share.grantsEmpty}</div>
          ) : (
            <div>
              {grants.map((grant) => (
                <div className="share-grant-row" key={grant.id}>
                  <code title={grant.id}>{grant.id.slice(0, 12)}…</code>
                  <span>{format(STR.share.grantRow, { scopes: grant.scopes.map(scopeLabel).join(", "), createdAt: grant.createdAt })}</span>
                  <span>{grant.revokedAt !== null ? STR.share.grantRevoked : STR.share.grantActive}</span>
                  <button
                    type="button"
                    className="mini-btn"
                    disabled={busy !== null || grant.revokedAt !== null}
                    title={STR.share.revokeAction}
                    aria-label={STR.share.revokeAction}
                    onClick={() => { onRevoke(grant); }}
                  >
                    {STR.share.revokeAction}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      </ModalSurface>
    </div>
  );
}

/** 侧栏入口：按钮 + 对话框（与 BotTeamSection 同式自包含消费 IPC）。 */
export function ShareSection(): React.JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className="share-section">
      <button type="button" className="share-trigger" title={STR.share.trigger} aria-label={STR.share.trigger} onClick={() => { setOpen(true); }}>
        {STR.share.trigger}
      </button>
      {open && <ShareDialog onClose={() => { setOpen(false); }} />}
    </div>
  );
}
