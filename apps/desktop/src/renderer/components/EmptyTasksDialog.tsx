// 整理空任务（2026-12-03 业主批准）。
//
// 口径（逐字来自业主）：
//   · A+B 档可清，C 档默认不清（含用户亲手打的字）
//   · 清理 = 归档，不删盘 —— 所以「撤销」就是把 archived 改回 false
//   · 只读 IPC 只返回候选；清理动作走已有的 setSessionArchived
//
// 界面原则（与全仓一致）：列表项显示**行数**和**为什么算空**，
// 让用户能自己复核判定；不用「其他任务不受影响」这种空话。
import { useEffect, useState } from "react";
import { Archive, X } from "lucide-react";
import type { EmptySessionCandidate } from "../../../../../src/main/empty-sessions";
import { useStrings } from "../state/locale";
import "./empty-tasks.css";

export function EmptyTasksDialog(props: {
  candidates: readonly EmptySessionCandidate[];
  onCancel: () => void;
  /** 返回实际归档的 id（用于撤销）。 */
  onConfirm: (ids: readonly string[]) => Promise<void>;
  /** 撤销上一批（把 archived 改回 false）。 */
  onUndo: (ids: readonly string[]) => Promise<void>;
}): React.JSX.Element {
  const STR = useStrings();
  // 默认勾选 = preselect（A/B 为 true，C 为 false）
  const [picked, setPicked] = useState<ReadonlySet<string>>(
    () => new Set(props.candidates.filter((c) => c.preselect).map((c) => c.id)),
  );
  const [busy, setBusy] = useState(false);
  // 完成态记的是**归档了哪些**，而不是「还剩几个候选」。
  // 归档成功后父级的候选列表会变空（那正是预期），若还用 candidates 渲染，
  // 完成屏会被空列表顶掉（实测：标题回到「整理 0 个空任务」）。
  const [done, setDone] = useState<readonly string[] | null>(null);
  // 冻结进完成态时的清单，避免父级刷新后列表瞬空。
  // 同理，勾选集也要**对着冻结清单**收敛：父级候选变空后，picked 里留着旧 id
  // 会让主按钮显示「归档这 0 个」却又 enabled（实测踩到）。
  const [frozen, setFrozen] = useState<readonly EmptySessionCandidate[]>(props.candidates);
  useEffect(() => {
    if (done === null) setFrozen(props.candidates);
  }, [props.candidates, done]);
  const list = done === null ? props.candidates : frozen;
  const visibleIds = new Set(list.map((c) => c.id));
  const effectivePicked = new Set([...picked].filter((id) => visibleIds.has(id)));

  // Esc 关闭（全仓对话框的既有契约；2026-12-03 实测缺了它 —— 键盘用户被困在弹层里）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") {
        e.preventDefault();
        props.onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [props.onCancel]);

  const toggle = (id: string): void => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const confirm = async (): Promise<void> => {
    const ids = list.filter((c) => picked.has(c.id)).map((c) => c.id);
    if (ids.length === 0) return;
    setBusy(true);
    try {
      await props.onConfirm(ids);
      setDone(ids);
    } finally {
      setBusy(false);
    }
  };

  if (done !== null) {
    return (
      <div className="et-backdrop" role="presentation" onClick={props.onCancel}>
        <div className="et-card" role="dialog" aria-modal="true" aria-label={STR.emptyTasks.title} onClick={(e) => { e.stopPropagation(); }}>
          <h2 className="et-title">{STR.emptyTasks.doneTitle.replace("{n}", String(done.length))}</h2>
          <p className="et-note">{STR.emptyTasks.doneNote}</p>
          <div className="et-actions">
            <button
              type="button"
              className="et-btn"
              onClick={() => { void props.onUndo(done).then(() => { setDone(null); props.onCancel(); }); }}
            >
              {STR.emptyTasks.undo}
            </button>
            <button type="button" className="et-btn et-btn--primary" onClick={props.onCancel}>
              {STR.emptyTasks.close}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="et-backdrop" role="presentation" onClick={props.onCancel}>
      <div className="et-card" role="dialog" aria-modal="true" aria-label={STR.emptyTasks.title} onClick={(e) => { e.stopPropagation(); }}>
        <div className="et-head">
          <h2 className="et-title">{STR.emptyTasks.titleWithCount.replace("{n}", String(list.length))}</h2>
          <button type="button" className="et-x" aria-label={STR.emptyTasks.close} onClick={props.onCancel}>
            <X size={14} />
          </button>
        </div>
        <p className="et-note">{STR.emptyTasks.intro}</p>
        <ul className="et-list">
          {list.map((c) => (
            <li key={c.id} className="et-row">
              <label className="et-row-label">
                <input
                  type="checkbox"
                  checked={picked.has(c.id)}
                  onChange={() => { toggle(c.id); }}
                />
                <span className="et-row-name" title={c.id}>{c.id}</span>
                <span className="et-row-why">{c.why}</span>
                <span className="et-row-lines num">{STR.emptyTasks.lines.replace("{n}", String(c.lines))}</span>
              </label>
            </li>
          ))}
        </ul>
        <p className="et-foot">{STR.emptyTasks.excluded}</p>
        <div className="et-actions">
          <button type="button" className="et-btn" onClick={props.onCancel} disabled={busy}>
            {STR.emptyTasks.cancel}
          </button>
          <button
            type="button"
            className="et-btn et-btn--primary"
            onClick={() => { void confirm(); }}
            disabled={busy || effectivePicked.size === 0}
          >
            <Archive size={13} />
            {STR.emptyTasks.confirm.replace("{n}", String(effectivePicked.size))}
          </button>
        </div>
      </div>
    </div>
  );
}
