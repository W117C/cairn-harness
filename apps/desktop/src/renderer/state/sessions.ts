// 状态簇·会话操作（Phase 2 · 批 2.3）。
//
// 分层契约（见 src/renderer/LAYERING.md）：本层**不含 JSX**、**不 import components/**；
// 钩子只吐「状态 + 动作」。搬移口径：代码逐行原样搬过来（判卷钉的是声明行与依赖数组的写法）。
//
// 装的是哪几样：会话级动作（重命名 / 置顶 / 分叉 / 跨面接力 / 隔离工作区 / 归档 / 删除）、
// 会话循环（⌘⇧] / ⌘⇧[ / Ctrl+Tab）、关会话回主页、回到主页（新建任务）。
// 为什么住一起：它们改的都是**同一条会话**，且互为对方的出口（归档当前会话 ⇒ 回主页；
// 回主页后要重开 ⇒ openSession）。
import { useCallback, useRef } from "react";
import type { AgentEvent } from "../../../../../src/main/ipc-protocol";
import type { SessionView } from "../../../../../src/events";
import { findSessionByRef, type DeleteConfirmTarget, type SessionConfirmTarget, type WorkspaceSession } from "../sessions-view";
import { STR } from "../strings";
import type { SurfaceError } from "../surface-error";
import { fillKeys } from "../shortcuts";
import { toast } from "../toast";
import { runKey } from "./session-identity";
import type { RunStore } from "./run-store";
import { deleteSessionWaitingForRun, type SessionDeleteResult } from "./session-delete";

/** 删除前的停止：不续队列（会话都要没了）；读应答返回是否真停住——false = 本窗口运行旗陈旧。 */
async function stopRunForDelete(id: string, workspace: string | null): Promise<boolean> {
  const res = await window.agent.runCancel(id, workspace ?? undefined).catch(() => null);
  return res !== null && res.ok === true;
}

export interface SessionOpsDeps {
  /** 当前会话（id 可能是 null）。 */
  activeId: string | null;
  /** 当前会话的镜像 ref（回调在事件时刻读最新值）。 */
  activeIdRef: React.MutableRefObject<string | null>;
  /** 会话清单。 */
  sessions: WorkspaceSession[];
  /** 刷清单。 */
  refreshSessions: () => Promise<void>;
  /** 切会话（只改身份，不载转录）。 */
  activate: (id: string | null) => void;
  /** 开会话（切 + 载转录 + 载队列）。 */
  openSession: (id: string, workspace?: string) => void;
  setLastError: (message: string | SurfaceError, sessionId?: string, workspace?: string | null) => void;
  setLastNotice: (message: string, sessionId?: string, workspace?: string | null) => void;
  /** 改名换 id 时搬草稿桶。 */
  setDraftRemap: (v: { from: string; to: string; seq: number } | undefined) => void;
  draftRemapSeq: React.MutableRefObject<number>;
  /** 回主页：清事件流、清队列读回闸。 */
  setEvents: React.Dispatch<React.SetStateAction<AgentEvent[]>>;
  setSessionView: React.Dispatch<React.SetStateAction<SessionView | null>>;
  setQueueLoading: React.Dispatch<React.SetStateAction<boolean>>;
  /** 开会话竞态闸（回主页要让后来的回包作废）。 */
  openSeq: React.MutableRefObject<number>;
  /** 当前工作区（回主页时上报一次「用它」）。 */
  activeWorkspaceRef: React.MutableRefObject<string | null>;
  /** 「最近打开」上报。 */
  touchWorkspace: (path: string | null) => void;
  /** 在跑会话集合（关会话回主页要说清「后台还在跑」）。 */
  runStore: RunStore;
  /** 归档必问闸 / 删除闸（那两张卡住在浮层簇，本簇只负责发起与执行）。 */
  setArchiveConfirm: (v: SessionConfirmTarget | null) => void;
  setDeleteConfirm: (v: DeleteConfirmTarget | null) => void;
}

