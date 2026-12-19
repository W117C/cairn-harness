// 侧栏 props 契约（拆分自 Sidebar.tsx，给行数帽腾出空间；Sidebar.tsx 原样再导出保旧引用面）。
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import type { WorkspaceSession } from "../sessions-view";

export interface SidebarProps {
  navigation?: import("./AppRail").AppRailProps;
  /** listProjects 的派生行：missing = 盘点时目录不在场（不写回 registry）。 */
  projects: (ProjectRecord & { missing?: boolean })[];
  sessions: WorkspaceSession[];
  activeId: string | null;
  /** 当前新任务归属工作区（项目路径）；null＝host 缺省。 */
  activeWorkspace: string | null;
  running: ReadonlySet<string>;
  /** 等门会话（ask 的 sessionId 映射；App 维护——只含本进程可见态）。 */
  waitingIds: ReadonlySet<string>;
  /** 有未发送草稿的会话（2026-10-18）；缺省 = 不画标记。
   *  集合里是草稿桶键（工作区引用键）；裸会话 id 只可能是升级前的旧桶，故留一条兜底匹配。 */
  draftIds?: ReadonlySet<string>;
  /** 本进程观察到的轮末结果（agent_status 终态记账）；重启归零是诚实行为。 */
  outcomes: ReadonlyMap<string, "ok" | "failed">;
  notice?: string | null;
  /** notice 的就地重试（项目注册表读失败时）；缺省不摆按钮。 */
  onRetryNotice?: () => void;
  /** 首屏会话清单仍在读（2026-10-18）：此前这段时间直接摆「还没有任务」——
   *  一句话同时在说「你什么都没有」和「我还没看完」，读起来像丢数据。 */
  loading?: boolean;
  /** 后台更新保留已有列表；忙碌期间禁用重试。 */
  refreshing?: boolean;
  /** 会话清单读取失败（2026-10-18）：与「空」分开，给重试入口，不把失败读成没有会话。 */
  loadError?: boolean;
  /** 失败原句（含损坏文件的路径与出路）：有就上屏，重试解决不了时用户才知道要修什么。 */
  loadErrorDetail?: string | null;
  onRetryLoad?: () => void;
  /** 模型服务状态点：true=可用绿 / false=不可用红 / null=未检测灰。 */
  providerOk: boolean | null;
  /** 演示 provider：状态点写「演示模式」，不许冒充真实服务「服务正常」。 */
  providerDemo?: boolean;
  onOpen: (id: string, workspace?: string) => void;
  /** ⌘/Ctrl+点击会话行：右侧只读预览（不切主体会话）。 */
  onPreviewSession?: (s: WorkspaceSession) => void;
  onNewTask: () => void;
  onOpenPalette: () => void;
  onSwitchWorkspace: (path: string) => void;
  onAddProject: (path: string) => Promise<void>;
  onCloneProject: (url: string, parentDir: string) => Promise<void>;
  onOpenNewProjectDialog: () => void;
  /** 改名 / 改默认位置合并走一次 upsert（App 侧 addProject 同路径更新语义）。 */
  onUpdateProject: (p: ProjectRecord, patch: { name?: string; defaultLocation?: string }) => Promise<void>;
  /** v36：目录移动/改名后按同一条记录重新定位（保住 id 与会话归属）。 */
  onRelocateProject: (p: ProjectRecord, nextPath: string) => Promise<void>;
  onRemoveProject: (p: ProjectRecord) => Promise<void>;
  onRevealProject: (p: ProjectRecord) => void;
  onRenameSession?: (id: string, name: string) => Promise<void>;
  onPinSession?: (id: string, pinned: boolean) => Promise<void>;
  onArchiveSession?: (s: WorkspaceSession, archived: boolean) => void;
  onOpenInCliSession?: (s: WorkspaceSession) => void;
  /** 把会话归到某个项目 / 取消归属（null = 取消）。归属要**看得见**（行上的标签），
   *  否则用户改完什么都不知道——那是「算出来不接」那一族。 */
  onAssignSessionProject?: (sessionId: string, projectId: string | null) => void;
  /** §3.7 · G4：丢弃由 App 侧先弹确认卡（未提交改动会消失）。 */
  onSessionWorktree?: (kind: "create" | "merge" | "discard", s: WorkspaceSession) => void;
  onDeleteSession?: (s: WorkspaceSession) => void;
  onForkSession?: (s: WorkspaceSession) => void;
  /** 系统目录选择（「打开文件夹…」「选择克隆位置」「项目设置·更改」共用）。 */
  onPickDirectory: () => Promise<string | null>;
}
