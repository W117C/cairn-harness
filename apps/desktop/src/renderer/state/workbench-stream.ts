import { useCallback, useMemo } from "react";
import type { SessionView } from "../../../../../src/events";
import { traceGoal } from "../../../../../src/agent/goal-trace";
import type { AgentEvent, SuggestNextResult } from "../../../../../src/main/ipc-protocol";
import { changedFileCount } from "../changed-files";
import { inheritedDisplayIndexes, mergeViewEvents, refsByDisplayIndex } from "../derived/event-reference";
import { deliveryTrail, projectStream, turnDelivery, usageAggregate, usageSummary } from "../projections";
import { findSessionByRef, sessionDisplayTitle, type WorkspaceSession } from "../sessions-view";
import type { StreamActions } from "../stream-actions";
import { turnSummaries } from "../stream-model";
import { buildSuggestContext } from "../suggest";
import { toast } from "../toast";

export interface WorkbenchStreamDeps {
  events: AgentEvent[];
  sessionView: SessionView | null;
  runningActive: boolean;
  chosen: string | null | undefined;
  activeId: string | null;
  activeWorkspace: string | null;
  sessions: WorkspaceSession[];
  feedback: StreamActions["feedback"];
  feedbackBusy: StreamActions["feedbackBusy"];
  pinBusy: StreamActions["pinBusy"];
  annotationPending: StreamActions["annotationPending"];
  pinnedEventIds: ReadonlySet<string>;
  speakingEventId: number | null;
  handlePin: NonNullable<StreamActions["onPin"]>;
  handleFeedback: NonNullable<StreamActions["onFeedback"]>;
  handleRevertTurn: NonNullable<StreamActions["onRevertTurn"]>;
  handleCopyText: NonNullable<StreamActions["onCopyText"]>;
  openAttachment: NonNullable<StreamActions["onOpenAttachment"]>;
  handleBranch: NonNullable<StreamActions["onBranch"]>;
  handleEditUser: NonNullable<StreamActions["onEditRound"]>;
  handleSpeak: NonNullable<StreamActions["onSpeak"]>;
  toggleFoldRound: NonNullable<StreamActions["onToggleFold"]>;
  handleRetryLast: NonNullable<StreamActions["onRetryLast"]>;
  openPreview: (target: string) => Promise<void>;
}

export function useWorkbenchStream(deps: WorkbenchStreamDeps) {
  const {
    events,
    sessionView,
    runningActive,
    chosen,
    activeId,
    activeWorkspace,
    sessions,
    feedback,
    feedbackBusy,
    pinBusy,
    annotationPending,
    pinnedEventIds,
    speakingEventId,
    handlePin,
    handleFeedback,
    handleRevertTurn,
    handleCopyText,
    openAttachment,
    handleBranch,
    handleEditUser,
    handleSpeak,
    toggleFoldRound,
    handleRetryLast,
    openPreview,
  } = deps;

  const usage = useMemo(() => usageAggregate(events), [events]);
  const usageStats = useMemo(() => usageSummary(events), [events]);
  const fileCount = useMemo(() => changedFileCount(events), [events]);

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

  const streamRows = useMemo(() => projectStream(streamEvents, runningActive), [streamEvents, runningActive]);
  const goalTrace = useMemo(() => traceGoal(events), [events]);
  const promptHistory = useMemo(
    () => streamRows.filter((r) => r.kind === "user").map((r) => r.text).reverse().slice(0, 50),
    [streamRows],
  );

  const onSuggestNext = useCallback(async (): Promise<SuggestNextResult> => {
    const excerpt = buildSuggestContext(streamRows);
    if (excerpt === null) {
      return { ok: false, reason: "error", message: "会话还没有内容", hint: "先说两句或派一条任务，Tab 才有上下文可依。" };
    }
    try {
      return await window.agent.suggestNext({ model: chosen ?? null, excerpt });
    } catch (err: unknown) {
      const brief = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: "error", message: brief, hint: `想建议失败（${brief.slice(0, 60)}）——再按一次 Tab 重试。` };
    }
  }, [streamRows, chosen]);

  const outlineTurns = useMemo(() => turnSummaries(streamRows), [streamRows]);
  const hasThinking = useMemo(
    () => streamRows.some((r) => r.kind === "assistant" && r.thinking !== undefined && r.thinking !== ""),
    [streamRows],
  );
  const sessionTitle = useMemo(
    () => {
      if (activeId === null) return "";
      const found = findSessionByRef(sessions, activeId, activeWorkspace ?? undefined);
      return found === undefined ? activeId : sessionDisplayTitle(found);
    },
    [sessions, activeId, activeWorkspace],
  );

  const deliveries = useMemo(() => turnDelivery(events), [events]);
  const lastDeliveryRound = deliveries.length > 0 ? deliveries[deliveries.length - 1]?.round : undefined;
  const deliveryTrailItems = useMemo(() => deliveryTrail(deliveries), [deliveries]);

  const handleOpenArtifact = useCallback<NonNullable<StreamActions["onOpenArtifact"]>>((a) => {
    if (activeWorkspace === null) return;
    const abs = a.path.startsWith("/") ? a.path : `${activeWorkspace}/${a.path}`;
    if (a.kind === "html" || a.kind === "svg") { void openPreview(abs); return; }
    void window.agent.revealInFinder(abs).then(
      (r) => { if (!r.ok) toast.error(r.error ?? "无法在 Finder 中显示"); },
      (err: unknown) => { toast.error(err instanceof Error ? err.message : String(err)); },
    );
  }, [activeWorkspace, openPreview]);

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
    onRetryLast: handleRetryLast,
    running: runningActive,
    onOpenArtifact: handleOpenArtifact,
  }), [
    feedback, feedbackBusy, pinBusy, annotationPending, handlePin, pinnedEventIds, handleFeedback,
    handleRevertTurn, handleCopyText, openAttachment, handleBranch, handleEditUser,
    handleSpeak, speakingEventId, toggleFoldRound, handleRetryLast, runningActive, handleOpenArtifact,
  ]);

  return {
    usage,
    usageStats,
    fileCount,
    rowRefs,
    inheritedSeqs,
    streamRows,
    goalTrace,
    promptHistory,
    onSuggestNext,
    outlineTurns,
    hasThinking,
    sessionTitle,
    lastDeliveryRound,
    deliveryTrailItems,
    handleOpenArtifact,
    streamActions,
  };
}