export interface SessionOpsState {
  /** 回主页（新建任务）：经 ref 触达（声明顺序解耦，dialog 回调用）。 */
  newSession: () => void;
  newSessionRef: React.MutableRefObject<(() => void) | null>;
  /** 会话循环：返回是否真的切了（快捷键层据此决定消费按键还是给回执）。 */
  cycleSession: (dir: 1 | -1) => boolean;
  /** 会话循环的带回执出口（静默无响应会被读成「键坏了」）。 */
  cycleSessionOrToast: (dir: 1 | -1) => void;
  /** 关闭当前会话回主页（⌘W 与菜单「关闭会话」同一出口）。 */
  closeSessionToHome: () => void;
  /** 第三参是**行自己的**工作区：同 id 跨工作区时主进程按显式根定位，归属歧义不该把改名拒掉。 */
  renameSessionById: (id: string, name: string, workspace?: string) => Promise<void>;
  pinSessionById: (id: string, pinned: boolean, workspace?: string) => Promise<void>;
  forkSessionFromMenu: (s: WorkspaceSession) => Promise<void>;
  openSessionInCli: (s: WorkspaceSession) => void;
  sessionWorktreeOp: (kind: "create" | "merge" | "discard", s: WorkspaceSession) => Promise<void>;
  doArchiveSession: (id: string, archived: boolean, workspace?: string) => Promise<void>;
  requestArchiveSession: (s: WorkspaceSession, archived: boolean) => void;
  requestDeleteSession: (s: WorkspaceSession) => void;
  doDeleteSession: (id: string, target?: WorkspaceSession) => Promise<void>;
}

