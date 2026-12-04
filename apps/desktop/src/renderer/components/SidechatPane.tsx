// Side chat 窗格（§3.3 / §7.1.3）：旁路对话——可读主线程全部上下文、**永不回写主会话**；
// 唯一写主会话的路径是用户显式「提升」(/promote)。
// 与蓝本的两处口径差异（如实标注，不装成蓝本同款）：
//   · 蓝本「不落盘、关掉即失」——Cairn 的旁路会话**有留档**（独立 JSONL，与主会话分开存放），
//     窗格脚注写明；这是能力上多出来的，不是少了。
//   · 模型解析走 core 的 sidechat 面（CAIRN_API_KEY→GLM / 演示脚本 / fail-closed）——不可用时
//     原文展示错误，不假装能答。
import { isCompositionEnter } from "../ime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MessageCirclePlus, Send, Square } from "lucide-react";
import type { SidechatPanelSnapshot } from "../../../../../src/main/ipc-protocol";

export function SidechatPane(props: { sessionId: string | null; workspace?: string | null }): React.JSX.Element {
  const [snap, setSnap] = useState<SidechatPanelSnapshot | null>(null);
  const [stateError, setStateError] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [askingTarget, setAskingTarget] = useState<{ id: string; parentSessionId?: string; workspace?: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [note, setNote] = useState("");
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const cancelRequested = useRef(false);

  // 旁路档案跟着父会话的**工作区**走：main 侧单例根是启动工作区，不带 workspace 会读写
  // 另一个项目的旁路内容（跨项目串数据）。
  const workspace = props.workspace ?? undefined;
  const viewKey = `${props.sessionId ?? ""}\0${workspace ?? ""}`;
  const viewKeyRef = useRef(viewKey);
  viewKeyRef.current = viewKey;
  const refreshSeq = useRef(0);

  const refresh = useCallback(() => {
    const key = viewKey;
    if (viewKeyRef.current !== key) return;
    const seq = ++refreshSeq.current;
    void window.agent.sidechatState(props.sessionId ?? undefined, workspace).then((s) => {
      if (viewKeyRef.current !== key || seq !== refreshSeq.current) return;
      setSnap(s);
      setStateError(null);
    }, (err: unknown) => {
      if (viewKeyRef.current !== key || seq !== refreshSeq.current) return;
      setStateError(err instanceof Error ? err.message : String(err));
    });
  }, [props.sessionId, workspace, viewKey]);
  useEffect(() => {
    setActive(null);
    setPicked(new Set());
    setNote("");
    setNotice(null);
    setDraft("");
    setSnap(null);
    setStateError(null);
    cancelRequested.current = false;
    refresh();
  }, [refresh]);

  // 第 1164 页：旁路会话列表/当前项按快照与选择记忆；输入与提示变化不重扫。
  const sessions = useMemo(() => snap?.sessions ?? [], [snap]);
  const current = useMemo(() => sessions.find((s) => s.id === active) ?? sessions[0] ?? null, [sessions, active]);
  const currentId = current?.id ?? null;
  useEffect(() => { bottomRef.current?.scrollIntoView({ block: "end" }); }, [current?.messages.length, busy]);

  const create = (): void => {
    if (props.sessionId === null) return;
    setNotice(null);
    void window.agent.sidechatCreate(props.sessionId, undefined, workspace).then((r) => {
      setActive(r.id);
      refresh();
      setNotice("旁路对话已建（读主任务上下文；不回写主任务）");
    }, (err: unknown) => {
      setNotice(`新建失败：${err instanceof Error ? err.message : String(err)}`);
    });
  };
  const ask = (): void => {
    const text = draft.trim();
    if (text === "" || busy || currentId === null) return;
    setBusy(true);
    setAskingTarget({ id: currentId, parentSessionId: props.sessionId ?? undefined, workspace });
    const askViewKey = viewKey;
    setNotice(null);
    cancelRequested.current = false;
    void window.agent.sidechatAsk(currentId, text, props.sessionId ?? undefined, workspace).then((r) => {
      setBusy(false);
      setAskingTarget(null);
      if (viewKeyRef.current !== askViewKey) return;
      if (!r.ok) { setNotice(cancelRequested.current ? "已停止旁路回答" : (r.error ?? "旁路提问失败")); return; }
      setDraft("");
      refresh();
    }, (err: unknown) => {
      setBusy(false);
      setAskingTarget(null);
      if (viewKeyRef.current !== askViewKey) return;
      setNotice(cancelRequested.current ? "已停止旁路回答" : `旁路提问失败：${err instanceof Error ? err.message : String(err)}`);
    });
  };
  const cancel = (): void => {
    const target = askingTarget;
    if (target === null) return;
    const targetViewKey = `${target.parentSessionId ?? ""}\0${target.workspace ?? ""}`;
    cancelRequested.current = true;
    setNotice("正在停止旁路回答…");
    void window.agent.sidechatCancel(target.id, target.parentSessionId, target.workspace).then((r) => {
      if (viewKeyRef.current !== targetViewKey) { setNotice(null); return; }
      if (!r.ok) setNotice(r.error ?? "停止失败");
      else setNotice("已停止旁路回答");
    }, (err: unknown) => {
      if (viewKeyRef.current !== targetViewKey) { setNotice(null); return; }
      setNotice(`停止失败：${err instanceof Error ? err.message : String(err)}`);
    });
  };
  const promote = (): void => {
    if (currentId === null || props.sessionId === null || picked.size === 0) return;
    setNotice(null);
    void window.agent.sidechatPromote({
      sidechatId: currentId,
      parentSessionId: props.sessionId,
      sourceEventIds: [...picked],
      ...(note.trim() !== "" ? { note: note.trim() } : {}),
      ...(workspace !== undefined ? { workspace } : {}),
    }).then((r) => {
      if (!r.ok) { setNotice(r.error ?? "提升失败"); return; }
      setPicked(new Set());
      setNote("");
      setNotice("已提升进主任务（主任务新增一条带来源的 user 消息，可再派活）");
      refresh();
    }, (err: unknown) => {
      setNotice(`提升失败：${err instanceof Error ? err.message : String(err)}`);
    });
  };
  const togglePick = (eventId: number): void => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(eventId)) next.delete(eventId); else next.add(eventId);
      return next;
    });
  };

  if (props.sessionId === null) {
    return <div className="pane-empty">先在主会话里打开一扇对话，再开旁路（旁路要读它的上下文）。</div>;
  }
  return (
    <div className="sidechat-pane">
      <div className="sc-bar">
        {sessions.map((s) => (
          <button
            key={s.id}
            className={"sc-chip" + (s.id === currentId ? " on" : "")}
            title={`${s.lines} 行 · 独立于主会话存放`}
            disabled={busy}
            onClick={() => { setActive(s.id); setPicked(new Set()); }}
          >
            {s.id}
          </button>
        ))}
        <span className="spacer" />
        <button className="mini-btn" onClick={create} title="新建旁路对话" disabled={busy}><MessageCirclePlus size={12} /> 新建旁路</button>
      </div>
      {stateError !== null && <div className="fp-note err" role="alert">{stateError}</div>}
      {notice !== null && <div className="fp-note" role="status">{notice}</div>}
      {busy && currentId === null && (
        <div className="sc-input">
          <input aria-label="旁路提问" placeholder="旁路思考中…" value={draft} disabled />
          <button className="mini-btn" aria-label="停止旁路回答" onClick={cancel}><Square size={12} /> 停止</button>
        </div>
      )}
      {currentId === null ? (
        <div className="pane-empty">还没有旁路会话。<br />点「新建旁路」问点不打扰主线程的问题——读得到主会话上下文，但不回写它。</div>
      ) : (
        <>
          <div className="sc-msgs" aria-label="旁路消息">
            {current !== null && current.messages.length === 0 && <div className="pane-empty">旁路是空的——先把问题投进来。</div>}
            {current?.messages.map((m) => (
              <div key={m.eventId} className={"sc-msg " + m.role}>
                <label className="sc-pick" title="勾选后可提升进主任务">
                  <input type="checkbox" checked={picked.has(m.eventId)} onChange={() => { togglePick(m.eventId); }} />
                </label>
                <div className="sc-body">
                  <span className="sc-role">{m.role === "user" ? "你" : "旁路"}</span>
                  <span className="sc-text">{m.text}</span>
                </div>
              </div>
            ))}
            {busy && <div className="sc-msg assistant pending"><div className="sc-body"><span className="sc-role">旁路</span><span className="sc-text">思考中…（旁路也用真模型；失败会原文报出）</span></div></div>}
            <div ref={bottomRef} />
          </div>
          {picked.size > 0 && (
            <div className="sc-promote">
              <span className="rb-count num">{String(picked.size)} 条将提升</span>
              <input
                className="sc-note"
                aria-label="提升附注"
                placeholder="附注（可选）：为什么值得带进主线"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
              <button className="mini-btn primary" onClick={promote}>提升进主会话</button>
              <button className="mini-btn" onClick={() => { setPicked(new Set()); setNote(""); }}>清除</button>
            </div>
          )}
          <div className="sc-input">
            <input
              aria-label="旁路提问"
              placeholder={busy ? "旁路思考中…" : "问点旁的（不改主任务；Enter 发送）"}
              value={draft}
              disabled={busy}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !isCompositionEnter(e, null)) { e.preventDefault(); ask(); } }}
            />
            {busy ? (
              <button className="mini-btn" aria-label="停止旁路回答" onClick={cancel}><Square size={12} /> 停止</button>
            ) : (
              <button className="mini-btn primary" aria-label="发送旁路提问" disabled={draft.trim() === ""} onClick={ask}><Send size={12} /></button>
            )}
          </div>
          <div className="sc-foot-note">旁路会话会留档（独立 JSONL，与主会话分开存放）；主会话只在「提升」时被写。</div>
        </>
      )}
    </div>
  );
}
