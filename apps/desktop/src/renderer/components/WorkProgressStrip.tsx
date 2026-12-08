import { useId, useState } from "react";
import { ChevronDown, ChevronUp, Circle, CircleCheck, ListTodo } from "lucide-react";
import type { GoalTrace } from "../../../../../src/agent/goal-trace";
import { currentTodoText, type TodoProjection } from "../derived/todo";
import { useStrings } from "../state/locale";
import { GoalChip } from "./GoalChip";
import "./work-progress-strip.css";

export interface WorkProgressStripProps {
  running: boolean;
  elapsedSec: number;
  steps: number;
  todos: TodoProjection | null;
  goalVisible: boolean;
  goalTrace: GoalTrace | null;
  /** 门卡在场：整条收成一行（目标行让位、清单强制收起，ADR 0021 指挥台 ≤2 层）。 */
  compact?: boolean;
  onPauseGoal: () => void;
  onResumeGoal: () => void;
  onClearGoal: () => void;
  onDismissGoal: () => void;
}

export function WorkProgressStrip(props: WorkProgressStripProps): React.JSX.Element | null {
  const STR = useStrings();
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const hasTodos = props.todos !== null;
  const compact = props.compact === true;
  const hasGoal = props.goalVisible && props.goalTrace !== null && !compact;
  if (!hasTodos && !hasGoal) return null;

  const todos = props.todos;
  const allDone = todos !== null && todos.total > 0 && todos.done >= todos.total;
  const summaryText = currentTodoText(todos) ?? STR.work.process;
  const metaText = props.running
    ? `${STR.work.runningLabel} ${String(props.elapsedSec)}s · ${String(props.steps)} ${STR.work.stepsUnit}`
    : null;

  return (
    <section
      className="work-progress-strip"
      data-work-progress-strip="true"
      aria-label={STR.work.process}
    >
      {hasGoal && props.goalTrace !== null && (
        <div className="wps-goal">
          <GoalChip
            trace={props.goalTrace}
            menuSide="top"
            onPause={props.onPauseGoal}
            onResume={props.onResumeGoal}
            onClear={props.onClearGoal}
            onDismiss={props.onDismissGoal}
          />
        </div>
      )}
      {todos !== null && (
        <div className="wps-bar">
          <button
            type="button"
            className="wps-toggle"
            aria-expanded={!compact && expanded}
            aria-controls={listId}
            aria-label={STR.work.pillAria}
            onClick={() => { if (compact) return; setExpanded((v) => !v); }}
          >
            <span className={allDone ? "wps-ico done" : "wps-ico"} aria-hidden="true">
              {allDone ? <CircleCheck size={13} /> : <ListTodo size={13} />}
            </span>
            <span className="wps-count">{`${String(todos.done)}/${String(todos.total)}`}</span>
            <span className="wps-current" title={summaryText}>{summaryText}</span>
            {metaText !== null && <span className="wps-meta">{metaText}</span>}
            <span className="wps-chev" aria-hidden="true">
              {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </span>
          </button>
        </div>
      )}
      {todos !== null && !compact && expanded && todos.items.length > 0 && (
        <ul id={listId} className="wps-list" aria-label={STR.work.todoListAria}>
          {todos.items.map((item, i) => (
            <li key={`${String(i)}:${item.text}`} className={"wps-item" + (item.state === "done" ? " done" : "")}>
              {item.state === "done"
                ? <CircleCheck size={13} aria-hidden="true" />
                : <Circle size={13} aria-hidden="true" />}
              <span className="wps-item-text" title={item.text}>{item.text}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
