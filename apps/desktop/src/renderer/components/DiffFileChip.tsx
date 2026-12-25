// 会话流里的内联改动 chip（2026-12-22 参考版式）：`< > perf-baseline.ts +45 −1` 单行圆角条。
//
// 点开 = 变更窗格并聚焦到那个文件（与交付卡点行同一条路）。
// 行数只报真实读数：还在读 =「…」，二进制 / 过大 / 读不出各自给词——
// 绝不用 `+0 −0` 冒充「没有改动」（那是把「不知道」说成「没变」）。
import { Code2 } from "lucide-react";
import type { AgentEvent } from "../../../../../src/events";
import { STR } from "../strings";
import { turnDelivery } from "../projections";
import { useChangeStats, type ChangeStat } from "../use-change-stats";
import "./diff-file-chip.css";

const basenameOf = (path: string): string => path.split("/").pop() ?? path;

/** 本会话改过的文件（跨轮去重、同文件取最新快照；与变更窗格同一口径）。 */
export function sessionChangeFiles(events: readonly AgentEvent[]): { path: string; snapshotId?: string }[] {
  const latest = new Map<string, { path: string; snapshotId?: string }>();
  for (const turn of turnDelivery(events)) {
    for (const f of turn.files) {
      latest.set(f.path, f.snapshotId !== undefined ? { path: f.path, snapshotId: f.snapshotId } : { path: f.path });
    }
  }
  return Array.from(latest.values());
}

/** 会话级增删合计（环境面板与启动器的「变更」行读数）；没有真实读数就不摆（不写 +0 −0）。 */
export function ChangeTotals(props: { files: readonly { path: string; snapshotId?: string }[] }): React.JSX.Element | null {
  const { stats } = useChangeStats(props.files);
  let add = 0;
  let del = 0;
  let hasCounts = false;
  for (const f of props.files) {
    const s = stats[f.path];
    if (s?.kind === "counts") {
      add += s.add;
      del += s.del;
      hasCounts = true;
    }
  }
  if (!hasCounts) return null;
  return (
    <span className="panel-diff-stats">
      <span className="cf-add">+{add.toLocaleString("en-US")}</span>
      <span className="cf-del">−{del.toLocaleString("en-US")}</span>
    </span>
  );
}

function Stat(props: { stat: ChangeStat | undefined }): React.JSX.Element {
  const s = props.stat;
  if (s === undefined || s.kind === "loading") return <span className="dfc-pending">{STR.diffChip.loading}</span>;
  if (s.kind === "binary") return <span className="dfc-pending">{STR.diffChip.binary}</span>;
  if (s.kind === "oversized") return <span className="dfc-pending">{STR.diffChip.oversized}</span>;
  if (s.kind === "error") return <span className="dfc-pending" title={s.message}>{STR.diffChip.error}</span>;
  return (
    <>
      <span className="cf-add">+{String(s.add)}</span>
      <span className="cf-del">−{String(s.del)}</span>
    </>
  );
}

/** 单枚 chip：图标 + 文件名 + 增删行数；整枚可点（整枚是按钮，不是「图标可点）。 */
export function DiffFileChip(props: { path: string; stat: ChangeStat | undefined; onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      className="diff-file-chip"
      title={props.path}
      onClick={props.onClick}
    >
      <Code2 size={15} className="dfc-icon" aria-hidden="true" />
      <span className="dfc-name">{basenameOf(props.path)}</span>
      <span className="dfc-stats"><Stat stat={props.stat} /></span>
    </button>
  );
}

/** 一轮改动的 chip 行：最多摆 4 枚，余下的并成一枚「另 N 个文件」（点开 = 变更窗格）。 */
export function TurnDiffChips(props: {
  files: readonly { path: string; snapshotId?: string }[];
  onOpenFile: (path: string, snapshotId?: string) => void;
  onOpenAll?: () => void;
}): React.JSX.Element | null {
  const { stats } = useChangeStats(props.files);
  if (props.files.length === 0) return null;
  const shown = props.files.slice(0, 4);
  const rest = props.files.length - shown.length;
  return (
    <div
      className="turn-diff-chips"
      role="group"
      aria-label={STR.diffChip.rowAria.replace("{n}", String(props.files.length))}
    >
      {shown.map((f) => (
        <DiffFileChip
          key={f.path}
          path={f.path}
          stat={stats[f.path]}
          onClick={() => { props.onOpenFile(f.path, f.snapshotId); }}
        />
      ))}
      {rest > 0 && (
        <button type="button" className="diff-file-chip dfc-more" onClick={() => { props.onOpenAll?.(); }}>
          <span className="dfc-name">{STR.diffChip.moreLabel.replace("{n}", String(rest))}</span>
        </button>
      )}
    </div>
  );
}
