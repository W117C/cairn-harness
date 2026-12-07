// 事件流（Claude 蓝本 v1 重建；锚点契约全保留）：
//   user 行 = 右侧气泡正文（原型 v3-lite .u：surface-2 + 右下角尾；业主 18.41.11 裁「用户和大模型
//   的对话左右区分」——样式层落位，DOM 锚不动；hover 出复制/分叉/还原/折叠）；assistant 行 = 左侧 ✦ 标记
//   + markdown 正文（流式期光标；hover 出复制/回放/赞踩）；工具行 = 状态字形 + mono 头 + 展开
//   （折叠行含 摘要 + 耗时（有 then 显示））；连续工具行成步骤簇；思考行可折叠走动。
// P3-1 收口（计划稿）：操作条分叉落 user 行（fork 到该轮）、回放落 agent 行（fork + 注入该轮输入不
//   发送）；四类行带 data-event-id 锚（1-based 行号——timeline 跳转落点）；顶部 .gen-bar 生成中细条。
// v7.2 长对话导航（蓝本未及面，§9 登记）：① 轮折叠——已收轮整组收成一行摘要（第 N 轮 + 首句），
//   运行中的最后一轮不许折（不把正在流的内容藏了）；折叠行保留 data-round-anchor（目录跳转的落点）。
//   ② 目录所需的纯函数（turnSummaries/truncateSummary/foldAllButLast/canFoldRound）在本文件导出。
// 判卷锚（render-structure.test.tsx）：.row.user/.row.assistant/.row.error-row/.toolcluster、
// data-round-anchor、think-live/think-body/think-elapsed/aria 全套、复制/还原 aria-label ——
// 全部逐字保留（本文件换形态与图标，不动锚）。
// 图标 = lucide-react（ADR 0003）。
import { AlertTriangle, Check, ChevronRight, ChevronUp, CircleDashed, Copy, Eye, FileCode2, FileText, Folder, GitBranch, History, Image as ImageIcon, Info, Loader2, Undo2, Pin, RotateCw, ThumbsDown, ThumbsUp } from "lucide-react";
import { Fragment,memo,useCallback,useEffect,useId,useRef,useState } from "react";
import type { ChangeDiffPayload } from "../../../../../src/main/change-diff";
import { eventRefKey, type EventRef } from "../../../../../src/events/session-ref";
import { anchorKeyOf, type AnchoredEvent } from "../state/session-identity";
import { TOOL_VERBS, toolVerb } from "../derived/tool-verbs";
import { toolFailureReasonOf, toolFailureSummary } from "../derived/tool-failure";
import { collectToolClusterStats } from "../derived/tool-cluster-stats";
import { isPlainShortOutput } from "../derived/tool-output";
import { formatDuration } from "../derived/format-duration";
import { finalAnswerIndex, summarizeProcess } from "../derived/process-fold";
import { projectPostSendSuggestions } from "../derived/post-send-suggestions";
import { describeRunError } from "../derived/run-error";
import { ProcessFold } from "./ProcessFold";
import { STR } from "../strings";
import { useStrings } from "../state/locale";
import { Markdown } from "../markdown";
import { relativeTime,type StreamRow } from "../projections";
import { userMessageCopy } from "../transcript";
import { useNow } from "../useNow";
import type { ViewMode } from "../view-mode";
// 助手行标不用 lucide（ADR 0003 的例外）：品牌标 = CairnMark，与启动屏/Dock 同一图形。
import { CairnLoader } from "./CairnLoader";
import { CairnMark } from "./CairnMark";
import { DiffView } from "./DiffView";
import { OfficialTurnStatus } from "./conversation/OfficialTurnStatus";
import { OfficialMessageActions } from "./conversation/OfficialMessageActions";
import { PostSendSuggestions } from "./conversation/PostSendSuggestions";
import { ThinkingLive } from "./ThinkingLive";
import { canFoldRound,truncateSummary } from "./stream-model";
import "./stream-process.css";

export type { StreamActions } from "../stream-actions";
export { canFoldRound,foldAllButLast,truncateSummary,turnSummaries } from "./stream-model";
export { ThinkingLive } from "./ThinkingLive";

/** 写文件类工具（展开区行内 diff 的判定面；与 ApprovalCard toolIcon 的写族一致）。 */
const WRITE_TOOLS = new Set(["write_file", "edit_file", "apply_patch"]);

/** 写文件类工具 + args JSON 里的 path → diff 目标路径；其余工具 / 非法 args → null（不摆差异区）。
 *  P3-1 Step 2（计划稿）：工具卡展开区的行内 diff 走 changeDiff 懒加载（既有 DiffView 复用）。 */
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

function RowTime(props: { ts?: number }) {
  // 第 1130 页：无时间戳的行不挂 LiveRowTime，避免为空行白订阅共享时钟。
  if (props.ts === undefined) return null;
  return <LiveRowTime ts={props.ts} />;
}

function LiveRowTime({ ts }: { ts: number }) {
  const now = useNow();
  return (
    <span className="row-time" title={new Date(ts).toLocaleString()}>
      {relativeTime(now, ts)}
    </span>
  );
}

// 词表本体在派生层（第 918 页）：时间线的步骤标签与这里共用同一份，见 `derived/tool-verbs.ts`。
export { TOOL_VERBS, toolVerb };
// 时长格式化下沉派生层（第 918 页同例）：ThinkingLive 与这里读同一份；组件层保留同名出口
// 供既有判卷 import。思考计时用 formatClock（秒档起步），工具耗时用 formatDuration（毫秒档起步）。
export { formatDuration } from "../derived/format-duration";

/** 执行中工具的实时耗时（对标 Claude/Codex 的运行中步骤计时）：pending 期间本地 1s 心跳，
 *  按 call 侧 ts 算 live 值；tool_result 收口后由真值（then − ts）接管，同位无缝切换。
 *  自带 interval 不走 useNow 共享钟——共享钟是 60s 一档，1s 档会卡在别人的档位上；
 *  pending 行同时在跑的通常只有一把，本地心跳成本可忽略。 */
function LiveToolDuration(props: { ts: number }): React.JSX.Element {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <span className="tdur" title={`进行中，已运行 ${formatDuration(Math.max(0, now - props.ts))}`}>{formatDuration(Math.max(0, now - props.ts))}</span>;
}

/** 工具状态机（2026-10-31 归一）：中断 > 执行中 > 失败 > 完成 > 未知。
 *  未返回结果与失败分开，停转后不继续转圈或暗示成功；渲染与簇计数共用这一处。 */
export type ToolStatus = "interrupted" | "pending" | "failed" | "done" | "unknown";
export function toolStatusOf(row: { pending?: boolean; interrupted?: boolean; ok?: boolean }): ToolStatus {
  if (row.interrupted) return "interrupted";
  if (row.pending) return "pending";
  if (row.ok === false) return "failed";
  if (row.ok === true) return "done";
  return "unknown";
}