export function useSessionOps(deps: SessionOpsDeps): SessionOpsState {
  const {
    activeId, activeIdRef, sessions, refreshSessions, activate, openSession,
    setLastError, setLastNotice, setDraftRemap, draftRemapSeq, setEvents, setSessionView, setQueueLoading,
    openSeq, activeWorkspaceRef, touchWorkspace, runStore, setArchiveConfirm, setDeleteConfirm,
  } = deps;

  const newSession = useCallback(() => {
    openSeq.current += 1;
    // 用户主动回主页 = 唯一该清「上次会话」的入口（启动恢复失败不再顺手清）。
    try { window.localStorage.removeItem("cairn.lastSession.v1"); } catch { /* 存不下则本会话内生效 */ }
    setQueueLoading(false);
    activate(null);
    setEvents([]);
    // 历史视图也含旧正文；只清本地事件会让首发后的新会话仍投影出旧内容。
    setSessionView(null);
    // 新任务默认落在当前项目（activeWorkspace）：这也是一次「用它」（最近打开序）。
    touchWorkspace(activeWorkspaceRef.current);
  }, [activate, touchWorkspace]);
  // dialog 回调经 ref 触达（声明顺序解耦）；赋值同步于每次渲染。
  const newSessionRef = useRef<(() => void) | null>(null);
  newSessionRef.current = newSession;

  // 会话循环（§3.6：⌘⇧] / ⌘⇧[，以及可关的 Ctrl+Tab）。返回是否真的切了——
  // 快捷键层据此决定「消费按键」还是「给一句回执」，不再出现空列表时静默吞键。
  const cycleSession = useCallback((dir: 1 | -1): boolean => {
    const list = sessions;
    if (list.length === 0) return false;
    const i = list.findIndex((s) => s.id === activeId && s.workspace === activeWorkspaceRef.current);
    const idx = i < 0 ? (dir === 1 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
    const target = list[idx];
    if (target === undefined) return false;
    openSession(target.id, target.workspace);
    return true;
  }, [sessions, activeId, activeWorkspaceRef, openSession]);
  /** 切换会话（键位双入口与菜单共用一处出口）：无会话时给回执——静默无响应会被读成「键坏了」。
   *  这条回执此前在三个键位里各抄一份；菜单再抄两份就是五份，改口径时必然漏。 */
  const cycleSessionOrToast = useCallback((dir: 1 | -1): void => {
    if (!cycleSession(dir)) toast(fillKeys(STR.shortcut.noSession, "new-session"));
  }, [cycleSession]);
  /** 关闭当前会话回主页（⌘W 与菜单「关闭会话」同一出口）：主页按 = 可见回执；
   *  在跑的一轮回主页后仍在后台，也要说清楚（否则用户以为它被关掉了）。 */
  const closeSessionToHome = useCallback((): void => {
    const sid = activeIdRef.current;
    if (sid !== null) {
      const wasRunning = runStore.isRunning(runKey(activeWorkspaceRef.current, sid));
      newSession();
      if (wasRunning) toast(STR.shortcut.leftRunning);
    } else {
      toast(fillKeys(STR.shortcut.alreadyHome, "new-session"));
    }
  }, [newSession]);

  // 行级会话操作（蓝本 §2.1）：重命名 / 置顶 / 分叉 / 归档——通道已存在，这里只做编排与 fail-visible。
  // 行内改名带行自己的根；顶栏改名只绑 id（切换过会话也不改到别人头上），这里按
  // 「当前会话的根 → 清单里那一行的根」补齐——让归属解析只在真的没线索时才需要猜。
  const renameSessionById = useCallback(async (id: string, name: string, workspace?: string) => {
    const activeMatches = activeIdRef.current === id && (workspace === undefined || activeWorkspaceRef.current === workspace);
    const ws = workspace ?? (activeMatches ? activeWorkspaceRef.current ?? undefined : sessions.find((s) => s.id === id)?.workspace);
    try {
      const r = await window.agent.renameSession(id, name, ws);
      if (activeMatches) {
        if (r.id !== id) setDraftRemap({ from: id, to: r.id, seq: ++draftRemapSeq.current });
        activate(r.id); // 改名换 id：当前会话与新 id 同步（含 ref）
      }
      void refreshSessions();
    } catch (err) {
      setLastError(`重命名失败：${err instanceof Error ? err.message : String(err)}`, id, ws);
    }
  }, [refreshSessions, activate, activeIdRef, activeWorkspaceRef, sessions]);
  const pinSessionById = useCallback(async (id: string, pinned: boolean, workspace?: string) => {
    try {
      await window.agent.setSessionPinned(id, pinned, workspace);
      void refreshSessions();
    } catch (err) {
      setLastError(`置顶失败：${err instanceof Error ? err.message : String(err)}`, id, workspace);
    }
  }, [refreshSessions]);
  /** 对话菜单「分叉…」（第十四遍对齐原型 v3-lite 五项菜单）：全量分叉——round=0 是 desktop 侧
   *  「保留到最后一轮」的哨兵（main 按实际轮数命名 <id>-f<总>，与 CLI --from <总> 同源）；
   *  分叉成功即切过去继续干活。这里走 openSession 而非动作条的裸 activate：菜单能分**非当前**会话，
   *  只切 activeId 会把上一个会话的流留在屏上（显示与会话错位）；openSession = 切 + 载转录 + 载队列。 */
  const forkSessionFromMenu = useCallback(async (s: WorkspaceSession) => {
    try {
      const r = await window.agent.forkSession(s.id, 0, true, s.workspace);
      if (r.ok !== true || r.id === undefined) {
        setLastError(`分叉失败：${r.error ?? "未知原因"}`, s.id, s.workspace);
        return;
      }
      void refreshSessions();
      openSession(r.id, s.workspace);
    } catch (err) {
      setLastError(`分叉失败：${err instanceof Error ? err.message : String(err)}`, s.id, s.workspace);
    }
  }, [refreshSessions, openSession]);
  /** 跨面接力（规范 §3.9 · 必抄 #6）：桌面与 CLI 是**同一个 sessions 存储的两个面**。
   *  这里给出等价命令并复制到剪贴板——不假装能拉起终端（桌面没有那条通道，设了就是占位）。
   *  反向那一面由 CLI 收尾时打印「在桌面打开：<id>」接回来。 */
  const openSessionInCli = useCallback((s: WorkspaceSession) => {
    const cmd = `cairn --session ${s.id}`;
    void navigator.clipboard.writeText(cmd).then(
      () => { setLastNotice(`已复制：${cmd}——在终端粘贴后续跑（CLI 还需要一句任务描述）`, s.id, s.workspace); },
      (err: unknown) => { setLastError(`复制失败：${err instanceof Error ? err.message : String(err)}`, s.id, s.workspace); },
    );
  }, []);
  /** 会话级 worktree 隔离（§3.7 · G4）：三个动作共用一条 IPC。成功/失败都落到流尾那一行——
   *  隔离标记由 listSessions 读侧现算，所以动完必须刷新清单，否则菜单文案还是旧的。 */
  const sessionWorktreeOp = useCallback(async (kind: "create" | "merge" | "discard", s: WorkspaceSession) => {
    try {
      const r = await window.agent.sessionWorktree(
        kind === "create"
          ? { kind, sessionId: s.id, workspace: s.workspace, ...(s.title !== undefined ? { title: s.title } : {}) }
          : { kind, sessionId: s.id, workspace: s.workspace },
      );
      if (!r.ok) {
        // 冲突单独说：主 checkout 已被 abort 回干净态，用户的活还在隔离树里，不是丢了。
        // 非 git 仓库（2026-12-06 验收小修 4b）：人话标题 + body，原样 git 文案收进 detail 折叠，
        // 不再直出 "fatal: not a git repository"。其余失败保持一句话（原样带 error 全文）。
        const rawError = r.error ?? "未知原因";
        const looksNotGit = kind === "create" && /not a git repository|fatal:.*not a git/i.test(rawError);
        setLastError(
          r.conflict === true
            ? `合并冲突：${(r.conflictedFiles ?? []).join("、")}——主工作区已恢复干净态，改动仍在隔离工作区里`
            : looksNotGit
              ? { title: STR.composer.worktreeCreateFailedTitle, body: STR.composer.worktreeCreateFailedBody, next: STR.composer.worktreeCreateFailedNext, detail: rawError }
              : `${kind === "create" ? "隔离" : kind === "merge" ? "合并" : "丢弃"}失败：${rawError}`,
          s.id,
          s.workspace,
        );
        void refreshSessions();
        return;
      }
      setLastNotice(
        kind === "create"
          ? `已隔离：下一条消息起写在这条会话自己的隔离工作区里${r.path !== undefined ? `（${r.path}）` : ""}`
          : kind === "merge"
            ? `已合并回主工作区${r.branch !== undefined ? `（${r.branch}）` : ""}`
            : "隔离工作区已丢弃",
        s.id,
        s.workspace,
      );
      if (r.warnings !== undefined && r.warnings.length > 0) setLastNotice(`隔离已建成，但有降级：${r.warnings.join("；")}`, s.id, s.workspace);
      void refreshSessions();
    } catch (err) {
      setLastError(`隔离工作区操作失败：${err instanceof Error ? err.message : String(err)}`, s.id, s.workspace);
    }
  }, [refreshSessions, setLastError, setLastNotice]);
  const doArchiveSession = useCallback(async (id: string, archived: boolean, workspace?: string) => {
    try {
      await window.agent.setSessionArchived(id, archived, workspace);
      // 同 id 跨工作区时，只有「id 与根都对上」才是把用户正在看的这一场归档。
      if (archived && activeIdRef.current === id && (workspace === undefined || activeWorkspaceRef.current === workspace)) newSession();
      void refreshSessions();
    } catch (err) {
      setLastError(`归档失败：${err instanceof Error ? err.message : String(err)}`, id, workspace);
    }
  }, [refreshSessions, newSession]);
  /** 归档必问（§3.3 硬闸：「归档任何会话前必问」，与权限档无关）；取消归档不问。
   *  在跑的会话照样能归档（可逆），但确认卡要前置「本轮继续在后台跑」——不把运行藏起来。 */
  const requestArchiveSession = useCallback((s: WorkspaceSession, archived: boolean) => {
    if (!archived) { void doArchiveSession(s.id, false, s.workspace); return; }
    setArchiveConfirm(runStore.isRunning(runKey(s.workspace, s.id)) ? { ...s, running: true } : s);
  }, [doArchiveSession, runStore, setArchiveConfirm]);
  // §6.3 删除会话：必问（不可撤销）→ 真删；删的是当前会话 ⇒ 回 settings.currentSession 指定的最近一个（core 已回退），无则回主页。
  // 运行中的会话：确认卡先说「停止并删除」，执行时先取消本轮——核心对在跑会话有硬闸（会话正在运行，
  // 先停止再删除），取消到锁释放是异步的，锁错误只在预算内重试，不把一次「还在退场」报成删除失败。
  const requestDeleteSession = useCallback((s: WorkspaceSession) => {
    setDeleteConfirm(runStore.isRunning(runKey(s.workspace, s.id)) ? { ...s, running: true } : s);
  }, [setDeleteConfirm, runStore]);
  const doDeleteSession = useCallback(async (id: string, target?: WorkspaceSession) => {
    const workspace = target?.workspace ?? (activeIdRef.current === id ? activeWorkspaceRef.current : null);
    const key = runKey(workspace, id);
    const endSessionDelete = (sessionId: string): Promise<SessionDeleteResult> =>
      window.agent.deleteSession(sessionId, workspace ?? undefined);
    let wasRunning = runStore.isRunning(key);
    if (wasRunning && !(await stopRunForDelete(id, workspace))) {
      runStore.finish(key, null, "stalled"); // 主进程没有活动 run：陈旧旗先摘，不把「已停」当事实
      wasRunning = false;
    }
    try {
      // 只有本窗口确实发起过停止才等锁释放；没停就忙 = 别的进程在跑，立即如实报错。
      const res = wasRunning ? await deleteSessionWaitingForRun(endSessionDelete, id) : await endSessionDelete(id);
      runStore.finish(key, null, "stalled");
      if (activeIdRef.current === id && activeWorkspaceRef.current === workspace) {
        const next = res.currentSession === null ? undefined : findSessionByRef(sessions, res.currentSession, workspace ?? undefined);
        if (next === undefined || next.id === id) newSession();
        else openSession(next.id, next.workspace);
      }
      void refreshSessions();
    } catch (err) {
      setLastError(`删除失败：${err instanceof Error ? err.message : String(err)}`, id, workspace);
    }
  }, [activeIdRef, activeWorkspaceRef, openSession, newSession, refreshSessions, runStore, sessions, setLastError]);

  return {
    newSession,
    newSessionRef,
    cycleSession,
    cycleSessionOrToast,
    closeSessionToHome,
    renameSessionById,
    pinSessionById,
    forkSessionFromMenu,
    openSessionInCli,
    sessionWorktreeOp,
    doArchiveSession,
    requestArchiveSession,
    requestDeleteSession,
    doDeleteSession,
  };
}
