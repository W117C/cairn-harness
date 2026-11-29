// C-15 ClarifyCard（2026-11-06 设计体检）：与审批/方案卡共用 GateSlot 骨架——
// card-head / card-evidence / card-actions 三段；表单语义与必答校验不动（cards.ts 纯函数）。
// 用户可见文案一律来自 STR.gate，组件不新增裸中文。
import { useState } from "react";
import type { ClarifyAnswerMap, ClarifyQuestion } from "../../../../../src/events";
import { clarifyFormValues } from "./cards";
import { MessageSquare } from "lucide-react";
import { STR } from "../strings";
import { OfficialAskUserQuestion } from "./conversation/OfficialAskUserQuestion";

/**
 * 澄清卡（M2-5）：questions 渲染表单——options 有 ⇒ radio（单选）/ checkbox（multiSelect），
 * 无 ⇒ 文本框；提交组 ClarifyAnswerMap（key = 问题原文）交 submitClarify。
 * 表单态 key 直接用问题原文（与提交 key 同源，纯函数负责必答校验）。
 */
export function ClarifyCard(props: {
  callId: string;
  questions: ClarifyQuestion[];
  onSubmit: (callId: string, answers: ClarifyAnswerMap) => void;
}) {
  const [values, setValues] = useState<Record<string, string | string[]>>({});
  const [error, setError] = useState<string | null>(null);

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

  return (
    <div className="card" data-gate="clarify" data-cds="Panel">
      <div className="card-head" data-cds="Banner">
        <span className="ico-wait" aria-hidden="true"><MessageSquare size={15} /></span>
        <h3>{STR.gate.clarifyTitle.replace("{count}", String(props.questions.length))}</h3>
        <span className="chip wait">{STR.gate.clarifyChip}</span>
        <span className="spacer" />
      </div>
      <div className="card-evidence">
        {props.questions.map((q, i) => {
          const hasOptions = Array.isArray(q.options) && q.options.length > 0;
          const officialSingle = hasOptions && q.multiSelect !== true;
          return (
            <div className="q-block" key={i}>
              {q.header && <div className="q-head">{q.header}</div>}
              {!officialSingle && <div className="q-text">{q.question}</div>}
              {officialSingle ? (
                /* 单选问题走官方 AskUserQuestion 原语（官方就是这么问的：一问、若干选项、
                   原生按钮）。多选与自由文本仍走下面的 Cairn 表单——官方那张卡只覆盖单选，
                   硬套会把「可多选」和「可自由作答」这两种能力弄丢。
                   提交仍走既有 clarifyFormValues + onSubmit，不新建审批存储。 */
                <OfficialAskUserQuestion
                  question={q.question}
                  value={typeof values[q.question] === "string" ? values[q.question] as string : ""}
                  choices={q.options!.map((o) => ({
                    id: o.label,
                    label: o.label,
                    ...(o.description !== undefined ? { description: o.description } : {}),
                  }))}
                  onValueChange={(choiceId) => { setText(q.question, choiceId); }}
                />
              ) : hasOptions ? (
                <div className="opts">
                  {q.options!.map((o) => (
                    <label
                      key={o.label}
                      className={"opt" + (q.multiSelect === true
                        ? Array.isArray(values[q.question]) && (values[q.question] as string[]).includes(o.label) ? " on" : ""
                        : values[q.question] === o.label ? " on" : "")}
                      title={o.description ?? undefined}
                    >
                      <input
                        type={q.multiSelect === true ? "checkbox" : "radio"}
                        name={`${props.callId}:${i}`}
                        checked={q.multiSelect === true
                          ? Array.isArray(values[q.question]) && (values[q.question] as string[]).includes(o.label)
                          : values[q.question] === o.label}
                        onChange={() => (q.multiSelect === true ? toggleMulti(q.question, o.label) : setText(q.question, o.label))}
                      />
                      <span className="o-label">{o.label}</span>
                      {o.description && <span className="o-desc">{o.description}</span>}
                    </label>
                  ))}
                </div>
              ) : (
                <div className="q-free">
                  <textarea
                    rows={2}
                    placeholder={STR.gate.clarifyPlaceholder}
                    value={typeof values[q.question] === "string" ? (values[q.question] as string) : ""}
                    aria-label={q.question}
                    onChange={(e) => setText(q.question, e.target.value)}
                  />
                </div>
              )}
            </div>
          );
        })}
        {error !== null && <div className="form-error">{error}</div>}
      </div>
      <div className="card-actions">
        {/* 动作次序（2026-11-02）：提示 → 弹性留白 → 主按钮钉最右，与审批/方案卡同序。 */}
        <span className="consequence">{STR.gate.clarifyHint}</span>
        <span className="spacer" />
        <button className="btn primary" data-gate-accept onClick={submit}>{STR.gate.clarifySubmit}</button>
      </div>
    </div>
  );
}
