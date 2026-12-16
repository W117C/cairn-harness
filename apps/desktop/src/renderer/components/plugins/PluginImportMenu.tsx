import { useState } from "react";
import { Download, FolderOpen, GitBranch, X } from "lucide-react";
import type { PluginImportRequest, PluginInstallScope } from "../../../../../../src/main/ipc-protocol";

export interface PluginImportMenuProps {
  readonly open?: boolean;
  readonly workspaceAvailable?: boolean;
  readonly disabled?: boolean;
  readonly onImport?: (
    request: PluginImportRequest,
    scope: PluginInstallScope,
  ) => Promise<void> | void;
  readonly onPickLocalSource?: () => Promise<string | null>;
}

type ImportMode = "git" | "local";

const GITHUB_SHORTHAND_RE = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u;
const GITHUB_DOMAIN_PREFIX_RE = /^github\.com\//iu;
const GITHUB_TREE_PATH_RE = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/tree\/(.+)$/u;
const GITHUB_REPO_PATH_RE = /^\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(\.git)?$/u;
const PRIVATE_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".lan",
  ".home.arpa",
  ".invalid",
  ".test",
  ".onion",
] as const;

function validSegment(segment: string): boolean {
  return segment !== "." && segment !== ".." && !segment.startsWith("-");
}

function isIpv4OrIpv6Literal(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/u.test(bare)) return true;
  if (bare.includes(":")) return true;
  return false;
}

export function normalizeGitHubImportRequest(
  rawInput: string,
  explicitRef: string,
): { readonly repositoryUrl: string; readonly ref?: string } {
  const raw = rawInput.trim();
  const refInput = explicitRef.trim();
  if (raw === "") throw new Error("请输入 GitHub HTTPS 地址或 owner/repo");
  if (/^(?:ssh|git|http|file):\/\//iu.test(raw) || raw.includes("@")) {
    throw new Error("仅支持 HTTPS Git 仓库地址（不支持 SSH、HTTP 或凭据）");
  }

  let candidate = raw;
  const hasScheme = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u.test(candidate);
  if (!hasScheme && !candidate.includes(":")) {
    const shorthand = GITHUB_SHORTHAND_RE.exec(candidate);
    if (shorthand !== null) {
      const owner = shorthand[1] as string;
      const repo = (shorthand[2] as string).replace(/\.git$/u, "");
      if (!validSegment(owner) || !validSegment(repo)) {
        throw new Error("GitHub 简写格式必须为有效的 owner/repo");
      }
      return {
        repositoryUrl: `https://github.com/${owner}/${repo}`,
        ...(refInput === "" ? {} : { ref: refInput }),
      };
    }
    if (GITHUB_DOMAIN_PREFIX_RE.test(candidate)) {
      candidate = `https://${candidate}`;
    }
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    throw new Error("请输入合法的 HTTPS 仓库地址或 owner/repo");
  }
  if (url.protocol !== "https:") {
    throw new Error("仅支持 HTTPS Git 仓库地址");
  }
  if (url.username !== "" || url.password !== "") {
    throw new Error("仓库地址不能包含用户名或密码凭据");
  }
  if (url.port !== "" && url.port !== "443") {
    throw new Error("仅支持标准 HTTPS 443 端口");
  }
  const hostname = url.hostname.toLowerCase();
  if (
    hostname === "localhost"
    || hostname === "home.arpa"
    || PRIVATE_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
    || isIpv4OrIpv6Literal(hostname)
  ) {
    throw new Error("拒绝私有地址或 IP，请使用公开 HTTPS 域名");
  }

  if (hostname === "github.com") {
    const cleanPath = url.pathname.replace(/\/+$/u, "");
    const treeMatch = GITHUB_TREE_PATH_RE.exec(cleanPath);
    if (treeMatch !== null) {
      const owner = treeMatch[1] as string;
      const repo = treeMatch[2] as string;
      const treeRef = decodeURIComponent(treeMatch[3] as string).replace(/\/+$/u, "");
      if (!validSegment(owner) || !validSegment(repo) || treeRef === "") {
        throw new Error("GitHub /tree/<ref> 地址格式无效");
      }
      return {
        repositoryUrl: `https://github.com/${owner}/${repo}`,
        ref: refInput === "" ? treeRef : refInput,
      };
    }
    const repoMatch = GITHUB_REPO_PATH_RE.exec(cleanPath);
    if (repoMatch !== null) {
      const owner = repoMatch[1] as string;
      const repo = repoMatch[2] as string;
      const suffix = repoMatch[3] ?? "";
      if (!validSegment(owner) || !validSegment(repo)) {
        throw new Error("GitHub 仓库路径格式无效");
      }
      return {
        repositoryUrl: `https://github.com/${owner}/${repo}${suffix}`,
        ...(refInput === "" ? {} : { ref: refInput }),
      };
    }
    throw new Error("GitHub 地址须指向 owner/repo 或 owner/repo/tree/<ref>");
  }

  url.hash = "";
  return {
    repositoryUrl: url.href,
    ...(refInput === "" ? {} : { ref: refInput }),
  };
}

