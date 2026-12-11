import { ChevronRight, Copy, Eye, FileCode2, Image as ImageIcon } from "lucide-react";
import { memo, useEffect, useId, useRef, useState } from "react";
import type { ChangeDiffPayload } from "../../../../../src/main/change-diff";
import { formatDuration } from "../derived/format-duration";
import {
  classifyToolCategory,
  countDiffHunkStats,
  DEFAULT_VISIBLE_CHILDREN,
  deriveVisibleChildren,
  formatCompactToolLabel,
  previewLinesOf,
  summarizeToolGroupActions,
} from "../derived/process-summary";
import { toolFailureReasonOf, toolFailureSummary } from "../derived/tool-failure";
import { collectToolClusterStats } from "../derived/tool-cluster-stats";
import { isPlainShortOutput, truncateOutputLines } from "../derived/tool-output";
import { toolVerb } from "../derived/tool-verbs";
import type { StreamRow } from "../projections";
import type { StreamActions } from "../stream-actions";
import { STR } from "../strings";
import type { ViewMode } from "../view-mode";
import { DiffView } from "./DiffView";
import { OfficialTurnStatus } from "./conversation/OfficialTurnStatus";
import { truncateSummary } from "./stream-model";
import { toolCategoryIcon, toolIconFor } from "./tool-icons";

/** 写文件类工具（展开区行内 diff 的判定面）。 */
const WRITE_TOOLS = new Set(["write_file", "edit_file", "apply_patch"]);
/** 工具调用快速连续重试时的运行态尾随窗口，防止标题流光与失败副行毫秒级来回闪烁。 */
const TOOL_PENDING_HOLD_MS = 350;

/** 写文件类工具 + args JSON 里的 path → diff 目标路径；其余工具 / 非法 args → null（不摆差异区）。 */
export function writeDiffPathOf(tool: string, args: string | undefined, path?: string): string | null {
  if (!WRITE_TOOLS.has(tool)) return null;
  if (path !== undefined && path !== "") return path;
  if (args === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(args);
    if (typeof parsed !== "object" || parsed === null) return null;
    const p = (parsed as { path?: unknown }).path;
    return typeof p === "string" && p !== "" ? p : null;
  } catch {
    return null;
  }
}

/** 执行中工具的实时耗时：pending 期间本地 1s 心跳，收口后由真值（then − ts）接管。 */
function LiveToolDuration(props: { ts: number }): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const elapsed = formatDuration(Math.max(0, now - props.ts));
  return <span className="tdur" title={`进行中，已运行 ${elapsed}`}>{elapsed}</span>;
}

/** 工具状态机（归一）：中断 > 执行中 > 失败 > 完成 > 未知。 */
export type ToolStatus = "interrupted" | "pending" | "failed" | "done" | "unknown";

export function toolStatusOf(row: { pending?: boolean; interrupted?: boolean; ok?: boolean }): ToolStatus {
  if (row.interrupted) return "interrupted";
  if (row.pending) return "pending";
  if (row.ok === false) return "failed";
  if (row.ok === true) return "done";
  return "unknown";
}

const STATUS_LABEL: Readonly<Record<ToolStatus, string>> = {
  interrupted: "未收到结果",
  pending: "执行中",
  failed: "失败",
  done: "完成",
  unknown: "状态未知",
};

function StatusDot(props: { status: ToolStatus }): React.JSX.Element {
  return (
    <span
      className="process-status-dot"
      data-status={props.status}
      aria-label={STATUS_LABEL[props.status]}
      title={STATUS_LABEL[props.status]}
    />
  );
}

