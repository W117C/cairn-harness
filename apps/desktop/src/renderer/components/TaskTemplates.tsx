// 空屏任务模板：点一条只把任务文本填入输入框，不自动发送；建项目仍由用户明确确认。
import { ArrowUpRight, LayoutTemplate, PencilRuler, Wrench } from "lucide-react";
import type { TaskTemplateView } from "../derived/task-templates";
import { STR } from "../strings";

const ICONS = {
  showcase: LayoutTemplate,
  tool: Wrench,
  modify: PencilRuler,
} as const;

export interface TaskTemplatesProps {
  readonly templates: readonly TaskTemplateView[];
  readonly onPick: (template: TaskTemplateView) => void;
}

export function TaskTemplates(props: TaskTemplatesProps): React.JSX.Element {
  return (
    <section className="task-templates" aria-label={STR.taskTemplates.title} data-task-templates="true">
      <header className="task-templates-head">
        <strong>{STR.taskTemplates.title}</strong>
        <span>{STR.taskTemplates.subtitle}</span>
      </header>
      <div className="task-template-grid">
        {props.templates.map((template) => {
          const Icon = ICONS[template.id];
          return (
            <button
              key={template.id}
              type="button"
              className="task-template-card"
              data-task-template={template.id}
              data-available={template.available ? "true" : "false"}
              disabled={!template.available}
              title={template.detail}
              onClick={() => { props.onPick(template); }}
            >
              <Icon size={16} strokeWidth={1.7} aria-hidden="true" />
              <span className="task-template-copy">
                <strong>{template.title}</strong>
                <span>{template.detail}</span>
              </span>
              <ArrowUpRight size={14} className="task-template-go" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
