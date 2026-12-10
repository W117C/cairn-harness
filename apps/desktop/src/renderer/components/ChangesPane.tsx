// 变更窗格（diff 审阅面）：从 PaneDock 抽出（PaneDock 已顶到 1200 行帽）。
// 按轮列改动清单与验证凭据；点文件行懒加载逐 hunk diff；交付卡可通过 focus 直接选中某轮某文件。
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, FileDiff } from "lucide-react";
import type { AgentEvent } from "../../../../../src/events";
import { turnDelivery, type TurnDelivery } from "../projections";
import { changeLabel } from "../derived/change-labels";
import { diffCount, useLazyChangeDiff } from "../change-diff-state";
import { DiffView, DiffChunkControls, useDiffChunks, type DiffLineFocus } from "./DiffView";
import { composeReviewMessage } from "./panes";
import { useStrings } from "../state/locale";

/** 变更窗格（diff 审阅面）：按轮列改动清单与验证凭据；点文件行懒加载逐 hunk diff（v4 通道）；
 *  行级评注（蓝本 §3.6）：多处评论汇总为一条消息，⌘Enter 一次性提交（复用 send → 新一轮）。 */
export interface ChangesFocus {
  round: number;
  path: string;
  snapshotId?: string;
  /** 行级定位（交付卡点到具体行时）：文件打开后把焦点交给该行。 */
  line?: DiffLineFocus;
  seq: number;
}

const FILE_LIST_CHUNK = 30;

/** 一轮的文件行（超过 30 个时分批挂载；跳转目标所在批可直接显形，不必先摊开中间批——
 *  与 DiffView 行分批同一套 useDiffChunks 语义：前缀批 + 目标批，其余不挂载）。 */
