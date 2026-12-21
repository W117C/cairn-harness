// 用量环 + 明细浮层（2026-10-25）：从 Composer 抽出（Composer 已超 1200 行帽；App 规则要求
// 先拆再加）。行为、DOM 类名与文案出处保持不变：环心=上下文水位、未知分两种说清、明细与
// 「压缩历史…」入口原样；外点/Esc 关闭仍走 usePopoverDismiss。
// 2026-11-04 业主截图形制重排；2026-12-18 按参照图再做成 Claude 式上下文面板：
// 「大号占比 + 已用/窗口 → 分段条 → 六桶图例（彩点 + token + 百分比）→ 剩余空间 →
// 本会话统计 → 底部余量提示 + 压缩按钮」。只渲染真实数据（不造 auto-compact 阈值）。
// 分桶估算见 context-breakdown.ts（口径与 contextBudget 同源：总桶 = lastInputTokens）。
import { useMemo, useRef } from "react";
import type { AgentEvent } from "../../../../../src/events";
import { STR } from "../strings";
import { formatTokens } from "./format-tokens";
import { Popover, usePopoverDismiss } from "./Popover";
import { contextBreakdown, type ContextShareKey } from "../context-breakdown";
import { runtimeFaceViewOf } from "../derived/runtime-face";

/** 图例/分段的色键（CSS .ctx-seg-* / .ctx-dot-* 同名一套）。 */
const BUCKET_LABEL: Record<ContextShareKey, string> = {
  messages: STR.composer.ctxBucketMessages,
  tools: STR.composer.ctxBucketTools,
  skills: STR.composer.ctxBucketSkills,
  memory: STR.composer.ctxBucketMemory,
  system: STR.composer.ctxBucketSystem,
  other: STR.composer.ctxBucketOther,
};

const USAGE_RING_R = 11.5;
const USAGE_RING_C = 2 * Math.PI * USAGE_RING_R;

/** 上下文预算（纯函数，判卷面）：窗口 / 已用 / **余量** / 水位。
 *
 *  「已用」取**上一轮实际带进去的 token**（`lastInputTokens`）——那正是下一轮要带的上下文，
 *  也是 Codex 说的 context window 口径（不是本轮输入输出的累计总和）。
 *  窗口未知（模型没登记窗口）⇒ null（界面说「未知」，**不许拿 0 冒充**）。
 *  低水位阈值：余量 ≤ 窗口的 10%（Codex 的自动压缩点落在 90% 用量 ⇒ 余量 10%）。
 */
export interface ContextBudget {
  /** 模型窗口（token）。 */
  window: number;
  /** 当前上下文（token）。 */
  used: number;
  /** 余量（token）。 */
  remaining: number;
  /** 已用百分比（0–100）。 */
  pct: number;
  /** 余量是否已经偏低（≤ 窗口的 10%）。 */
  low: boolean;
}

export function contextBudget(ctxWindow: number | undefined, lastInputTokens: number): ContextBudget | null {
  if (ctxWindow === undefined || ctxWindow <= 0 || lastInputTokens <= 0) return null;
  const used = Math.min(lastInputTokens, ctxWindow);
  const remaining = Math.max(0, ctxWindow - used);
  const pct = Math.min(100, Math.round((used / ctxWindow) * 100));
  return { window: ctxWindow, used, remaining, pct, low: remaining <= ctxWindow * 0.1 };
}

/** 自动压缩阈值（token）：与 core `shouldCompact` 同式——
 *  可用输入 = 窗口 − 输出预留（`scaledOutputReserve`：min(8192, 窗口/4)，下限 1024），
 *  阈值 = 可用输入 × ratio。ratio 只从运行时面（`kernelCompactionRatio`，随内核档位
 *  0.8/0.85/0.7）读；读不到就返回 null（不猜档位，不造数）。 */
export function autoCompactThreshold(ctxWindow: number | undefined, ratio: number | null): number | null {
  if (ctxWindow === undefined || !Number.isFinite(ctxWindow) || ctxWindow <= 0) return null;
  if (ratio === null || !Number.isFinite(ratio) || ratio <= 0 || ratio > 1) return null;
  const reserve = Math.max(1_024, Math.min(8_192, Math.floor(ctxWindow / 4)));
  const available = ctxWindow - reserve;
  if (available <= 0) return null;
  return Math.floor(available * ratio);
}

