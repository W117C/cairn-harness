import { useCallback, useMemo } from "react";
import { traceGoal } from "../../../../../src/agent/goal-trace";
import type { SessionView } from "../../../../../src/events";
import type { AgentEvent, ProjectRecord, SuggestNextResult } from "../../../../../src/main/ipc-protocol";
import { changedFileCount } from "../changed-files";
import { inheritedDisplayIndexes, mergeViewEvents, refsByDisplayIndex } from "../derived/event-reference";
import { deliveryTrail, projectStream, turnDelivery, usageAggregate, usageSummary } from "../projections";
import { findSessionByRef, sessionTitleOf, type WorkspaceSession } from "../sessions-view";
import type { StreamActions } from "../stream-actions";
import { turnSummaries } from "../stream-model";
import { STR } from "../strings";
import { buildSuggestContext } from "../suggest";

interface WorkbenchDerivedDeps {
  events: AgentEvent[];
  sessionView: SessionView | null;
  runningActive: boolean;
  chosen: string | null | undefined;
  pinnedEventIds: ReadonlySet<string>;
  activeId: string | null;
  activeWorkspace: string | null;
  sessions: WorkspaceSession[];
  chipQuery: string;
  chipRecent: ProjectRecord[] | null;
}

export function useWorkbenchDerived({
  events, sessionView, runningActive, chosen, pinnedEventIds, activeId, activeWorkspace, sessions, chipQuery, chipRecent,
}: WorkbenchDerivedDeps) {
  // usage 只随事件流变（心跳每秒重渲染也走这里）；usageStats 是头像菜单「用量统计」面板（批 130）。
  const usage = useMemo(() => usageAggregate(events), [events]);
  const usageStats = useMemo(() => usageSummary(events), [events]);
  // 变更审阅指示器（蓝本 §3.6）：改动出现即顶栏徽标亮数（去重文件数）。
  const fileCount = useMemo(() => changedFileCount(events), [events]);
  // 来源视图：分叉会话的转录 = 祖先前缀 + 本地有效历史 + 快照之后的实时增量。
  // 非分叉会话保持旧路径（events 原样进投影，字节不变）。
  const referencedEvents = useMemo(
    () => (sessionView === null ? null : mergeViewEvents(sessionView, events)),
    [sessionView, events],
  );
  const streamEvents = useMemo(
    () => (referencedEvents === null ? events : referencedEvents.map((entry) => entry.event)),
    [referencedEvents, events],
  );
  const rowRefs = useMemo(
    () => (referencedEvents === null ? null : refsByDisplayIndex(referencedEvents)),
    [referencedEvents],
  );
  const inheritedSeqs = useMemo(
    () => (referencedEvents === null ? null : inheritedDisplayIndexes(referencedEvents)),
    [referencedEvents],
  );
  // 事件流投影一次性算好：Stream 渲染与「思考档是否进环」共用同一份。
  const streamRows = useMemo(() => projectStream(streamEvents, runningActive), [streamEvents, runningActive]);
  // ↑ 历史回填（2026-10-18）：打开旧会话就能翻到之前发过的话（本实例没发过也没有本地历史）。
  // 取投影后的用户行（userVisibleText 已还原技能轮原文），最新在前。
  // 目标芯片读数（2026-10-18）：与主进程续跑判据同一份 reduce（core goal-trace，纯函数、无 Node 依赖）。
  const goalTrace = useMemo(() => traceGoal(events), [events]);
  const promptHistory = useMemo(
    () => streamRows.filter((r) => r.kind === "user").map((r) => r.text).reverse().slice(0, 50),
    [streamRows],
  );
  // 想下一条（第二十四遍·业主裁 A②）：Tab 触发时拼上下文摘录（suggest.ts 纯函数）+ 当前选中模型
  // 走 main 单发模型调用；「没内容可依」与 IPC 失败都在这里分类成上屏文案，Composer 只管展示。
  // Tab 键帽只在**真有上下文可依**时出现（2026-12-06 验收小修 4）。
  // 判据与 onSuggestNext 里那句是同一个函数 ⇒ 键帽在不在，和按下去有没有用，单一真相。
  const suggestReady = useMemo(() => buildSuggestContext(streamRows) !== null, [streamRows]);
  const onSuggestNext = useCallback(async (): Promise<SuggestNextResult> => {
    const excerpt = buildSuggestContext(streamRows);
    if (excerpt === null) {
      return { ok: false, reason: "error", message: "任务还没有内容", hint: "先说两句或派一条任务，Tab 才有上下文可依。" };
    }
    try {
      return await window.agent.suggestNext({ model: chosen ?? null, excerpt });
    } catch (err: unknown) {
      const brief = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: "error", message: brief, hint: `想建议失败（${brief.slice(0, 60)}）——再按一次 Tab 重试。` };
    }
  }, [streamRows, chosen]);
  // 目录数据（v7.2）：用户轮列表（round + 首句）；≥2 轮才出目录入口（1 轮没有可跳的目标）。
  const outlineTurns = useMemo(() => turnSummaries(streamRows), [streamRows]);
  // 置顶消息进目录（2026-11-14）：pin 此前只落 sidecar、大纲零呈现。按 assistant 行的 eventId
  // 反查它落在哪一轮，只标轮次、不造新行——目录仍是「跳到某一轮」的单一语义。
  const pinnedRounds = useMemo(() => {
    const rounds = new Set<number>();
    if (pinnedEventIds.size === 0) return rounds;
    for (const row of streamRows) {
      if (row.kind === "assistant" && pinnedEventIds.has(`#${String(row.eventId)}`)) rounds.add(row.round);
    }
    return rounds;
  }, [streamRows, pinnedEventIds]);
  const hasThinking = useMemo(
    () => streamRows.some((r) => r.kind === "assistant" && r.thinking !== undefined && r.thinking !== ""),
    [streamRows],
  );

  // 会话条标题（§2.2 会话名 13px）：取会话真实标题；索引未到时退 id（不编名字）。
  // 顶栏标题（2026-12-03 任务 B）：占位名（`会话 <时间戳> #N`）显示成「新任务」——
  // 与侧栏、命令面板同一处判据（sessions-view.sessionTitleOf），不在这里另写一份正则。
  const activeSessionRecord = activeId === null ? null : findSessionByRef(sessions, activeId, activeWorkspace ?? undefined);
  const sessionTitle = activeId === null ? "" : sessionTitleOf(activeSessionRecord ?? { id: activeId }, STR.sidebar.untitled);

  // v6 交付卡：同一份投影同时供卡片与"最后一轮"判定（恢复上一版只对最后一轮有意义）。
  const deliveries = useMemo(() => turnDelivery(events), [events]);
  const lastDeliveryRound = deliveries.length > 0 ? deliveries[deliveries.length - 1]?.round : undefined;
  // 批 3：流尾序列 = 有交付的轮出卡；空轮不出内容（2026-10-24 弱行撤下）。
  const deliveryTrailItems = useMemo(
    () => deliveryTrail(deliveries),
    [deliveries],
  );

  // P2-1 空屏：项目 chip 弹层清单（搜索过滤名字与路径；未加载 = 空数组，列表占位文案在场）。
  const chipQueryNorm = chipQuery.trim().toLowerCase();
  const chipList = (chipRecent ?? []).filter((p) =>
    chipQueryNorm === "" || p.name.toLowerCase().includes(chipQueryNorm) || p.path.toLowerCase().includes(chipQueryNorm),
  );

  return {
    usage, usageStats, fileCount, rowRefs, inheritedSeqs, streamRows, goalTrace, promptHistory, suggestReady,
    onSuggestNext, outlineTurns, pinnedRounds, hasThinking, lastDeliveryRound, deliveryTrailItems, sessionTitle, chipList,
  };
}

