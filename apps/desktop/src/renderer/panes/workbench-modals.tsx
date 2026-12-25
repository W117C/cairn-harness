import { lazy, Suspense } from "react";
import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import { FolderPlus, X } from "lucide-react";
import type { PermissionMode, ProjectRecord } from "../../../../../src/main/ipc-protocol";
import type { TextSizeSetting, UiSizeSetting } from "../../../../../src/main/settings";
import type { AppDestination, SectionId } from "../app-controls";
import type { PaletteAction } from "../components/CommandPalette";
import { ModalSurface } from "../components/ModalSurface";
import { NewProjectDialog } from "../components/NewProjectDialog";
import { Onboarding } from "../components/Onboarding";
import { MODE_LABEL } from "../components/PermissionMenu";
import { SessionLogDialog } from "../components/SessionLogDialog";
import type { PaneKind } from "../components/panes";
import type { DeleteConfirmTarget, SessionConfirmTarget, WorkspaceSession } from "../sessions-view";
import { SHORTCUT_GROUPS } from "../shortcuts";
import type { SlashSkill } from "../slash";
import type { RevertTurnTarget } from "../state/message-actions";
import type { PermissionConfirmApi } from "../state/use-permission-confirm";
import { STR } from "../strings";
import { type ThemePref } from "../theme";
import { toast } from "../toast";
import { ConfirmScrims } from "./ConfirmScrims";

const CommandPalette = lazy(() => import("../components/CommandPalette").then((m) => ({ default: m.CommandPalette })));
const SettingsPanel = lazy(() => import("../components/SettingsPanel").then((m) => ({ default: m.SettingsPanel })));

export interface WorkbenchModalsProps {
  viewToast: string | null;
  cheatOpen: boolean;
  closeCheat: () => void;
  revertConfirm: RevertTurnTarget | null;
  setRevertConfirm: Dispatch<SetStateAction<RevertTurnTarget | null>>;
  doRevertTurn: (target: RevertTurnTarget) => void;
  projectRemoveConfirm: ProjectRecord | null;
  setProjectRemoveConfirm: Dispatch<SetStateAction<ProjectRecord | null>>;
  doRemoveProject: (p: ProjectRecord) => Promise<void>;
  archiveConfirm: SessionConfirmTarget | null;
  setArchiveConfirm: Dispatch<SetStateAction<SessionConfirmTarget | null>>;
  doArchiveSession: (id: string, archived: boolean) => Promise<void>;
  deleteConfirm: DeleteConfirmTarget | null;
  setDeleteConfirm: Dispatch<SetStateAction<DeleteConfirmTarget | null>>;
  doDeleteSession: (id: string, target?: WorkspaceSession) => Promise<void>;
  wtDiscard: WorkspaceSession | null;
  setWtDiscard: Dispatch<SetStateAction<WorkspaceSession | null>>;
  sessionWorktreeOp: (kind: "create" | "merge" | "discard", s: WorkspaceSession) => Promise<void>;
  permissionGuard: PermissionConfirmApi;
  paletteOpen: boolean;
  setPaletteOpen: Dispatch<SetStateAction<boolean>>;
  activeWorkspace: string | null;
  focusComposer: () => void;
  sessions: WorkspaceSession[];
  projects: ProjectRecord[];
  openSession: (id: string, workspace?: string | undefined) => void;
  setActiveWorkspace: Dispatch<SetStateAction<string | null>>;
  activeWorkspaceRef: MutableRefObject<string | null>;
  touchWorkspace: (path: string | null) => void;
  newSession: () => void;
  setSettingsSection: Dispatch<SetStateAction<SectionId | undefined>>;
  setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  openDestination: (destination: AppDestination) => void;
  openPane: (kind: PaneKind) => void;
  setFileTarget: Dispatch<SetStateAction<{ path: string; seq: number } | null>>;
  handlePaletteAction: (action: PaletteAction) => void;
  skills: readonly SlashSkill[];
  commands?: readonly SlashSkill[];
  injectText: (text: string) => void;
  activeId: string | null;
  startBarRename: () => boolean;
  requestArchiveSession: (s: WorkspaceSession, archived: boolean) => void;
  requestDeleteSession: (s: WorkspaceSession) => void;
  logTarget: string | null;
  setLogTarget: Dispatch<SetStateAction<string | null>>;
  settingsOpen: boolean;
  onboarded: boolean | null;
  finishOnboarding: (mode: PermissionMode) => Promise<void>;
  settingsSection: SectionId | undefined;
  refreshProviderInfo: () => Promise<void>;
  refreshProviderKeys: () => Promise<void>;
  mode: PermissionMode;
  setMode: Dispatch<SetStateAction<PermissionMode>>;
  setLastNotice: (message: string, sessionId?: string | undefined) => void;
  setThemePref: Dispatch<SetStateAction<ThemePref>>;
  setTextSize: Dispatch<SetStateAction<TextSizeSetting>>;
  setUiSize: Dispatch<SetStateAction<UiSizeSetting>>;
  setCtrlTabCycle: Dispatch<SetStateAction<boolean>>;
  dragOverApp: boolean;
  newProjectOpen: boolean;
  setNewProjectOpen: Dispatch<SetStateAction<boolean>>;
  templates: { id: string; name: string; description: string; runKind: "static" | "vite"; }[];
  handleCreateFromDialog: (input: { name: string; templateId: string; parentDir?: string | undefined; }) => Promise<void>;
}

