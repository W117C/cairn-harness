// 编排工作台的会话、运行与桌面交互。
import { useAppCommands } from "./app-commands";
import { useConversationNavigation } from "./conversation-navigation";
import { useEmptySurfaceEffects } from "./empty-surface";
import { useProjectActions } from "./projects";
import { useProjectLists } from "./use-project-lists";
import { useRunQueue } from "./run-queue";
import { publishQueueCount } from "./queue-persistence";
import { noteWorkspaceContext, windowWorkspaceApplied } from "./window-workspace";
import { useSessionPrefsHydration } from "./session-prefs";
import { useSessionSurfaceMode } from "./session-surface-mode";
import { useSessionPermissionMode } from "./session-permission-mode";
import { effectivePermissionMode, permissionDeviatesFromDefault } from "../../../../../src/permissions/effective";
import { useRunReadings } from "./run-readings";
import { createRunStore } from "./run-store";
import { runKey } from "./session-identity";
import type { SessionRef, SessionView } from "../../../../../src/events";
import { useSessionSubscription } from "./session-subscription";
import type { ThinkingEffort } from "../../../../../src/providers/capabilities";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AgentEvent, AskPayload, ProjectDiagnosis, ProjectListEntry, ProjectRecord } from "../../../../../src/main/ipc-protocol";
import type { StreamActions } from "../stream-actions";
import type { PaletteAction, SectionId } from "../app-controls";
import { type FindBarHandle } from "../app-controls";
import { readDismissedGoals } from "../goal-dismiss";
import { nextSafePermissionMode } from "../permission-labels";
import { usePermissionConfirm } from "./use-permission-confirm";
import { formatRevertNotice, mergeSessionSnapshot } from "../projections";
import { composerLockReason,fromSessionQueueEntries,queueSnapshotAdoptable,type QueuedSend } from "../send-queue";
import type { DeleteConfirmTarget, SessionConfirmTarget, WorkspaceSession } from "../sessions-view";
import { findSessionByRef } from "../sessions-view";
import { STR } from "../strings";
import { type ThemePref } from "../theme";
import { toast } from "../toast";
import { useMessageAnnotations } from "../useMessageAnnotations";
import { useStickyScroll } from "../useStickyScroll";
import { useChrome } from "./chrome";
import { useWorkbenchDestination } from "./app-destination";
import { useComposerDrafts } from "./drafts";
import { useMessageActions, type RevertTurnTarget } from "./message-actions";
import { useSessionOps } from "./sessions";
import { useSessionList } from "./session-list";
import { useProviderCatalog } from "./use-provider-catalog";
import { useSessionNotices } from "./session-notices";
import { useMessageClipboard } from "./message-clipboard";
import { useWorkbenchPreferences } from "./workbench-preferences";
import { useWorkbenchDerived, useWorkbenchStreamActions } from "./use-workbench-derived";
import { useDismissedGoalMigration, useLastSessionRestore, useStalledRunWatchdog, useWorkbenchSkills } from "./use-workbench-lifecycle";
import { useWorkbenchUtilityActions } from "./use-workbench-utility-actions";

declare global { interface Window { agent: import("../../../../../src/main/ipc-protocol").AgentApi } }

// SEMA §3.5/§12：构建期注入的期望协议版本（vite define 换字面量——产物零运行时 import src）。
declare const __IPC_PROTOCOL_VERSION__: number;