export function PluginImportMenu(props: PluginImportMenuProps): React.JSX.Element {
  const [internalOpen, setInternalOpen] = useState(false);
  const [mode, setMode] = useState<ImportMode | null>(null);
  const [scope, setScope] = useState<PluginInstallScope>(props.workspaceAvailable === false ? "user" : "project");
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [ref, setRef] = useState("");
  const [localPath, setLocalPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const open = props.open ?? internalOpen;
  const disabled = props.disabled === true;

  const close = (): void => {
    if (props.open === undefined) setInternalOpen(false);
    setMode(null);
    setError(null);
    setLocalPath(null);
  };

  const pickLocal = async (): Promise<void> => {
    setError(null);
    setMode("local");
    try {
      const path = await (props.onPickLocalSource ?? (() => window.agent.pluginPickLocalSource()))();
      if (path === null) return;
      setLocalPath(path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const submit = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const request: PluginImportRequest = mode === "git"
        ? {
            kind: "git",
            ...normalizeGitHubImportRequest(repositoryUrl, ref),
          }
        : { kind: "local", sourcePath: localPath ?? "" };
      await props.onImport?.(request, scope);
      close();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="plugin-import-menu" data-open={open ? "true" : "false"}>
      <button
        type="button"
        className="plugin-command"
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={disabled}
        onClick={() => {
          setError(null);
          setMode(null);
          if (props.open === undefined) setInternalOpen((value) => !value);
        }}
      >
        <Download size={15} aria-hidden="true" />
        <span>导入</span>
      </button>
      {open && (
        <div className="plugin-import-popover" role="dialog" aria-label="导入插件">
          <div className="plugin-import-head">
            <span>导入插件</span>
            <button type="button" className="plugin-icon-btn" aria-label="关闭导入" title="关闭" onClick={close}>
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          {mode === null ? (
            <div role="menu" className="plugin-import-choices">
              <button type="button" role="menuitem" onClick={() => { setError(null); setMode("git"); }}>
                <GitBranch size={15} aria-hidden="true" />
                <span>Git 仓库</span>
              </button>
              <button type="button" role="menuitem" onClick={() => { void pickLocal(); }}>
                <FolderOpen size={15} aria-hidden="true" />
                <span>本地目录</span>
              </button>
            </div>
          ) : (
            <form
              className="plugin-import-form"
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              {mode === "git" ? (
                <>
                  <label>
                    <span>GitHub HTTPS 地址或 owner/repo</span>
                    <input
                      type="text"
                      required
                      value={repositoryUrl}
                      placeholder="https://github.com/owner/repo 或 owner/repo"
                      onChange={(event) => { setRepositoryUrl(event.target.value); }}
                    />
                  </label>
                  <label>
                    <span>分支或标签</span>
                    <input
                      value={ref}
                      placeholder="main"
                      onChange={(event) => { setRef(event.target.value); }}
                    />
                  </label>
                </>
              ) : (
                <div className="plugin-import-path" title={localPath ?? ""}>
                  {localPath === null ? "正在选择目录…" : localPath}
                </div>
              )}
              <label>
                <span>作用域</span>
                <select
                  value={scope}
                  onChange={(event) => { setScope(event.target.value as PluginInstallScope); }}
                >
                  <option value="user">全局</option>
                  <option value="project" disabled={props.workspaceAvailable === false}>当前项目</option>
                </select>
              </label>
              {error !== null && <div className="plugin-form-error" role="alert">{error}</div>}
              <div className="plugin-import-actions">
                <button type="button" className="plugin-secondary" onClick={() => { setMode(null); setError(null); }}>
                  返回
                </button>
                <button
                  type="submit"
                  className="plugin-primary"
                  disabled={busy || disabled || (mode === "local" && localPath === null)}
                >
                  {busy ? "导入中…" : "导入"}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
}
