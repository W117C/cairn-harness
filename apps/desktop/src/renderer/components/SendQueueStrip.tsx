// v2.17 运行中可沟通：排队条（挂在 ComposerCard 上沿）。
// 只做展示与转发——队列状态在 App（按会话），语义在 send-queue.ts；本组件只有「正在编辑哪条」的局部态。
// 2026-11-04 业主截图形制重排：每行 = 抓手 | 正文（单行省略）+ 附件文件名行 | [↑ 立即] 胶囊 +
// 编辑(铅笔) + 移出(垃圾桶)；上移/下移退到悬停显现（默认观感与截图一致，重排能力不丢）；
// 头部只在「异常 / 等待恢复」时在场——正常排队时输入框那句「继续输入以排队后续修改」就是状态说明。
import { useEffect, useRef, useState } from "react";
import type { QueuedSend } from "../send-queue";
import { useStrings } from "../state/locale";
import { ArrowUp, ChevronDown, ChevronUp, GripVertical, Pencil, Trash2 } from "lucide-react";

const basenameOf = (path: string): string => path.split("/").filter(Boolean).pop() ?? path;

export function SendQueueStrip(props: {
  items: readonly QueuedSend[];
  /** 运行中才有「打断并发送」（不运行时队列自行出队，没有可打断的对象）。 */
  running: boolean;
  /** 「立即」的可用面：运行中恒可；不运行 = 与「继续发送」同一套门（读取完成/无待决卡）。
   *  缺席 = 不可用（旧调用面逐字不变）。 */
  sendNowEnabled?: boolean;
  /** 缓存可查看，但读取未完成前不能改写或派发。 */
  disabled?: boolean;
  saving?: boolean;
  saveFailed?: boolean;
  onRetrySave?: () => void;
  onInterruptSend: (index: number) => void;
  onRemove: (index: number) => void;
  /** 改一条排队消息的正文；缺席 = 不提供编辑入口（旧用法字节不变）。 */
  onEdit?: (index: number, text: string) => void;
  /** 上/下移一条；缺席 = 不提供排序入口。 */
  onMove?: (index: number, delta: -1 | 1) => void;
  /** 重启恢复入口：不运行时显式继续发送队列头；缺省 = 不显示入口。 */
  onResume?: () => void;
  /** 队列被整条移除后的焦点落点（通常交给输入框）：行内操作把焦点所在控件卸载时，
   *  焦点不能掉回 body。缺省 = 不搬（旧调用面字节不变）。 */
  onFocusFallback?: () => void;
}) {
  // 按 id 记正在编辑的那条（队列可能在编辑期间被移出/重排；index 会漂）。
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  // 键盘收尾后主动 blur 会在真实窗口里再补一个 blur 事件；跳过它，避免同一次编辑提交两遍。
  const skipBlurRef = useRef(false);
  // 行内焦点收尾：记住最后聚焦的行 / 编辑收尾要回到的那条（都按 id，重排不漂）。
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const activeRowRef = useRef(0);
  const prevCountRef = useRef(props.items.length);
  const editReturnId = useRef<number | null>(null);
  useEffect(() => {
    const prev = prevCountRef.current;
    prevCountRef.current = props.items.length;
    if (props.items.length >= prev) return;
    // 只在焦点确实丢了（body）时补位：鼠标点了别处时不抢。
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    const rows = rowsRef.current?.querySelectorAll<HTMLElement>(".queue-item") ?? [];
    const row = rows[Math.min(activeRowRef.current, rows.length - 1)];
    const target = row?.querySelector<HTMLElement>(".q-actions button:not([disabled])") ?? null;
    if (target !== null) target.focus();
    else props.onFocusFallback?.();
  }, [props.items.length, props.onFocusFallback]);
  useEffect(() => {
    if (editingId !== null) return;
    const id = editReturnId.current;
    if (id === null) return;
    editReturnId.current = null;
    const row = rowsRef.current?.querySelector<HTMLElement>(`.queue-item[data-queue-id="${String(id)}"]`) ?? null;
    const target = row?.querySelector<HTMLElement>(".q-edit-btn, .q-actions button:not([disabled])") ?? null;
    if (target !== null) target.focus();
    else props.onFocusFallback?.();
  }, [editingId, props.onFocusFallback]);
  // useStrings 必须在提前 return 之前调用（React 钩子序；探针抓过 #310 渲染崩溃）。
  const strings = useStrings();
  if (props.items.length === 0 && !props.saving && !props.saveFailed) return null;
  const commit = (id: number): void => {
    if (props.disabled) return;
    const index = props.items.findIndex((item) => item.id === id);
    const text = draft.trim();
    if (index >= 0 && text !== "") props.onEdit?.(index, text);
  };
  // Enter/Esc 直接收尾，不把「能不能关掉」押在 blur 上：窗口未获焦时 blur 不派发
  // focusout（离屏实例实测），只靠 onBlur 会让编辑框关不掉。
  const finish = (id: number, apply: boolean): void => {
    skipBlurRef.current = true;
    editReturnId.current = id;
    setEditingId(null);
    if (apply) commit(id);
  };
  const sendNow = props.sendNowEnabled ?? false;
  // 头部只在异常/等待恢复时在场；正常排队（运行中）不摆——placeholder 已说明状态。
  const showHeader = props.saving === true || props.saveFailed === true || !props.running;
  const stateLabel = props.saving
    ? strings.composer.queueSaving
    : props.saveFailed
      ? strings.composer.queueUnsaved
      : props.disabled
        ? strings.composer.queueUnreadable
        : props.running
          ? strings.composer.queueAuto
          : strings.composer.queueWaiting;
  return (
    <div
      className="queue-strip"
      data-cds="ChatComposerQueuedMessages"
      role="list"
      aria-label={strings.composer.pendingQueueAria}
      {...(props.disabled || props.saving === true || props.saveFailed === true ? { title: stateLabel } : {})}
    >
      {showHeader && (
        <span className="queue-head">
          <span className="queue-title">{strings.composer.queueHeadLabel}</span>
          <span className="queue-state">{stateLabel}</span>
          {(props.saving || props.saveFailed) && <span className="sr-only" role="status">{stateLabel}</span>}
          {props.saveFailed && props.onRetrySave !== undefined && (
            <button className="btn-ghost queue-retry" disabled={props.disabled} onClick={props.onRetrySave}>{strings.composer.queueRetrySave}</button>
          )}
          {!props.running && props.onResume !== undefined && (
            <button className="btn-ghost queue-resume" aria-label={strings.composer.queueResumeAria} disabled={props.disabled} onClick={props.onResume}>
              {strings.composer.queueResume}
            </button>
          )}
        </span>
      )}
      <div className="queue-items" ref={rowsRef}>
      {props.items.map((item, index) => {
        const names = item.attachments.map((a) => basenameOf(a.path));
        return (
        <div
          className="queue-item"
          role="listitem"
          key={item.id}
          data-queue-id={item.id}
          onFocus={() => { activeRowRef.current = index; }}
        >
          <span className="q-grip" aria-hidden="true"><GripVertical size={12} /></span>
          <div className="q-main">
            {editingId === item.id ? (
              <input
                className="q-edit"
                data-esc-owns="true"
                aria-label={strings.composer.queueEditInputAria.replace("{text}", item.text)}
                value={draft}
                disabled={props.disabled}
                autoFocus
                onFocus={(e) => { e.currentTarget.select(); }}
                onChange={(e) => { setDraft(e.target.value); }}
                onKeyDown={(e) => {
                  // 全局 Esc 是「智慧停止本轮」：编辑排队项时它只该取消这次编辑，不许停跑。
                  if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); finish(item.id, true); e.currentTarget.blur(); }
                  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(item.id, false); e.currentTarget.blur(); }
                }}
                onBlur={(e) => {
                  if (skipBlurRef.current) { skipBlurRef.current = false; return; }
                  if (editingId !== null) {
                    // 焦点有明确去处（点了另一个控件）就让它去；掉回 body 才补回本行。
                    if (e.relatedTarget === null) editReturnId.current = editingId;
                    setEditingId(null); commit(editingId);
                  }
                }}
              />
            ) : (
              <span className="q-text" title={item.text}>{item.text}</span>
            )}
            {item.attachments.length > 0 && (
              <span
                className="q-sub"
                title={names.join("\n")}
              >{names.length === 1 ? names[0] : strings.composer.queueAttachmentsMore.replace("{first}", names[0] ?? "").replace("{n}", String(names.length))}</span>
            )}
          </div>
          <div className="q-actions">
          {props.onMove !== undefined && (
            <>
              <button
                className="btn-ghost q-order"
                aria-label={strings.composer.queueMoveUpAria.replace("{text}", item.text)}
                title={strings.composer.queueMoveUp}
                disabled={props.disabled || index === 0}
                onClick={() => { props.onMove?.(index, -1); }}
              ><ChevronUp size={11} /></button>
              <button
                className="btn-ghost q-order"
                aria-label={strings.composer.queueMoveDownAria.replace("{text}", item.text)}
                title={strings.composer.queueMoveDown}
                disabled={props.disabled || index === props.items.length - 1}
                onClick={() => { props.onMove?.(index, 1); }}
              ><ChevronDown size={11} /></button>
            </>
          )}
          {props.onEdit !== undefined && editingId !== item.id && (
            <button
              className="btn-ghost q-edit-btn"
              aria-label={strings.composer.queueEditAria.replace("{text}", item.text)}
              title={strings.composer.queueEditTitle}
              disabled={props.disabled}
              onClick={() => { skipBlurRef.current = false; setDraft(item.text); setEditingId(item.id); }}
            ><Pencil size={12} /></button>
          )}
          <button
            className="q-sendnow"
            disabled={!sendNow || props.disabled === true}
            aria-label={strings.composer.queueSendNowAria.replace("{text}", item.text)}
            title={props.running ? strings.composer.queueSendNowRunning : strings.composer.queueSendNowTitle}
            onClick={() => { props.onInterruptSend(index); }}
          ><ArrowUp size={12} aria-hidden="true" /><span>{strings.composer.queueSendNow}</span></button>
          <button
            className="btn-ghost"
            aria-label={strings.composer.queueRemoveAria.replace("{text}", item.text)}
            disabled={props.disabled}
            onClick={() => { props.onRemove(index); }}
          ><Trash2 size={12} /></button>
          </div>
        </div>
        );
      })}
      </div>
    </div>
  );
}
