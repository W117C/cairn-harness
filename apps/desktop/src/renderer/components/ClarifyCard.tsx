// C-15 ClarifyCard（2026-11-06 设计体检）：与审批/方案卡共用 GateSlot 骨架——
// card-head / card-evidence / card-actions 三段；表单语义与必答校验不动（cards.ts 纯函数）。
// 用户可见文案一律来自 STR.gate，组件不新增裸中文。
import { useState } from "react";
import type { ClarifyAnswerMap, ClarifyQuestion } from "../../../../../src/events";
import { clarifyFormValues } from "./cards";
import { ChevronLeft, ChevronRight, MessageSquare } from "lucide-react";
import { STR } from "../strings";

/**
 * 澄清卡（M2-5）：questions 渲染表单——options 有 ⇒ radio（单选）/ checkbox（multiSelect），
 * 无 ⇒ 文本框；多题采用 1/N 分步切换与键盘选答，保持决策坞紧凑不遮挡对话。
 */
export function ClarifyCard(props: {
  callId: string;
  questions: ClarifyQuestion[];
  onSubmit: (callId: string, answers: ClarifyAnswerMap) => void;
}) {
  const [values, setValues] = useState<Record<string, string | string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [step, setStep] = useState(0);

  const total = props.questions.length;
  const multiStep = total > 1;
  const safeStep = Math.max(0, Math.min(step, Math.max(0, total - 1)));
  const currentQ = props.questions[safeStep];

  const setText = (question: string, text: string) => setValues((prev) => ({ ...prev, [question]: text }));
  const toggleMulti = (question: string, label: string) =>
    setValues((prev) => {
      const cur = Array.isArray(prev[question]) ? (prev[question] as string[]) : [];
      const next = cur.includes(label) ? cur.filter((l) => l !== label) : [...cur, label];
      return { ...prev, [question]: next };
    });

  const submit = () => {
    try {
      setError(null);
      props.onSubmit(props.callId, clarifyFormValues(props.questions, values));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const hasFree = props.questions.some((q) => !Array.isArray(q.options) || q.options.length === 0);
  const requiredFree = props.questions.some((q) => q.required === true && (!Array.isArray(q.options) || q.options.length === 0));
  const ready = props.questions.every((q) => {
    const v = values[q.question];
    if (!Array.isArray(q.options) || q.options.length === 0) {
      return q.required !== true || (typeof v === "string" && v.trim() !== "");
    }
    return q.multiSelect === true ? Array.isArray(v) && v.length > 0 : typeof v === "string" && v !== "";
  });

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement && e.target.type === "text") return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (multiStep && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      setStep((cur) => Math.max(0, Math.min(total - 1, cur + (e.key === "ArrowRight" ? 1 : -1))));
      return;
    }
    if (currentQ !== undefined && Array.isArray(currentQ.options) && currentQ.options.length > 0 && /^[1-9]$/.test(e.key)) {
      const opt = currentQ.options[Number(e.key) - 1];
      if (opt === undefined) return;
      e.preventDefault();
      if (currentQ.multiSelect === true) {
        toggleMulti(currentQ.question, opt.label);
      } else {
        setText(currentQ.question, opt.label);
        if (multiStep && safeStep < total - 1) setStep(safeStep + 1);
      }
    }
  };

  const renderQuestion = (q: ClarifyQuestion, i: number): React.JSX.Element => {
    const hasOptions = Array.isArray(q.options) && q.options.length > 0;
    return (
      <div className="q-block" key={i}>
        {q.header && <div className="q-head">{q.header}</div>}
        <div className="q-text">{q.question}</div>
        {hasOptions ? (
          <div className="opts">
            {q.options!.map((o, oi) => {
              const checked = q.multiSelect === true
                ? Array.isArray(values[q.question]) && (values[q.question] as string[]).includes(o.label)
                : values[q.question] === o.label;
              return (
                <label
                  key={o.label}
                  className={"opt" + (checked ? " on" : "")}
                  title={o.description ?? undefined}
                >
                  <input
                    type={q.multiSelect === true ? "checkbox" : "radio"}
                    name={`${props.callId}:${i}`}
                    checked={checked}
                    onChange={() => {
                      if (q.multiSelect === true) {
                        toggleMulti(q.question, o.label);
                      } else {
                        setText(q.question, o.label);
                        if (multiStep && safeStep < total - 1) setStep(safeStep + 1);
                      }
                    }}
                  />
                  {oi < 9 && <span className="o-key num" aria-hidden="true">{String(oi + 1)}</span>}
                  <span className="o-label">{o.label}</span>
                  {o.description && <span className="o-desc">{o.description}</span>}
                </label>
              );
            })}
          </div>
        ) : (
          <div className="q-free">
            <textarea
              rows={2}
              placeholder={q.required === true ? STR.gate.clarifyRequiredPlaceholder : STR.gate.clarifyPlaceholder}
              value={typeof values[q.question] === "string" ? (values[q.question] as string) : ""}
              aria-label={q.question}
              onChange={(e) => setText(q.question, e.target.value)}
            />
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="card" data-gate="clarify" data-step={String(safeStep + 1)} data-steps={String(total)} tabIndex={0} onKeyDown={handleKeyDown}>
      <div className="card-head">
        <span className="ico-wait" aria-hidden="true"><MessageSquare size={15} /></span>
        <h3>{STR.gate.clarifyTitle.replace("{count}", String(total))}</h3>
        <span className="chip wait">{STR.gate.clarifyChip}</span>
        {multiStep ? (
          <div className="gate-stepper" role="group" aria-label="问题进度">
            <span className="gate-step-label num">{`第 ${String(safeStep + 1)} / ${String(total)} 题`}</span>
            <button type="button" className="iconbtn sm" aria-label="上一题" disabled={safeStep === 0} onClick={() => setStep((s) => Math.max(0, s - 1))}>
              <ChevronLeft size={13} aria-hidden="true" />
            </button>
            <button type="button" className="iconbtn sm" aria-label="下一题" disabled={safeStep >= total - 1} onClick={() => setStep((s) => Math.min(total - 1, s + 1))}>
              <ChevronRight size={13} aria-hidden="true" />
            </button>
          </div>
        ) : (
          <span className="spacer" />
        )}
      </div>
      <div className="card-evidence">
        {currentQ !== undefined && renderQuestion(currentQ, safeStep)}
        {error !== null && <div className="form-error">{error}</div>}
      </div>
      <div className="card-actions">
        <span className="consequence">{requiredFree ? STR.gate.clarifyRequiredHint : hasFree ? STR.gate.clarifyHint : "请选择每道题的选项后提交"}</span>
        {multiStep && safeStep < total - 1 && (
          <button type="button" className="btn secondary" onClick={() => setStep((s) => Math.min(total - 1, s + 1))}>下一题</button>
        )}
        <span className="spacer" />
        <button className="btn primary" data-gate-accept disabled={!ready} onClick={submit}>{STR.gate.clarifySubmit}</button>
      </div>
    </div>
  );
}