type WorkbenchStreamActionsDeps = Required<Pick<StreamActions,
  "feedback" | "feedbackBusy" | "pinBusy" | "annotationPending" | "pinnedEventIds" | "speakingEventId"
>> & {
  handlePin: NonNullable<StreamActions["onPin"]>;
  handleFeedback: NonNullable<StreamActions["onFeedback"]>;
  handleRevertTurn: NonNullable<StreamActions["onRevertTurn"]>;
  handleCopyText: NonNullable<StreamActions["onCopyText"]>;
  openAttachment: NonNullable<StreamActions["onOpenAttachment"]>;
  handleBranch: NonNullable<StreamActions["onBranch"]>;
  handleEditUser: NonNullable<StreamActions["onEditRound"]>;
  handleSpeak: NonNullable<StreamActions["onSpeak"]>;
  toggleFoldRound: NonNullable<StreamActions["onToggleFold"]>;
  handleRetryLast: (afterDenial?: boolean) => void;
  runningActive: boolean;
  handleOpenArtifact: NonNullable<StreamActions["onOpenArtifact"]>;
};

export function useWorkbenchStreamActions({
  feedback, feedbackBusy, pinBusy, annotationPending, handlePin, pinnedEventIds, handleFeedback, handleRevertTurn,
  handleCopyText, openAttachment, handleBranch, handleEditUser, handleSpeak, speakingEventId,
  toggleFoldRound, handleRetryLast, runningActive, handleOpenArtifact,
}: WorkbenchStreamActionsDeps): StreamActions {
  const streamActions = useMemo<StreamActions>(() => ({
    feedback,
    feedbackBusy,
    pinBusy,
    annotationPending,
    onPin: handlePin,
    ...(pinnedEventIds.size > 0 ? { pinnedEventIds } : {}),
    onFeedback: handleFeedback,
    onRevertTurn: handleRevertTurn,
    onCopyText: handleCopyText,
    onOpenAttachment: openAttachment,
    onBranch: handleBranch,
    onEditRound: handleEditUser,
    onSpeak: handleSpeak,
    speakingEventId,
    onToggleFold: toggleFoldRound,
    // 错误行「重试」：最后一轮输入再跑一轮（追加；运行中 Stream 侧不摆按钮）
    onRetryLast: handleRetryLast,
    /** denied 收束后的「换个办法继续」：重发同一句 + 一句「请换个办法」的前情。 */
    onRetryAfterDenial: () => handleRetryLast(true),
    running: runningActive,
    // 产物直达（2026-10-16）：工具交付的东西给一个入口，指向**落盘那一份**
    // （不是模型在回复里重新抄的那份）。可预览的走 openPreview，其余回落 Finder。
    onOpenArtifact: handleOpenArtifact,
  }), [feedback, feedbackBusy, pinBusy, annotationPending, handlePin, pinnedEventIds, handleFeedback,
    handleRevertTurn, handleCopyText, openAttachment, handleBranch, handleEditUser,
    handleSpeak, speakingEventId, toggleFoldRound, handleRetryLast, runningActive, handleOpenArtifact]);
  return streamActions;
}