export function WorkbenchModals(props: WorkbenchModalsProps): React.JSX.Element {
  const {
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
    setWtDiscard,
    sessionWorktreeOp,
    permissionGuard,
    paletteOpen,
    setPaletteOpen,
    activeWorkspace,
    focusComposer,
    sessions,
    projects,
    openSession,
    setActiveWorkspace,
    activeWorkspaceRef,
    touchWorkspace,
    newSession,
    setSettingsSection,
    setSettingsOpen,
    openDestination,
    openPane,
    setFileTarget,
    handlePaletteAction,
    skills,
    commands,
    injectText,
    activeId,
    startBarRename,
    requestArchiveSession,
    requestDeleteSession,
    logTarget,
    setLogTarget,
    settingsOpen,
    onboarded,
    finishOnboarding,
    settingsSection,
    refreshProviderInfo,
    refreshProviderKeys,
    mode,
    setMode,
    setLastNotice,
    setThemePref,
    setTextSize,
    setUiSize,
    setCtrlTabCycle,
    dragOverApp,
    newProjectOpen,
    setNewProjectOpen,
    templates,
    handleCreateFromDialog,
  } = props;

  return (
    <>
      {viewToast !== null && (
        <div className="view-toast" role="status">{viewToast}</div>
      )}
      {cheatOpen && (
        <ModalSurface className="sheet-scrim" label="快捷键速查" onClose={closeCheat} onClick={closeCheat}>
          <div className="sheet" onClick={(e) => { e.stopPropagation(); }}>
            <div className="sheet-head">
              <span className="sheet-title">快捷键</span>
              <button className="iconbtn sm" aria-label="关闭速查表" onClick={closeCheat}><X size={13} /></button>
            </div>
            <div className="sheet-body">
              {SHORTCUT_GROUPS.map((g) => (
                <div key={g.title} className="sheet-group">
                  <div className="sheet-group-title">{g.title}</div>
                  {g.rows.map((r) => (
                    <div key={r.keys} className="sheet-row">
                      <span className="sheet-keys">{r.keys}</span>
                      <span className="sheet-what">{r.what}</span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </ModalSurface>
      )}
      <ConfirmScrims
        revertConfirm={revertConfirm}
        setRevertConfirm={setRevertConfirm}
        doRevertTurn={doRevertTurn}
        projectRemoveConfirm={projectRemoveConfirm}
        setProjectRemoveConfirm={setProjectRemoveConfirm}
        doRemoveProject={doRemoveProject}
        archiveConfirm={archiveConfirm}
        setArchiveConfirm={setArchiveConfirm}
        doArchiveSession={doArchiveSession}
        deleteConfirm={deleteConfirm}
        setDeleteConfirm={setDeleteConfirm}
        doDeleteSession={doDeleteSession}
        wtDiscard={wtDiscard}
        setWtDiscard={setWtDiscard}
        sessionWorktreeOp={sessionWorktreeOp}
        permissionGuard={permissionGuard}
      />
      {paletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette
            activeWorkspace={activeWorkspace}
            open
            onClose={() => { setPaletteOpen(false); focusComposer(); }}
            sessions={sessions}
            projects={projects.map((p) => ({ id: p.id, name: p.name, path: p.path }))}
            onOpenSession={(id, workspace) => { setPaletteOpen(false); openSession(id, workspace); }}
            onSwitchWorkspace={(path) => {
              setPaletteOpen(false);
              setActiveWorkspace(path);
              activeWorkspaceRef.current = path;
              touchWorkspace(path);
              newSession();
            }}
            onOpenSettings={(section) => { setPaletteOpen(false); setSettingsSection(section); setSettingsOpen(true); }}
            onOpenDestination={(next) => { setPaletteOpen(false); openDestination(next); }}
            onOpenFile={(path) => {
              setPaletteOpen(false);
              openPane("file");
              setFileTarget((prev) => ({ path, seq: (prev?.seq ?? 0) + 1 }));
              focusComposer();
            }}
            onAction={(action) => { setPaletteOpen(false); handlePaletteAction(action); }}
            skills={skills}
            {...(commands !== undefined ? { commands } : {})}
            onUseSkill={(invoke) => {
              setPaletteOpen(false);
              const trimmed = invoke.trim();
              injectText(`${trimmed.endsWith(" ") ? trimmed : trimmed + " "}`);
            }}
            activeSessionId={activeId}
            onSessionAction={(action, id) => {
              setPaletteOpen(false);
              const target = sessions.find((s) => s.id === id && s.workspace === activeWorkspace);
              if (target === undefined) { toast.error("会话已不存在"); return; }
              if (action === "rename") startBarRename();
              else if (action === "archive") requestArchiveSession(target, target.archived !== true);
              else requestDeleteSession(target);
            }}
          />
        </Suspense>
      )}
      {logTarget !== null && (
        <SessionLogDialog
          id={logTarget}
          title={sessions.find((s) => s.id === logTarget)?.title ?? logTarget}
          onClose={() => { setLogTarget(null); }}
        />
      )}
      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsPanel
            onClose={() => setSettingsOpen(false)}
            {...(settingsSection !== undefined ? { initialSection: settingsSection } : {})}
            onSettingsSaved={() => {
              void refreshProviderInfo();
              void refreshProviderKeys();
              void window.agent.getSettings().then((s) => {
                if (s.mode !== mode) {
                  const info = MODE_LABEL[s.mode];
                  setLastNotice(`权限档已切到「${info.label}」——${info.desc}`);
                }
                setMode(s.mode);
                setThemePref(s.theme);
                setTextSize(s.textSize);
                setUiSize(s.uiSize);
                setCtrlTabCycle(s.ctrlTabCycle);
              }).catch(() => undefined);
            }}
          />
        </Suspense>
      )}
      {dragOverApp && (
        <div className="drop-overlay" aria-hidden="true">
          <div className="drop-card">
            <FolderPlus size={18} />
            <span>{STR.drop.hintAddProject}</span>
          </div>
        </div>
      )}
      {newProjectOpen && (
        <NewProjectDialog
          templates={[...templates, { id: "blank", name: STR.newProject.blankName, description: STR.newProject.blankDesc }]}
          existingNames={projects.map((p) => p.name)}
          onClose={() => { setNewProjectOpen(false); }}
          onPickDirectory={() => window.agent.pickDirectory()}
          onCreate={handleCreateFromDialog}
        />
      )}
      {onboarded === false && <Onboarding onComplete={finishOnboarding} />}
    </>
  );
}
