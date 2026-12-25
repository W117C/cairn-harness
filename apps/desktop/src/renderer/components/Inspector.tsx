// 右侧检查器（P3-2 · brief 七；M4 Track D 统一入口）：
// 五 Tab——改动 / 任务 / 证据 / 计划 / 时间线；**没有对应数据的 Tab 一律隐藏**（不放占位假数据）。
// 「＋」菜单与快捷停靠钮打开既有窗格；改动行点击懒加载逐 hunk diff（v4 changeDiff 通道）；
// 证据 Tab 聚合产物交付、Office 交付物（.xlsx/.docx/.pptx）元信息预览与验证凭据；
// Esc 关闭/收起并恢复触发按钮焦点。
import { useId, useMemo, useState, type MutableRefObject } from "react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Folder, GitBranch, Monitor, ChevronRight, ExternalLink, FileSpreadsheet, FileText, FolderOpen, GitCompare, Plus, Presentation, Terminal, X } from "lucide-react";
import type { AgentEvent } from "../../../../../src/events";
import { acceptanceLabelFor, type DeliveryAcceptance } from "../../../../../src/agent/delivery-acceptance";
import { runtimeFaceViewOf, timelineItems, turnDelivery, type TurnDelivery } from "../projections";
import { diffCount, useLazyChangeDiff } from "../change-diff-state";
import { todoProjection, type TodoProjection } from "../derived/todo";
import { workerStatusWord, changedFilesOf, PANE_META, PANE_OPENABLE, projectPlans, projectWorkers, type PaneKind, type WorkerPaneItem } from "./panes";
import { changeLabel } from "../derived/change-labels";
import { DiffView } from "./DiffView";
import { TimelinePane } from "./TimelinePane";
import { STR } from "../strings";
import { toast } from "../toast";

export type InspectorTabId = "changes" | "tasks" | "evidence" | "plan" | "timeline" | "kernel";
export type OfficeFormat = "xlsx" | "docx" | "pptx";

export interface OfficeDeliverableMeta {
  path: string;
  format: OfficeFormat;
  formatLabel: string;
  summary: string;
  details: readonly string[];
}

export interface EvidenceArtifactItem {
  path: string;
  kind: string;
  note?: string;
  office: OfficeDeliverableMeta | null;
}

const OFFICE_LABELS: Record<OfficeFormat, string> = {
  xlsx: "Excel 表格 (.xlsx)",
  docx: "Word 文档 (.docx)",
  pptx: "PowerPoint 演示文稿 (.pptx)",
};

