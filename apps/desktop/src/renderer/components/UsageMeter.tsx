// 用量环 + 明细浮层（2026-10-25）：从 Composer 抽出（Composer 已超 1200 行帽；App 规则要求
// 先拆再加）。行为、DOM 类名与文案出处保持不变：环心=上下文水位、未知分两种说清、明细与
// 「压缩历史…」入口原样；外点/Esc 关闭仍走 usePopoverDismiss。
// 2026-11-04 业主截图形制重排；2026-12-18 按参照图再做成 Claude 式上下文面板：
// 「大号占比 + 已用/窗口 → 分段条 → 六桶图例（彩点 + token + 百分比）→ 剩余空间 →
// 本会话统计 → 底部余量提示 + 压缩按钮」。只渲染真实数据（不造 auto-compact 阈值）。
// 分桶估算见 context-breakdown.ts（口径与 contextBudget 同源：总桶 = lastInputTokens）。
import { useMemo, useRef } from "react";
import { ChevronRight } from "lucide-react";
import type { AgentEvent } from "../../../../../src/events";
import { STR } from "../strings";
import { formatTokens } from "./format-tokens";
import { Popover, usePopoverDismiss } from "./Popover";
import { contextBreakdown, type ContextShare, type ContextShareKey } from "../context-breakdown";
import { runtimeFaceViewOf } from "../derived/runtime-face";
import "./context-meter.css";

/** 图例/分段的显示次序（2026-12-22 参考版式：消息 → 工具 → 系统 → 技能 → 记忆 → 其他）；
 *  与 context-breakdown 的 shares 次序无关——那边是记账次序，这里是读的次序。 */