export function useWorkbenchModel() {
  const { sessions, sessionsLoaded, sessionsLoadError, sessionsLoadErrorDetail, sessionsRefreshing, refreshSessions, retrySessions } = useSessionList();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [events, setEvents] = useState<AgentEvent[]>([]);
  // 打开会话返回的历史视图（含分叉来源）；新对话尚无快照时为 null。
  const [sessionView, setSessionView] = useState<SessionView | null>(null);
  const eventsRef = useRef(events);
  useLayoutEffect(() => { eventsRef.current = events; }, [events]);
  // 审批卡按会话键控：卡自带 sessionId 之后（core 侧 v3 协议），按 Map<sessionId, 卡> 存，
  // 只显示**当前会话**那张；归属未知（老载荷/headless）落 "" 键，照旧显示但不参与按会话回答。
  // 必须是 state（不只是 ref）：并发会话各停一张卡时，切到 A 要能把 A 那张重新画出来；
  // 单一 ask 态会让后到的卡永久覆盖先到的卡。
  const [askBySid, setAskBySid] = useState<ReadonlyMap<string, readonly AskPayload[]>>(new Map());
  const askById = useRef(new Map<string, AskPayload[]>());
  // 一轮 run 的唯一状态机（2026-12-07 第一批 b）：原来是 runningSet/runGen/stoppedIds/
  // runStartBySession/lastDeltaAt 五份内存态，各自记录同一件事的一部分、且没有身份。
  // 现在每轮有 runId（主进程发），起跑/收束/停止/最后活动都是这一条记录的属性。
  const runStore = useRef(createRunStore()).current;
  // v2.17 运行中可沟通：发送队列（按会话，渲染层内存态——沿用 V1 不落 settings 纪律）。
  const sendQueue = useRef(new Map<string, QueuedSend[]>());
  // sidecar 写入按会话串行：快速连点时后一笔必须等前一笔落盘，不能靠 IPC 到达顺序赌最后写入。
  const queueWrites = useRef(new Map<string, Promise<unknown>>());
  const queueDirty = useRef(new Set<string>());
  const queueRevision = useRef(new Map<string, number>());
  const queueSeq = useRef(0);
  // 思考档位（每会话一份；缺省 off = 不向发请求体里加思考参数）
  const thinkingBySession = useRef(new Map<string, string>());
  // 空屏上的选择（下一条新会话的起点）：旧实现 onThinkingChange 在 activeId === null 时直接 return
  // ⇒ 芯片能拨、数据不动——用户以为「这轮用强思考」，第一条消息实际按 off 发。见 thinking-selection.ts。
  const [pendingThinking, setPendingThinking] = useState<ThinkingEffort>("off");
  // onEvent 闭包只建一次 ⇒ 用 ref 存当前活跃会话，避免读到过期 activeId。
  const activeIdRef = useRef<string | null>(null);
  const [, force] = useState(0);
  const setQueueLocal = useCallback((sid: string, list: QueuedSend[]) => {
    queueRevision.current.set(sid, (queueRevision.current.get(sid) ?? 0) + 1);
    if (list.length === 0) sendQueue.current.delete(sid); else sendQueue.current.set(sid, list);
    force((n) => n + 1);
  }, []);
  // 打开会话时 sidecar 读回未完成前先锁输入，避免“先发新消息、后读回旧队列”互相覆盖。
  const [queueLoading, setQueueLoading] = useState(false);
  const [sessionLoadIssue, setSessionLoadIssue] = useState<{ seq: number; message: string } | null>(null);
  // M2-4 模型选择：per-session 内存态（Map<sessionId, registryId|null>），M4 才落 settings。
  const selections = useRef(new Map<string, string | null>());
  // M3-3 工作区面：注册清单＋新任务归属（null＝host 缺省，未显式切换）。
  const [projects, setProjects] = useState<ProjectListEntry[]>([]);
  const [registryNotice, setRegistryNotice] = useState<string | null>(null);
  const [activeWorkspace, setActiveWorkspaceState] = useState<string | null>(null);
  // v12 导入诊断（ADR 0004 §4）：最近一次导入/克隆的目录先给三态诊断卡——只提示不阻断，
  // 卡上带项目名（诊断结论自身不带名字，防止与当前激活项目混淆）；点「知道了」才收。
  const [importDiagnosis, setImportDiagnosis] = useState<{ name: string; diagnosis: ProjectDiagnosis } | null>(null);
  // P1 侧栏诚实状态面（只取本进程可见态；会话终态不落盘，重启归零如实）：
  //   waitingCounts：ask 的 runKey 计数（onAsk 加、onAskDone 凭 askId 反查减）；
  //   outcomes：agent_status 终态记账（done ⇒ ok；failed ⇒ failed；cancelled ⇒ 清位不冒充完成）。
  const waitingByAsk = useRef(new Map<string, string>());
  const waitingCounts = useRef(new Map<string, number>());
  const outcomes = useRef(new Map<string, "ok" | "failed">());
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [dragOverApp, setDragOverApp] = useState(false);
  // 输入区下沉（FLIP）：空屏期间记录输入区位置；转对话态时从旧位补 200ms 动画（reduced-motion 直落）。
  const composerZoneRef = useRef<HTMLDivElement | null>(null);
  const prevEmptyRect = useRef<DOMRect | null>(null);
  // v6 项目预览：模板目录（下拉数据面）、当前工作区的预览快照（推送面）。
  // 推送回调闭包只建一次 ⇒ 用 ref 存当前工作区，避免读到过期值（同 activeIdRef 的纪律）。
  const activeWorkspaceRef = useRef<string | null>(null);
  // P1-4「最近打开」：projects/sessions 的渲染镜像（callback 在事件时刻读最新值，不吃陈旧闭包）。
  const projectsRef = useRef<ProjectRecord[]>([]);
  projectsRef.current = projects;
  const sessionsRef = useRef<WorkspaceSession[]>([]);
  sessionsRef.current = sessions;
  // M1 T3 deferred 收口（onOpen 竞态守卫）。
  const openSeq = useRef(0);
  /** 打开会话期间到达的 live 事件先落这里，读盘快照回来后再合并（见 mergeSessionSnapshot）。 */
  const openPending = useRef<{ id: string; workspace: string | null; events: AgentEvent[] } | null>(null);
  // 第 1111 页：会话键控错误/提示条拆到 state/session-notices.ts（同一套按会话 key 的读写）。
  const { sessionErrors, setLastError, clearLastError, sessionNotices, setLastNotice, clearLastNotice } = useSessionNotices(activeIdRef, activeWorkspaceRef);
  const { feedback, feedbackBusy, onFeedback: handleFeedback, pinnedEventIds, pinBusy, annotationPending, onPin: handlePin } = useMessageAnnotations(activeId, activeWorkspace, setLastError);
  /** 打开用户消息附件（2026-10-18）：只接受当前工作区内的路径；外部引用一律明说打不开，
   *  不让 workspacePathAction 在 main 侧静默拒绝成一个没人看见的 no-op。 */
  // 第 1115 页：附件打开/复制回执拆到 state/message-clipboard.ts（消息级动作，不占 workbench 主体）。
  const { openAttachment, handleCopyText } = useMessageClipboard(activeWorkspace, setLastError);

  const { providerInfo, providerInfoLoaded, refreshProviderInfo, refreshProviderKeys, configuredProviders, customProviderBroken } = useProviderCatalog(setLastNotice, activeWorkspace);

  // 输入与草稿簇（Phase 2 · 批 2.3）：填入信号 / 草稿搬家 / 附件注入 / 元素选择 / 菜单信号。
  const {
    injectedText, injectedTextSeq, injectText, setInjectedText, setInjectedTextSeq,
    injectedToken, injectToken,
    draftRemap, draftRemapSeq, setDraftRemap,
    draftRestore, draftRestoreSeq, setDraftRestore,
    draftIds, noteDraft,
    editCtx, editCtxRef, setEditCtx,
    injectedAttachment, attachFromPane,
    pickSignal, setPickSignal,
    injectedElement, handlePickResult,
    composerMenuSignal, openComposerMenu,
  } = useComposerDrafts({ setLastError, setLastNotice });

  // 外观与布局簇（Phase 2 · 批 2.3）：侧栏 / 插件侧栏 / 主题与字号 / 视图三档 / 专注模式 /
  // 检查器 / 窗格集 / v6 预览。
  const {
    sidebarCollapsed, sidebarWidth, sidebarWidthRef, persistSidebarWidth, startSidebarDrag, toggleSidebar,
    pluginSidebarOpen, togglePluginSidebar, closePluginSidebar,
    themePref, setThemePref, changeTheme, textSize, setTextSize, uiSize, setUiSize,
    viewMode, setViewMode, viewToast, setViewToast, viewRef, viewToastTimer,
    focusMode, toggleFocusMode,
    inspectorCollapsed, setInspectorCollapsed, inspectorOverlay, inspectorDefault, inspectorRatio, persistInspectorRatio, activeRightTab, setActiveRightTab, openRightTab, inspectorRef, inspectorColRef,
    mainGroupRef, inspectorSaveTimer, toggleInspector, terminalDrawer,
    paneTabs, setPaneTabs, togglePane, closePane, closeLastPane, openPane, requestPickElement,
    preview, openPreview, exportActiveProject,
  } = useChrome({ setLastError, setLastNotice, setPickSignal, activeId, activeWorkspace, activeWorkspaceRef });

  const fillPluginCommand = useCallback((invoke: string): void => {
    setInjectedText(`/${invoke.replace(/^\/+/, "")} `);
    setInjectedTextSeq((seq) => seq + 1);
  }, []);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [logTarget, setLogTarget] = useState<string | null>(null);
  const [pendingSend, setPendingSend] = useState(false);
  const showEmpty = activeId === null && events.length === 0 && !pendingSend;
  const {
    chipOpen, chipQuery, setChipQuery, chipRecent, chipRef, closeChip, openChipPopover,
    recentEnvironmentProjects, touchWorkspace,
  } = useProjectLists({ projects, projectsRef, showEmpty, activeWorkspace });
  // M3-5 已停态真值驱动：已并入 runStore（stopped 是 run 记录的属性，不是另一份集合）。
  // 设置页（initialSection：直达分区）。
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { destination, pageFilter, openDestination, setPageFilter } = useWorkbenchDestination(setSettingsOpen);
  const [settingsSection, setSettingsSection] = useState<SectionId | undefined>(undefined);
  // 长对话导航（v7.2）：对话目录 + 轮折叠 + ⌘↑/⌘↓。折叠按会话记忆（渲染态，不落 settings）。
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [outlineCurrent, setOutlineCurrent] = useState<number | null>(null);
  const [flashRound, setFlashRound] = useState<number | null>(null);
  const [foldedRounds, setFoldedRounds] = useState<ReadonlySet<number>>(new Set<number>());
  // 已停止目标的本地隐藏（2026-10-18）：核心 clear 对已停目标幂等、不落新事件，
  // 只有“隐藏”能让芯片从会话条上消失；新 goal_set（at 变化）会重新显示。
  // 按会话记录被隐藏的已停目标（2026-10-18：单个 number 会跨会话误伤——A 的 at 与 B 的 at
  // 是两条事件流里的下标，数字相等不代表同一个目标）。
  const [dismissedGoals, setDismissedGoals] = useState<Map<string, number>>(() => readDismissedGoals());
  // 交付轨迹默认只留最新一张卡（2026-10-18 第二轮业主截图：收起后仍有二十多张单行卡铺满流尾）。
  // 早期交付收进一行入口；展开状态按会话记，切走再回来不会又铺开。
  const [deliveryExpandedFor, setDeliveryExpandedFor] = useState<string | null>(null);
  const foldedBySession = useRef(new Map<string, ReadonlySet<number>>());
  // ⌘/ 速查表（§3.6「查看全部」）与归档必问闸（§3.3）、会话条重命名草稿（§2.1）。
  const [cheatOpen, setCheatOpen] = useState(false);
  const [archiveConfirm, setArchiveConfirm] = useState<SessionConfirmTarget | null>(null);
  // §6.3 删除会话的不可撤销闸（后果前置 + 明示不可撤销；确认卡在流尾）。
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmTarget | null>(null);
  // §3.7 · G4 丢弃隔离工作区闸：未提交改动会一并消失，必问。
  const [wtDiscard, setWtDiscard] = useState<WorkspaceSession | null>(null);
  // 2026-10-17：回滚轮次 / 移除项目改走产品自绘确认卡（原生 confirm 与界面语言不一致）。
  const [revertConfirm, setRevertConfirm] = useState<RevertTurnTarget | null>(null);
  const doRevertTurn = useCallback(({ sessionId, workspace, round }: RevertTurnTarget) => {
    const isViewingTarget = () => activeIdRef.current === sessionId && activeWorkspaceRef.current === workspace;
    const showError = (message: string) => {
      if (isViewingTarget()) setLastError(message, sessionId);
      else toast.error(message);
    };
    void window.agent.revertTurn(sessionId, round, workspace ?? undefined).then((r) => {
      if (!r.ok) { showError(r.error ?? "回滚失败"); return; }
      const notice = formatRevertNotice(round, r);
      if (isViewingTarget()) setLastNotice(notice, sessionId);
      else toast(notice);
    }, (err: unknown) => {
      showError(`回滚失败：${err instanceof Error ? err.message : String(err)}`);
    });
  }, [setLastError, setLastNotice]);
  /** 回滚前先过产品自绘确认卡（2026-10-17：原生 window.confirm 换掉——系统弹窗与界面语言不一致）。 */
  const handleRevertTurn = useCallback((round: number) => {
    const sessionId = activeIdRef.current;
    if (sessionId !== null) setRevertConfirm({ sessionId, workspace: activeWorkspaceRef.current, round });
  }, []);
  const [projectRemoveConfirm, setProjectRemoveConfirm] = useState<ProjectRecord | null>(null);
  // 改名**绑定到发起时那条会话**（2026-10-20 独立评审追出，MEDIUM）：
  // 旧形状只存"正在编辑的文本"，提交时用**当前**的 activeId ⇒
  // 改 A 的名 → 按 ⌘⇧] 切到 B（输入框还挂着、还聚焦着、显示的还是 A 的标题）→ 按 Enter
  // ⇒ **把 B 改名成 A 的标题**（数据损坏）。现在状态里带着 id ⇒ 提交时用绑定的那个。
  const [barRenaming, setBarRenaming] = useState<{ id: string; text: string } | null>(null);
  // 运行读数（跑了多少秒）——runningActive 翻真时起点落 ref，秒表 interval 驱动。
  const [elapsedSec, setElapsedSec] = useState(0);
  // 秒表起点与最后活动都存进 runStore（按 runKey，同一轮身份）；这里不再各自一片。
  // 粘底滚动 + 「回到底部」浮钮。
  const [streamEl, setStreamEl] = useState<HTMLDivElement | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const findRef = useRef<FindBarHandle | null>(null);
  const stick = useStickyScroll(streamEl);
  const { mode, setMode, modeRef, ctrlTabCycle, setCtrlTabCycle, templates } = useWorkbenchPreferences({ setLastError, setLastNotice, themePref, setThemePref, changeTheme, textSize, setTextSize, uiSize, setUiSize });
  const { activeSurfaceMode, pendingSurfaceMode, selectSurfaceMode, surfaceModeBySession } = useSessionSurfaceMode({ activeId, activeWorkspace, setLastError });
  const { modeBySession, activeOverride, selectSessionMode } = useSessionPermissionMode({ activeId, activeWorkspace, force, setLastError });
  // 生效档唯一出口：发送 / 芯片 / 顶栏标识 / 确认闸全读这一个值，别各算一遍。
  const effectiveMode = effectivePermissionMode({ surface: activeSurfaceMode, override: activeOverride, defaultMode: mode });
  const permissionDeviates = permissionDeviatesFromDefault({ surface: activeSurfaceMode, override: activeOverride, defaultMode: mode });
  // 快捷键统一收口在下方 hotkeysRef 段（蓝本 §3.6 全表；此处不再各自挂监听）。

  // SEMA §3.5/§12：协议版本握手（失配/查询失败 fail-closed）。
  const [protocolMismatch, setProtocolMismatch] = useState<string | null>(null);
  useEffect(() => {
    void window.agent.protocolVersion().then(
      (live) => {
        if (live !== __IPC_PROTOCOL_VERSION__) {
          setProtocolMismatch(
            `IPC 协议版本失配：渲染层期望 ${__IPC_PROTOCOL_VERSION__}，主进程实况 ${live}——渲染层与主进程必须同源构建，请整包重启应用。`,
          );
        }
      },
      (err: unknown) => {
        setProtocolMismatch(`IPC 协议版本查询失败：${err instanceof Error ? err.message : String(err)}`);
      },
    );
  }, []);

  // 侧栏清单同步（事件驱动补刷 + refetching 闸）。
  const knownSessionIds = useRef<ReadonlySet<string>>(new Set());
  const refetching = useRef(false);

  const skills = useWorkbenchSkills(activeWorkspace, settingsOpen);

  // 查找面板只对「当前这棵流」有意义：切会话/回主页即收起（不跨会话残留匹配）。
  useEffect(() => { setFindOpen(false); }, [activeId, showEmpty]);

  useStalledRunWatchdog({ runStore, force, activeIdRef, activeWorkspaceRef, setLastNotice });

  // 工作区上下文上报（2026-10-17）：主进程侧的 diff / 文件窗格 / 回滚 / 快照还原 / 路径动作
  // 优先用「当前活动项目」，不再只认「最近一次 run 的工作区」——冷启动没跑过 run 时，
  // 打开旧会话看改动会报「没有已知的工作区」，切项目后还可能拿上一个项目的根去解析路径。
  // 选择被拒（项目已从注册表移除等）⇒ 主进程仍停在上一个项目；留着就是跨项目读，
  // 显式清空并把原因说出来（fail closed，不静默沿用旧根）。
  // 同一目标的上报可能在同一拍来两次（连续两次切到同一个项目）。
  // 主进程的 select 带版本号：两次并发时前一次必定回「工作区选择已过期」——照单全收的话，
  // 用户切一次跨项目会话就吃一条内部错误、窗口上下文还被清一遍。并成一次，且只让**最新**那次报结果。
  const contextSeq = useRef(0);
  const contextInflight = useRef<{ workspace: string | null; promise: Promise<{ ok: boolean; error?: string }> } | null>(null);
  const applyWorkspaceContext = useCallback((workspace: string | null): void => {
    // 状态与 ref 同拍：滚动记忆/迟到事件/发送目标都读 ref，不能等下一帧的 effect 才换根。
    activeWorkspaceRef.current = workspace;
    const inflight = contextInflight.current;
    const same = inflight !== null && inflight.workspace === workspace ? inflight : null;
    const promise = same !== null ? same.promise : window.agent.setWorkspaceContext(workspace ?? "");
    if (same === null) {
      const entry = { workspace, promise };
      contextInflight.current = entry;
      const clear = (): void => { if (contextInflight.current === entry) contextInflight.current = null; };
      void promise.then(clear, clear);
    }
    const token = ++contextSeq.current;
    void noteWorkspaceContext(promise).then((r) => {
      if (r.ok) return;
      // 更晚的一次上报已经接手：过期不是用户错误，结果由接手的那个报。
      if (token !== contextSeq.current) return;
      void noteWorkspaceContext(window.agent.setWorkspaceContext("")).catch(() => undefined);
      toast.error(r.error ?? "工作区不可用，已清空窗口上下文");
    });
  }, []);
  // 切工作区必须与上报**同拍**：React 的子组件 effect 先于父组件跑（自底向上），
  // 挂在 `activeWorkspace` effect 上的上报会晚于页面挂载期的读 ⇒ 读仍落到旧指针上
  // （切项目后的技能/记忆/插件页第一次刷新拿到上一个项目的清单）。所以收口在一个入口里。
  const setActiveWorkspace = useCallback((workspace: string | null): void => {
    applyWorkspaceContext(workspace);
    setActiveWorkspaceState(workspace);
  }, [applyWorkspaceContext]);
  // 模型目录跟着窗口工作区换：主进程在 `setWorkspaceContext` 成功后把该项目的
  // `.agent/providers.json` 装进进程级注册表（`providerInfo()` 读的就是它）。不重读的话
  // 选择器仍列着上一个项目的自定义模型——选中后 run 按项目 provider 校验，直接报「未知 provider」。
  // 读侧同样等上报落定：选择成功才装注册表，早一拍读到的还是旧目录。
  useEffect(() => {
    let alive = true;
    void windowWorkspaceApplied().then(() => {
      if (!alive) return;
      void refreshProviderInfo();
      void refreshProviderKeys();
    });
    return () => { alive = false; };
  }, [activeWorkspace, refreshProviderInfo, refreshProviderKeys]);
  // v33：上报窗口可见会话（通知判「你不在看那个会话」；主页/无会话报 null）。
  useEffect(() => { void window.agent.reportViewing(activeId, activeWorkspace ?? ""); }, [activeId, activeWorkspace]);
  useEffect(() => {
    const keys = new Set<string>();
    for (const s of sessions) {
      keys.add(s.id); // 旧 host 事件不带 workspace 时的兼容键
      keys.add(runKey(s.workspace, s.id));
    }
    knownSessionIds.current = keys;
  }, [sessions]);
  useDismissedGoalMigration(sessions, setDismissedGoals);

  useEmptySurfaceEffects({ showEmpty, composerZoneRef, prevEmptyRect });

  const { retryProjects } = useSessionSubscription({ refreshSessions, refreshProviderInfo, refreshProviderKeys, setProjects, setRegistryNotice, knownSessionIds, refetching, openPending, openSeq, activeIdRef, activeWorkspaceRef, runStore, outcomes, force, setEvents, sendQueue, setLastNotice, setLastError, askById, setAskBySid, waitingByAsk, waitingCounts });
  const activate = useCallback((id: string | null) => {
    activeIdRef.current = id;
    setActiveId(id);
  }, []);

  // P2-2「引用最近文件」：本会话已引用文件历史（内存级——重启即忘；目录不算；最近在前、去重、上限 8）。
  const recentRefsBySession = useRef(new Map<string, string[]>());
  const noteRecentRef = useCallback((path: string): void => {
    const sid = activeIdRef.current;
    if (sid === null) return;
    const key = runKey(activeWorkspaceRef.current, sid);
    const prev = recentRefsBySession.current.get(key) ?? [];
    recentRefsBySession.current.set(key, [path, ...prev.filter((p) => p !== path)].slice(0, 8));
    force((n) => n + 1); // Composer 经 props 消费 ⇒ 需要一次渲染把新清单递下去
  }, []);

  const openSession = useCallback((id: string, workspace?: string) => {
    // 从插件/记忆/自动化页打开会话时，chat 面此刻是 hidden+inert；先回到 chat，
    // 否则命令面板关了、会话也开了，用户眼前却什么都没发生（2026-11-05 审计）。
    openDestination("chat");
    activate(id);
    // 显式 workspace 优先（跨项目同名 id）：不给才按 id 查；两个都对上才认，绝不退回同名 id。
    const sessionWs = workspace ?? findSessionByRef(sessionsRef.current, id)?.workspace ?? null;
    // 打开会话 = 用它归属的项目（最近打开序的数据面；归属未知则跳过）。
    touchWorkspace(sessionWs);
    // 工作区上下文跟着「正在看的会话」走（2026-10-17）：从侧栏直接打开旧会话时 activeWorkspace
    // 可能仍是 null（没有选项目），此前 diff/文件窗格会因「没有已知的工作区」整块不可用。
    // 2026-10-18：**渲染层状态也要跟**——此前只通知了主进程，activeWorkspace 仍停在旧项目：
    // 空屏项目 chip、预览、斜杠技能清单都会读错工作区。会话归属已知即以它为准；
    // 归属未知先归位窗口指针（不拿旧项目的根读这条会话），回包里解析出真实根后再采纳。
    if (sessionWs !== null) setActiveWorkspace(sessionWs);
    else applyWorkspaceContext(null);
    const seq = ++openSeq.current;
    const failures: string[] = [];
    setSessionLoadIssue(null);
    // 立刻清掉上一会话的转录/门卡数据面：此前要等 openSession 回包才整体替换，窗口内
    // B 的标题下仍挂着 A 的转录、A 的澄清/方案门与行内「重试/还原」——用户可操作且会发错会话。
    // 读盘期间到达的 B 增量进 openPending，回包时合并（不丢流式文本）。
    const pending = { id, workspace: sessionWs, events: [] as AgentEvent[] };
    openPending.current = pending;
    setEvents([]);
    setSessionView(null);
    setQueueLoading(true);
    // 开会对账（desktop 扩展字段，交叉类型收窄——同 listSessions 的 workspace、run 的 aborted
    // 先例，不动 ipc-protocol）：main 侧运行实况。换渲染层实例（HMR/重载）后陈旧的「运行中」
    // 标记没有主人（收束时旧实例的 finally 已随实例销毁），打开即用 main 真值收敛：在跑补上、
    // 已收束摘掉。收束补发终态是正路，这条是每次开会话自愈一次的兜底，两者互不依赖。
    // 归属未知（sessionWs = null）时 main 从盘上解析出的根才是这条会话的工作区，
    // 队列键与运行旗都要按它算（下面 opened 里回填）。
    let resolvedQueueWs: string | null = sessionWs;
    const opened = (window.agent.openSession(id, sessionWs ?? undefined) as Promise<{ events: AgentEvent[]; view?: SessionView; session?: SessionRef; running?: boolean; startedAt?: number; runId?: string }>).then((r) => {
      if (seq !== openSeq.current) return;
      resolvedQueueWs = r.session?.workspace ?? resolvedQueueWs;
      if (openPending.current === pending) openPending.current = null;
      setSessionView(r.view ?? null);
      setEvents(mergeSessionSnapshot(r.events, pending.events));
      // 归属未知（清单里还没有这一行 / 通知没带根）：回包里解析出的根就是这条会话的归属，
      // 采纳它——否则 send 把旧 activeWorkspace 当显式根，会被 run 收口的归属闸拒掉，会话继续不了。
      // 判据是「这次打开仍是当前会话」：切项目 / 切会话都会 newSession 自增 openSeq，迟到回包已返回。
      if (sessionWs === null && r.session !== undefined && activeIdRef.current === id) {
        setActiveWorkspace(r.session.workspace);
        // 归属刚解析出来：最近打开序也要补记（入口按 sessionWs 记，未知归属时被跳过）。
        touchWorkspace(r.session.workspace);
      }
      const openKey = runKey(resolvedQueueWs ?? activeWorkspace, id);
      if (typeof r.running === "boolean") {
        // 开一条会话就按 main 真值对账一次（换实例/漏事件的自愈口）：真在跑 ⇒ 认领这一轮
        // （v87 带 runId 与 startedAt），已收束 ⇒ 收旗、不冒充成败。
        const changed = runStore.reconcile(openKey, {
          running: r.running,
          ...(typeof r.runId === "string" && r.runId !== "" ? { runId: r.runId } : {}),
          ...(typeof r.startedAt === "number" ? { startedAt: r.startedAt } : {}),
        });
        if (changed) force((n) => n + 1);
      }
    }).catch((err: unknown) => {
      if (openPending.current === pending) openPending.current = null;
      failures.push(`会话打开失败：${err instanceof Error ? err.message : String(err)}`);
    });
    // 发请求前记下队列版本，防止迟到的读盘结果覆盖用户已经保存的新消息。
    const queueRevisionsAtRead = new Map(queueRevision.current);
    const queueDirtyAtRead = new Set(queueDirty.current);
    const queueRead = window.agent.queueGet(id, sessionWs ?? undefined);
    // 两次读取并行；队列状态等打开回包提供工作区后再写。
    const queued = Promise.all([queueRead, opened]).then(([{ items }]) => {
      if (seq !== openSeq.current) return;
      // 键按回包后的归属算（opened 已落定）；快照判据仍是读取发起时的那一份。
      const queueKey = runKey(resolvedQueueWs ?? activeWorkspace, id);
      // 保存失败或仍有写入时，磁盘快照比本窗口的 desired 队列旧；切走再回来不能覆盖未保存消息。
      if (queueSnapshotAdoptable({
        key: queueKey,
        dirtyAtRead: queueDirtyAtRead,
        revisionsAtRead: queueRevisionsAtRead,
        dirtyNow: queueDirty.current,
        revisionsNow: queueRevision.current,
      })) {
        setQueueLocal(queueKey, fromSessionQueueEntries(items, () => ++queueSeq.current));
        publishQueueCount(id, items.length, resolvedQueueWs ?? activeWorkspace);
      }
    }).catch((err: unknown) => {
      failures.push(`发送队列读取失败：${err instanceof Error ? err.message : String(err)}`);
    });
    void Promise.allSettled([opened, queued]).finally(() => {
      if (seq !== openSeq.current) return;
      setSessionLoadIssue(failures.length === 0 ? null : { seq, message: failures.join("\n") });
      setQueueLoading(false);
    });
  }, [activate, openDestination, setLastError, setQueueLocal, setActiveWorkspace, touchWorkspace, activeWorkspace]);

  const sessionLoadError = activeId !== null && sessionLoadIssue?.seq === openSeq.current
    ? sessionLoadIssue.message : null;
  const retrySessionOpen = useCallback(() => {
    const id = activeIdRef.current;
    // 重试重走归属推导（清单 → 盘上解析）；把窗口当前项目当显式根会让别处的会话永远打不开。
    if (id !== null && !queueLoading) openSession(id);
  }, [openSession, queueLoading]);

  // 完成通知点击（v21）：主进程已把窗口拉到前台，这里只负责打开目标会话。
  // 同会话不重载（避免把正在看的流重置）；workspace 只接受字符串，跨项目同名 id 由 main 带上。
  const openSessionRef = useRef(openSession);
  openSessionRef.current = openSession;
  useEffect(() => {
    return window.agent.onNotificationOpen((payload) => {
      const target = payload as { sessionId?: unknown; workspace?: unknown } | null;
      if (target === null || typeof target !== "object") return;
      if (typeof target.sessionId !== "string" || target.sessionId.trim() === "") return;
      const targetWorkspace = typeof target.workspace === "string" ? target.workspace : undefined;
      // 同 id 跨工作区是两场会话：只有「id 与根都对上」才算已经在看目标。
      if (activeIdRef.current === target.sessionId && (targetWorkspace === undefined || activeWorkspaceRef.current === targetWorkspace)) return;
      openSessionRef.current(target.sessionId, targetWorkspace);
    });
  }, []);

  // 会话操作簇（Phase 2 · 批 2.3）：会话级动作 / 会话循环 / 关会话回主页 / 回主页。
  const {
    newSession, newSessionRef, cycleSession, cycleSessionOrToast, closeSessionToHome,
    renameSessionById, pinSessionById, forkSessionFromMenu, openSessionInCli, sessionWorktreeOp,
    doArchiveSession, requestArchiveSession, requestDeleteSession, doDeleteSession,
  } = useSessionOps({
    activeId, activeIdRef, sessions, refreshSessions, activate, openSession,
    setLastError, setLastNotice, setDraftRemap, draftRemapSeq, setEvents, setSessionView, setQueueLoading,
    openSeq, activeWorkspaceRef, touchWorkspace, runStore, setArchiveConfirm, setDeleteConfirm,
  });
  // 新任务同样要从目的地页回到 chat：⌘N / 命令面板 / 侧栏「新任务」共用一个出口，
  // 否则在插件/记忆/自动化页按 ⌘N 只会清空一个当前不可见的聊天面。
  const newSessionInChat = useCallback(() => {
    openDestination("chat");
    newSession();
  }, [newSession, openDestination]);
  newSessionRef.current = newSessionInChat;
  // 消息级动作簇（Phase 2 · 批 2.3）：分叉 / 撤回（编辑并重发）/ 朗读 / 压缩 / 目标动作 / 快照还原。
  // 撤回（编辑）前停生成：cancelRunHeal 声明在后，经 ref 晚绑（revealInspectorRef 同款）。
  const cancelRunHealRef = useRef<((sid: string) => void) | null>(null);
  const {
    speakingEventId, handleBranch, compactNow, goalAct,
    handleEditUser, handleRestoreSnapshot, handleSpeak,
  } = useMessageActions({
    activeIdRef, eventsRef, sessions, activeWorkspaceRef, refreshSessions, openSession, cancelRunHealRef,
    injectText, setEditCtx, setLastError, setEvents,
  });

  useLastSessionRestore({ sessionsLoaded, sessions, sessionsRef, activeId, activeWorkspace, openSession });

  // ---- P1 项目管理接线（brief 第二节；失败面 throw 给调用组件 fail-visible，成功面带 Toast）----
  const { handleAddProject, handleCloneProject, handleUpdateProject, doRemoveProject, handleRemoveProject, handleRevealProject, handleRelocateProject, handleCreateFromDialog } = useProjectActions({ setProjects, projectsRef, setRegistryNotice, setImportDiagnosis, setLastError, refreshSessions, setActiveWorkspace, activeWorkspaceRef, setProjectRemoveConfirm, newSessionRef });

  const {
    handleOpenPalette, focusComposer, closeFind, closeCheat, toggleCheat,
    pickAndAddProject, copyTranscript, exportTranscriptFile, findStep, openFindBar,
  } = useWorkbenchUtilityActions({
    activeId, activeIdRef, activeWorkspace, events, sessions, handleAddProject,
    cheatOpen, findOpen, findRef, setPaletteOpen, setCheatOpen, setFindOpen,
  });

  /** 权限档落盘 + 回执（菜单确认、命令面板确认共用；危险档确认前绝不调用）。 */
  const permissionGuard = usePermissionConfirm({ mode: effectiveMode, setMode, activeId, activeWorkspace, runStore, setLastNotice, setLastError, selectSessionMode });

  /** 命令面板操作分发（P3-3）：动作全部复用既有能力（不另起炉灶）；新会话经 ref（TDZ 口径同 dialog）。 */
  const handlePaletteAction = useCallback((action: PaletteAction): void => {
    switch (action) {
      case "new-session":
        newSessionRef.current?.();
        break;
      case "open-folder":
        void pickAndAddProject();
        break;
      case "new-project":
        setNewProjectOpen(true);
        break;
      case "toggle-theme": {
        // 明暗互切（system 视同「非暗即明」的下一态；跟随系统仍在设置里选）。
        const next: ThemePref = themePref === "light" ? "dark" : "light";
        void window.agent.setSettings({ theme: next }).then(() => {
          setThemePref(next);
        }).catch((err: unknown) => {
          toast.error(`主题切换失败：${err instanceof Error ? err.message : String(err)}`);
        });
        break;
      }
      case "cycle-perm":
        // 危险档（自动/完全允许）与 composer 菜单同口径：先确认，确认前不落盘。
        permissionGuard.cycle(nextSafePermissionMode(effectiveMode));
        break;
      case "toggle-inspector":
        toggleInspector();
        break;
      case "toggle-sidebar":
        // ⌘B 的等价入口（2026-10-18 补）：命令面板此前有「开合检查器」却没有「开合侧栏」，
        // 同一个 ⌘B、⌘⌥B、⌘⌥I 家族只进来一半。键盘用户不记得 ⌘B 时，面板里也该能点到。
        toggleSidebar();
        break;
      case "copy-transcript":
        copyTranscript();
        break;
      case "export-transcript":
        exportTranscriptFile();
        break;
      case "find-in-session":
        if (activeId === null) { toast.error("先打开一个任务再查找"); return; }
        setFindOpen(true);
        findRef.current?.focus();
        break;
      case "compact":
        compactNow();
        break;
      case "view-log":
        if (activeId === null) { toast.error("先打开一个任务再查看日志"); return; }
        setLogTarget(activeId);
        break;
    }
  }, [pickAndAddProject, themePref, mode, activeId, setLastError, toggleInspector, copyTranscript, exportTranscriptFile]);

  // ---- v2.17 运行中可沟通：按会话发送队列 ----
  // 队列语义全在 send-queue.ts（本文件只存表与接线）；表是 Map<sessionId, 队列>，
  // 这样后台会话的排队不因切换会话而丢失，自动派发也只认原会话。
  const { queueSaving, queueSaveFailed, setQueueFor, send, sendTo, sendWithGoal, handleRetryLast, resumeQueue, resumeQueueFor, cancelRunHeal } = useRunQueue({ setQueueLocal, queueWrites, queueDirty, setLastError, sendQueue, runStore, force, thinkingBySession, pendingThinking, modeRef, modeBySession, surfaceModeBySession, pendingSurfaceMode, selections, activeId, editCtxRef, setEditCtx, askById, setLastNotice, queueSeq, setPendingSend, activeWorkspace, setActiveWorkspace, activate, refreshSessions, setDraftRestore, draftRestoreSeq, compactNow, activeIdRef, eventsRef, providerInfo });
  cancelRunHealRef.current = cancelRunHeal; // 撤回（编辑）晚绑
  const { lastError, lastNotice, runningActive, modelWaiting, pendingClarify, pendingPlan, asksForActive, phase, stopped, phaseLabel, chosen, pickerValue, chosenCtx, steps, runSteps } = useRunReadings({ sessionErrors, activeId, sessionNotices, runStore, setElapsedSec, events, askBySid, selections, providerInfo, activeWorkspace });
  useSessionPrefsHydration({ sessions, selections, thinking: thinkingBySession, surfaceModes: surfaceModeBySession, modes: modeBySession, force });
  const {
    usage, usageStats, fileCount, rowRefs, inheritedSeqs, streamRows, goalTrace, promptHistory, suggestReady,
    onSuggestNext, outlineTurns, pinnedRounds, hasThinking, lastDeliveryRound, deliveryTrailItems, sessionTitle, chipList,
  } = useWorkbenchDerived({
    events, sessionView, runningActive, chosen, pinnedEventIds, activeId, activeWorkspace, sessions, chipQuery, chipRecent,
  });
  const { cycleView, toggleFoldRound, foldAllTurns, unfoldAllTurns, jumpToRound, jumpToEvent } = useConversationNavigation({ viewRef, hasThinking, setViewMode, setViewToast, viewToastTimer, foldedBySession, activeId, activeWorkspace, setFoldedRounds, outlineTurns, setFlashRound, streamEl, flashRound, events, activeIdRef, activeWorkspaceRef, stick, setOutlineOpen, setOutlineCurrent, outlineOpen, streamRows, foldedRounds });

  // 切会话 ⇒ **取消改名**（2026-10-20 独立评审追出，MEDIUM 的第二道保险）：
  // 改名输入框不该跨会话活着——切过去之后它还聚焦着、显示的还是**上一条**会话的标题，
  // 用户在 B 的界面里改着 A 的名。绑 id 那道保险保证「不改错对象」，
  // 这一道保证「界面不撒谎」（输入框直接收起来，不留一个改不动的框）。
  useEffect(() => {
    setBarRenaming(null);
  }, [activeId, activeWorkspace]);

  // ── 蓝本 §3.6 快捷键全表（一处挂载；latest-ref 模式——监听器只订阅一次，闭包每次渲染取最新值）──
  /** F2 重命名当前会话（2026-10-18）：桌面端肌肉记忆；点会话名也能改，这里补键盘入口。
   *  不劫持输入框里的 F2（用户在写正文时按 F2 不是想改名）。 */
  const startBarRename = useCallback((): boolean => {
    if (destination !== "chat") return false;
    const sid = activeIdRef.current;
    if (sid === null) return false;
    setBarRenaming({ id: sid, text: findSessionByRef(sessions, sid, activeWorkspaceRef.current ?? undefined)?.title ?? sid });
    return true;
  }, [destination, sessions]);
  // 输入区锁因（2026-10-18 唯一处）：快捷键提示、Composer disabled、占位文案三面共用同一判据，
  // 不再各推各的（真机实证：门未决时占位写成「正在创建会话…」）。理由只在这里排优先级。
  const composerLock = composerLockReason({
    queueLoading,
    sessionLoadFailed: sessionLoadError !== null,
    creating: pendingSend && activeId === null,
    gateActive: pendingClarify !== null || pendingPlan !== null,
  });
  // 锁定时 ⌘⇧I/M/E 的可见回执；未锁 = null（正常开菜单）。
  const composerMenuBlock = composerLock === "queue"
    ? STR.shortcut.menuLockedQueue
    : composerLock === "session"
      ? STR.shortcut.menuLockedSession
    : composerLock === "creating"
      ? STR.shortcut.menuLockedCreating
      : composerLock === "gate"
        ? STR.shortcut.menuLockedGate
        : null;

  useAppCommands({ togglePane, closeLastPane, newSession: newSessionInChat, cycleSession, cycleView, openComposerMenu, toggleSidebar, togglePluginSidebar, closePluginSidebar, pluginSidebarOpen, inspectorOverlay, inspectorCollapsed, activeRightTab, cancelRunHeal, runningActive, activeId, cheatOpen, toggleCheat, closeCheat, ctrlTabCycle, composerMenuBlock, asksForActive, pendingClarify, pendingPlan, requestPickElement, outlineOpen, setOutlineOpen, stick, toggleInspector, toggleFocusMode, handleOpenPalette, pickAndAddProject, setSettingsSection, setSettingsOpen, paletteOpen, findOpen, setFindOpen, closeFind, startBarRename, findStep, closeSessionToHome, cycleSessionOrToast, handlePaletteAction, openFindBar, findRef, setDragOverApp, projectsRef, handleAddProject });

  const handleOpenArtifact = useCallback<NonNullable<StreamActions["onOpenArtifact"]>>((a) => {
  if (activeWorkspace === null) return;
  const abs = a.path.startsWith("/") ? a.path : `${activeWorkspace}/${a.path}`;
  if (a.kind === "html" || a.kind === "svg") { void openPreview(abs); return; }
  // 与「项目 → 在 Finder 中显示」（state/projects.ts 的 handleRevealProject）同口径：
  // 揭不开要说出来——上一轮的产物常常已经被删/不在这个工作区，点了没反应最费解（第 952 页）。
  void window.agent.revealInFinder(abs).then(
    (r) => { if (!r.ok) toast.error(r.error ?? "无法在 Finder 中显示"); },
    (err: unknown) => { toast.error(err instanceof Error ? err.message : String(err)); },
  );
  }, [activeWorkspace, openPreview]);
  const streamActions = useWorkbenchStreamActions({
    feedback, feedbackBusy, pinBusy, annotationPending, handlePin, pinnedEventIds, handleFeedback, handleRevertTurn,
    handleCopyText, openAttachment, handleBranch, handleEditUser, handleSpeak, speakingEventId,
    toggleFoldRound, handleRetryLast, runningActive, handleOpenArtifact,
  });

  // P1 侧栏数据面（诚实边界：只同步本进程可见态）：等门集合 + 服务状态点
  //（demo 演示恒可用；真家看 keyConfigured。null = 还没探测到，点标「未检测」不摆假绿）。
  const waitingIdSet = new Set(waitingCounts.current.keys());
  const providerOk = providerInfo === null ? null : (providerInfo.kind === "demo" || providerInfo.keyConfigured);
  return { themePref, changeTheme, setMode, mode, effectiveMode, permissionDeviates, openComposerMenu, modeBySession, activeOverride, selectSessionMode, activeSurfaceMode, surfaceMode: activeSurfaceMode, pendingSurfaceMode, selectSurfaceMode, setThemePref, setTextSize, setUiSize, setCtrlTabCycle, templates, protocolMismatch,
    activeWorkspace,
    projects,
    pickerValue,
    providerInfo,
    providerInfoLoaded,
    customProviderBroken,
    settingsOpen,
    destination,
    pageFilter,
    openDestination,
    setPageFilter,
    activeId,
    barRenaming,
    setBarRenaming,
    sessions,
    renameSessionById,
    sessionTitle,
    goalTrace,
    dismissedGoals,
    goalAct,
    activeIdRef,
    setDismissedGoals,
    outlineTurns,
    pinnedRounds,
    outlineOpen,
    setOutlineOpen,
    paneTabs,
    togglePane,
    fileCount,
    pluginSidebarOpen,
    togglePluginSidebar,
    focusMode,
    toggleFocusMode,
    sidebarCollapsed,
    toggleSidebar,
    newSession: newSessionInChat,
    handleOpenPalette,
    openPane,
    setSettingsSection,
    setSettingsOpen,
    sidebarWidth,
    runningSet: runStore.runningSet,
    waitingIdSet,
    draftIds,
    outcomes,
    registryNotice,
    retryProjects,
    sessionsLoaded,
    sessionsRefreshing,
    sessionsLoadError,
    sessionsLoadErrorDetail,
    retrySessions,
    providerOk,
    openSession,
    setActiveWorkspace,
    activeWorkspaceRef,
    touchWorkspace,
    handleAddProject,
    handleCloneProject,
    setNewProjectOpen,
    handleUpdateProject, handleRelocateProject,
    handleRemoveProject,
    handleRevealProject,
    pinSessionById,
    forkSessionFromMenu,
    requestArchiveSession,
    openSessionInCli,
    setWtDiscard,
    sessionWorktreeOp,
    requestDeleteSession,
    usageStats,
    startSidebarDrag,
    persistSidebarWidth,
    sidebarWidthRef,
    mainGroupRef,
    showEmpty,
    findRef,
    findOpen,
    streamEl,
    closeFind,
    lastError,
    clearLastError,
    setLogTarget,
    lastNotice,
    clearLastNotice,
    importDiagnosis,
    setImportDiagnosis,
    chipRef,
    chipOpen,
    openChipPopover,
    chipQuery,
    setChipQuery,
    chipRecent,
    chipList,
    closeChip,
    setLastError,
    setStreamEl,
    stick,
    streamRows,
    rowRefs,
    inheritedSeqs,
    viewMode,
    runningActive,
    modelWaiting,
    foldedRounds,
    suggestReady,
    flashRound,
    streamActions,
    deliveryTrailItems,
    deliveryExpandedFor,
    openPreview,
    exportActiveProject,
    lastDeliveryRound,
    handleRevertTurn,
    setDeliveryExpandedFor,
    outlineCurrent,
    jumpToRound,
    unfoldAllTurns,
    foldAllTurns,
    asksForActive,
    setLastNotice,
    pendingClarify,
    pendingPlan,
    composerZoneRef,
    editCtx,
    events,
    sendQueue,
    setEditCtx,
    setDraftRemap,
    draftRemapSeq,
    refreshSessions,
    setQueueFor,
    queueSaving,
    queueSaveFailed,
    cancelRunHeal,
    queueLoading,
    sessionLoadError,
    retrySessionOpen,
    pendingSend,
    resumeQueue,
    resumeQueueFor,
    sendTo,
    skills,
    composerLock,
    permissionGuard,
    stopped,
    usage,
    phaseLabel,
    phase,
    elapsedSec,
    steps,
    runSteps,
    chosenCtx,
    recentRefsBySession,
    noteRecentRef,
    promptHistory,
    noteDraft,
    injectedText,
    injectedTextSeq,
    injectedToken,
    injectToken,
    recentEnvironmentProjects,
    draftRemap,
    draftRestore,
    sendWithGoal,
    configuredProviders,
    thinkingBySession,
    pendingThinking,
    setPendingThinking,
    force,
    selections,
    refreshProviderInfo,
    compactNow,
    composerMenuSignal,
    onSuggestNext,
    injectedAttachment,
    injectedElement,
    injectText,
    inspectorCollapsed, inspectorOverlay, inspectorRef, inspectorDefault, inspectorRatio, persistInspectorRatio, activeRightTab, setActiveRightTab, openRightTab, setInspectorCollapsed, inspectorSaveTimer, inspectorColRef, terminalDrawer, jumpToEvent, handleRestoreSnapshot, toggleInspector,
    attachFromPane,
    pickSignal,
    handlePickResult,
    preview,
    closePane,
    send,
    setPaneTabs,
    closePluginSidebar,
    fillPluginCommand,
    viewToast,
    cheatOpen,
    closeCheat,
    revertConfirm,
    setRevertConfirm,
    doRevertTurn,
    projectRemoveConfirm,
    setProjectRemoveConfirm,
    doRemoveProject,
    archiveConfirm,
    setArchiveConfirm,
    doArchiveSession,
    deleteConfirm,
    setDeleteConfirm,
    doDeleteSession,
    wtDiscard,
    paletteOpen,
    setPaletteOpen,
    focusComposer,
    handlePaletteAction,
    startBarRename,
    logTarget,
    settingsSection,
    refreshProviderKeys,
    dragOverApp,
    newProjectOpen,
    handleCreateFromDialog,
  };
}