export function sameOwnFields(prev: object, next: object): boolean {
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

export const ToolRow = memo(function ToolRow(
  props: Extract<StreamRow, { kind: "tool" }> & {
    view?: ViewMode;
    onCopyText?: StreamActions["onCopyText"];
    onOpenArtifact?: (a: NonNullable<Extract<StreamRow, { kind: "tool" }>["artifact"]>) => void;
    expanded?: boolean;
    onExpandedChange?: (seq: number, expanded: boolean) => void;
  },
) {
  const [localOpen, setLocalOpen] = useState(props.view === "verbose");
  const open = props.view === "verbose" || (props.expanded ?? localOpen);
  const setOpen = (next: boolean): void => {
    if (props.onExpandedChange !== undefined) props.onExpandedChange(props.seq, next);
    else setLocalOpen(next);
  };
  useEffect(() => {
    if (props.view !== undefined && props.expanded === undefined) setLocalOpen(props.view === "verbose");
  }, [props.view, props.expanded]);

  const [showFullOutput, setShowFullOutput] = useState(false);

  const r = props;
  const verb = toolVerb(r.tool);
  const bodyId = useId();
  const state = toolStatusOf(r);
  const status = STATUS_LABEL[state];
  const resultNote = {
    pending: "正在执行，等待工具返回。",
    interrupted: "本次调用未收到返回结果。",
    failed: "工具返回失败，未提供错误详情。",
    done: "工具未提供返回内容。",
    unknown: "未记录工具结果，状态未知。",
  }[state];

  const diffPath = writeDiffPathOf(r.tool, r.args, r.path);
  const [diff, setDiff] = useState<{ loading: boolean; payload: ChangeDiffPayload | null }>({ loading: false, payload: null });
  useEffect(() => {
    if (!open || r.ok !== true || diffPath === null) return;
    let alive = true;
    setDiff({ loading: true, payload: null });
    void window.agent
      .changeDiff({ path: diffPath, ...(r.snapshotId !== undefined ? { snapshotId: r.snapshotId } : {}) })
      .then((payload) => { if (alive) setDiff({ loading: false, payload: payload ?? { ok: false, error: "通道无应答（主进程未返回差异数据）" } }); })
      .catch((err: unknown) => { if (alive) setDiff({ loading: false, payload: { ok: false, error: err instanceof Error ? err.message : String(err) } }); });
    return () => { alive = false; };
  }, [open, r.ok, diffPath, r.snapshotId]);

  const Icon = toolIconFor(r.tool);
  const category = classifyToolCategory(r.tool);
  const compact = formatCompactToolLabel(r);
  const diffStats = diff.payload?.ok === true ? countDiffHunkStats(diff.payload.hunks) : null;
  const outputView = r.output !== undefined && r.output !== "" ? truncateOutputLines(r.output, 12) : null;
  const displayedOutput = outputView !== null && !showFullOutput && outputView.truncated ? outputView.text : r.output;

  return (
    <div
      className={`row tool${open ? " open" : ""}`}
      data-cds="TurnStatusStep"
      data-process-kind="tool"
      data-event-id={String(r.seq + 1)}
      data-state={state}
      data-tool-status={state}
    >
      <button type="button" className="tool-head" aria-expanded={open} aria-controls={bodyId} aria-busy={r.pending === true} onClick={() => setOpen(!open)}>
        <span className="chev" aria-hidden="true"><ChevronRight size={10} /></span>
        <span
          className="tool-kind-ico"
          data-tool-category={category}
          data-pending={state === "pending" ? "true" : "false"}
          aria-hidden="true"
        ><Icon size={13} /></span>
        {verb === null && <span className="tname">{r.tool}</span>}
        <span className={`tsum${compact.isCommand ? " tsum-mono" : ""}`}>
          {(category === "edit" || category === "read") ? (
            <>
              {compact.prefix !== "" && <span className="tsum-prefix">{compact.prefix}</span>}
              {compact.prefix !== "" && compact.target !== "" ? " " : null}
              {compact.target !== "" && <span className="tsum-target">{compact.target}</span>}
            </>
          ) : (
            compact.prefix !== "" ? (compact.target !== "" ? `${compact.prefix} ${compact.target}` : compact.prefix) : compact.target
          )}
        </span>
        {diffStats !== null && (diffStats.added > 0 || diffStats.removed > 0) && (
          <span className="tool-diff-stat" aria-label={`新增 ${String(diffStats.added)} 行，删除 ${String(diffStats.removed)} 行`}>
            {diffStats.added > 0 && <span className="add">+{diffStats.added}</span>}
            {diffStats.removed > 0 && <span className="del">-{diffStats.removed}</span>}
          </span>
        )}
        <StatusDot status={state} />
        {state !== "done" && <span className="tool-status">{status}</span>}
        {state === "pending" && r.ts !== undefined && Number.isFinite(r.ts)
          ? <LiveToolDuration ts={r.ts} />
          : (r.ts !== undefined && r.then !== undefined && Number.isFinite(r.ts) && Number.isFinite(r.then) && r.then >= r.ts && (
            <span className="tdur">{formatDuration(r.then - r.ts)}</span>
          ))}
      </button>
      {!open && r.ok === false && (
        <div className="tool-row-notice">
          {toolFailureSummary({ ...r, toolLabel: verb ?? "命令" }, STR.toolGroup)}
        </div>
      )}
      {open && (
        <div id={bodyId} className="tool-body">
          {r.command !== undefined && (
            <div className="tool-cmd">
              <span className="tool-cmd-prompt" aria-hidden="true">$</span>
              <code className="tool-cmd-line">{r.command}</code>
            </div>
          )}
          {r.args !== undefined ? (
            <details className="kv tool-raw">
              <summary className="tool-raw-summary">查看原始数据</summary>
              <div className="tool-payload-head">
                <span className="k">原始参数（JSON）</span>
                {props.onCopyText !== undefined && (
                  <button
                    type="button"
                    className="process-copy"
                    aria-label={r.args.endsWith("…") ? "复制已显示参数" : "复制原始参数"}
                    title="复制当前显示的参数"
                    onClick={() => props.onCopyText?.(r.args!)}
                  >
                    <Copy size={12} /> 复制
                  </button>
                )}
              </div>
              <pre>{r.args}</pre>
              {r.args.endsWith("…") && (
                <span className="tool-output-note">参数过长，当前为截断视图；完整参数可在事件日志中查看。</span>
              )}
            </details>
          ) : (
            <div className="kv">
              <pre>{r.summary}</pre>
            </div>
          )}
          {r.output !== undefined && (
            <div className="kv tool-output" data-failed={r.ok === false}>
              <div className="tool-payload-head">
                <span className="k">返回内容</span>
                {props.onCopyText !== undefined && (
                  <button
                    type="button"
                    className="process-copy"
                    aria-label={r.outputTruncated ? "复制已显示返回内容" : "复制工具返回内容"}
                    title="复制当前显示的返回内容"
                    onClick={() => props.onCopyText?.(r.output!)}
                  >
                    <Copy size={12} /> 复制
                  </button>
                )}
              </div>
              {isPlainShortOutput(r.output)
                ? <p className="tool-output-plain">{r.output.trim()}</p>
                : <pre>{displayedOutput === "" ? "（空输出）" : displayedOutput}</pre>}
              {!isPlainShortOutput(r.output) && outputView !== null && outputView.truncated && (
                <button
                  type="button"
                  className="tool-output-toggle"
                  aria-expanded={showFullOutput}
                  onClick={() => setShowFullOutput((v) => !v)}
                >
                  {showFullOutput ? "收起" : `展开全部（共 ${String(outputView.totalLines)} 行）`}
                </button>
              )}
              {r.outputTruncated && (
                <span className="tool-output-note">仅显示前 10,000 字符；完整内容可在事件日志中查看。</span>
              )}
            </div>
          )}
          {r.output === undefined && <p className="tool-result-note">{resultNote}</p>}
          {diffPath !== null && r.ok === true && (
            <div className="kv" data-cds="FileDiff">
              <span className="k" data-cds="DiffIndicator" data-variant="text">文件差异</span>
              {diff.loading && <div className="isp-empty">正在读快照与当前文件…</div>}
              {!diff.loading && diff.payload !== null && (
                diff.payload.ok ? (
                  <DiffView hunks={diff.payload.hunks} truncated={diff.payload.truncated} />
                ) : (
                  <div className="ap-notice err" role="alert">{diff.payload.error}</div>
                )
              )}
            </div>
          )}
          {r.artifact !== undefined && props.onOpenArtifact !== undefined && (
            <div className="kv">
              <div className="artifact-actions">
                <button type="button" className="mini-btn" onClick={() => props.onOpenArtifact!(r.artifact!)}>
                  {r.artifact.kind === "html" || r.artifact.kind === "svg"
                    ? <><Eye size={11} /> 打开预览</>
                    : r.artifact.kind === "image"
                      ? <><ImageIcon size={11} /> 看图</>
                      : <><FileCode2 size={11} /> 看源码</>}
                </button>
                <code className="artifact-path" title={r.artifact.path}>{r.artifact.path}</code>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}, sameOwnFields);

export interface ToolClusterProps {
  rows: Extract<StreamRow, { kind: "tool" }>[];
  view?: ViewMode;
  streaming?: boolean;
  onCopyText?: StreamActions["onCopyText"];
  onOpenArtifact?: StreamActions["onOpenArtifact"];
  groupKey?: string;
  expanded?: boolean;
  onGroupExpandedChange?: (key: string, expanded: boolean) => void;
  expandedRows?: ReadonlySet<number>;
  onRowExpandedChange?: (seq: number, expanded: boolean) => void;
}

function toolClusterPropsEqual(prev: ToolClusterProps, next: ToolClusterProps): boolean {
  if (prev.view !== next.view
    || prev.streaming !== next.streaming
    || prev.onCopyText !== next.onCopyText
    || prev.onOpenArtifact !== next.onOpenArtifact
    || prev.groupKey !== next.groupKey
    || prev.expanded !== next.expanded
    || prev.onGroupExpandedChange !== next.onGroupExpandedChange
    || prev.onRowExpandedChange !== next.onRowExpandedChange
    || prev.rows.length !== next.rows.length) return false;
  for (let i = 0; i < prev.rows.length; i++) {
    const row = prev.rows[i]!;
    if (!sameOwnFields(row, next.rows[i]!)) return false;
    if ((prev.expandedRows?.has(row.seq) ?? false) !== (next.expandedRows?.has(row.seq) ?? false)) return false;
  }
  return true;
}

/** 摘要 → 调用列表 → 单次输入/输出；展开选择不随流式追加或收口重置。 */
export const ToolCluster = memo(function ToolCluster(props: ToolClusterProps) {
  const [localExpanded, setLocalExpanded] = useState(props.view === undefined || props.view === "verbose");
  const expanded = props.expanded ?? localExpanded;
  const setExpanded = (next: boolean): void => {
    if (props.onGroupExpandedChange !== undefined && props.groupKey !== undefined) props.onGroupExpandedChange(props.groupKey, next);
    else setLocalExpanded(next);
  };
  useEffect(() => {
    if (props.expanded === undefined) setLocalExpanded(props.view === undefined || props.view === "verbose");
  }, [props.expanded, props.view]);

  const [showAllChildren, setShowAllChildren] = useState(false);
  const [hoverPreviewOpen, setHoverPreviewOpen] = useState(false);
  const hoverTimerRef = useRef<number | null>(null);

  const clearHoverTimer = (): void => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  useEffect(() => () => clearHoverTimer(), []);

  const id = useId();
  const open = expanded;
  const stats = collectToolClusterStats(props.rows, toolStatusOf);
  const { failed: failures, interrupted, unknown, latestPending: latest, lastFailure: failure, totalMs } = stats;
  const rawPending = latest !== undefined;
  const [heldPending, setHeldPending] = useState(rawPending);
  useEffect(() => {
    if (rawPending) {
      setHeldPending(true);
      return;
    }
    if (props.streaming !== true) {
      setHeldPending(false);
      return;
    }
    if (!heldPending) return;
    const t = window.setTimeout(() => { setHeldPending(false); }, TOOL_PENDING_HOLD_MS);
    return () => { window.clearTimeout(t); };
  }, [rawPending, props.streaming, heldPending]);
  const effectivePending = rawPending || (props.streaming === true && heldPending);
  useEffect(() => {
    if (open || effectivePending) {
      clearHoverTimer();
      setHoverPreviewOpen(false);
    }
  }, [open, effectivePending]);
  const actionSummary = summarizeToolGroupActions(props.rows);
  const CategoryIcon = toolCategoryIcon(actionSummary.primaryCategory);

  const single = props.rows.length === 1 && failures.length === 0 ? props.rows[0] : null;
  const singleLabel = single === null
    ? null
    : `${toolVerb(single.tool) ?? single.tool}${single.summary.trim() === "" ? "" : " " + single.summary}`;

  const failureSummary = failure !== undefined
    ? toolFailureSummary({ ...failure, toolLabel: toolVerb(failure.tool) ?? "命令" }, STR.toolGroup)
    : "";
  const failureTitle = failure !== undefined && failure.output !== undefined && failure.output !== ""
    ? STR.toolGroup.failureDetailTip.replace("{raw}", truncateSummary(failure.output, 400))
    : undefined;
  const failureAsLabel = props.rows.length === 1 && failure !== undefined && toolFailureReasonOf(failure) === "generic";

  let groupStatus: ToolStatus;
  if (effectivePending) groupStatus = "pending";
  else if (interrupted.length > 0) groupStatus = "interrupted";
  else if (failures.length > 0) groupStatus = "failed";
  else if (unknown.length > 0) groupStatus = "unknown";
  else groupStatus = "done";

  const multiPhrase = failures.length > 0
    ? `${actionSummary.phrase} · ${String(failures.length)} 次失败`
    : actionSummary.phrase;
  const headingText = failureAsLabel ? failureSummary : singleLabel ?? multiPhrase;

  const { visible: visibleRows, hiddenCount } = deriveVisibleChildren(
    props.rows,
    showAllChildren,
    DEFAULT_VISIBLE_CHILDREN,
  );
  const canHoverPreview = !open && !effectivePending && props.rows.length > 1;
  const previewLines = canHoverPreview && hoverPreviewOpen ? previewLinesOf(props.rows, 3) : [];

  return (
    <div
      className="toolcluster"
      data-tool-group={String(props.rows[0]?.seq)}
      data-open={open ? "true" : "false"}
      data-pending={groupStatus === "pending" ? "true" : "false"}
      data-cds="AssistantMessage"
      data-cds-reply-type="true"
    >
      <div
        className="tool-group-head-wrap"
        onMouseEnter={() => {
          if (!canHoverPreview) return;
          clearHoverTimer();
          hoverTimerRef.current = window.setTimeout(() => {
            setHoverPreviewOpen(true);
          }, 300);
        }}
        onMouseLeave={() => {
          clearHoverTimer();
          setHoverPreviewOpen(false);
        }}
        onMouseDown={() => {
          clearHoverTimer();
          setHoverPreviewOpen(false);
        }}
      >
        <OfficialTurnStatus
          steps={props.rows.map((r) => ({
            id: String(r.seq),
            label: `${toolVerb(r.tool) ?? r.tool}${r.summary.trim() === "" ? "" : ` ${r.summary}`}`,
            state: r.pending === true ? "running" : r.ok === false ? "error" : r.ok === true ? "ok" : "pending",
            ...(r.path !== undefined ? { detail: r.path } : {}),
          }))}
          expanded={open}
          onExpandedChange={setExpanded}
          pending={effectivePending}
          controlsId={id}
          toggleClassName="tool-group-toggle"
          summary={(
            <>
              <span className="tool-group-main">
                <ChevronRight className="chev" size={12} aria-hidden="true" />
                <span
                  className="tool-group-ico"
                  data-tool-category={actionSummary.primaryCategory}
                  data-status={groupStatus}
                  data-pending={groupStatus === "pending" ? "true" : "false"}
                  aria-hidden="true"
                ><CategoryIcon size={14} /></span>
                <span className="tool-group-label" title={failureAsLabel && failureTitle !== undefined ? failureTitle : headingText}>
                  {headingText}
                </span>
                {props.rows.length > 1 && (
                  <span className="tool-group-count">({props.rows.length})</span>
                )}
                <StatusDot status={groupStatus} />
                {latest !== undefined ? (
                  <span className="tool-group-detail">
                    {singleLabel === null ? `执行中 · ${toolVerb(latest.tool) ?? latest.tool} ${latest.summary}` : "执行中"}
                  </span>
                ) : effectivePending ? (
                  <span className="tool-group-detail">执行中</span>
                ) : null}
                {interrupted.length > 0 && <span className="tool-group-detail">{interrupted.length} 次未收到结果</span>}
                {unknown.length > 0 && <span className="tool-group-detail">{unknown.length} 次状态未知</span>}
                {totalMs > 0 && (props.rows.length > 1 || !open) && <span className="tool-group-duration">{formatDuration(totalMs)}</span>}
              </span>
              {failures.length > 0 && !open && failure !== undefined && !failureAsLabel ? (
                <span className="tool-group-failure" {...(failureTitle !== undefined ? { title: failureTitle } : {})}>
                  <span className="tool-group-failure-detail">{failureSummary}</span>
                </span>
              ) : null}
            </>
          )}
        />
        {hoverPreviewOpen && previewLines.length > 0 && (
          <div className="process-hover-preview" role="tooltip">
            <ul className="process-hover-list">
              {previewLines.map((line, idx) => (
                <li key={idx} className="process-hover-item">{line}</li>
              ))}
            </ul>
            {props.rows.length > previewLines.length && (
              <div className="process-hover-more">等共 {props.rows.length} 项</div>
            )}
          </div>
        )}
      </div>
      <div id={id} className="tool-group-body" aria-hidden={!open}>
        <div className="tool-group-body-inner">
          {visibleRows.map((r) => (
            <ToolRow
              key={r.seq}
              {...r}
              {...(props.view !== undefined ? { view: props.view } : {})}
              {...(props.onCopyText !== undefined ? { onCopyText: props.onCopyText } : {})}
              {...(props.onOpenArtifact !== undefined ? { onOpenArtifact: props.onOpenArtifact } : {})}
              expanded={props.expandedRows?.has(r.seq)}
              onExpandedChange={props.onRowExpandedChange}
            />
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              className="tool-group-more"
              onClick={() => setShowAllChildren(true)}
            >
              再显示 {hiddenCount} 个…
            </button>
          )}
        </div>
      </div>
    </div>
  );
}, toolClusterPropsEqual);
