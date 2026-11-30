// P2 官方 Composer 的环境与 worktree 动作路由（纯函数、无 IO，可判卷）。
// 调用点在 WorkbenchView（回调用真实切换、worktree 操作与危险档确认）；
// 这里只定「哪条动作走哪条路」的裁决，不碰实现。
import type { ProjectRecord } from "../../../../../../src/main/ipc-protocol";
import type { WorkspaceSession } from "../../sessions-view";

/** Composer 环境行里「本机」哨兵：与 ProjectLauncher 的本地环境同义（activeWorkspace = null）。 */
export type ThisComputer = null;

export interface ComposerEnvironmentRoutes {
  /** 已登记项目：按真实切换语义走（内部处理重加、改名等情形）。 */
  pickProject: (project: ProjectRecord) => void;
  /** 「本机」：清工作区，回到无项目态（与首页同语义）。 */
  useThisComputer: () => void;
}

export type ComposerWorktreeAction = "create" | "merge" | "discard";

export interface ComposerWorktreeRoutes {
  /** discard 属破坏性动作：必须先过确认弹层（WorkbenchView 的 setWtDiscard）。 */
  confirm: (session: WorkspaceSession) => void;
  /** create 与 merge 直接执行。 */
  execute: (kind: ComposerWorktreeAction, session: WorkspaceSession) => void;
}

/** 环境选择裁决：null 代表本机，其余（类型收窄后必为真实项目）走 pickProject。 */
export function routeComposerEnvironment(
  project: ProjectRecord | ThisComputer,
  routes: ComposerEnvironmentRoutes,
): void {
  if (project === null) {
    routes.useThisComputer();
    return;
  }
  routes.pickProject(project);
}

/** worktree 裁决：破坏性动作先确认，create 与 merge 直跑；无会话时不动作。 */
export function routeComposerWorktreeAction(
  action: ComposerWorktreeAction,
  session: WorkspaceSession | null,
  routes: ComposerWorktreeRoutes,
): void {
  if (session === null) return;
  if (action !== "create" && action !== "merge") {
    routes.confirm(session);
    return;
  }
  routes.execute(action, session);
}