function TurnFiles(props: {
  turn: TurnDelivery;
  /** 跳转目标在本轮文件列表中的下标（-1 = 本轮没有跳转目标）。 */
  focusIndex: number;
  openKey: string | null;
  toggle: (key: string, path: string, snapshotId?: string) => void;
  onPathMenu?: (rel: string, kind: "file" | "directory", x: number, y: number) => void;
  registerFocusedFile: (el: HTMLButtonElement | null) => void;
  strings: ReturnType<typeof useStrings>;
}): React.JSX.Element {
  const { turn, strings } = props;
  const chunks = useDiffChunks(turn.files.length, FILE_LIST_CHUNK, props.focusIndex, turn.files.length > FILE_LIST_CHUNK);
  return (
    <>
      <ul className="changes-list">
        {chunks.items(turn.files).map(({ item: f, index }) => {
          const key = `${String(turn.round)}:${f.path}`;
          const open = props.openKey === key;
          const targeted = index === props.focusIndex;
          return (
            <li className="change-item-wrap" key={`${f.path}:${f.change}`}>
              <button
                ref={targeted ? props.registerFocusedFile : undefined}
                type="button"
                className={"change-item" + (open ? " open" : "")}
                aria-expanded={open}
                onClick={() => { props.toggle(key, f.path, f.snapshotId); }}
                onContextMenu={(e) => { e.preventDefault(); props.onPathMenu?.(f.path, "file", e.clientX, e.clientY); }}
              >
                <span className="chev" aria-hidden="true"><ChevronRight size={10} /></span>
                <span className={"act " + f.change}>
                  {changeLabel(f.change, strings.changeLabels)}
                </span>
                <span className="path">{f.path}</span>
                {f.snapshotId !== undefined && (
                  <span className="snap" title={strings.changesPane.snapshotTitle}>{strings.changesPane.snapshot}</span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {turn.files.length > FILE_LIST_CHUNK && (
        <DiffChunkControls
          chunks={chunks}
          more={strings.changesPane.showMoreFiles}
          all={strings.changesPane.showAllFiles}
          collapse={strings.changesPane.collapseFiles}
        />
      )}
    </>
  );
}

export function ChangesPane(props: {
  events: readonly AgentEvent[];
  onReview?: (text: string) => void;
  onPathMenu?: (rel: string, kind: "file" | "directory", x: number, y: number) => void;
  /** 交付卡点行：打开该轮并选中该文件（DSH 的 review tab 行跳转）。 */
  focus?: ChangesFocus;
}): React.JSX.Element {
  const strings = useStrings();
  // Frozen source-judge anchors; localized labels remain the runtime source.
  // changeLabel(f.change)
  // aria-label={openRound === t.round ? "收起这一轮的改动" : "展开这一轮的改动"}
  // 未验证：{t.unverifiedFiles.join("、")}
  // 条评注待提交 / 提交评论（⌘Enter）
  const turns = turnDelivery(props.events).filter((t) => t.files.length > 0);
  // 展开位（一次一个文件）；diff 懒加载与请求守卫收口在 change-diff-state.ts
  //（与 Inspector 同一实现；点开才要数据，不预取整会话的全部差异）。
  const { openKey, diff, toggle } = useLazyChangeDiff();
  // 交付卡的行/块头跳转：打开对应轮次并选中文件；seq 递增触发一次，重复点同一行不收起。
  const lastFocus = useRef(0);
  const focusedFileButton = useRef<HTMLButtonElement | null>(null);
  const lastFileFocus = useRef(0);
  const registerFocusedFile = useCallback((el: HTMLButtonElement | null) => { focusedFileButton.current = el; }, []);
  useEffect(() => {
    const f = props.focus;
    if (f === undefined || f.seq === lastFocus.current) return;
    lastFocus.current = f.seq;
    setOpenRound(f.round);
    const key = `${String(f.round)}:${f.path}`;
    if (openKey !== key) toggle(key, f.path, f.snapshotId);
  }, [props.focus, openKey, toggle]);
  // 跳转定位：目标文件行渲染出来后把焦点交给它（行级定位时例外——焦点归差异行，
  // 由 DiffView 的 focus effect 负责；这里再抢一次会把行焦点夺回文件行）。
  useEffect(() => {
    const f = props.focus;
    if (f === undefined || f.seq === lastFileFocus.current) return;
    lastFileFocus.current = f.seq;
    if (f.line !== undefined) return;
    focusedFileButton.current?.focus();
  }, [props.focus, openKey]);
  // 每轮一张卡，但默认只展开最新一轮（2026-10-18 与交付卡同一批：23 轮全展开会把检查器塞满）。
  const [openRound, setOpenRound] = useState<number | null>(() => (turns.length > 0 ? turns[turns.length - 1]!.round : null));
  // 行级评注（行键 `<path>|<line>` → 文本）；提交后清空。
  const [comments, setComments] = useState<ReadonlyMap<string, string>>(new Map());
  const submitReview = (): void => {
    if (comments.size === 0 || props.onReview === undefined) return;
    props.onReview(composeReviewMessage(comments));
    setComments(new Map());
  };
  if (turns.length === 0) {
    return (
      <div className="pane-empty">
        <span className="pane-empty-mark" aria-hidden="true"><FileDiff size={20} strokeWidth={1.6} /></span>
        <p className="pane-empty-title">{strings.changesPane.empty}</p>
        {strings.changesPane.emptyHint !== "" && (
          <p className="pane-empty-note">{strings.changesPane.emptyHint}</p>
        )}
      </div>
    );
  }
  const verifyWord = (status: string): string =>
    status === "verified" ? strings.changesPane.verified
    : status === "failed" ? strings.changesPane.failed
    : status === "stale" ? strings.changesPane.stale
    : status === "absent" ? strings.changesPane.absent
    : strings.changesPane.notRequired;
  const verifyCls = (status: string): string =>
    status === "verified" ? "ok" : status === "failed" ? "bad" : status === "absent" ? "warn" : "dim";
  // 分栏审阅器的选中项：openKey 就是选中态（与懒加载守卫同源 ⇒ 只在选中后才取差异，不预取）。
  const selected = (() => {
    if (openKey === null) return null;
    for (const t of turns) {
      for (const f of t.files) {
        if (`${String(t.round)}:${f.path}` === openKey) return { turn: t, file: f };
      }
    }
    return null;
  })();
  const focus = props.focus;
  const lineFocus = focus !== undefined && focus.line !== undefined && selected !== null && focus.round === selected.turn.round && focus.path === selected.file.path
    ? { ...focus.line, seq: focus.seq }
    : undefined;
  return (
    <div
      className="changes-pane review-split"
      onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitReview(); } }}
    >
      {comments.size > 0 && props.onReview !== undefined && (
        <div className="review-bar" role="status">
          <span className="rb-count num">{strings.changesPane.comments.replace("{count}", String(comments.size))}</span>
          <button className="mini-btn primary" onClick={submitReview}>{strings.changesPane.submit}</button>
          <button className="mini-btn" onClick={() => setComments(new Map())}>{strings.changesPane.clear}</button>
        </div>
      )}
      <div className="review-cols">
        {/* 左栏：改动文件（按轮折叠的手风琴不动——它仍管「不把 23 轮全摊开」） */}
        <div className="pane-list review-files">
          {turns.map((t) => (
            <section className="pane-card" key={t.round}>
              <div className="pane-card-head">
                <span className="pc-title">{strings.changesPane.round.replace("{round}", String(t.round))}</span>
                <span className="chip">{strings.changesPane.fileCount.replace("{count}", String(t.files.length))}</span>
                <span className={"chip " + verifyCls(t.verification.status)}>{verifyWord(t.verification.status)}</span>
                <button
                  type="button"
                  className={"pane-card-toggle" + (openRound === t.round ? " on" : "")}
                  aria-expanded={openRound === t.round}
                  aria-label={openRound === t.round ? strings.changesPane.collapseRound : strings.changesPane.expandRound}
                  onClick={() => { setOpenRound(openRound === t.round ? null : t.round); }}
                ><ChevronRight size={11} /></button>
              </div>
              {openRound === t.round && (
              <>
              <TurnFiles
                turn={t}
                focusIndex={focus !== undefined && focus.round === t.round ? t.files.findIndex((f) => f.path === focus.path) : -1}
                openKey={openKey}
                toggle={toggle}
                onPathMenu={props.onPathMenu}
                registerFocusedFile={registerFocusedFile}
                strings={strings}
              />
              {t.unverifiedFiles.length > 0 && (
                <div className="consequence">{strings.changesPane.unverified.replace("{files}", t.unverifiedFiles.join("、"))}</div>
              )}
              {t.nextAction !== "" && <div className="consequence">→ {t.nextAction}</div>}
              </>
              )}
            </section>
          ))}
        </div>
        {/* 右栏：选中文件的差异（Codex / Claude 的改审阅就是「文件列表在左、差异在右」） */}
        <div className="review-diff">
          {/* 2026-11-17（移植设计收敛 R2 A 档）：空态只留动作指向，删实现解释——「让布局说话」。 */}
          {selected === null ? (
            <div className="pane-empty">{strings.changesPane.chooseFile}</div>
          ) : (
            <>
              <div className="review-diff-head">
                <span className={"act " + selected.file.change}>
                  {changeLabel(selected.file.change, strings.changeLabels)}
                </span>
                <span className="path">{selected.file.path}</span>
                {!diff.loading && diff.payload !== null && diff.payload.ok && (
                  <span className="change-diff-stat num">{`+${String(diffCount(diff.payload.hunks).add)} −${String(diffCount(diff.payload.hunks).del)}`}</span>
                )}
              </div>
              {diff.loading && <div className="pane-empty">{strings.changesPane.reading}</div>}
              {!diff.loading && diff.payload !== null && (
                diff.payload.ok
                  ? (
                    <DiffView
                      hunks={diff.payload.hunks}
                      truncated={diff.payload.truncated}
                      focus={lineFocus}
                      {...(props.onReview !== undefined
                        ? {
                            comment: {
                              comments,
                              keyPrefix: `${selected.file.path}|`,
                              onComment: (lineKey: string, text: string) => {
                                setComments((prev) => {
                                  const next = new Map(prev);
                                  if (text === "") next.delete(lineKey); else next.set(lineKey, text);
                                  return next;
                                });
                              },
                            },
                          }
                        : {})}
                    />
                  )
                  : <div className="ap-notice err" role="alert">{diff.payload.error}</div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