export function UsageMeter(props: {
  usage: { inputTokens: number; outputTokens: number; usageCount: number; cacheReadTokens: number; lastInputTokens: number };
  steps: number;
  ctxWindow?: number;
  /** 上下文分解用事件流（surface_account / 消息侧字符的来源；WorkbenchView 直传）。 */
  events: readonly AgentEvent[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCompact: () => void;
}): React.JSX.Element {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const close = (): void => { props.onOpenChange(false); };
  usePopoverDismiss(props.open, close, wrapRef);
  const usage = props.usage;
  const totalTok = usage.inputTokens + usage.outputTokens;
  const cachePct = usage.cacheReadTokens > 0 && usage.inputTokens > 0
    ? Math.min(99, Math.round((usage.cacheReadTokens / (usage.cacheReadTokens + usage.inputTokens)) * 100))
    : null;
  // 上下文预算与六桶分解（同一总桶口径：lastInputTokens）。
  const budget = contextBudget(props.ctxWindow, usage.lastInputTokens);
  const breakdown = useMemo(
    () => (props.open ? contextBreakdown(props.events, usage.lastInputTokens) : null),
    [props.open, props.events, usage.lastInputTokens],
  );
  // 自动压缩阈值只在浮层打开时读事件（关闭态零事件访问，与 breakdown 同一条纪律）。
  const face = useMemo(
    () => (props.open ? runtimeFaceViewOf(props.events) : null),
    [props.open, props.events],
  );
  const autoAt = budget !== null ? autoCompactThreshold(props.ctxWindow, face?.compactionRatio ?? null) : null;
  const untilAuto = autoAt !== null && budget !== null ? Math.max(0, autoAt - budget.used) : null;
  const ctxPct = budget === null ? null : budget.pct;
  const ctxWindowDeclared = props.ctxWindow !== undefined && props.ctxWindow > 0;
  const ringFacts: string[] = [];
  if (totalTok > 0) ringFacts.push(STR.composer.ringTokens.replace("{n}", formatTokens(totalTok)));
  if (usage.usageCount > 0) ringFacts.push(STR.composer.ringRounds.replace("{n}", String(usage.usageCount)));
  if (props.steps > 0) ringFacts.push(STR.composer.ringSteps.replace("{n}", String(props.steps)));
  if (cachePct !== null) ringFacts.push(STR.composer.ringCache.replace("{n}", String(cachePct)));
  const ringTail = ringFacts.length > 0 ? ` · ${ringFacts.join(" · ")}` : "";
  const ringTitle = ctxPct !== null
    ? STR.composer.ringTitlePct.replace("{pct}", String(ctxPct)).replace("{tail}", ringTail)
    : ctxWindowDeclared
      ? STR.composer.ringTitleNoData.replace("{tail}", ringTail)
      : STR.composer.ringTitleUnknown.replace("{tail}", ringTail);
  const ringAria = ctxPct !== null
    ? STR.composer.ringAriaPct.replace("{pct}", String(ctxPct))
    : ctxWindowDeclared ? STR.composer.ringAriaNoData : STR.composer.ringAriaUnknown;

  return (
    <div className="usage-slot" ref={wrapRef}>
      <button
        className="usage-ring"
        data-level={budget !== null && budget.low ? "low" : "normal"}
        aria-label={ringAria}
        title={ringTitle}
        aria-expanded={props.open}
        onClick={() => { props.onOpenChange(!props.open); }}
      >
        <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
          <circle className="ur-track" cx="14" cy="14" r={USAGE_RING_R} />
          <circle
            className="ur-bar"
            cx="14" cy="14" r={USAGE_RING_R}
            style={{
              strokeDasharray: USAGE_RING_C,
              strokeDashoffset: USAGE_RING_C * (1 - (ctxPct ?? 0) / 100),
            }}
          />
        </svg>
        <b className="ur-num" {...(ctxPct !== null ? { "data-len": String(ctxPct).length } : {})}>
          {ctxPct !== null ? (
            <>
              {ctxPct}
              {/* 单位跟数字同格（2026-11-02 真机订正）：环心只有「1」时读不出它是百分比还是
                  步数，非悬停不可懂。单位用小一号字，环心仍是一枚 28px 的小环。 */}
              <span className="ur-unit">{STR.composer.pctUnit}</span>
            </>
          ) : STR.composer.dash}
        </b>
      </button>
      <Popover open={props.open} up role="menu" className="meter-pop" style={{ left: "auto", right: 0 }}>
        <div className="meter-detail">
          {/* ① 标题 + 大号占比 + 已用/窗口（参照图头两行的读法）。 */}
          <div className="ctx-cap-head">
            <span className="ctx-cap-title">{STR.composer.ctxCapacityTitle}</span>
          </div>
          <div className="ctx-summary">
            <span className="ctx-summary-used" data-empty={ctxPct === null || undefined}>
              {ctxPct !== null ? STR.composer.ctxUsedLabel.replace("{pct}", String(ctxPct)) : STR.composer.dash}
            </span>
            <span className="ctx-summary-window">
              {ctxPct !== null && props.ctxWindow !== undefined
                ? `${formatTokens(usage.lastInputTokens)} / ${formatTokens(props.ctxWindow)}`
                : ctxWindowDeclared ? STR.composer.meterCtxNoData : STR.composer.meterCtxUnknown}
            </span>
          </div>
          {/* ②a 自动压缩阈值（参照图 Auto-compact at 那一行）：真实口径 —— 运行时面里的
              compactionRatio × (窗口 − 输出预留)。没有运行时面（旧日志）就不显示这一行。 */}
          {autoAt !== null && face !== null && face.compactionRatio !== null && (
            <div className="ctx-auto">
              <span className="ctx-auto-label">{STR.composer.ctxAutoCompact}</span>
              <span className="ctx-auto-value">
                {STR.composer.ctxAutoCompactValue
                  .replace("{n}", formatTokens(autoAt))
                  .replace("{pct}", String(Math.round(face.compactionRatio * 100)))}
              </span>
            </div>
          )}
          {/* ② 分段条：六桶按 pct 铺满（估算分解见 context-breakdown.ts）。 */}
          {breakdown !== null && (
            <div className="ctx-bar" role="img"
              aria-label={STR.composer.ctxCapacityTitle}
              // 估算口径进 tooltip：分段条与图例已经自明，常驻小字只是第二遍解释。
              title={STR.composer.ctxEstimateNote}>
              {/* 参照图：整条是窗口，有色部分只占「已用」——剩余看得见，不靠猜。 */}
              <span className="ctx-bar-used" style={{ width: `${String(budget?.pct ?? 100)}%` }}>
                {breakdown.shares.filter((s) => s.pct > 0).map((s) => (
                  <span key={s.key} className={`ctx-seg ctx-seg-${s.key}`} style={{ flexGrow: s.pct }} />
                ))}
              </span>
            </div>
          )}
          {/* ③ 图例：彩点 + 桶名 + token 数 + 百分比（参照图三列读法）。 */}
          {breakdown !== null && (
            <ul className="ctx-legend">
              {breakdown.shares.filter((s) => s.pct > 0).map((s) => (
                <li key={s.key} className="ctx-legend-row">
                  <span className={`ctx-dot ctx-seg-${s.key}`} aria-hidden="true" />
                  <span className="ctx-legend-label">{BUCKET_LABEL[s.key]}</span>
                  <span className="ctx-legend-tokens num">{formatTokens(s.tokens)}</span>
                  <span className="ctx-legend-pct num">{s.pct.toFixed(1)}{STR.composer.pctUnit}</span>
                </li>
              ))}
            </ul>
          )}
          {/* ③b 剩余空间：窗口 − 已用（真实预算，不冒充 auto-compact 阈值）。 */}
          {budget !== null && (
            <div className="ctx-legend-row ctx-free-row">
              <span className="ctx-dot ctx-dot-free" aria-hidden="true" />
              <span className="ctx-legend-label">{STR.composer.ctxFreeSpace}</span>
              <span className="ctx-legend-tokens num">{formatTokens(budget.remaining)}</span>
              <span className="ctx-legend-pct num">{String(Math.max(0, 100 - budget.pct))}{STR.composer.pctUnit}</span>
            </div>
          )}
          <div className="menu-sep" />
          {/* ④ 会话累计：两列小表（真实数据，不拿「今日余额」冒充——那格是 ZCode 的
              供应商配额面，Cairn 没有这份数据源，硬凑就是摆假仪表）。 */}
          <div className="ctx-section-title" title={STR.composer.meterNote}>{STR.composer.meterTitle}</div>
          <div className="ctx-stats">
            <div className="ctx-stat"><span>{STR.composer.meterInput}</span><b>{formatTokens(usage.inputTokens)}</b></div>
            <div className="ctx-stat"><span>{STR.composer.meterOutput}</span><b>{formatTokens(usage.outputTokens)}</b></div>
            <div className="ctx-stat"><span>{STR.composer.meterCacheRead}</span><b>{usage.cacheReadTokens > 0 ? formatTokens(usage.cacheReadTokens) : STR.composer.dash}</b></div>
            <div className="ctx-stat"><span>{STR.composer.ctxCacheHitRate}</span><b>{cachePct !== null ? `${String(cachePct)}${STR.composer.pctUnit}` : STR.composer.dash}</b></div>
            <div className="ctx-stat"><span>{STR.composer.meterRounds}</span><b>{String(usage.usageCount)}</b></div>
            <div className="ctx-stat"><span>{STR.composer.meterSteps}</span><b>{String(props.steps)}</b></div>
          </div>
          {budget !== null && budget.low && (
            <div className="meter-warn" role="status">
              {STR.composer.meterCtxLow.replace("{n}", formatTokens(budget.remaining))}
            </div>
          )}
          <div className="ctx-foot">
            <span className="ctx-foot-note">
              {untilAuto !== null
                ? untilAuto === 0
                  ? STR.composer.ctxAutoCompactReached
                  : STR.composer.ctxUntilAutoCompact.replace("{n}", formatTokens(untilAuto))
                : budget !== null ? STR.composer.ctxRemainingHint.replace("{n}", formatTokens(budget.remaining)) : ""}
            </span>
            <button className="ctx-compact-btn" onClick={() => { close(); props.onCompact(); }}>{STR.composer.meterCompact}</button>
          </div>
        </div>
      </Popover>
    </div>
  );
}