/** 工具状态：未返回结果与失败分开，停转后不继续转圈或暗示成功。 */
function ToolGlyph(props: { pending?: boolean; interrupted?: boolean; ok?: boolean }) {
  if (props.interrupted) return <span className="glyph interrupted" aria-label="未收到结果"><CircleDashed size={12} /></span>;
  if (props.pending) return <span className="glyph pending" aria-label="执行中"><CairnLoader /></span>;
  if (props.ok === false) return <span className="glyph failed" aria-label="失败"><AlertTriangle size={12} /></span>;
  if (props.ok !== true) return <span className="glyph unknown" aria-label="状态未知"><CircleDashed size={12} /></span>;
  return <span className="glyph ok" aria-label="完成"><Check size={12} /></span>;
}

function sameOwnFields(prev: object, next: object): boolean {
  const a = prev as Record<string, unknown>;
  const b = next as Record<string, unknown>;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key]);
}

const ToolRow = memo(function ToolRow(props: Extract<StreamRow, { kind: "tool" }> & { view?: ViewMode; onCopyText?: StreamActions["onCopyText"]; onOpenArtifact?: (a: NonNullable<Extract<StreamRow, { kind: "tool" }>["artifact"]>) => void; expanded?: boolean; onExpandedChange?: (seq: number, expanded: boolean) => void }) {
  // Verbose 档默认全展开（蓝本 §3.4）；不给 view（旧消费者/判卷）保持折叠默认。
  const [localOpen, setLocalOpen] = useState(props.view === "verbose");
  const open = props.view === "verbose" || (props.expanded ?? localOpen);
  const setOpen = (next: boolean): void => {
    if (props.onExpandedChange !== undefined) props.onExpandedChange(props.seq, next);
    else setLocalOpen(next);
  };
  useEffect(() => {
    if (props.view !== undefined && props.expanded === undefined) setLocalOpen(props.view === "verbose");
  }, [props.view]);
  const r = props;
  const verb = toolVerb(r.tool);
  const bodyId = useId();
  const state = toolStatusOf(r);
  const status = { interrupted: "未收到结果", pending: "执行中", failed: "失败", done: "完成", unknown: "状态未知" }[state];
  const resultNote = {
    pending: "正在执行，等待工具返回。",
    interrupted: "本次调用未收到返回结果。",
    failed: "工具返回失败，未提供错误详情。",
    done: "工具未提供返回内容。",
    unknown: "未记录工具结果，状态未知。",
  }[state];
  // 写文件类行的行内 diff（P3-1 Step 2）：展开 + 成功收口后才懒加载（changeDiff 既有通道）；
  // 失败原文上屏（fail-visible），通道无应答如实说。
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
    // snapshotId 也进依赖：同一路径的两次写入分属不同快照时，diff 必须重取，
    // 否则展开后看到的是上一轮的内容（本轮刚写完也显示旧 diff）。
  }, [open, r.ok, diffPath, r.snapshotId]);
  return (
    <div
      className={`row tool${open ? " open" : ""}`}
      data-cds="TurnStatusStep"
      data-process-kind="tool"
      data-event-id={String(r.seq + 1)}
      data-state={state}
      data-tool-status={state}
    >
      <button className="tool-head" aria-expanded={open} aria-controls={bodyId} aria-busy={r.pending === true} onClick={() => setOpen(!open)}>
        <span className="chev" aria-hidden="true"><ChevronRight size={10} /></span>
        <ToolGlyph pending={r.pending} interrupted={r.interrupted} ok={r.ok} />
        {/* 有中文动词的行不再显示原始工具名：同一行先写 run_shell 再写「运行 …」是把一件事
            说两遍，而实现名本就不该出现在流里（「不暴露实现名」口径）。未知工具没有动词可给，
            原始名是它唯一的身份 ⇒ 保留（宁缺不编）。 */}
        {verb === null && <span className="tname">{r.tool}</span>}
        <span className="tsum">{verb !== null ? `${verb} ${r.summary}` : `· ${r.summary}`}</span>
        {state !== "done" && <span className="tool-status">{status}</span>}
        {/* 耗时位（P3-1）：收口后 = 真值（then−ts）；执行中 = 实时耗时（LiveToolDuration 心跳），
            等待 30s 与等待 3s 观感分开，收口后被真值同位接管。 */}
        {state === "pending" && r.ts !== undefined && Number.isFinite(r.ts)
          ? <LiveToolDuration ts={r.ts} />
          : (r.ts !== undefined && r.then !== undefined && Number.isFinite(r.ts) && Number.isFinite(r.then) && r.then >= r.ts && (
            <span className="tdur">{formatDuration(r.then - r.ts)}</span>
          ))}
        {/* 2026-10-17：工具行不再挂绝对时间戳。brief §二.4 的折叠行要素 = 图标 + 摘要 + 耗时 + 状态；
            同一行同时出现「5.9s」和「15 分钟前」两份时间，读起来是噪音（真机目验）。
            绝对时间仍可从时间线窗格/事件日志取得，不丢信息。 */}
      </button>
      {!open && r.ok === false && <div className="tool-row-notice">{toolFailureSummary({ ...r, toolLabel: toolVerb(r.tool) ?? "命令" }, STR.toolGroup)}</div>}
      {open && (
        <div id={bodyId} className="tool-body">
          {/* 命令行单独一排（对标参照）：跑的是什么命令，是这一行最该被看见的事实，
              不该埋在「原始参数（JSON）」里让人去捞。复制仍在下面的 JSON 块上，不重复挂第二个。 */}
          {r.command !== undefined && (
            <div className="tool-cmd">
              <span className="tool-cmd-prompt" aria-hidden="true">$</span>
              <code className="tool-cmd-line">{r.command}</code>
            </div>
          )}
          {/* 2026-12-05（阶段 3.5-5）：原始参数收进折叠的「查看原始数据」。
              上面已经把命令单独排了一行，这里再摊开 {"command":"…"} 就是同一件事第二遍。
              原注释写着「默认折叠，点击才见」，但实现是**无条件渲染** —— 注释声称的行为没兑现。
              改用原生 details（不引入 React 状态）；复制按钮保留在折叠体内。
              老事件（无 args）仍回落摘要，不折叠。 */}
          {r.args !== undefined ? (
            <details className="kv tool-raw">
              <summary className="tool-raw-summary">查看原始数据</summary>
              <div className="tool-payload-head">
                <span className="k">原始参数（JSON）</span>
                {props.onCopyText !== undefined && <button className="process-copy" aria-label={r.args.endsWith("…") ? "复制已显示参数" : "复制原始参数"} title="复制当前显示的参数" onClick={() => props.onCopyText?.(r.args!)}><Copy size={12} /> 复制</button>}
              </div>
              <pre>{r.args}</pre>
              {r.args.endsWith("…") && <span className="tool-output-note">参数过长，当前为截断视图；完整参数可在事件日志中查看。</span>}
            </details>
          ) : (
            <div className="kv">
              {/* 2026-11-17（移植设计收敛 R2 A 档）：删「摘要」小标题——值本身即摘要。 */}
              <pre>{r.summary}</pre>
            </div>
          )}
          {r.output !== undefined && (
            <div className="kv tool-output" data-failed={r.ok === false}>
              <div className="tool-payload-head">
                <span className="k">返回内容</span>
                {props.onCopyText !== undefined && <button className="process-copy" aria-label={r.outputTruncated ? "复制已显示返回内容" : "复制工具返回内容"} title="复制当前显示的返回内容" onClick={() => props.onCopyText?.(r.output!)}><Copy size={12} /> 复制</button>}
              </div>
              {isPlainShortOutput(r.output)
                ? <p className="tool-output-plain">{r.output.trim()}</p>
                : <pre>{r.output === "" ? "（空输出）" : r.output}</pre>}
              {r.outputTruncated && <span className="tool-output-note">仅显示前 10,000 字符；完整内容可在事件日志中查看。</span>}
            </div>
          )}
          {r.output === undefined && <p className="tool-result-note">{resultNote}</p>}
        {/* 行内 diff（P3-1 Step 2 · 计划稿）：写文件类且已成功收口——changeDiff 懒加载 + DiffView 复用。 */}
        {diffPath !== null && r.ok === true && (
          // 官方契约：FileDiff 是 AssistantMessage 下的**容器型**组件，
          // DiffIndicator[data-variant=text] 落在 [data-cds-reply-type] 内。
          // 两者都是**标记**层——里面的真实差异内容还是那份 DiffView（字节、行号、颜色都不变）。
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
        {/* 产物入口（2026-10-16）：工具交付了东西就给一个直达按钮，用户不必自己去仓库里翻。
            图标按 kind 选——可预览的页面给「眼睛」，图片给「图」，其余给「源码」。 */}
        {r.artifact !== undefined && props.onOpenArtifact !== undefined && (
          <div className="kv">
            {/* 2026-11-17（移植设计收敛 R2 A 档）：删「产物」小标题——按钮文字已说明。 */}
            <div className="artifact-actions">
              <button className="mini-btn" onClick={() => props.onOpenArtifact!(r.artifact!)}>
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

interface ToolClusterProps {
  rows: Extract<StreamRow, { kind: "tool" }>[];
  view?: ViewMode;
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

/** 摘要 → 调用列表 → 单次输入/输出；展开选择不随流式追加或收口重置。
 *  memo 按工具行字段逐项值比：投影会重建历史行对象，流式追加不应让历史工具簇重渲染。 */
const ToolCluster = memo(function ToolCluster(props: ToolClusterProps) {
  const [localExpanded, setLocalExpanded] = useState(props.view === undefined || props.view === "verbose");
  const expanded = props.expanded ?? localExpanded;
  const setExpanded = (next: boolean): void => {
    if (props.onGroupExpandedChange !== undefined && props.groupKey !== undefined) props.onGroupExpandedChange(props.groupKey, next);
    else setLocalExpanded(next);
  };
  useEffect(() => {
    if (props.expanded === undefined) setLocalExpanded(props.view === undefined || props.view === "verbose");
  }, [props.expanded, props.view]);
  const id = useId();
  const open = expanded;
  // 第 1170 页：四个状态桶 + 总耗时原为 4 次 filter + 1 次 reduce（每次流式 delta 重扫 5 遍）。
  // 收成派生层一次遍历；状态判定仍走同一个 toolStatusOf（与单行 data-tool-status 同源）。
  const stats = collectToolClusterStats(props.rows, toolStatusOf);
  const { failed: failures, interrupted, unknown, latestPending: latest, lastFailure: failure, totalMs } = stats;
  // 单次调用不再说「1 次工具调用」——那句话把真正有用的工具名/对象挤到省略号后面
  // （2026-11-03 业主截图：一行只剩「1 次工具调用 执行中」）。一次调用直接用人话动词+对象当标题。
  const single = props.rows.length === 1 && failures.length === 0 ? props.rows[0] : null;
  const singleLabel = single === null
    ? null
    : `${toolVerb(single.tool) ?? single.tool}${single.summary.trim() === "" ? "" : " " + single.summary}`;
  // 收起态的失败摘要 = **一行人话**（"web_fetch 未执行 · 审批等待超时"），不是机器面原文
  // （2026-11-01 真机缺陷 1：原文是写给模型读的解释面，用户读不懂）。原文不丢：
  // 展开体里仍是 <pre> 全文，收起态悬停（title）也能看到截断版。
  const failureSummary = failure !== undefined ? toolFailureSummary({ ...failure, toolLabel: toolVerb(failure.tool) ?? "命令" }, STR.toolGroup) : "";
  const failureTitle = failure !== undefined && failure.output !== undefined && failure.output !== ""
    ? STR.toolGroup.failureDetailTip.replace("{raw}", truncateSummary(failure.output, 400))
    : undefined;
  // 组总耗时由 collectToolClusterStats 在同一次遍历里累加（口径不变，不补零）。
  // 单次失败且认不出原因 ⇒ 摘要只是「{tool} 调用失败」：直接当标题，不再在下面复述第二遍。
  const failureAsLabel = props.rows.length === 1 && failure !== undefined && toolFailureReasonOf(failure) === "generic";
  let groupOk: boolean | undefined;
  if (failures.length > 0) groupOk = false;
  else if (unknown.length === 0) groupOk = true;
  return (
    // 官方契约：TurnStatus / TurnStatusStep / DiffIndicator 都要落在带
    // `data-cds-reply-type` 的回复容器里（vendor components.json 的 sampleSelectors）。
    // 工具步骤簇本来就是这一轮回复的容器，它自己就是那个回复容器。
    <div className="toolcluster" data-tool-group={String(props.rows[0]?.seq)} data-open={open ? "true" : "false"} data-cds="AssistantMessage" data-cds-reply-type="true">
      <OfficialTurnStatus
        steps={props.rows.map((r) => ({
          id: String(r.seq),
          label: `${toolVerb(r.tool) ?? r.tool}${r.summary.trim() === "" ? "" : ` ${r.summary}`}`,
          state: r.pending === true ? "running" : r.ok === false ? "error" : r.ok === true ? "ok" : "pending",
          ...(r.path !== undefined ? { detail: r.path } : {}),
        }))}
        expanded={open}
        onExpandedChange={setExpanded}
        controlsId={id}
        toggleClassName="tool-group-toggle"
        summary={(
          <>
            <span className="tool-group-main">
              <ChevronRight className="chev" size={12} aria-hidden="true" />
              <ToolGlyph pending={latest !== undefined} interrupted={latest === undefined && interrupted.length > 0} ok={groupOk} />
              {/* 失败数与总数合成一句：此前「1 次工具调用 | 1 次失败」并排，读成两件事。 */}
              <span className="tool-group-label" {...(failureAsLabel && failureTitle !== undefined ? { title: failureTitle } : {})}>
                {/* 2026-12-04（阶段 3A-1）：标题统一「N 次工具调用 · M 次失败」。
                    原写法「1 次工具失败（共 4 次）」把总数塞进括号，读起来要先解析；
                    业主要求一行说清「几次调用、几次失败」，耗时由右侧 tool-group-duration 承担。 */}
                {failureAsLabel ? failureSummary : singleLabel ?? (failures.length > 0
                  ? `${String(props.rows.length)} 次工具调用 · ${String(failures.length)} 次失败`
                  : `${String(props.rows.length)} 次工具调用`)}
              </span>
              {latest !== undefined && <span className="tool-group-detail">{singleLabel === null ? `执行中 · ${toolVerb(latest.tool) ?? latest.tool} ${latest.summary}` : "执行中"}</span>}
              {interrupted.length > 0 && <span className="tool-group-detail">{interrupted.length} 次未收到结果</span>}
              {unknown.length > 0 && <span className="tool-group-detail">{unknown.length} 次状态未知</span>}
              {totalMs > 0 && <span className="tool-group-duration">{formatDuration(totalMs)}</span>}
            </span>
            {failures.length > 0 && !open && failure !== undefined && !failureAsLabel ? (
              <span className="tool-group-failure" {...(failureTitle !== undefined ? { title: failureTitle } : {})}>
                <span className="tool-group-failure-detail">{failureSummary}</span>
              </span>
            ) : null}
          </>
        )}
      />
      {/* 折叠体走 Grid 0fr→1fr 过渡（与 .think-body 同一套手感）：此前 hidden 属性硬切，
          点「N 次工具调用」整簇瞬间弹出/消失，与思考行的平滑展开不同档。
          aria-hidden + visibility 延迟收起后不可聚焦（正文按钮不再被 Tab 到）。 */}
      <div id={id} className="tool-group-body" aria-hidden={!open}>
        <div className="tool-group-body-inner">
          {/* 真实工具行仍是展开体本体；OfficialTurnStatus 只负责唯一的摘要控制与步骤语义。 */}
          {props.rows.map((r) => <ToolRow key={r.seq} {...r}
            {...(props.view !== undefined ? { view: props.view } : {})}
            {...(props.onCopyText !== undefined ? { onCopyText: props.onCopyText } : {})}
            {...(props.onOpenArtifact !== undefined ? { onOpenArtifact: props.onOpenArtifact } : {})}
            expanded={props.expandedRows?.has(r.seq)}
            onExpandedChange={props.onRowExpandedChange} />)}
        </div>
      </div>
    </div>
  );
}, toolClusterPropsEqual);

import type { StreamActions } from "../stream-actions";

/** 运行失败的显示面：一句人话 + 可展开的技术原文（2026-12-07）。
 *  独立成组件是因为错误行所在的 Stream 主体没有 useStrings()。
 *  认不出的串（detail === null）原样显示——界面不说它并不知道的事。 */
function RunErrorText({ raw }: { raw: string }) {
  // 变量名用 STR：strings.test 的死键棘轮只认 `STR.<完整点路径>` 这种真实消费形状；
  // 写成局部名 `strings.` 会让**活着的键**被误报成死键（2026-12-07 实测）。
  const STR = useStrings();
  const v = describeRunError(raw);
  return (
    <>
      <span className="err-title">{v.title}</span>
      {v.detail !== null && (
        <details className="err-detail" aria-label={STR.runError.rawLabel}>
          <summary>{STR.runError.detailLabel}</summary>
          <code className="err-raw">{v.detail}</code>
        </details>
      )}
    </>
  );
}

function AssistantActions(props: { text: string; eventId: number; eventRef?: EventRef; round: number; actions: StreamActions }) {
  const strings = useStrings();
  // 注释锚点：本地行只有 eventId；祖先行带来源引用（父第 2 行与子第 2 行不能共键）。
  const anchor: AnchoredEvent = { eventId: props.eventId, ...(props.eventRef !== undefined ? { eventRef: props.eventRef } : {}) };
  const key = anchorKeyOf(anchor);
  const current = props.actions.feedback?.get(key) ?? null;
  const { onCopyText, onFeedback, onPin, onRevertTurn, onBranch } = props.actions;
  const pinned = props.actions.pinnedEventIds?.has(key) === true;
  const feedbackBusy = props.actions.feedbackBusy?.(anchor) === true;
  const pinBusy = props.actions.pinBusy?.(anchor) === true;
  return (
    <OfficialMessageActions
      label={strings.common.outputActions}
      extra={{ "data-saving": String(props.actions.annotationPending?.(anchor) === true) }}
      actions={
        <>
      <button className="row-action" aria-label="复制这行输出" data-hint="复制" onClick={() => onCopyText?.(props.text)}>
        <Copy size={12} />
      </button>
      {onPin !== undefined && (
        <button
          className={`row-action${pinned ? " on" : ""}`}
          aria-label={pinned ? "取消置顶这条输出" : "置顶这条输出"}
          aria-pressed={pinned}
          disabled={pinBusy}
          aria-busy={pinBusy}
          data-hint={pinned ? "已置顶（再点取消）" : "置顶：钉在任务大纲里，长对话好找"}
          onClick={() => onPin(anchor, !pinned)}
        >{pinBusy ? <Loader2 size={12} /> : <Pin size={12} />}</button>
      )}
      {/* 2026-10-24 业主：不要回放/重跑——这一格给 撤回（文件还原）与 分叉（从该轮新会话）。 */}
      {onRevertTurn !== undefined && (
        <button
          className="row-action"
          aria-label={`撤回第 ${String(props.round)} 轮的文件改动`}
          data-hint="撤回：把这一轮改过的文件还原"
          onClick={() => onRevertTurn(props.round)}
        ><History size={12} /></button>
      )}
      {onBranch !== undefined && (
        <button
          className="row-action"
          aria-label={`从第 ${String(props.round)} 轮分叉新会话`}
          data-hint="分叉：从该轮起新建任务，原任务不动"
          onClick={() => onBranch(props.round)}
        ><GitBranch size={12} /></button>
      )}
      <button
        className={`row-action${current === "up" ? " on" : ""}`}
        aria-label={current === "up" ? "取消点赞" : "赞这条输出"}
        aria-pressed={current === "up"}
        disabled={feedbackBusy}
        aria-busy={feedbackBusy}
        data-hint={current === "up" ? "已赞（再点撤销）" : "赞"}
        onClick={() => onFeedback?.(anchor, current === "up" ? null : "up")}
      >{feedbackBusy ? <Loader2 size={12} /> : <ThumbsUp size={12} />}</button>
      <button
        className={`row-action${current === "down" ? " on" : ""}`}
        aria-label={current === "down" ? "取消点踩" : "踩这条输出"}
        aria-pressed={current === "down"}
        disabled={feedbackBusy}
        aria-busy={feedbackBusy}
        data-hint={current === "down" ? "已踩（再点撤销）" : "踩"}
        onClick={() => onFeedback?.(anchor, current === "down" ? null : "down")}
      >{feedbackBusy ? <Loader2 size={12} /> : <ThumbsDown size={12} />}</button>
        </>
      }
    />
  );
}

// 历史行按字段复用；增量只更新真正改变的行，完整 DOM 与定位锚继续保留。
/** 祖先行来源标记（计划 Task 5）：这一行属于父/祖会话文件，不是当前子会话自己的行。 */
function SourceTag(props: { at?: EventRef; inherited?: boolean }) {
  const ref = props.at;
  if (ref === undefined || props.inherited !== true) return null;
  return (
    <span className="row-source" title={`继承自会话 ${ref.sessionId}（第 ${String(ref.eventId)} 行）`}>
      来自 {ref.sessionId}
    </span>
  );
}

/** 长用户消息折叠（2026-10-31，R1）：参考库 ChatMessageBubbles 的 collapseThreshold。
 *  首屏按字数保守折叠（SSR 可判），挂载后再用真实高度量一次；只对确实超高的消息摆「展开全文」。 */
export const USER_TEXT_COLLAPSE_CHARS = 1200;
export const USER_TEXT_COLLAPSE_PX = 320;

export function UserText(props: { text: string; round: number }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const [overflowing, setOverflowing] = useState(props.text.length > USER_TEXT_COLLAPSE_CHARS);
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const measure = (): void => {
      // scrollHeight 是全文高度（max-height 不影响它）；窄窗/长句也能识别。
      if (el.scrollHeight > USER_TEXT_COLLAPSE_PX) setOverflowing(true);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [props.text]);
  const collapsed = overflowing && !expanded;
  return (
    <>
      <span
        ref={ref}
        className="t"
        data-round-anchor={String(props.round)}
        data-collapsed={collapsed ? "true" : "false"}
      >{props.text}</span>
      {overflowing && (
        <button
          type="button"
          className="user-more"
          aria-expanded={expanded}
          onClick={() => { setExpanded(!expanded); }}
        >{expanded ? "收起" : "展开全文"}</button>
      )}
    </>
  );
}

const UserRowView = memo(function UserRowView({ actions, canFold, flash, eventRef, sourceRow, ...r }: Extract<StreamRow, { kind: "user" }> & { actions?: StreamActions; canFold: boolean; flash: boolean; eventRef?: EventRef; sourceRow?: boolean }) {
  const strings = useStrings();
  return (
  <div className={"row user" + (flash ? " flash" : "")} data-cds="UserMessage" data-state="done" data-author="self" data-event-id={String(r.seq + 1)} {...(eventRef !== undefined ? { "data-event-ref": eventRefKey(eventRef), "data-source-session": eventRef.sessionId } : {})} style={{ scrollMarginTop: 14 }}>
    <UserText text={r.text} round={r.round} />
    {/* 第 9 点·轮中插话：这一句是同一轮里补的话，不是新任务。标出来，否则用户会以为
        自己又开了一个任务（而它恰恰**没有**开新轮——见 derived/stream.ts 的轮界分流）。 */}
    {r.steering === true && <span className="ur-steer" title="这一轮进行中补的话（没开新任务）">插话</span>}
    <SourceTag at={eventRef} inherited={sourceRow} />
    {/* 用户消息的附件（2026-10-18）：此前发出去就再也看不见——本轮起 user_message 事件带引用，
        历史/重放都能显示“这条消息带了哪些文件”。 */}
    {r.attachments !== undefined && r.attachments.length > 0 && (
      // 官方契约（vendor components.json 的 sampleSelectors）：附件瓦片容器是
      //   [data-cds=MessageAttachments][data-fit=natural][data-natural-tiles]
      // 它的子元素才是 MessageAttachmentsFile / MessageAttachmentsQuote。
      // 目录引用走 Quote，文件走 File——两类瓦片在官方里是不同的形状。
      <span className="ur-attach" data-cds="MessageAttachments" data-fit="natural" data-natural-tiles>
        {r.attachments.map((a, i) => {
          const name = a.path.split("/").filter(Boolean).pop() ?? a.path;
          const body = (
            <>
              {a.kind === "directory" ? <Folder size={10} /> : <FileText size={10} />}
              <span>{name}</span>
            </>
          );
          // 官方标记必须写成**字面量**：判卷读的是应用面**源码文本**，
          // `data-cds={cond ? "A" : "B"}` 这种拼法在源码里查不到 "A"/"B"，
          // 判卷会静默失明。所以按附件类型分成两个显式分支，各自写死标记。
          const openable = actions?.onOpenAttachment !== undefined;
          if (a.kind === "directory") {
            return openable ? (
              <button
                type="button"
                className="ur-attach-chip"
                data-cds="MessageAttachmentsQuote"
                key={i}
                title={`${a.path}（点击用默认应用打开）`}
                aria-label={`打开附件 ${name}`}
                onClick={() => actions.onOpenAttachment?.(a.path)}
              >{body}</button>
            ) : (
              <span className="ur-attach-chip" data-cds="MessageAttachmentsQuote" key={i} title={a.path}>{body}</span>
            );
          }
          return openable ? (
            <button
              type="button"
              className="ur-attach-chip"
              data-cds="MessageAttachmentsFile"
              key={i}
              title={`${a.path}（点击用默认应用打开）`}
              aria-label={`打开附件 ${name}`}
              onClick={() => actions.onOpenAttachment?.(a.path)}
            >{body}</button>
          ) : (
            <span className="ur-attach-chip" data-cds="MessageAttachmentsFile" key={i} title={a.path}>{body}</span>
          );
        })}
      </span>
    )}
    <span className="meta">
      {(actions?.onCopyText !== undefined || actions?.onBranch !== undefined || actions?.onEditRound !== undefined || actions?.onToggleFold !== undefined) && (
        <OfficialMessageActions label={strings.common.messageActions} actions={
          <>
          {actions?.onCopyText !== undefined && (
            <button className="row-action" aria-label="复制这条消息" data-hint="复制" onClick={() => actions.onCopyText?.(userMessageCopy(r.text, r.attachments))}>
              <Copy size={12} />
            </button>
          )}
          {actions?.onEditRound !== undefined && (
            <button
              className="row-action"
              aria-label={`撤回第 ${String(r.round)} 轮消息（停止生成，放回输入框，可改后重发）`}
              data-hint="撤回：停止生成，这条消息放回输入框——改完再发，原任务保留"
              onClick={() => actions.onEditRound?.(r.round, r.text)}
            ><Undo2 size={12} /></button>
          )}
          {actions?.onBranch !== undefined && (
            <button
              className="row-action"
              aria-label={`从这条消息分叉新会话（到第 ${String(r.round)} 轮）`}
              data-hint="分叉：从该轮起新建任务，原任务不动"
              onClick={() => actions.onBranch?.(r.round)}
            ><GitBranch size={12} /></button>
          )}
          {actions?.onCopyText !== undefined && (
            <button
              className="row-action"
              aria-label={`还原第 ${String(r.round)} 轮改动过的文件`}
              data-hint="还原：把这一轮改过的文件还原"
              onClick={() => actions.onRevertTurn?.(r.round)}
            ><History size={12} /></button>
          )}
          {actions?.onToggleFold !== undefined && canFold && (
            <button
              className="row-action"
              aria-label={`折叠第 ${String(r.round)} 轮`}
              data-hint="折叠这一轮（收成一行）"
              onClick={() => actions.onToggleFold?.(r.round)}
            ><ChevronUp size={12} /></button>
          )}
          </>
        } />
      )}
      <RowTime ts={r.ts} />
    </span>
  </div>
  );
});

const AssistantRowView = memo(function AssistantRowView({ actions, caret, eventRef, sourceRow, ...r }: Extract<StreamRow, { kind: "assistant" }> & { actions?: StreamActions; caret: boolean; eventRef?: EventRef; sourceRow?: boolean }) {
  return (
  <div className="row assistant" data-cds="AssistantMessage" data-cds-reply-type="true" data-event-id={String(r.eventId)} {...(eventRef !== undefined ? { "data-event-ref": eventRefKey(eventRef), "data-source-session": eventRef.sessionId } : {})}>
    {/* 流式中的行：标记 = 启动屏同款逐格加载动效（业主 2026-10-24：动效放在对话里模型说话的地方）；停转即回静态品牌标。
        2026-11-17（移植 R5 C 档）：粒子只挂 caret 行——历史/等待态没有。 */}
    <span className="spark" aria-hidden="true">{caret ? <CairnLoader /> : <CairnMark />}{caret && <span className="spark-motes">{Array.from({ length: 8 }, (_, i) => <i key={i} className="mote" />)}</span>}</span>
    <span className="t">
      {/* 追字光标在正文末尾行内（caret 进最后一个文本块），终稿到达或会话停转即消失。 */}
      {r.text !== "" ? (
        <Markdown
          text={r.text}
          {...(actions?.onCopyText !== undefined ? { onCopy: actions.onCopyText } : {})}
          {...(caret ? { caret: true } : {})}
        />
      ) : (
        caret && <span className="cursor" aria-hidden="true" />
      )}
    </span>
    <span className="assistant-footer">
      {!r.live && actions && (
        <AssistantActions
          text={r.text}
          eventId={r.eventId}
          {...(eventRef !== undefined ? { eventRef } : {})}
          round={r.round}
          actions={actions}
        />
      )}
      <span className="meta"><RowTime ts={r.ts} /></span>
    </span>
    <SourceTag at={eventRef} inherited={sourceRow} />
  </div>
  );
});

/** 流本体（会话消息流）。
 *
 *  **为什么整棵包一层 memo**（2026-10-22 性能面）：这棵树在长会话里能到四万七千个 DOM 节点，
 *  而 App 是它的父级、每有一个与流无关的状态变化（每秒的计时器、输入框一个字、侧栏拖宽…）
 *  就会重渲染一次 App ⇒ 整棵树被重新 diff 一遍。实测形态：运行中每秒一跳的计时器，
 *  让一棵**没有新消息**的流每秒重算一次。
 *  ⇒ 这里用 memo 把「与流无关的父级重渲染」挡在门外：**props 全部稳定**（rows/actions 在 App 侧
 *  已是 useMemo，view/streaming/foldedRounds/flashRound 都是 state）⇒ props 没变就不重渲染。
 *  切会话仍按 App 侧那个 `key` 重挂（行内局部状态不跨会话复用，见 App.tsx 的注释）。
 *  流里唯一自己跳的计时器在 `ThinkingLive` 子组件里（它自己管自己），不受这一层影响。 */
export const Stream = memo(function Stream(props: {
  rows: StreamRow[];
  actions?: StreamActions;
  view?: ViewMode;
  streaming?: boolean;
  /** run 已发起但尚无 live 助手行；不伪造消息或事件锚点。 */
  waiting?: boolean;
  /** 已折叠的轮（v7.2）；缺席 = 不折。 */
  foldedRounds?: ReadonlySet<number>;
  /** 刚跳到的轮：该轮用户行闪一下（目录跳转的落点反馈）。 */
  flashRound?: number | null;
  /** 显示序 → 来源引用（指针分叉）：有它就按 eventRefKey 做 DOM 键与来源标记。 */
  refs?: ReadonlyMap<number, EventRef> | null;
  /** 祖先行的显示序（来源标记由此挂）。 */
  inherited?: ReadonlySet<number> | null;
  suggestions?: readonly string[];
  onSuggestionPick?: (text: string) => void;
}) {
  const actions = props.actions;
  const view = props.view;
  const folded = props.foldedRounds;
  const [expandedToolGroups, setExpandedToolGroups] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedToolRows, setExpandedToolRows] = useState<ReadonlySet<number>>(() => new Set());
  /* 2026-12-04（阶段 3A-1）：**失败的工具行默认展开**，成功行保持收起。
     只在「第一次见到这个 seq」时自动展开一次 —— 用 ref 记名，
     否则用户手动收起后会被下一次渲染重新摊开（那是抢用户的操作）。 */
  const autoOpenedFailures = useRef<Set<number>>(new Set());
  useEffect(() => {
    const fresh = props.rows.filter((r) => r.kind === "tool" && r.ok === false && !autoOpenedFailures.current.has(r.seq));
    if (fresh.length === 0) return;
    for (const r of fresh) autoOpenedFailures.current.add(r.seq);
    setExpandedToolRows((prev) => {
      const next = new Set(prev);
      for (const r of fresh) next.add(r.seq);
      return next;
    });
  }, [props.rows]);
  const setToolGroupExpanded = useCallback((key: string, expanded: boolean): void => {
    setExpandedToolGroups((prev) => {
      if (expanded === prev.has(key)) return prev;
      const next = new Set(prev);
      if (expanded) next.add(key); else next.delete(key);
      return next;
    });
  }, []);
  const setToolRowExpanded = useCallback((seq: number, expanded: boolean): void => {
    setExpandedToolRows((prev) => {
      if (expanded === prev.has(seq)) return prev;
      const next = new Set(prev);
      if (expanded) next.add(seq); else next.delete(seq);
      return next;
    });
  }, []);
  const refOfRow = (seq: number): EventRef | undefined => props.refs?.get(seq);
  const keyOf = (prefix: string, seq: number): string => {
    const ref = refOfRow(seq);
    return ref === undefined ? `${prefix}${String(seq)}` : `${prefix}${eventRefKey(ref)}`;
  };
  // 追字光标只在**本会话真在跑**时亮：历史里未结的桶（被中断没落终稿）照实渲染文本，
  // 但不摆一个"正在输入"的活光标——那是把停当成了动（诚实口径）。undefined = 旧默认（亮）。
  const caretOn = props.streaming !== false;
  const streaming = props.streaming !== false;
  // 光标只归**最后一条** live 行（v7.1）：一轮里可能有多个 API 段各自成行，光标全亮会
  // 让读者以为多处在输入；正在流的永远是最尾那一段。
  const lastLiveSeq = (() => {
    for (let i = props.rows.length - 1; i >= 0; i--) {
      const r = props.rows[i]!;
      if (r.kind === "assistant" && r.live === true) return r.seq;
    }
    return -1;
  })();
  // 按轮分组（v7.2）：user 行开新组；其后各行归当前组——tool/error 行**不带 round 字段**，
  // 按序归组是唯一不编数据的口径。首个 user 之前的行 round=null，恒不折。
  const groups: Array<{ key: string; round: number | null; rows: StreamRow[] }> = [];
  for (const r of props.rows) {
    if (r.kind === "user") {
      groups.push({ key: keyOf("g", r.seq), round: r.round, rows: [r] });
    } else {
      const cur = groups[groups.length - 1];
      if (cur === undefined) groups.push({ key: "g0", round: null, rows: [r] });
      else cur.rows.push(r);
    }
  }
  const lastRound = (() => {
    for (let i = groups.length - 1; i >= 0; i--) {
      const g = groups[i]!;
      if (g.round !== null) return g.round;
    }
    return null;
  })();

  // 思考行节点（过程带的一部分；最终答复自己的思考行也会被折进过程带，故抽成一处）。
  const thinkingNode = (r: Extract<StreamRow, { kind: "assistant" }>, flat = false): React.ReactNode => (
    <ThinkingLive
      seq={r.seq}
      thinking={r.thinking}
      running={streaming && r.live === true && r.text === ""}
      {...(view !== undefined ? { view } : {})}
      {...(actions?.onCopyText !== undefined ? { onCopyText: actions.onCopyText } : {})}
      {...(flat ? { flat: true } : {})}
    />
  );

  // 一组行 → 节点（与旧逐行循环同构：连续 tool 行收进同一簇；其余行打断簇）。
  // skipThinkingSeq：那一行的思考行**不**在这里画（由过程带折叠接手，见 renderGroup）。
  const renderRows = (rows: readonly StreamRow[], canFold: boolean, skipThinkingSeq?: number, flatThinking = false): Array<{ key: string; node: React.ReactNode }> => {
    const out: Array<{ key: string; node: React.ReactNode }> = [];
    let cluster: Extract<StreamRow, { kind: "tool" }>[] = [];
    const flush = () => {
      if (cluster.length === 0) return;
      const toolRows = cluster;
      const key = `c${String(toolRows[0]!.seq)}`;
      cluster = [];
      out.push({
        key,
        node: (
          <ToolCluster rows={toolRows}
            {...(view !== undefined ? { view } : {})}
            {...(actions?.onCopyText !== undefined ? { onCopyText: actions.onCopyText } : {})}
            {...(actions?.onOpenArtifact !== undefined ? { onOpenArtifact: actions.onOpenArtifact } : {})}
            expanded={view !== undefined && view !== "verbose" ? expandedToolGroups.has(key) : undefined}
            groupKey={key}
            onGroupExpandedChange={setToolGroupExpanded}
            expandedRows={expandedToolRows}
            onRowExpandedChange={setToolRowExpanded} />
        ),
      });
    };
    for (const r of rows) {
      switch (r.kind) {
        case "tool":
          cluster.push(r);
          break;
        case "user": {
          flush();
          out.push({
            key: keyOf("u", r.seq),
            node: (
              <UserRowView {...r} canFold={canFold} flash={props.flashRound === r.round} {...(refOfRow(r.seq) !== undefined ? { eventRef: refOfRow(r.seq), sourceRow: props.inherited?.has(r.seq) === true } : {})} {...(actions !== undefined ? { actions } : {})} />
            ),
          });
          break;
        }
        case "assistant": {
          flush();
          // live 行前挂一条思考行（有思考正文就渲染；正文来自 thinking_delta 桶）。
          if (skipThinkingSeq !== r.seq && (r.live || (r.thinking !== undefined && r.thinking !== ""))) {
            out.push({
              key: `t${r.seq}`,
              node: thinkingNode(r, flatThinking),
            });
          }
          // thinking-only 行（只想过没说，2026-10-24）：只画思考折叠行，不画空气泡。
          const thinkingOnly = r.text === "" && r.live !== true;
          if (!thinkingOnly) {
            out.push({
              key: keyOf("a", r.seq),
              node: (
                <AssistantRowView {...r} caret={r.live === true && caretOn && r.seq === lastLiveSeq} {...(refOfRow(r.seq) !== undefined ? { eventRef: refOfRow(r.seq), sourceRow: props.inherited?.has(r.seq) === true } : {})} {...(actions !== undefined ? { actions } : {})} />
              ),
            });
          }
          break;
        }
        case "error": {
          flush();
          // 错误行「重试」（brief 六）：运行中不摆（重试=再排一轮，此刻点击语义含糊）；
          // App 侧同样以 runningSet 兜底，键盘/程序化打开也不会双发。
          const canRetry = actions?.onRetryLast !== undefined && actions.running !== true;
          out.push({
            key: `e${r.seq}`,
            node: (
              <div className="row error-row" data-event-id={String(r.seq + 1)}>
                {/* 2026-12-04（阶段 3A-5）：图标与正文同高。原 14px 图标配 1.7 行高
                    （约 24px 行盒）显得偏小；改成 16px 并由 CSS 对齐首行中线。 */}
                <span className="err-glyph" aria-hidden="true"><AlertTriangle size={16} /></span>
                {/* 2026-12-07 业主抓到「fetch failed」裸奔上屏：RunErrorEvent 的契约写着
                    「渲染侧负责转义」，但这里一直是 `text={r.text}` 原样透传。
                    现在人话上屏、原文收进「详情」折叠（业主 12-02 定的规则）。 */}
                <span className="t"><RunErrorText raw={r.text} /></span>
                <span className="meta">
                  {canRetry && (
                    <button
                      className="err-retry"
                      aria-label="重试上一轮"
                      title="用上一轮的输入再跑一次（追加为新的一轮）"
                      onClick={() => actions?.onRetryLast?.()}
                    ><RotateCw size={11} /> 重试</button>
                  )}
                  <RowTime ts={r.ts} />
                </span>
              </div>
            ),
          });
          break;
        }
        case "notice": {
          // 截断提示行（第 1328 页）：与 error 同族但不带重试钮——续不续由用户下一轮决定，
          // 摆个钮等于替用户决定"截断需要重试"。也不进过程折叠带（用户必须看见它）。
          flush();
          out.push({
            key: `n${r.seq}`,
            node: (
              <div className="row notice-row" data-event-id={String(r.seq + 1)}>
                <span className="notice-glyph" aria-hidden="true"><Info size={14} /></span>
                <span className="t">{r.text}</span>
                <span className="meta"><RowTime ts={r.ts} /></span>
              </div>
            ),
          });
          break;
        }
      }
    }
    flush();
    return out;
  };

  /** 一组（轮）行 → 节点。**过程带折叠**（2026-11-02 业主截图）在这里发生：
   *  这一轮的最终答复落地后，答复之前的一切（思考记录 / 工具调用 / 过程旁白）收成一行。
   *  收拢只在这一轮**已经收束**时做（后面没有新一轮，或本会话已停转）——模型还在写的时候，
   *  过程正在发生，不该被藏；也不在 thinking/verbose 档折（那两档的用途就是把过程摊开看）。 */
  const renderGroup = (rows: readonly StreamRow[], canFold: boolean, closed: boolean): Array<{ key: string; node: React.ReactNode }> => {
    const finalAt = view === "normal" && closed ? finalAnswerIndex(rows) : -1;
    if (finalAt > 0) {
      // 用户消息留在带外（用户说过的话不许被折进去）；折的是「用户问」之后、「最终答复」之前那几行。
      const startAt = rows[0]?.kind === "user" ? 1 : 0;
      const head = rows.slice(startAt, finalAt);
      const finalRow = rows[finalAt]!;
      // 过程带里只许有**过程行**（思考 / 工具 / 旁白）。用户自己说的话（轮中插话）与
      // 错误行不折——用户说过的话不许在转录里消失，错误行也不该被藏进折叠体。
      const foldable = head.every((r) => r.kind !== "user" && r.kind !== "error" && r.kind !== "notice");
      // 摘要连**最终答复自己的思考**一起数：那段思考是「答之前」的思考，不该单独占一行。
      const summary = summarizeProcess(finalRow.kind === "assistant" ? [...head, finalRow] : head);
      /* 2026-12-04（阶段 3A-1）：过程带里**只有工具行**时不再套 ProcessFold。
         它的摘要（「思考与工具 · 4 次工具调用 · 1 次失败」）与内层工具簇标题
         说的是同一件事，套起来就是三层标题嵌套。工具簇自己就是折叠组。
         有思考行/旁白行时仍要 ProcessFold —— 那些内容没有别的容器。 */
      const toolsOnly = summary.thinks === 0 && head.length > 0 && head.every((r) => r.kind === "tool");
      if (foldable && !toolsOnly && (summary.tools > 0 || summary.thinks > 0)) {
        const headNodes = renderRows(head, canFold, undefined, true);
        const finalThinking = finalRow.kind === "assistant" && finalRow.thinking !== undefined && finalRow.thinking !== ""
          ? { key: `t${finalRow.seq}`, node: thinkingNode(finalRow, true) }
          : null;
        const bodyNodes = finalThinking === null ? headNodes : [...headNodes, finalThinking];
        return [
          ...renderRows(rows.slice(0, startAt), canFold),
          {
            key: `pf${keyOf("g", rows[0]!.seq)}`,
            node: (
              <ProcessFold summary={summary}>
                {bodyNodes.map((n) => <Fragment key={n.key}>{n.node}</Fragment>)}
              </ProcessFold>
            ),
          },
          ...renderRows(rows.slice(finalAt), canFold, finalRow.kind === "assistant" ? finalRow.seq : undefined),
        ];
      }
    }
    return renderRows(rows, canFold);
  };

  const suggestions = projectPostSendSuggestions(props.rows, props.suggestions ?? [], streaming);
  const out: Array<{ key: string; node: React.ReactNode }> = [];
  const lastGroupIdx = groups.length - 1;
  for (const [gi, g] of groups.entries()) {
    if (g.round !== null && folded?.has(g.round) === true) {
      const round = g.round;
      const u = g.rows[0];
      const text = u !== undefined && u.kind === "user" ? u.text : "";
      out.push({
        key: `f${g.key}`,
        node: (
          <div className="row user folded-turn" style={{ scrollMarginTop: 14 }} data-round-anchor={String(round)}>
            <button
              className="fold-head"
              aria-expanded={false}
              aria-label={`展开第 ${String(round)} 轮（已折叠）`}
              title="点击展开这一轮"
              onClick={() => actions?.onToggleFold?.(round)}
            >
              <span className="chev" aria-hidden="true"><ChevronRight size={10} /></span>
              <span className="fold-round">第 {String(round)} 轮</span>
              <span className="fold-sum">{truncateSummary(text)}</span>
            </button>
            <span className="meta"><RowTime ts={u?.ts} /></span>
          </div>
        ),
      });
      continue;
    }
    out.push(...renderGroup(g.rows, g.round !== null && canFoldRound(g.round, lastRound, streaming), gi < lastGroupIdx || !streaming));
  }
  // 行数组经 Fragment 带上 key（out 条目本就持有稳定键；此前裸 map 丢键会刷 dev 警告）。
  // 生成中顶栏细进度条（P3-1）：sticky 贴顶不随滚动，running 态跑马灯（styles.css），
  // 亮度由 data-running 驱动——idle 时透明（常驻不推布局，防状态切换抖动）。
  return (
    <>
      {/* gen-bar 已上移：由 WorkbenchView 在 .stream 容器层渲染（铺满可见宽度），
          本组件不再产出它——它在 .reading 列内时最多覆盖列宽、两侧留白像装饰线。 */}
      {/* 2026-12-07 试用反馈 7：渐隐细线查明 = 本 bar（生成中跑马灯）+ .stream-fade-top
          （滚离顶部时的边缘渐隐，sticky 在列内、比列窄）。两条都在列宽内、比底栏短，
          读起来像没铺满的装饰。处理：gen-bar 上移到容器层铺满可见宽度；
          fade-top 同步用容器宽（见 styles.css）。 */}

      {out.map((o) => <Fragment key={o.key}>{o.node}</Fragment>)}
      {/* 2026-12-07 试用反馈 5：候选在 WorkbenchView 已摘掉（暂不显示建议行）；
          这里保留渲染点，候选非空时才出现。要恢复显示只改数据源一处。 */}
      {suggestions.visible && props.onSuggestionPick !== undefined && (
        <PostSendSuggestions items={suggestions.items} onPick={props.onSuggestionPick} />
      )}
      {streaming && props.waiting === true && lastLiveSeq === -1 && (
        <div className="row assistant assistant-waiting" role="status" aria-label="等待模型输出">
          <span className="spark" aria-hidden="true"><CairnLoader /></span>
        </div>
      )}
    </>
  );
});