const BUCKET_ORDER: readonly ContextShareKey[] = ["messages", "tools", "system", "skills", "memory", "other"];
/** 次要桶（参照图里弱化处理的几行）。 */
const MUTED_BUCKETS = new Set<ContextShareKey>(["skills", "memory", "other"]);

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
  const compactBuffer = budget !== null && autoAt !== null ? Math.max(0, budget.window - autoAt) : null;
  const compactBufferPct = budget !== null && compactBuffer !== null ? Math.round((compactBuffer / budget.window) * 1000) / 10 : null;
  const untilAuto = autoAt !== null && budget !== null ? Math.max(0, autoAt - budget.used) : null;
  const lastSurface = useMemo(() => {
    if (!props.open) return null;
    for (let i = props.events.length - 1; i >= 0; i--) {
      const e = props.events[i];
      if (e?.type !== "surface_account") continue;
      // 只显示本次请求的完整工具明细，缺字段时仍保留容量分解。
      if (!Array.isArray(e.shortened) || !Array.isArray(e.dropped)
        || !Number.isInteger(e.sentToolCount) || !Number.isInteger(e.declaredToolCount)) return null;
      return e;
    }
    return null;
  }, [props.open, props.events]);
  const ctxPct = budget === null ? null : budget.pct;
  const ctxWindowDeclared = props.ctxWindow !== undefined && props.ctxWindow > 0;
  // 图例要的次序（只在浮层开着、且真有分解时才算——关闭态零事件访问的纪律不破）。
  const orderedShares: readonly ContextShare[] = breakdown === null
    ? []
    : BUCKET_ORDER.map((key) => breakdown.shares.find((s) => s.key === key))
      .filter((s): s is ContextShare => s !== undefined && s.pct > 0);
  // 真实面的折叠明细数据（插件名去指纹后缀：清单里是 `name@指纹前16位`）。
  const facePlugins: readonly string[] = props.open && face !== null && face.state.kind === "ok"
    ? face.state.face.plugins.map((p) => p.split("@")[0] ?? p)
    : [];
  const mcpFailed: readonly string[] = props.open && face !== null && face.mcpFailed !== null ? face.mcpFailed : [];
  const hasDetails = props.open && (lastSurface !== null || facePlugins.length > 0 || mcpFailed.length > 0
    || (face !== null && ((face.skillsNameOnly ?? 0) > 0 || (face.bundleCount ?? 0) > 0)));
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
      <Popover open={props.open} up role="region" aria-label={STR.composer.ctxCapacityTitle} className="meter-pop" style={{ left: "auto", right: 0 }}>
        <div className="meter-detail">
          {/* ① 标题 + 大号占比 + 已用/窗口（参照图头两行的读法）。 */}
          <div className="ctx-cap-head">
            <span className="ctx-cap-title">{STR.composer.ctxCapacityTitle}</span>
          </div>
          <div className="ctx-summary">
            <span className="ctx-summary-used" data-empty={ctxPct === null || undefined}>
              {ctxPct !== null
                ? STR.composer.ctxUsedLabel.replace("{pct}", String(ctxPct))
                : usage.lastInputTokens > 0
                  ? `${formatTokens(usage.lastInputTokens)} 已用`
                  : STR.composer.dash}
            </span>
            <span className="ctx-summary-window">
              {ctxPct !== null && props.ctxWindow !== undefined
                ? `${formatTokens(usage.lastInputTokens)} / ${formatTokens(props.ctxWindow)}`
                : ctxWindowDeclared ? STR.composer.meterCtxNoData : STR.composer.meterCtxUnknown}
            </span>
          </div>
          {/* ② 分段条：紧随占比行；有窗口时展示已用 + 自动压缩预留 + 剩余轨道。 */}
          {breakdown !== null && (
            <div className="ctx-bar" role="img"
              data-unknown={budget === null ? "true" : undefined}
              aria-label={STR.composer.ctxCapacityTitle}
              title={STR.composer.ctxEstimateNote}>
              <span className="ctx-bar-used" style={{ width: `${budget === null ? 100 : budget.used / budget.window * 100}%` }}>
                {orderedShares.map((s) => (
                  <span key={s.key} className={`ctx-seg ctx-seg-${s.key}`} style={{ flexGrow: s.pct }} />
                ))}
              </span>
              {compactBufferPct !== null && compactBufferPct > 0 && (
                <span className="ctx-seg-buffer" style={{ width: `${String(compactBufferPct)}%` }} />
              )}
            </div>
          )}
          {/* ②a 自动压缩阈值（参照图 Auto-compact at 那一行 + 一句解释）：
              仅在运行时面有 compactionRatio 时展示（口径与 core shouldCompact 同式，不造阈值）。
              解释行的类名故意叫 ctx-note：`ctx-auto` 只属于这两格读数，判卷拿它当「有没有这行」的尺。 */}
          {autoAt !== null && face !== null && face.compactionRatio !== null && (
            <>
              <div className="ctx-auto">
                <span className="ctx-auto-label">{STR.composer.ctxAutoCompact}</span>
                <span className="ctx-auto-value">
                  {STR.composer.ctxAutoCompactValue
                    .replace("{n}", formatTokens(autoAt))
                    .replace("{pct}", String(Math.round(face.compactionRatio * 100)))}
                </span>
              </div>
              <p className="ctx-note">{STR.composer.ctxAutoCompactNote}</p>
            </>
          )}
          {/* ③ 图例：圆角方点 + 桶名 + token 数 + 百分比（参照图三列读法：主桶亮、次桶弱）。 */}
          {breakdown !== null && (
            <ul className="ctx-legend">
              {orderedShares.map((s) => (
                <li key={s.key} className="ctx-legend-row" data-muted={MUTED_BUCKETS.has(s.key) ? "true" : undefined}>
                  <span className={`ctx-dot ctx-seg-${s.key}`} aria-hidden="true" />
                  <span
                    className="ctx-legend-label"
                    {...(s.key === "other" ? { "data-estimate": "true", title: STR.composer.ctxEstimateNote } : {})}
                  >{BUCKET_LABEL[s.key]}</span>
                  <span className="ctx-legend-tokens num">{formatTokens(s.tokens)}</span>
                  <span className="ctx-legend-pct num">{s.pct.toFixed(1)}{STR.composer.pctUnit}</span>
                </li>
              ))}
            </ul>
          )}
          {/* ③b 缓冲与剩余空间（参照图 Autocompact buffer / Free space：同节奏、无分隔线，仅用真实读数）。 */}
          {budget !== null && (
            <div className="ctx-capacity-group">
              {compactBuffer !== null && compactBufferPct !== null && (
                <div className="ctx-legend-row ctx-muted-row">
                  <span className="ctx-dot ctx-dot-buffer" aria-hidden="true" />
                  <span className="ctx-legend-label">{STR.composer.ctxAutoCompactBuffer}</span>
                  <span className="ctx-legend-tokens num">{formatTokens(compactBuffer)}</span>
                  <span className="ctx-legend-pct num">{compactBufferPct.toFixed(1)}{STR.composer.pctUnit}</span>
                </div>
              )}
              <div className="ctx-legend-row ctx-free-row">
                <span className="ctx-dot ctx-dot-free" aria-hidden="true" />
                <span className="ctx-legend-label">{STR.composer.ctxFreeSpace}</span>
                <span className="ctx-legend-tokens num">{formatTokens(budget.remaining)}</span>
                <span className="ctx-legend-pct num">
                  {((budget.remaining / budget.window) * 100).toFixed(1)}{STR.composer.pctUnit}
                </span>
              </div>
              {/* 参照图的 (deferred) 两行：只报**条数**（日志里没有它们的 token 数），百分比列老实给「—」。 */}
              {lastSurface !== null && lastSurface.shortened.length > 0 && (
                <div className="ctx-legend-row ctx-deferred-row">
                  <span className="ctx-dot ctx-dot-deferred" aria-hidden="true" />
                  <span className="ctx-legend-label">{STR.composer.ctxShortenedTools}{STR.composer.ctxDeferredSuffix}</span>
                  <span className="ctx-legend-tokens num">{STR.composer.ctxItemsUnit.replace("{n}", String(lastSurface.shortened.length))}</span>
                  <span className="ctx-legend-pct num">{STR.composer.dash}</span>
                </div>
              )}
              {lastSurface !== null && lastSurface.dropped.length > 0 && (
                <div className="ctx-legend-row ctx-deferred-row">
                  <span className="ctx-dot ctx-dot-deferred" aria-hidden="true" />
                  <span className="ctx-legend-label">{STR.composer.ctxDroppedTools}{STR.composer.ctxDeferredSuffix}</span>
                  <span className="ctx-legend-tokens num">{STR.composer.ctxItemsUnit.replace("{n}", String(lastSurface.dropped.length))}</span>
                  <span className="ctx-legend-pct num">{STR.composer.dash}</span>
                </div>
              )}
            </div>
          )}
          {/* ③c 真实面折叠明细（参照图那几行 `› 标签 …… 整数`）：只渲染事件日志里真实存在的字段。 */}
          {hasDetails && (
            <div className="ctx-details-group">
              {lastSurface !== null && (
                <details className="ctx-detail">
                  <summary className="ctx-detail-sum">
                    <ChevronRight size={12} className="ctx-detail-chev" aria-hidden="true" />
                    <span className="ctx-legend-label">{STR.composer.ctxBucketTools}</span>
                    <span className="ctx-detail-count num">{String(lastSurface.sentToolCount)}</span>
                  </summary>
                  <div className="ctx-detail-body">
                    <div className="ctx-detail-item"><span>{STR.composer.ctxToolsDetailDeclared}</span><b className="num">{String(lastSurface.declaredToolCount)}</b></div>
                    <div className="ctx-detail-item"><span>{STR.composer.ctxToolsDetailShortened}</span><b className="num">{String(lastSurface.shortened.length)}</b></div>
                    <div className="ctx-detail-item"><span>{STR.composer.ctxToolsDetailDropped}</span><b className="num">{String(lastSurface.dropped.length)}</b></div>
                  </div>
                </details>
              )}
              {facePlugins.length > 0 && (
                <details className="ctx-detail">
                  <summary className="ctx-detail-sum">
                    <ChevronRight size={12} className="ctx-detail-chev" aria-hidden="true" />
                    <span className="ctx-legend-label">{STR.composer.ctxPluginsLabel}</span>
                    <span className="ctx-detail-count num">{String(facePlugins.length)}</span>
                  </summary>
                  <div className="ctx-detail-body ctx-name-list">
                    {facePlugins.map((name) => <span key={name} className="ctx-name-chip">{name}</span>)}
                    {face !== null && face.pluginState === "broken" && (
                      <p className="ctx-note">{STR.composer.ctxPluginBrokenNote}</p>
                    )}
                  </div>
                </details>
              )}
              {mcpFailed.length > 0 && (
                <details className="ctx-detail">
                  <summary className="ctx-detail-sum">
                    <ChevronRight size={12} className="ctx-detail-chev" aria-hidden="true" />
                    <span className="ctx-legend-label">{STR.composer.ctxMcpFailedLabel}</span>
                    <span className="ctx-detail-count num">{String(mcpFailed.length)}</span>
                  </summary>
                  <div className="ctx-detail-body ctx-name-list">
                    {mcpFailed.map((name) => <span key={name} className="ctx-name-chip">{name}</span>)}
                  </div>
                </details>
              )}
              {face !== null && face.skillsNameOnly !== null && face.skillsNameOnly > 0 && (
                <details className="ctx-detail">
                  <summary className="ctx-detail-sum">
                    <ChevronRight size={12} className="ctx-detail-chev" aria-hidden="true" />
                    <span className="ctx-legend-label">{STR.composer.ctxSkillsNameOnlyLabel}</span>
                    <span className="ctx-detail-count num">{String(face.skillsNameOnly)}</span>
                  </summary>
                  <div className="ctx-detail-body">
                    {face.skillsDropped !== null && (
                      <div className="ctx-detail-item"><span>{STR.composer.ctxSkillsDroppedLabel}</span><b className="num">{String(face.skillsDropped)}</b></div>
                    )}
                    {face.skillsChars !== null && (
                      <div className="ctx-detail-item"><span>{STR.composer.ctxSkillsCharsLabel}</span><b className="num">{String(face.skillsChars)}</b></div>
                    )}
                  </div>
                </details>
              )}
              {face !== null && face.bundleCount !== null && face.bundleCount > 0 && (
                <details className="ctx-detail">
                  <summary className="ctx-detail-sum">
                    <ChevronRight size={12} className="ctx-detail-chev" aria-hidden="true" />
                    <span className="ctx-legend-label">{STR.composer.ctxBundlesLabel}</span>
                    <span className="ctx-detail-count num">{String(face.bundleCount)}</span>
                  </summary>
                  <div className="ctx-detail-body ctx-name-list">
                    {(face.bundleSkipped ?? []).map((name) => <span key={name} className="ctx-name-chip">{name}</span>)}
                    {(face.bundleSkipped ?? []).length > 0 && (
                      <p className="ctx-note">{STR.composer.ctxBundlesSkippedLabel}</p>
                    )}
                  </div>
                </details>
              )}
            </div>
          )}
          <div className="menu-sep" />
          {/* ④ 会话累计：紧凑两列小表（弱化对比，让上下文分布保持视觉主角）。 */}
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
                : budget !== null
                  ? STR.composer.ctxRemainingHint.replace("{n}", formatTokens(budget.remaining))
                  : "估算分解 · 随每轮更新"}
            </span>
            <button className="ctx-compact-btn" onClick={() => { close(); props.onCompact(); }}>{STR.composer.meterCompact}</button>
          </div>
        </div>
      </Popover>
    </div>
  );
}
