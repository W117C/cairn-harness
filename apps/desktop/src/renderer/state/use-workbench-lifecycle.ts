import { useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { dismissedGoalKey, writeDismissedGoals } from "../goal-dismiss";
import { decideLastSessionRestore, parseLastSession, serializeLastSession, type LastSessionRef } from "../last-session";
import { findSessionByRef, type WorkspaceSession } from "../sessions-view";
import type { SlashSkill } from "../slash";
import { STR } from "../strings";
import { RUN_STALE_MS, type RunStore } from "./run-store";
import { parseRunKey, runKey } from "./session-identity";

export function useWorkbenchSkills(activeWorkspace: string | null, settingsOpen: boolean) {
  const [skills, setSkills] = useState<readonly SlashSkill[]>([]);
  // 斜杠菜单技能清单（2026-10-18）：工作区一变、或设置页关闭时刷新（信任决议就发生在设置里，
  // 不刷新的话菜单会一直标「待批准」）。设置打开期间不重复扫（省一次目录发现）。
  useEffect(() => {
    if (settingsOpen) return;
    let alive = true;
    void window.agent.listSkills(activeWorkspace ?? "").then((r) => {
      if (alive) setSkills([...r.skills, ...r.commands]);
    }).catch(() => {
      if (alive) setSkills([]);
    });
    return () => { alive = false; };
  }, [activeWorkspace, settingsOpen]);
  return skills;
}

interface StalledRunWatchdogDeps {
  runStore: RunStore;
  force: Dispatch<SetStateAction<number>>;
  activeIdRef: MutableRefObject<string | null>;
  activeWorkspaceRef: MutableRefObject<string | null>;
  setLastNotice: (message: string, sessionId?: string, workspace?: string | null) => void;
}

export function useStalledRunWatchdog({
  runStore, force, activeIdRef, activeWorkspaceRef, setLastNotice,
}: StalledRunWatchdogDeps) {
  // 运行看门狗（2026-12-07 第一批 b）：主进程的 run_finished 是正路，这条只兜「有 started 没 finished」
  // （进程崩、事件丢、窗口切走错过推送）。
  //
  // 判死之前先向主进程对账（2026-12-07 业主追补）：
  //   · main 说 running === true ⇒ 长工具/长测试「无输出」是正常形状（装依赖、跑全量套件时
  //     live 事件可以为零）——刷新活动时间，不判死（这条就是防误杀的闸）；
  //   · main 说 running === false ⇒ 终态事件丢了，本地收旗即可（主进程已释放，不需要 cancel）；
  //   · 对账请求失败（会话删了/主进程不可达）⇒ 调 runCancel 让主进程释放，再本地收旗。
  // 阈值 RUN_STALE_MS 只在「本地零活动」时触发，对账才是判死的第二道闸。
  useEffect(() => {
    let cancelled = false;
    const verify = async (key: string): Promise<void> => {
      const ref = parseRunKey(key);
      if (ref !== null) {
        try {
          const r = await window.agent.openSession(ref.sessionId, ref.workspace);
          if (cancelled) return;
          if (r.running === true) {
            // 主进程还在跑：这不是死，是「工具在跑、还没有新事件」。刷新活动时间，下个周期重新算。
            runStore.noteActivity(key);
            return;
          }
        } catch {
          if (cancelled) return;
          // 无法向主进程求证：让主进程释放（不在跑时它只回 {ok:false}），再本地收旗。
          await window.agent.runCancel(ref.sessionId, ref.workspace).catch(() => undefined);
          if (cancelled) return;
        }
      }
      runStore.finish(key, null, "stalled");
      force((n) => n + 1);
      const activeKey = activeIdRef.current === null ? null : runKey(activeWorkspaceRef.current, activeIdRef.current);
      if (key === activeKey) {
        setLastNotice(STR.errors.runStalled.replace("{n}", String(Math.round(RUN_STALE_MS / 60_000))), activeIdRef.current ?? undefined, activeWorkspaceRef.current);
      }
    };
    const timer = setInterval(() => {
      for (const key of runStore.staleKeys(Date.now(), RUN_STALE_MS)) void verify(key);
    }, 15_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [runStore, setLastNotice]);
}

export function useDismissedGoalMigration(
  sessions: WorkspaceSession[],
  setDismissedGoals: Dispatch<SetStateAction<Map<string, number>>>,
) {
  // 旧版按裸会话 id 落盘的已停目标隐藏记录：只在归属唯一时迁移到「工作区 + id」键。
  // 同名 id 还横跨多个根时宁可留着旧键（工作区已知的读取不会回退裸键），也不猜归属。
  useEffect(() => {
    setDismissedGoals((prev) => {
      let changed = false;
      const next = new Map(prev);
      for (const [key, at] of prev) {
        if (key.startsWith("[")) continue;
        const owners = sessions.filter((s) => s.id === key);
        if (owners.length !== 1) continue;
        const workspace = owners[0]!.workspace;
        if (workspace === "") continue;
        const qualified = dismissedGoalKey(workspace, key);
        if (!next.has(qualified)) next.set(qualified, at);
        next.delete(key);
        changed = true;
      }
      if (!changed) return prev;
      writeDismissedGoals(next);
      return next;
    });
  }, [sessions]);
}

interface LastSessionRestoreDeps {
  sessionsLoaded: boolean;
  sessions: WorkspaceSession[];
  sessionsRef: MutableRefObject<WorkspaceSession[]>;
  activeId: string | null;
  activeWorkspace: string | null;
  openSession: (id: string, workspace?: string) => void;
}

export function useLastSessionRestore({
  sessionsLoaded, sessions, sessionsRef, activeId, activeWorkspace, openSession,
}: LastSessionRestoreDeps) {
  // 重启回到上次的会话（2026-10-18）：桌面应用每次启动都落回空屏，等于把上下文丢了。
  // 规则：只记“最后一次真正打开过的会话”；用户主动按 ⌘N 回主页 = 清掉记录 ⇒ 重启也回主页。
  // 跨工作区**可以**恢复：桌面 listSessions 逐根扫描全部已注册工作区并带 workspace 字段，
  // 判据在 ./last-session（跨区不是拒绝条件；找不到才清键落主页）。
  const bootLastRef = useRef<LastSessionRef | null>((() => {
    try { return parseLastSession(window.localStorage.getItem("cairn.lastSession.v1")); } catch { return null; }
  })());
  const bootRestored = useRef(false);
  useEffect(() => {
    if (bootRestored.current || !sessionsLoaded) return;
    bootRestored.current = true;
    const decision = decideLastSessionRestore({
      last: bootLastRef.current,
      sessions,
      activeId,
    });
    if (decision.kind === "skip") return; // 用户抢在恢复前自己开了会话
    if (decision.kind === "restore") { openSession(decision.id, decision.workspace ?? undefined); return; }
    if (decision.kind === "keep") return; // 暂不可见/歧义：保留 key，下次启动再试
    try { window.localStorage.removeItem("cairn.lastSession.v1"); } catch { /* 存不下则忽略 */ }
  }, [sessionsLoaded, sessions, activeId, openSession]);
  useEffect(() => {
    if (!bootRestored.current) return;
    try {
      // 启动/恢复中 activeId 为空：不许在这里删 key（那会把「暂不可见」变成永久丢失）。
      // 用户主动回主页（⌘N / newSession）在 newSession 里显式清。
      if (activeId === null) return;
      // 会话 id 是分钟级时间戳，会跨项目撞名 ⇒ key 必须带 workspace，恢复时才不会开错转录。
      // 新会话可能还没进 sessions 清单：退回当前活动工作区（它就是这条会话的归属根）。
      const sessionWs = findSessionByRef(sessionsRef.current, activeId, activeWorkspace ?? undefined)?.workspace
        ?? activeWorkspace;
      window.localStorage.setItem(
        "cairn.lastSession.v1",
        serializeLastSession({ id: activeId, workspace: sessionWs ?? null }),
      );
    } catch { /* 存不下则本会话内生效 */ }
  }, [activeId, activeWorkspace, sessionsLoaded, sessions]);
}
