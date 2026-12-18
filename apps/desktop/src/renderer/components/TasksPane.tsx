// 任务窗格：多 agent 状态（worker 簇）；从 PaneDock 抽出，显式分离「执行状态」与「交付验收结论」。
import { useState } from "react";
import { AlertTriangle, Check, Loader2, X } from "lucide-react";
import type { AgentEvent } from "../../../../../src/events";
import { acceptanceLabelFor, type DeliveryAcceptance } from "../../../../../src/agent/delivery-acceptance";
import { clipDiff, parseUnifiedPatch } from "../diff-patch";
import { toast } from "../toast";
import { ConfirmDialog } from "./ConfirmDialog";
import { DiffView } from "./DiffView";
import { ModalSurface } from "./ModalSurface";
import { projectWorkers, workerCardAction, type WorkerPaneItem } from "./panes";

/** 任务窗格：多 agent 状态（worker 簇）。 */
export function TasksPane(props: { events: readonly AgentEvent[] }): React.JSX.Element {
  const workers = projectWorkers(props.events);
  const [ask, setAsk] = useState<{ w: WorkerPaneItem; action: "merge" | "reject" } | null>(null);
  const [diff, setDiff] = useState<{ agentId: string; text: string; hunks: ReturnType<typeof parseUnifiedPatch>; truncated: boolean } | null>(null);
  if (workers.length === 0) {
    return <div className="pane-empty">本会话还没有派过子任务。<br />agent 派出 worker 后会在这里列出。</div>;
  }
  const statusWord = (s: WorkerPaneItem["status"]): string =>
    s === "running" ? "运行中"
    : s === "waiting_approval" ? "等待审批"
    : s === "waiting_input" ? "等待输入"
    : s === "done" ? "执行完成"
    : s === "failed" ? "执行失败"
    : "已取消";
  const verifiedWord = (v: NonNullable<WorkerPaneItem["verified"]>): string =>
    v === "verified" ? "验证通过" : v === "failed" ? "验证失败" : v === "stale" ? "证据过期" : "无验证";
  const acceptanceCls = (acceptance: DeliveryAcceptance, status: WorkerPaneItem["status"]): string => {
    if (acceptance.accepted) return "ok";
    if (acceptance.evidence === "failed" || status === "failed") return "danger";
    return "warn";
  };
  const showDiff = async (w: WorkerPaneItem): Promise<void> => {
    if (w.diffRef === undefined) return;
    const r = await window.agent.worktreeDiff(w.diffRef);
    if (!r.ok) toast.error(`读取改动失败：${r.error}`);
    else {
      const clipped = clipDiff(r.patch.trim() === "" ? r.stat : r.patch);
      setDiff({ agentId: w.agentId, text: clipped.text, hunks: parseUnifiedPatch(clipped.text), truncated: clipped.truncated });
    }
  };
  const settle = async (w: WorkerPaneItem, action: "merge" | "reject"): Promise<void> => {
    setAsk(null);
    const r = await window.agent.cardAction({
      ...workerCardAction(w.agentId, w.resultEventId ?? 0, action),
    });
    if (!r.ok) toast.error(`${action === "merge" ? "合并" : "拒绝"}失败：${r.error ?? "未知原因"}`);
    else toast.success(action === "merge" ? "已合并回主工作区" : "已拒绝并清理 worktree");
  };
  return (
    <>
    <div className="pane-list">
      {workers.map((w) => (
        <section className="pane-card" key={w.agentId} data-status={w.status}>
          <div className="pane-card-head">
            <span className={"wk-dot " + w.status} aria-hidden="true">
              {w.status === "running" ? <Loader2 size={12} /> : w.status === "done" ? <Check size={12} /> : w.status === "failed" ? <X size={12} /> : <AlertTriangle size={12} />}
            </span>
            <span className="wk-task" title={w.task}>{w.task}</span>
          </div>
          <div className="wk-meta">
            {w.role !== undefined && <span className="vchip">{w.role}</span>}
            <span className="vchip">{w.mode}</span>
            <span className="vchip">{statusWord(w.status)}</span>
            {/* 运行面三格：模型档 / 真拨模型 / 权限档。只显示日志里真有的，旧日志缺席就不摆。 */}
            {w.model !== undefined && <span className="vchip" title="派工时选中或申报的模型档">{w.model}</span>}
            {w.usageModel !== undefined && w.usageModel !== w.model && (
              <span className="vchip" title="这一跳实际拨的模型（价表反查键）">{w.usageModel}</span>
            )}
            {w.permissionMode !== undefined && <span className="vchip" title="有效权限档（≤ 父会话）">{w.permissionMode}</span>}
            {w.maxTurns !== undefined && <span className="vchip num" title="步数上限">{String(w.maxTurns)} 步</span>}
            {w.acceptance !== undefined && (
              <span className={"chip " + acceptanceCls(w.acceptance, w.status)}>
                验收：{acceptanceLabelFor(w.acceptance)}
              </span>
            )}
            {w.durationSec !== undefined && <span className="vchip num">{String(w.durationSec)}s</span>}
            {w.verified !== undefined && <span className="vchip">证据：{verifiedWord(w.verified)}</span>}
            {w.status !== "running" && w.status !== "waiting_approval" && w.status !== "waiting_input" && (
              w.spentUsd !== undefined
                ? <span className="vchip num">${w.spentUsd.toFixed(4)}</span>
                : <span className="vchip">价格不可知</span>
            )}
          </div>
          {w.progress.length > 0 && (
            <details className="delivery-evidence">
              <summary>进度 · {String(w.progress.length)} 条</summary>
              <div className="evidence-body">
                {w.progress.map((line, i) => <p className="wk-line" key={i}>{line}</p>)}
              </div>
            </details>
          )}
          {w.toolNames !== undefined && w.toolNames.length > 0 && (
            <details className="delivery-evidence">
              <summary>
                工具面 · {String(w.toolNames.length)} 把
                {w.toolSpecChars === undefined ? "" : " · 规格 " + String(w.toolSpecChars) + " 字符"}
              </summary>
              <div className="evidence-body">
                <p className="wk-line">{w.toolNames.join("、")}</p>
              </div>
            </details>
          )}
          {w.summary !== undefined && w.summary !== "" && (
            <div className="evidence-body wk-summary">{w.summary}</div>
          )}
          {w.reason !== undefined && <div className="consequence danger-text">{w.reason}</div>}
          {w.mode === "write" && w.status === "done" && w.acceptance?.accepted === false && (
            <div className="fp-note warn" role="note">未通过验收，建议先修复或复核</div>
          )}
          {w.mode === "write" && w.status === "done" && w.resultEventId !== undefined && (
            <div className="wk-actions">
              {w.diffRef !== undefined && <button className="mini-btn ghost" onClick={() => void showDiff(w)}>查看改动…</button>}
              <button
                className={w.acceptance?.accepted === false ? "mini-btn ghost" : "mini-btn primary"}
                onClick={() => setAsk({ w, action: "merge" })}
              >合并…</button>
              <button className="mini-btn ghost" onClick={() => setAsk({ w, action: "reject" })}>拒绝…</button>
            </div>
          )}
        </section>
      ))}
    </div>
    {diff !== null && (
      <ModalSurface className="diff-modal" label={`${diff.agentId} 的改动`} onClose={() => setDiff(null)}>
        <div className="diff-modal-head">{diff.agentId} · 改动</div>
        {diff.hunks.length > 0 ? <DiffView hunks={diff.hunks} truncated={diff.truncated} /> : <pre className="diff-patch">{diff.text}</pre>}
        {diff.truncated && <div className="diff-note">patch 超过 {String(200000)} 字符，预览已截断；完整内容请走变更窗格/命令行。</div>}
      </ModalSurface>
    )}
    {ask !== null && (
      <ConfirmDialog
        title={ask.action === "merge" ? `合并 ${ask.w.agentId} 的改动？` : `拒绝 ${ask.w.agentId} 的改动？`}
        note={ask.action === "merge"
          ? "把该 worker 的 worktree 变更提交并合并回主工作区；冲突时保留 worktree 供人工处理。"
          : "删除该 worker 的 worktree 与分支；未合并的改动无法恢复。"}
        confirmLabel={ask.action === "merge" ? "合并" : "拒绝"}
        danger={ask.action === "reject"}
        onClose={() => setAsk(null)}
        onConfirm={() => { if (ask !== null) void settle(ask.w, ask.action); }}
      />
    )}
    </>
  );
}
