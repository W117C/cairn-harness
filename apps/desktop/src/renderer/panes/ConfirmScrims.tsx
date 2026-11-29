// 面板层·五张确认闸（Phase 2 · 批 2.4）。
//
// 分层契约（见 src/renderer/LAYERING.md）：
//   · 本层**只吃 props、只吐事件**——不读全局状态、不自己取数据；
//   · 本层**不 import App.tsx**（I1）：否则 App → panes → App 成环，模块一热就循环解析。
//
// 五张闸同形（标题 + 后果说明 + 取消/确认），故合成一个组件：确认态由 props 给出，
// 事件由 props 给出（onConfirm/onClose），组件自己不含任何状态。
import type { ProjectRecord } from "../../../../../src/main/ipc-protocol";
import type { DeleteConfirmTarget, SessionConfirmTarget, WorkspaceSession } from "../sessions-view";
import type { RevertTurnTarget } from "../state/message-actions";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { permissionConfirmCopy } from "../components/PermissionMenu";
import type { PermissionConfirmApi } from "../state/use-permission-confirm";
import { ModalSurface } from "../components/ModalSurface";
import { useStrings } from "../state/locale";

export interface ConfirmScrimsProps {
  /** 回滚目标在打开确认卡时绑定。 */
  revertConfirm: RevertTurnTarget | null;
  setRevertConfirm: (v: RevertTurnTarget | null) => void;
  doRevertTurn: (target: RevertTurnTarget) => void;
  /** 移除项目确认。 */
  projectRemoveConfirm: ProjectRecord | null;
  setProjectRemoveConfirm: (v: ProjectRecord | null) => void;
  doRemoveProject: (p: ProjectRecord) => void;
  /** 归档必问闸。 */
  archiveConfirm: SessionConfirmTarget | null;
  setArchiveConfirm: (v: SessionConfirmTarget | null) => void;
  doArchiveSession: (id: string, archived: boolean, workspace?: string) => void;
  /** 删除会话闸（running = 请求确认时这条会话在跑，文案与按钮据此变化）。 */
  deleteConfirm: DeleteConfirmTarget | null;
  setDeleteConfirm: (v: DeleteConfirmTarget | null) => void;
  doDeleteSession: (id: string, target?: WorkspaceSession) => void;
  /** 丢弃隔离工作区闸。 */
  wtDiscard: WorkspaceSession | null;
  setWtDiscard: (v: WorkspaceSession | null) => void;
  sessionWorktreeOp: (kind: "create" | "merge" | "discard", s: WorkspaceSession) => void;
  /** 命令面板循环到危险权限档时的确认（服务层只给待确认态，不直接落盘）。 */
  permissionGuard: PermissionConfirmApi;
}

