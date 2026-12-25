import type { Dispatch,MutableRefObject,SetStateAction } from 'react';
// useEmptySurfaceEffects: extracted without changing event or callback behavior.
import { useEffect,useLayoutEffect,useRef } from "react";
import { shouldReduceMotion } from "./motion-pref";
import { buildQuickStarts,latestSessionTitle,type QuickStartInput } from "../quick-starts";
import type { WorkspaceSession } from "../sessions-view";
interface EmptySurface {
  quickStarts: string[];
  branch: string | null;
  isGitRepo?: boolean;
}
const NULL_QUICK_INPUT: QuickStartInput = {
  git: null,
  hasPackageJson: false,
  scripts: [],
  readmeExists: false,
  lastSessionTitle: null,
};

interface EmptySurfaceEffectsDeps {
  showEmpty: boolean;
  activeWorkspace: string | null;
  setEmptyData: Dispatch<SetStateAction<EmptySurface | null>>;
  emptyCache: MutableRefObject<Map<string, EmptySurface>>;
  sessionsLoaded: boolean;
  sessions: readonly WorkspaceSession[];
  composerZoneRef: MutableRefObject<HTMLDivElement | null>;
  prevEmptyRect: MutableRefObject<DOMRect | null>;
}

export function useEmptySurfaceEffects(deps: EmptySurfaceEffectsDeps) {
  const { showEmpty, activeWorkspace, setEmptyData, emptyCache, sessionsLoaded, sessions, composerZoneRef, prevEmptyRect } = deps;
  const cachedRevRef = useRef(new Map<string, string>());
  const sessionsRev = sessions.map((s) => `${s.id}:${String(s.mtimeMs)}:${s.title ?? ""}`).join("|");
  // P2-1/P2-5 空屏建议装配：进入空屏（挂载 / 切项目 / ⌘N）时并发三查——
  // gitStatus（分支 + 未提交计数）/ 根目录清单（README 在场）/ package.json（test script）。
  // 失败项按 null 处理（纯函数回退自动补齐）；结果按项目路径缓存（同项目来回切不重打 IPC）。
  // 等会话清单读过一轮再装配：「继续上次」的原料是最近会话标题，抢跑会把它漏掉。
  useEffect(() => {
    const ws = activeWorkspace;
    if (!showEmpty) {
      // 离开空屏后最近活动会变；旧建议不能一直留在缓存里。
      emptyCache.current.clear();
      cachedRevRef.current.clear();
      setEmptyData(null);
      if (!ws) return;
      let current = true;
      void window.agent.gitStatus(ws).then(result => {
        if (!current) return;
        setEmptyData(result.ok ? { branch: result.branch, isGitRepo: true, quickStarts: [] } : { branch: null, isGitRepo: false, quickStarts: [] });
      }).catch(() => undefined);
      return () => { current = false; };
    }
    const recentTitle = sessionsLoaded ? latestSessionTitle(sessions, null) : null;
    if (ws === null) {
      setEmptyData({ quickStarts: buildQuickStarts({ ...NULL_QUICK_INPUT, lastSessionTitle: recentTitle }), branch: null, isGitRepo: false });
      return;
    }
    const cached = emptyCache.current.get(ws);
    if (cached !== undefined && cachedRevRef.current.get(ws) === sessionsRev) { setEmptyData(cached); return; }
    setEmptyData(null);
    if (!sessionsLoaded) return;
    let alive = true;
    void (async () => {
      let git: Awaited<ReturnType<typeof window.agent.gitStatus>> | null = null;
      let list: Awaited<ReturnType<typeof window.agent.workspaceListDir>> | null = null;
      let pkg: Awaited<ReturnType<typeof window.agent.workspaceReadText>> | null = null;
      // 选作品后窗口上下文还在路上：列目录失败就再问几次，不把「还没接上」缓存成空建议。
      for (let attempt = 0; attempt < 12; attempt += 1) {
        if (!alive) return;
        [git, list, pkg] = await Promise.all([
          window.agent.gitStatus(ws).catch(() => null),
          window.agent.workspaceListDir("").catch(() => null),
          window.agent.workspaceReadText("package.json").catch(() => null),
        ]);
        if (list !== null && list.ok) break;
        await new Promise<void>((resolve) => { window.setTimeout(resolve, 50); });
      }
      if (!alive) return;
      const scripts = ((): readonly string[] => {
        if (pkg === null || !pkg.ok) return [];
        try {
          const parsed = JSON.parse(pkg.text) as { scripts?: Record<string, unknown> };
          return parsed.scripts !== null && typeof parsed.scripts === "object" ? Object.keys(parsed.scripts) : [];
        } catch {
          return []; // 解析失败 = 无 scripts（计划判据）
        }
      })();
      const readmeExists = list !== null && list.ok && list.entries.some((en) => /^readme(\.|$)/i.test(en.name));
      const lastTitle = latestSessionTitle(sessions, ws) ?? recentTitle;
      const surface: EmptySurface = {
        quickStarts: buildQuickStarts({
          git: git === null ? null : git.ok ? { ok: true, branch: git.branch, dirtyFiles: git.dirtyFiles } : { ok: false },
          hasPackageJson: pkg !== null && pkg.ok,
          scripts,
          readmeExists,
          lastSessionTitle: lastTitle,
        }),
        branch: git !== null && git.ok ? git.branch : null,
        isGitRepo: git !== null && git.ok,
      };
      if (list !== null && list.ok) {
        emptyCache.current.set(ws, surface);
        cachedRevRef.current.set(ws, sessionsRev);
      }
      setEmptyData(surface);
    })();
    return () => { alive = false; };
  }, [showEmpty, activeWorkspace, sessionsLoaded, sessionsRev]);

  // 下沉动画（FLIP）：空屏期间持续记录输入区位置——这就是转场时的「前一帧」。
  useLayoutEffect(() => {
    if (!showEmpty) return;
    const el = composerZoneRef.current;
    if (el !== null) prevEmptyRect.current = el.getBoundingClientRect();
  });

  // 空屏 → 对话态：从旧位补 200ms 下沉（transform + opacity）；reduced-motion 直接落位。
  useLayoutEffect(() => {
    if (showEmpty) return;
    const el = composerZoneRef.current;
    const prev = prevEmptyRect.current;
    if (el === null || prev === null) return;
    prevEmptyRect.current = null; // 只在「空屏 → 对话」这一步动画一次
    if (shouldReduceMotion()) return;
    const next = el.getBoundingClientRect();
    const dy = prev.top - next.top;
    if (Math.abs(dy) < 8) return;
    el.animate(
      [
        { transform: `translateY(${String(dy)}px)`, opacity: 0.6 },
        { transform: "translateY(0px)", opacity: 1 },
      ],
      { duration: 200, easing: "ease-out" },
    );
  }, [showEmpty]);


  return {  };
}