export function officeFormatOf(path: string): OfficeFormat | null {
  const clean = path.split(/[?#]/)[0] ?? path;
  const dot = clean.lastIndexOf(".");
  if (dot < 0) return null;
  const ext = clean.slice(dot + 1).toLowerCase();
  if (ext === "xlsx" || ext === "docx" || ext === "pptx") return ext;
  return null;
}

function normalizeRelPath(path: string, workspace?: string | null): string {
  if (workspace && path.startsWith(workspace + "/")) {
    return path.slice(workspace.length + 1);
  }
  return path;
}

function extractOfficeDetailsFromText(format: OfficeFormat, text: string): string[] {
  const details: string[] = [];
  if (format === "xlsx") {
    const sheets = text.match(/(?:sheet|工作表)[^\n:：]{0,20}[:：]\s*([^\n]+)/i);
    if (sheets?.[1]) details.push(`工作表：${sheets[1].trim().slice(0, 80)}`);
    const dims = text.match(/(\d+\s*(?:行|rows?)[,，\s]*\d*\s*(?:列|cols?|columns?)?)/i);
    if (dims?.[1]) details.push(`规模：${dims[1].trim()}`);
  } else if (format === "docx") {
    const headings = text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^#{1,3}\s+/.test(l))
      .slice(0, 4)
      .map((l) => l.replace(/^#{1,3}\s+/, ""));
    if (headings.length > 0) details.push(`标题摘要：${headings.join(" / ")}`);
    const sec = text.match(/(\d+\s*(?:节|章节|段落|headings?|sections?|paragraphs?))/i);
    if (sec?.[1]) details.push(`结构：${sec[1].trim()}`);
  } else if (format === "pptx") {
    const slides = text.match(/(\d+\s*(?:页|张|slides?))/i);
    if (slides?.[1]) details.push(`幻灯片：${slides[1].trim()}`);
    const titles = text
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => /^(?:slide\s*\d+|第\s*\d+\s*[页张]|#{1,2}\s+)/i.test(l))
      .slice(0, 4)
      .map((l) => l.replace(/^#{1,2}\s+/, ""));
    if (titles.length > 0) details.push(`页签摘要：${titles.join(" / ")}`);
  }
  return details;
}

function buildOfficeMeta(path: string, format: OfficeFormat, details: string[]): OfficeDeliverableMeta {
  const fallback =
    format === "xlsx" ? "电子表格交付物 · 可在 Finder 中查看或用默认应用打开"
    : format === "docx" ? "文档交付物 · 可在 Finder 中查看或用默认应用打开"
    : "演示文稿交付物 · 可在 Finder 中查看或用默认应用打开";

  return {
    path,
    format,
    formatLabel: OFFICE_LABELS[format],
    summary: details[0] ?? fallback,
    details,
  };
}

/** Single-pass Office deliverable metadata extraction for multiple paths (avoids O(E×K) event scans). */
function officeDetailsByPath(paths: readonly string[], events: readonly AgentEvent[]): Map<string, OfficeDeliverableMeta> {
  const result = new Map<string, OfficeDeliverableMeta>();
  const targets: Array<{ path: string; format: OfficeFormat; baseName: string; details: string[] }> = [];
  const seen = new Set<string>();
  for (const path of paths) {
    if (seen.has(path)) continue;
    const format = officeFormatOf(path);
    if (format === null) continue;
    seen.add(path);
    targets.push({
      path,
      format,
      baseName: path.slice(path.lastIndexOf("/") + 1),
      details: [],
    });
  }
  if (targets.length === 0) return result;

  const callToPath = new Map<string, string>();
  for (const e of events) {
    if (e.type === "tool_call") {
      const p = (e.args as { path?: unknown } | undefined)?.path;
      if (typeof p === "string" && p !== "") callToPath.set(e.id, p);
      continue;
    }
    if (e.type === "tool_result") {
      if (!e.ok) continue;
      const target = callToPath.get(e.callId);
      const artPath = e.artifact?.path;
      const output = typeof e.output === "string" && e.output.trim() !== "" ? e.output : null;
      for (const t of targets) {
        const matches = target === t.path || target?.endsWith("/" + t.baseName) || artPath === t.path || artPath?.endsWith("/" + t.baseName);
        if (!matches) continue;
        if (e.artifact?.note) t.details.push(e.artifact.note);
        if (output !== null) {
          for (const d of extractOfficeDetailsFromText(t.format, output)) {
            if (!t.details.includes(d)) t.details.push(d);
          }
        }
      }
      continue;
    }
    if (e.type === "assistant_message" && typeof e.content === "string") {
      for (const t of targets) {
        if (!e.content.includes(t.baseName)) continue;
        for (const d of extractOfficeDetailsFromText(t.format, e.content)) {
          if (!t.details.includes(d)) t.details.push(d);
        }
      }
    }
  }

  for (const t of targets) {
    result.set(t.path, buildOfficeMeta(t.path, t.format, t.details));
  }
  return result;
}

/** Extract Office deliverable preview metadata from event stream for `.xlsx`, `.docx`, `.pptx`. */
export function officePreviewMeta(path: string, events: readonly AgentEvent[] = []): OfficeDeliverableMeta | null {
  return officeDetailsByPath([path], events).get(path) ?? null;
}

export function officeDeliverablesOf(events: readonly AgentEvent[], targetPath?: string): OfficeDeliverableMeta[] {
  const orderedPaths: string[] = [];
  const seen = new Set<string>();
  const push = (p: string): void => {
    if (seen.has(p) || officeFormatOf(p) === null) return;
    seen.add(p);
    orderedPaths.push(p);
  };
  if (targetPath !== undefined && targetPath !== "") push(targetPath);
  for (const e of events) {
    if (e.type === "tool_call") {
      const p = (e.args as { path?: unknown } | undefined)?.path;
      if (typeof p === "string" && p !== "") push(p);
    } else if (e.type === "tool_result" && e.ok && e.artifact?.path) {
      push(e.artifact.path);
    }
  }
  const metas = officeDetailsByPath(orderedPaths, events);
  return orderedPaths.map((p) => metas.get(p)!).filter(Boolean);
}

function buildEvidenceSummary(
  events: readonly AgentEvent[],
  changes: ReturnType<typeof changedFilesOf>,
  workers: readonly WorkerPaneItem[],
) {
  const rawArtifacts: Array<{ path: string; kind: string; note?: string }> = [];
  const seenPaths = new Set<string>();
  for (const e of events) {
    if (e.type === "tool_result" && e.ok && e.artifact !== undefined) {
      if (seenPaths.has(e.artifact.path)) continue;
      seenPaths.add(e.artifact.path);
      rawArtifacts.push({
        path: e.artifact.path,
        kind: e.artifact.kind,
        ...(e.artifact.note !== undefined ? { note: e.artifact.note } : {}),
      });
    }
  }
  const officeChangePaths: string[] = [];
  for (const f of changes) {
    if (officeFormatOf(f.path) !== null && !seenPaths.has(f.path)) {
      seenPaths.add(f.path);
      officeChangePaths.push(f.path);
    }
  }
  const officeMetas = officeDetailsByPath(
    [...rawArtifacts.map((a) => a.path), ...officeChangePaths],
    events,
  );
  const artifacts: EvidenceArtifactItem[] = [
    ...rawArtifacts.map((a) => ({ ...a, office: officeMetas.get(a.path) ?? null })),
    ...officeChangePaths.map((path) => {
      const office = officeMetas.get(path)!;
      return { path, kind: office.format, office };
    }),
  ];
  const deliveries = turnDelivery(events);
  const verifications = deliveries.filter((d) => d.verification.latest !== null);
  const workerAcceptances = workers.filter((w) => w.acceptance !== undefined);
  return { artifacts, verifications, workerAcceptances };
}

/** Inspector 是水平 tablist：方向键循环，Home/End 到首尾，其他键留给原生焦点移动。 */
export function inspectorTabIndexForKey(key: string, index: number, count: number): number | null {
  if (count <= 0 || index < 0 || index >= count) return null;
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

function runWorkspacePathAction(path: string, action: "reveal" | "open", workspace?: string | null): void {
  const rel = normalizeRelPath(path, workspace);
  void window.agent.workspacePathAction(rel, action).then(
    (r) => {
      if (!r.ok) toast.error(r.error ?? (action === "reveal" ? "无法在 Finder 中显示" : "无法用默认应用打开"));
    },
    (err: unknown) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  );
}

/** 改动 Tab：文件行（点击展开 diff；有快照的行可撤销——撤销后收起旧 diff，下次点开重新拉）。 */
function ChangesTab(props: {
  items: ReturnType<typeof changedFilesOf>;
  onRestore?: (path: string, snapshotId: string) => void;
  onOpenDiffPane?: () => void;
}): React.JSX.Element {
  // 懒加载与两处共用的请求守卫（2026-10-18）：不再自己写一份 changeDiff。
  const { openKey, diff, toggle, close } = useLazyChangeDiff();
  return (
    <>
      {props.onOpenDiffPane !== undefined && (
        <div className="isp-quick-bar">
          <button type="button" className="mini-btn ghost" onClick={props.onOpenDiffPane}>
            <GitCompare size={12} aria-hidden="true" />
            <span>在停靠窗格中查看 Diff</span>
          </button>
        </div>
      )}
      <ul className="isp-list">
        {props.items.map((f) => {
          const open = openKey === f.path;
          return (
            <li className="isp-file-wrap" key={f.path}>
              <div className="isp-file">
                <button className={"isp-file-main" + (open ? " open" : "")} aria-expanded={open} title={f.path} onClick={() => toggle(f.path, f.path, f.snapshotId)}>
                  <span className="chev" aria-hidden="true"><ChevronRight size={10} /></span>
                  <span className={"act " + f.change}>{changeLabel(f.change)}</span>
                  <span className="path">{f.path}</span>
                </button>
                {f.snapshotId !== undefined && props.onRestore !== undefined && (
                  <button
                    className="isp-undo"
                    aria-label="撤销此文件改动"
                    title={`把「${f.path}」还原到这次改动前的版本`}
                    onClick={() => {
                      const snap = f.snapshotId;
                      if (snap === undefined) return;
                      props.onRestore?.(f.path, snap);
                      close(); // 还原后旧 diff 已无效：收起，下次点开重新拉
                    }}
                  >撤销</button>
                )}
              </div>
              {open && (
                <div className="isp-diff-zone">
                  {diff.loading && <div className="isp-empty">正在读快照与当前文件…</div>}
                  {!diff.loading && diff.payload !== null && (
                    diff.payload.ok ? (
                      <>
                        <div className="isp-diff-stat num">{`+${String(diffCount(diff.payload.hunks).add)} −${String(diffCount(diff.payload.hunks).del)}`}</div>
                        <DiffView hunks={diff.payload.hunks} truncated={diff.payload.truncated} />
                      </>
                    ) : (
                      <div className="ap-notice err" role="alert">{diff.payload.error}</div>
                    )
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </>
  );
}

function TasksTab(props: {
  todos: TodoProjection | null;
  workers: readonly WorkerPaneItem[];
  onOpenTasksPane?: () => void;
}): React.JSX.Element {
  return (
    <div className="isp-tasks">
      {props.workers.length > 0 && props.onOpenTasksPane !== undefined && (
        <div className="isp-quick-bar">
          <button type="button" className="mini-btn ghost" onClick={props.onOpenTasksPane}>
            打开任务窗格
          </button>
        </div>
      )}
      {props.todos !== null && props.todos.items.length > 0 && (
        <section className="isp-section">
          <div className="isp-section-title">待办进度 · {String(props.todos.done)}/{String(props.todos.total)}</div>
          <ul className="isp-list">
            {props.todos.items.map((item, idx) => (
              <li key={`${String(idx)}-${item.text}`} className="isp-task-row" data-status={item.state}>
                <span className="isp-task-status">
                  {item.state === "done" ? "✓" : "○"}
                </span>
                <span className="isp-task-text">{item.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {props.workers.length > 0 && (
        <section className="isp-section">
          <div className="isp-section-title">子任务 · {String(props.workers.length)}</div>
          <ul className="isp-list">
            {props.workers.map((w) => (
              <li key={w.agentId} className="isp-plan-item">
                <div className="isp-plan-goal">{w.task}</div>
                <div className="isp-plan-meta">
                  <span className="isp-badge" data-status={w.status}>{workerStatusWord(w.status)}</span>
                  {w.acceptance !== undefined && (
                    <span className="isp-badge">{acceptanceLabelFor(w.acceptance)}</span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function EvidenceTab(props: {
  artifacts: readonly EvidenceArtifactItem[];
  verifications: readonly TurnDelivery[];
  workerAcceptances: readonly (WorkerPaneItem & { acceptance: DeliveryAcceptance })[];
  workspace?: string | null;
}): React.JSX.Element {
  return (
    <div className="isp-evidence">
      {props.artifacts.length > 0 && (
        <section className="isp-section">
          <div className="isp-section-title">交付产物 · {String(props.artifacts.length)}</div>
          <ul className="isp-list">
            {props.artifacts.map((a) => (
              <li key={a.path} className="isp-plan-item">
                <div className="isp-artifact-head">
                  {a.office?.format === "xlsx" ? <FileSpreadsheet size={13} aria-hidden="true" />
                    : a.office?.format === "pptx" ? <Presentation size={13} aria-hidden="true" />
                    : <FileText size={13} aria-hidden="true" />}
                  <span className="path" title={a.path}>{a.path}</span>
                </div>
                {a.office !== null && (
                  <div className="isp-office-meta">
                    <div className="isp-office-kind">{a.office.formatLabel}</div>
                    <div className="isp-office-summary">{a.office.summary}</div>
                    {a.office.details.slice(1).map((d, idx) => (
                      <div key={idx} className="isp-office-summary">{d}</div>
                    ))}
                  </div>
                )}
                {a.office === null && a.note !== undefined && (
                  <div className="isp-office-summary">{a.note}</div>
                )}
                <div className="isp-plan-meta">
                  <button
                    type="button"
                    className="mini-btn ghost"
                    onClick={() => runWorkspacePathAction(a.path, "reveal", props.workspace)}
                  >
                    <FolderOpen size={11} aria-hidden="true" />
                    <span>在 Finder 中显示</span>
                  </button>
                  <button
                    type="button"
                    className="mini-btn ghost"
                    onClick={() => runWorkspacePathAction(a.path, "open", props.workspace)}
                  >
                    <ExternalLink size={11} aria-hidden="true" />
                    <span>用默认应用打开</span>
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {props.verifications.length > 0 && (
        <section className="isp-section">
          <div className="isp-section-title">验证回执</div>
          <ul className="isp-list">
            {props.verifications.map((d) => (
              <li key={d.round} className="isp-plan-item">
                <div className="isp-plan-goal">第 {String(d.round)} 轮 · {d.verification.status}</div>
                <div className="isp-office-summary">{d.nextAction}</div>
              </li>
            ))}
          </ul>
        </section>
      )}
      {props.workerAcceptances.length > 0 && (
        <section className="isp-section">
          <div className="isp-section-title">子任务验收</div>
          <ul className="isp-list">
            {props.workerAcceptances.map((w) => (
              <li key={w.agentId} className="isp-plan-item">
                <div className="isp-plan-goal">{w.task}</div>
                <div className="isp-plan-meta">
                  <span className="isp-badge">{acceptanceLabelFor(w.acceptance)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** 内核 Tab：这一轮按哪张面跑（运行时面印章的只读读数）。
 *  三态分得开：没记录（旧日志）/ 读不动（带行号）/ 正常。
 *  缺席字段显示「未记录」，**不折成 0**——「老版本没记工具面字符数」不是「工具面是 0 字符」。 */
function KernelTab(props: { view: ReturnType<typeof runtimeFaceViewOf> }): React.JSX.Element {
  const v = props.view;
  if (v.state.kind === "absent") {
    return <div className="isp-empty">{STR.inspector.kernelAbsent}</div>;
  }
  if (v.state.kind === "bad") {
    return (
      <div className="isp-empty">
        {STR.inspector.kernelBad.replace("{n}", String(v.state.eventId)).replace("{detail}", v.state.detail)}
      </div>
    );
  }
  const row = (label: string, value: string | null): React.JSX.Element => (
    <div className="isp-kv">
      <span className="isp-k">{label}</span>
      <span className={"isp-v" + (value === null ? " muted" : "")}>{value ?? STR.inspector.kernelUnrecorded}</span>
    </div>
  );
  const bool = (x: boolean | null): string | null => x === null ? null : (x ? STR.inspector.kernelOn : STR.inspector.kernelOff);
  // 依据是稳定 id：认识就翻成人话，不认识就原样显示（不猜、不吞）。
  const reason = v.profileReason === null
    ? null
    : STR.inspector.kernelReasonValues[v.profileReason] ?? v.profileReason;
  const tools = v.state.kind === "ok" ? v.state.face.toolNames : [];
  const plugins = v.state.kind === "ok" ? v.state.face.plugins : [];
  const bundles = v.state.kind === "ok" ? (v.state.face.bundles ?? []) : [];
  return (
    <div className="isp-kernel">
      <section className="isp-section">
        <div className="isp-section-title">{STR.inspector.kernelTitle}</div>
        {row(STR.inspector.kernelProfile, v.profile)}
        {row(STR.inspector.kernelReason, reason)}
        {row(STR.inspector.kernelSteps, v.maxSteps === null ? null : String(v.maxSteps))}
        {row(STR.inspector.kernelThinking, v.thinking === null ? null : (STR.inspector.kernelThinkingValues[v.thinking] ?? v.thinking))}
        {/* 用户没显式指定 ⇒ 不摆这一行：缺席的含义是「你没说话」，不是「没记」。 */}
        {v.thinkingExplicit !== null &&
          row(STR.inspector.kernelThinkingExplicit, STR.inspector.kernelThinkingValues[v.thinkingExplicit] ?? v.thinkingExplicit)}
        {row(STR.inspector.kernelVerifyRepair, bool(v.autoVerifyRepair))}
        {row(STR.inspector.kernelDeliveryRepair, bool(v.deliveryRepair))}
        {row(STR.inspector.kernelQuality, bool(v.quality))}
        {row(STR.inspector.kernelPlanRequired, bool(v.planRequired))}
        {row(STR.inspector.kernelCustomInstructions,
          v.customInstructionsChars === null ? null : STR.inspector.kernelCustomInstructionsChars.replace("{n}", String(v.customInstructionsChars)))}
        {row(STR.inspector.kernelPromptExtras,
          v.promptExtrasChars === null ? null : STR.inspector.kernelPromptExtrasChars.replace("{n}", String(v.promptExtrasChars)))}
        {row(STR.inspector.kernelCompaction, v.compactionRatio === null ? null : String(Math.round(v.compactionRatio * 100)) + "%")}
      </section>
      <section className="isp-section">
        <div className="isp-section-title">{STR.inspector.kernelFace}</div>
        {row(STR.inspector.kernelTools, STR.inspector.kernelToolCount.replace("{n}", String(v.toolCount)))}
        {row(STR.inspector.kernelToolChars, v.toolSpecChars === null ? null : String(v.toolSpecChars))}
        {row(STR.inspector.kernelSkillsFace,
          v.skillsChars === null ? null : STR.inspector.kernelSkillsFaceValue
            .replace("{chars}", String(v.skillsChars))
            .replace("{dropped}", String(v.skillsDropped ?? 0))
            .replace("{nameOnly}", String(v.skillsNameOnly ?? 0)))}
        {row(STR.inspector.kernelPlugins, String(v.pluginCount))}
        {row(STR.inspector.kernelPluginState, v.pluginState === null ? null : (STR.inspector.kernelPluginStateValues[v.pluginState] ?? v.pluginState))}
        {row(STR.inspector.kernelMcpFailed, v.mcpFailed === null ? null : String(v.mcpFailed.length))}
        {v.mcpFailed !== null && v.mcpFailed.length > 0 && (
          <details className="isp-more">
            <summary>{STR.inspector.kernelMcpFailedDetail}</summary>
            <div className="isp-names">{v.mcpFailed.join(" · ")}</div>
          </details>
        )}
        {row(STR.inspector.kernelBundles, v.bundleCount === null ? null : STR.inspector.kernelBundleCount.replace("{n}", String(v.bundleCount)))}
        {row(STR.inspector.kernelBundleState, v.bundleState === null ? null : (STR.inspector.kernelBundleStateValues[v.bundleState] ?? v.bundleState))}
        {row(STR.inspector.kernelContentPacks,
          v.contentPackState === null ? null : (STR.inspector.kernelContentPackStateValues[v.contentPackState] ?? v.contentPackState))}
        {v.contentPacksSkipped !== null && v.contentPacksSkipped.length > 0 && (
          <details className="isp-more">
            <summary>{STR.inspector.kernelContentPacksSkippedDetail}</summary>
            <div className="isp-names">{v.contentPacksSkipped.join(" · ")}</div>
          </details>
        )}
        {v.bundleSkipped !== null && v.bundleSkipped.length > 0 && (
          <details className="isp-more">
            <summary>{STR.inspector.kernelBundleSkippedDetail}</summary>
            <div className="isp-names">{v.bundleSkipped.join(" · ")}</div>
          </details>
        )}
        {row(STR.inspector.kernelProvider, v.provider)}
        {row(STR.inspector.kernelModel, v.model)}
        {row(STR.inspector.kernelApp, v.appVersion)}
        {row(STR.inspector.kernelProtocol, v.protocolVersion === null ? null : "v" + String(v.protocolVersion))}
        {row(STR.inspector.kernelEvent, "#" + String(v.eventId ?? 0))}
        {tools.length > 0 && (
          <details className="isp-more">
            <summary>{STR.inspector.kernelToolsDetail.replace("{n}", String(tools.length))}</summary>
            <div className="isp-names">{tools.join(" · ")}</div>
          </details>
        )}
        {plugins.length > 0 && (
          <details className="isp-more">
            <summary>{STR.inspector.kernelPluginsDetail}</summary>
            <div className="isp-names">{plugins.join(" · ")}</div>
          </details>
        )}
        {bundles.length > 0 && (
          <details className="isp-more">
            <summary>{STR.inspector.kernelBundlesDetail}</summary>
            <div className="isp-names">{bundles.join(" · ")}</div>
          </details>
        )}
      </section>
    </div>
  );
}

export interface ActivityContext {
  project: string | null;
  branch: string | null;
  phase: string | null;
  queued: readonly { text: string }[];
}

function ActivityDetails({ context }: { context: ActivityContext }) {
  return (
    <>
      {context.queued.length > 0 && (
        <section className="isp-section">
          <h3 className="isp-section-title">排队中 · {context.queued.length}</h3>
          <ol className="activity-queue">
            {context.queued.map((item, i) => <li key={i}>{item.text || "附件"}</li>)}
          </ol>
        </section>
      )}
      <section className="isp-section activity-environment">
        <h3 className="isp-section-title">环境</h3>
        <div><Folder size={16} />{context.project ?? "未选择项目"}</div>
        <div><Monitor size={16} />本地</div>
        {context.project && context.branch && <div><GitBranch size={16} />{context.branch}</div>}
      </section>
    </>
  );
}

export interface InspectorProps {
  context?: ActivityContext;
  events: readonly AgentEvent[];
  workspace?: string | null;
  /** 时间线/改动跳转：跳到对话中的对应事件位置（App 经 data-event-id 锚）。 */
  onJump?: (eventId: number) => void;
  /** 「＋」菜单与快捷按钮：打开窗格（App 侧 openPane）。 */
  onOpenPane?: (kind: PaneKind) => void;
  /** 快捷按钮切换停靠窗格（App 侧 togglePane；缺省回落 onOpenPane）。 */
  onTogglePane?: (kind: PaneKind) => void;
  /** 「撤销此文件改动」（snapshotRestore；成功/失败面在 App）。 */
  onRestore?: (path: string, snapshotId: string) => void;
  /** 判卷/深链预留：强制初始 Tab（缺省 = 第一个可用的）。 */
  initialTab?: InspectorTabId;
  preferActivity?: boolean;
  /** 关闭检查器（App 的 toggleInspector：开合 + 跨重启记忆同一出口）。
   *  缺省不摆按钮——判卷/嵌用面没有右 Panel 可关，摆一枚点了没反应的 × 更糟。 */
  onClose?: () => void;
  /** Esc 关闭时用于把焦点还给打开时的触发钮。 */
  triggerRef?: MutableRefObject<HTMLElement | null>;
}

export function Inspector(props: InspectorProps): React.JSX.Element {
  const tabsId = useId();
  const changes = useMemo(() => changedFilesOf(props.events), [props.events]);
  const workers = useMemo(() => projectWorkers(props.events), [props.events]);
  const todos = useMemo(() => todoProjection(props.events, props.context?.phase ? "turn" : "session"), [props.events, props.context?.phase]);
  const evidence = useMemo(() => buildEvidenceSummary(props.events, changes, workers), [props.events, changes, workers]);
  const plans = useMemo(() => projectPlans(props.events), [props.events]);
  const items = useMemo(() => timelineItems(props.events), [props.events]);
  const runtimeFace = useMemo(() => runtimeFaceViewOf(props.events), [props.events]);

  const hasTasks = props.context !== undefined || workers.length > 0 || (todos !== null && todos.items.length > 0);
  const hasEvidence = evidence.artifacts.length > 0 || evidence.verifications.length > 0 || evidence.workerAcceptances.length > 0;

  // 没有数据的 Tab 一律不出现（不放假占位）；全空会话给一句诚实的引导。默认选中 = 第一个可用的。
  const available = [
    ...(changes.length > 0 ? [{ id: "changes" as const, label: "改动" }] : []),
    ...(hasTasks ? [{ id: "tasks" as const, label: "任务" }] : []),
    ...(hasEvidence ? [{ id: "evidence" as const, label: "证据" }] : []),
    ...(plans.length > 0 ? [{ id: "plan" as const, label: "计划" }] : []),
    ...(items.length > 0 ? [{ id: "timeline" as const, label: "时间线" }] : []),
    // 运行时面：没有记录就不摆 Tab（与其它 Tab 同一条「无数据不占位」纪律）。
    ...(runtimeFace.state.kind !== "absent" ? [{ id: "kernel" as const, label: STR.inspector.kernelTab }] : []),
  ];
  const [tab, setTab] = useState<InspectorTabId | null>(
    props.initialTab !== undefined && available.some((t) => t.id === props.initialTab) ? props.initialTab : null,
  );
  // 渲染期回落：数据面变化（切会话/数据消失）致选中项失效时，自动回到第一个可用——不留死选中。
  const selected = tab !== null && available.some((t) => t.id === tab) ? tab
    : props.preferActivity && hasTasks ? "tasks" : props.preferActivity && items.length ? "timeline" : (available[0]?.id ?? null);
  const dockToggle = props.onTogglePane ?? props.onOpenPane;

  return (
    <div
      className="isp"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        if (document.querySelector(".pop-rd, [role='menu'][data-state='open'], [role='dialog'], [role='alertdialog']") !== null) return;
        if (props.onClose === undefined) return;
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
        const target = props.triggerRef?.current;
        if (target && target.isConnected !== false) target.focus();
      }}
    >
      <div className="isp-head workspace-header">
        <strong>活动</strong>
        {dockToggle !== undefined && (
          <>
            <button
              type="button"
              className="isp-add isp-dock-btn"
              aria-label="停靠打开 Diff 窗格"
              title="查看改动"
              onClick={() => dockToggle("changes")}
            >
              <GitCompare size={16} />
            </button>
            <button
              type="button"
              className="isp-add isp-dock-btn"
              aria-label="停靠打开终端窗格"
              title="打开终端"
              onClick={() => dockToggle("terminal")}
            >
              <Terminal size={16} />
            </button>
          </>
        )}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="isp-add" aria-label="打开窗格" title="打开窗格（文件 / 终端 / 浏览器 / 旁路…）"><Plus size={16} /></button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal><DropdownMenu.Content className="pop-rd" side="bottom" align="end" sideOffset={4}>
            {PANE_OPENABLE.map((k) => (
              <DropdownMenu.Item key={k} className="menu-item" onSelect={() => props.onOpenPane?.(k)}>
                {PANE_META[k].label}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu.Content></DropdownMenu.Portal>
        </DropdownMenu.Root>
        {props.onClose !== undefined && (
          <button className="isp-add isp-close" aria-label="关闭检查器" title="关闭检查器（⌘⌥I）" onClick={() => { props.onClose?.(); }}>
            <X size={16} />
          </button>
        )}
      </div>
        <div className="isp-tabs" role="tablist" aria-label="检查器" aria-orientation="horizontal">
          {available.map((t, index) => (
            <button
              key={t.id}
              id={`${tabsId}-tab-${t.id}`}
              role="tab"
              aria-selected={selected === t.id}
              aria-controls={`${tabsId}-panel`}
              tabIndex={selected === t.id ? 0 : -1}
              className={"isp-tab" + (selected === t.id ? " active" : "")}
              onClick={() => { setTab(t.id); }}
              onKeyDown={(e) => {
                const next = inspectorTabIndexForKey(e.key, index, available.length);
                if (next === null) return;
                e.preventDefault();
                const target = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
                setTab(available[next]?.id ?? null);
                target?.focus();
              }}
            >{t.label}</button>
          ))}
        </div>
      <div
        className="isp-body"
        id={`${tabsId}-panel`}
        role="tabpanel"
        aria-labelledby={`${tabsId}-tab-${selected ?? available[0]?.id ?? "overview"}`}
        tabIndex={0}
      >
        {selected === "changes" && (
          <ChangesTab
            items={changes}
            {...(props.onRestore !== undefined ? { onRestore: props.onRestore } : {})}
            {...(props.onOpenPane !== undefined ? { onOpenDiffPane: () => props.onOpenPane?.("changes") } : {})}
          />
        )}
        {selected === "tasks" && props.context && (
          <div className="activity-phase">
            <h3 className="isp-section-title">任务进度</h3>
            {props.context.phase && <div role="status">{props.context.phase}</div>}
            {!props.context.phase && !workers.length && !todos?.items.length && (
              <div className="activity-note">{props.events.length ? "当前没有进行中的任务。" : STR.design.inspectorNoChanges}</div>
            )}
          </div>
        )}
        {selected === "tasks" && (
          <TasksTab
            todos={todos}
            workers={workers}
            {...(props.onOpenPane !== undefined ? { onOpenTasksPane: () => props.onOpenPane?.("tasks") } : {})}
          />
        )}
        {selected === "tasks" && props.context && <ActivityDetails context={props.context} />}
        {selected === "evidence" && (
          <EvidenceTab
            artifacts={evidence.artifacts}
            verifications={evidence.verifications}
            workerAcceptances={evidence.workerAcceptances as (WorkerPaneItem & { acceptance: DeliveryAcceptance })[]}
            workspace={props.workspace ?? null}
          />
        )}
        {selected === "plan" && (
          <div className="isp-plan">
            {plans.map((p) => (
              <div className="isp-plan-item" key={p.callId}>
                <div className="isp-plan-goal">{p.goal}</div>
                <div className="isp-plan-meta">
                  <span className={"chip " + (p.state === "approved" ? "ok" : p.state === "rejected" ? "bad" : "warn")}>
                    {p.state === "approved" ? "已批准" : p.state === "rejected" ? "已拒绝" : "待决"}
                  </span>
                  <span className="chip num">{String(p.files.length)} 个文件</span>
                </div>
                {p.approach !== undefined && p.approach !== "" && (
                  <p className="sp-dim" style={{ margin: "6px 0 0", fontSize: "var(--fs-caption-sm)" }}>{p.approach}</p>
                )}
                {p.files.length > 0 && (
                  <ul className="isp-list" style={{ marginTop: "6px" }}>
                    {p.files.map((f, idx) => (
                      <li key={idx} className="isp-file">
                        <span className="isp-file-main">
                          <span className={"act " + (f.action === "create" ? "created" : f.action === "delete" ? "deleted" : "modified")}>{f.action === "create" ? "新建" : f.action === "delete" ? "删除" : "修改"}</span>
                          <span className="path" title={f.path}>{f.path}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {p.verify !== undefined && (p.verify.lint !== undefined || p.verify.test !== undefined) && (() => {
                  const fmt = (v: unknown): string => Array.isArray(v) ? v.join(" && ") : typeof v === "string" ? v : "";
                  const checks = [
                    fmt(p.verify?.lint) !== "" ? `lint: ${fmt(p.verify?.lint)}` : null,
                    fmt(p.verify?.test) !== "" ? `test: ${fmt(p.verify?.test)}` : null,
                  ].filter((x): x is string => x !== null);
                  return checks.length > 0 ? (
                    <div className="isp-plan-meta" style={{ marginTop: "6px", flexWrap: "wrap" }}>
                      {checks.map((c, idx) => <span key={idx} className="vchip">{c}</span>)}
                    </div>
                  ) : null;
                })()}
              </div>
            ))}
          </div>
        )}
        {selected === "timeline" && <TimelinePane items={items} onJump={props.onJump} />}
        {selected === "kernel" && <KernelTab view={runtimeFace} />}
        {selected === null && (
          <div className="isp-empty">{STR.design.inspectorNoChanges}</div>
        )}
      </div>
    </div>
  );
}