export function ConfirmScrims(props: ConfirmScrimsProps) {
  const STR = useStrings();
  const {
    revertConfirm, setRevertConfirm, doRevertTurn,
    projectRemoveConfirm, setProjectRemoveConfirm, doRemoveProject,
    archiveConfirm, setArchiveConfirm, doArchiveSession,
    deleteConfirm, setDeleteConfirm, doDeleteSession,
    wtDiscard, setWtDiscard, sessionWorktreeOp,
    permissionGuard,
  } = props;
  const permissionCopy = permissionGuard.permissionConfirm === null ? null : permissionConfirmCopy(permissionGuard.permissionConfirm);
  return (
    <>
      {permissionGuard.permissionConfirm !== null && permissionCopy !== null && (
        <ConfirmDialog
          title={permissionCopy.title}
          note={permissionCopy.desc}
          confirmLabel={STR.permissionMenu.confirmOk}
          danger
          onClose={() => permissionGuard.setPermissionConfirm(null)}
          onConfirm={() => { const m = permissionGuard.permissionConfirm; permissionGuard.setPermissionConfirm(null); if (m !== null) permissionGuard.apply(m); }}
        />
      )}
      {/* 回滚轮次 / 移除项目的确认卡（2026-10-17：原生 confirm → 产品自绘）。 */}
      {revertConfirm !== null && (
        <ConfirmDialog
          title={`还原第 ${String(revertConfirm.round)} 轮的改动？`}
          note={"本轮新建的文件会删除；本轮之后又被改过的文件不会动，会列进「需手动处理」。"}
          confirmLabel="还原"
          danger
          onClose={() => setRevertConfirm(null)}
          onConfirm={() => { setRevertConfirm(null); doRevertTurn(revertConfirm); }}
        />
      )}
      {projectRemoveConfirm !== null && (
        <ConfirmDialog
          title={STR.removeProject.title.replace("{name}", projectRemoveConfirm.name)}
          note={STR.removeProject.body}
          confirmLabel={STR.removeProject.confirm}
          danger
          onClose={() => setProjectRemoveConfirm(null)}
          onConfirm={() => { const p = projectRemoveConfirm; setProjectRemoveConfirm(null); void doRemoveProject(p); }}
        />
      )}
      {/* 归档必问闸（§3.3 硬闸：所有权限模式下都问；取消归档不问）。 */}
      {archiveConfirm !== null && (
        <ModalSurface className="confirm-scrim" label={STR.sessionConfirm.archiveAria} onClose={() => setArchiveConfirm(null)}>
          <div className="confirm-card">
            <div className="cc-title">{STR.sessionConfirm.archiveTitle.replace("{name}", archiveConfirm.title ?? archiveConfirm.id)}</div>
            <div className="cc-note">
              {STR.sessionConfirm.archiveNote}
              {archiveConfirm.running === true && <><br />{STR.sessionConfirm.archiveRunningNote}</>}
            </div>
            <div className="cc-actions">
              <button className="mini-btn" onClick={() => setArchiveConfirm(null)}>{STR.common.cancel}</button>
              <button
                className="mini-btn primary"
                onClick={() => {
                  const target = archiveConfirm;
                  setArchiveConfirm(null);
                  void doArchiveSession(target.id, true, target.workspace);
                }}
              >{STR.sessionConfirm.archive}</button>
            </div>
          </div>
        </ModalSurface>
      )}
      {/* 删除会话闸（§6.3 文案规范）：后果前置（删什么）+ 明示不可撤销 + 什么没被动（工作区文件）。 */}
      {deleteConfirm !== null && (
        <ModalSurface className="confirm-scrim" label={STR.sessionConfirm.deleteAria} onClose={() => setDeleteConfirm(null)}>
          <div className="confirm-card">
            <div className="cc-title">{STR.sessionConfirm.deleteTitle.replace("{name}", deleteConfirm.title ?? deleteConfirm.id)}</div>
            <div className="cc-note">
              {STR.sessionConfirm.deleteNote}<br />
              {STR.sessionConfirm.deleteFilesNote}
              {deleteConfirm.running === true && <><br />{STR.sessionConfirm.deleteRunningNote}</>}
            </div>
            <div className="cc-actions">
              <button className="mini-btn" onClick={() => setDeleteConfirm(null)}>{STR.common.cancel}</button>
              <button
                className="mini-btn danger"
                onClick={() => {
                  const target = deleteConfirm;
                  setDeleteConfirm(null);
                  void doDeleteSession(target.id, target);
                }}
              >{deleteConfirm.running === true ? STR.sessionConfirm.stopAndDelete : STR.sessionConfirm.delete}</button>
            </div>
          </div>
        </ModalSurface>
      )}
      {/* §3.7 · G4 丢弃隔离工作区闸：后果前置（哪棵树、会丢什么）+ 明示不可撤销。 */}
      {wtDiscard !== null && (
        <ModalSurface className="confirm-scrim" label={STR.sessionConfirm.discardAria} onClose={() => setWtDiscard(null)}>
          <div className="confirm-card">
            <div className="cc-title">{STR.sessionConfirm.discardTitle.replace("{name}", wtDiscard.title ?? wtDiscard.id)}</div>
            <div className="cc-note">
              {STR.sessionConfirm.discardNote}<br />
              {STR.sessionConfirm.discardMainNote}
            </div>
            <div className="cc-actions">
              <button className="mini-btn" onClick={() => setWtDiscard(null)}>{STR.common.cancel}</button>
              <button
                className="mini-btn danger"
                onClick={() => {
                  const target = wtDiscard;
                  setWtDiscard(null);
                  void sessionWorktreeOp("discard", target);
                }}
              >{STR.sessionConfirm.discard}</button>
            </div>
          </div>
        </ModalSurface>
      )}
    </>
  );
}
