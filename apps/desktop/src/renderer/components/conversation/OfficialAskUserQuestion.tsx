import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useStrings } from "../../state/locale";
import "./conversation.css";

/**
 * 官方「提问卡」原语（`data-cds="AskUserQuestion"`）。
 *
 * 官方选择器把它归在 AssistantMessage 下的**容器型**组件一列
 * （Card / Panel / Banner / AskUserQuestion / FileDiff …），所以它必须待在
 * 助手消息容器里面，不能是浮在消息流之外的独立层。
 *
 * 它**不新建审批存储**：提交与取消都走调用方给���的既有回调
 * （ClarifyCard / ApprovalCard 那条链），本组件只是换一副官方面孔。
 */
export interface OfficialAskUserQuestionChoice {
  id: string;
  label: string;
  description?: string;
  /** 2026-12-04（阶段 3A-2c）：动作层级。primary=实心主操作，outline=描边次要，
   *  ghost=弱化纯文字。缺席沿用原样式，不影响其他调用方。 */
  tone?: "primary" | "outline" | "ghost";
}

export interface OfficialAskUserQuestionProps {
  question: string;
  choices: readonly OfficialAskUserQuestionChoice[];
  /** Selection is controlled when value is supplied; otherwise the primitive owns it. */
  value?: string;
  onValueChange?(choiceId: string): void;
  onSubmit?(choiceId: string): void;
  onCancel?(): void;
  busy?: boolean;
}

export function OfficialAskUserQuestion({
  question,
  choices,
  value,
  onValueChange,
  onSubmit,
  onCancel,
  busy,
}: OfficialAskUserQuestionProps): React.JSX.Element | null {
  const strings = useStrings();
  const [internalValue, setInternalValue] = useState<string | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const focusWithinRef = useRef(false);
  const lastFocusedNodeRef = useRef<Node | null>(null);
  const choiceRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const previousChoiceIds = useRef<readonly string[] | null>(null);
  const selectedValue = value ?? internalValue;
  const selectedIndex = choices.findIndex((choice) => choice.id === selectedValue);
  const tabStopIndex = selectedIndex >= 0 ? selectedIndex : 0;
  useEffect(() => {
    const ids = choices.map((choice) => choice.id);
    const previous = previousChoiceIds.current;
    previousChoiceIds.current = ids;
    if (previous === null || (previous.length === ids.length && previous.every((id, index) => id === ids[index]))) return;
    if (!focusWithinRef.current) return;
    const active = document.activeElement;
    const root = groupRef.current;
    if (root !== null && active !== null && root.contains(active)) {
      const targetIndex = selectedIndex >= 0 ? selectedIndex : 0;
      choiceRefs.current[targetIndex]?.focus();
      return;
    }
    if (active !== document.body) return;
    const lastFocused = lastFocusedNodeRef.current;
    if (lastFocused === null || (root !== null && root.contains(lastFocused))) return;
    const targetIndex = selectedIndex >= 0 ? selectedIndex : 0;
    choiceRefs.current[targetIndex]?.focus();
  }, [choices, selectedIndex]);
  if (choices.length === 0) return null;

  const select = (choiceId: string): void => {
    if (busy === true) return;
    if (value === undefined) setInternalValue(choiceId);
    onValueChange?.(choiceId);
  };
  const activate = (choiceId: string): void => {
    if (busy === true) return;
    select(choiceId);
    onSubmit?.(choiceId);
  };
  const onChoiceKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number): void => {
    if (busy === true) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const choice = choices[index];
      if (choice !== undefined) activate(choice.id);
      return;
    }
    let nextIndex: number;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") nextIndex = (index + 1) % choices.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") nextIndex = (index - 1 + choices.length) % choices.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = choices.length - 1;
    else return;
    event.preventDefault();
    const next = choices[nextIndex];
    if (next === undefined) return;
    select(next.id);
    choiceRefs.current[nextIndex]?.focus();
  };

  return (
    <div
      ref={groupRef}
      className="ask-user-question"
      data-cds="AskUserQuestion"
      role="radiogroup"
      aria-label={question}
      onFocusCapture={(event) => {
        focusWithinRef.current = true;
        lastFocusedNodeRef.current = event.target as Node;
      }}
      onBlurCapture={(event) => {
        if (event.relatedTarget !== null && !event.currentTarget.contains(event.relatedTarget as Node)) {
          focusWithinRef.current = false;
          lastFocusedNodeRef.current = null;
        }
      }}
    >
      <div className="ask-user-question-head">
        <p className="ask-user-question-text">{question}</p>
      </div>
      <div className="ask-user-question-choices">
        {choices.map((choice, index) => {
          const checked = choice.id === selectedValue;
          return (
            <button
              key={choice.id}
              ref={(node) => { choiceRefs.current[index] = node; }}
              type="button"
              role="radio"
              aria-checked={checked}
              tabIndex={index === tabStopIndex ? 0 : -1}
              className={"ask-user-question-choice" + (checked ? " on" : "")}
              {...(choice.tone === undefined ? {} : { "data-tone": choice.tone })}
              disabled={busy === true}
              onClick={() => { activate(choice.id); }}
              onKeyDown={(event) => { onChoiceKeyDown(event, index); }}
            >
              <span className="ask-user-question-choice-label">{choice.label}</span>
              {choice.description !== undefined && choice.description !== "" && (
                <span className="ask-user-question-choice-desc">{choice.description}</span>
              )}
            </button>
          );
        })}
      </div>
      {onCancel !== undefined && (
        <div className="ask-user-question-foot">
          <button type="button" className="btn-ghost ask-user-question-cancel" disabled={busy === true} onClick={() => { if (busy === true) return; onCancel(); }}>
            {strings.common.cancel}
          </button>
        </div>
      )}
    </div>
  );
}
