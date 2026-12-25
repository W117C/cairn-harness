// 右栏「环境」视图（2026-12-22 参考版式）：环境 / 连接器 / 变更 三段的分组清单。
//
// 纪律：只渲染**真实数据**——插件连接器来自事件流里的运行时面印章，改动来自本会话的写工具
// 记录，git 分支 / 隔离状态来自会话本身；读不到就给空态文案，不摆假连接器、不摆「Create PR」。
import { Brain, ChevronDown, FileDiff, Folder, GitBranch, Laptop, NotebookPen } from "lucide-react";
import { useMemo, useState } from "react";
import type { AgentEvent } from "../../../../../src/events";
import type { AppDestination } from "../app-controls";
import type { PaneKind } from "../pane-registry";
import { runtimeFaceViewOf } from "../derived/runtime-face";
import { middleTruncate, parentPathLabel } from "../derived/format-label";
import { sessionChangeFiles } from "./DiffFileChip";
import { useChangeStats } from "../use-change-stats";
import { STR } from "../strings";
import "./environment-panel.css";

const baseNameOf = (path: string): string => path.split("/").pop() ?? path;

export interface EnvironmentPanelProps {
  events: readonly AgentEvent[];
  project: string | null;
  workspacePath: string | null;
  branch: string | null;
  isGitRepo?: boolean;
  isolated?: boolean;
  onOpenPane?: (kind: PaneKind) => void;
  onOpenChangesFile?: (path: string, snapshotId?: string) => void;
  onOpenSettingsSection?: (section: "personalization" | "mcp") => void;
  onOpenDestination?: (destination: AppDestination) => void;
}

/** 连接器清单：运行时面里的插件名去掉指纹后缀（`name@指纹前16位`）。 */
function connectorNames(events: readonly AgentEvent[]): readonly string[] {
  const view = runtimeFaceViewOf(events);
  if (view.state.kind !== "ok") return [];
  return view.state.face.plugins.map((p) => p.split("@")[0] ?? p);
}

function ChangesSection(props: { events: readonly AgentEvent[]; onOpenChangesFile?: (path: string, snapshotId?: string) => void }): React.JSX.Element {
  const files = useMemo(() => sessionChangeFiles(props.events), [props.events]);
  const { stats } = useChangeStats(files);
  return (
    <section className="env-section">
      <h3 className="env-section-title">{STR.envPanel.changesTitle}</h3>
      {files.length === 0 ? (
        <p className="env-empty">{STR.envPanel.changesEmpty}</p>
      ) : (
        <ul className="env-list">
          {files.map((f) => {
            const s = stats[f.path];
            return (
              <li key={f.path}>
                <button
                  type="button"
                  className="env-row env-row-btn"
                  title={f.path}
                  onClick={() => { props.onOpenChangesFile?.(f.path, f.snapshotId); }}
                >
                  <FileDiff size={16} aria-hidden="true" />
                  <span className="env-row-label">{middleTruncate(baseNameOf(f.path), 22)}</span>
                  <span className="env-row-meta">
                    {s?.kind === "counts" ? (
                      <span className="panel-diff-stats">
                        <span className="cf-add">+{String(s.add)}</span>
                        <span className="cf-del">−{String(s.del)}</span>
                      </span>
                    ) : s?.kind === "binary" ? STR.diffChip.binary
                      : s?.kind === "oversized" ? STR.diffChip.oversized
                        : s?.kind === "error" ? STR.diffChip.error
                          : STR.diffChip.loading}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function EnvironmentPanel(props: EnvironmentPanelProps): React.JSX.Element {
  const [showAll, setShowAll] = useState(false);
  const view = useMemo(() => runtimeFaceViewOf(props.events), [props.events]);
  const connectors = useMemo(() => connectorNames(props.events), [props.events]);
  const shown = showAll ? connectors : connectors.slice(0, 3);
  const mcpFailed = view.mcpFailed ?? [];
  return (
    <div className="env-panel" role="region" aria-label={STR.envPanel.title}>
      <section className="env-section">
        <h3 className="env-section-title">{STR.envPanel.title}</h3>
        <ul className="env-list">
          <li>
            <div className="env-row">
              <Laptop size={16} aria-hidden="true" />
              <span className="env-row-label">{STR.envPanel.localLabel}</span>
            </div>
          </li>
          {props.workspacePath !== null && (
            <li>
              <button
                type="button"
                className="env-row env-row-btn"
                title={props.workspacePath}
                aria-label={STR.envPanel.openFilesAria}
                onClick={() => { props.onOpenPane?.("file"); }}
              >
                <Folder size={16} aria-hidden="true" />
                <span className="env-row-label">
                  {middleTruncate(props.project ?? baseNameOf(props.workspacePath), 22)}
                </span>
                <span className="env-row-meta">{parentPathLabel(props.workspacePath)}</span>
              </button>
            </li>
          )}
          {props.branch !== null && props.branch !== "" && (
            <li>
              <div className="env-row" title={props.branch}>
                <GitBranch size={16} aria-hidden="true" />
                <span className="env-row-label">{middleTruncate(props.branch, 26)}</span>
                {props.isolated === true && <span className="env-row-meta">{STR.envPanel.isolatedMeta}</span>}
              </div>
            </li>
          )}
          {props.onOpenSettingsSection !== undefined && (
            <li>
              <button
                type="button"
                className="env-row env-row-btn"
                aria-label={STR.envPanel.openInstructionsAria}
                onClick={() => { props.onOpenSettingsSection?.("personalization"); }}
              >
                <NotebookPen size={16} aria-hidden="true" />
                <span className="env-row-label">{STR.envPanel.instructionsLabel}</span>
              </button>
            </li>
          )}
          {props.onOpenDestination !== undefined && (
            <li>
              <button
                type="button"
                className="env-row env-row-btn"
                aria-label={STR.envPanel.openMemoryAria}
                onClick={() => { props.onOpenDestination?.("memory"); }}
              >
                <Brain size={16} aria-hidden="true" />
                <span className="env-row-label">{STR.envPanel.memoryLabel}</span>
              </button>
            </li>
          )}
        </ul>
      </section>

      <section className="env-section">
        <h3 className="env-section-title">{STR.envPanel.connectorsTitle}</h3>
        {connectors.length === 0 ? (
          <p className="env-empty">{STR.envPanel.connectorsEmpty}</p>
        ) : (
          <ul className="env-list">
            {shown.map((name) => (
              <li key={name}>
                <div className="env-row">
                  <span className="env-tile" aria-hidden="true">{name.slice(0, 1).toUpperCase()}</span>
                  <span className="env-row-label">{name}</span>
                </div>
              </li>
            ))}
            {connectors.length > 3 && (
              <li>
                <button type="button" className="env-more" aria-expanded={showAll} onClick={() => { setShowAll((v) => !v); }}>
                  <ChevronDown size={14} aria-hidden="true" className={showAll ? "env-more-chev open" : "env-more-chev"} />
                  <span>{showAll ? STR.envPanel.showLess : STR.envPanel.showMore.replace("{n}", String(connectors.length - 3))}</span>
                </button>
              </li>
            )}
          </ul>
        )}
        {view.pluginState === "broken" && <p className="env-warn">{STR.envPanel.pluginBrokenMeta}</p>}
        {mcpFailed.length > 0 && (
          <p className="env-warn">{STR.envPanel.mcpFailedMeta.replace("{n}", String(mcpFailed.length))}</p>
        )}
      </section>

      <ChangesSection events={props.events} {...(props.onOpenChangesFile !== undefined ? { onOpenChangesFile: props.onOpenChangesFile } : {})} />
    </div>
  );
}
