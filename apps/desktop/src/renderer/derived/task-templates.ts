// 普通用户任务模板：纯投影。三类起点来自 ADR 0004，文案由调用方从 STR 注入。
// 本文件不 import 任何运行时模块，满足 renderer-layer-check 的 derived 纯度约束。
export type TaskTemplateId = "showcase" | "tool" | "modify";

export interface TaskTemplateView {
  readonly id: TaskTemplateId;
  readonly title: string;
  readonly detail: string;
  readonly prompt: string;
  readonly available: boolean;
  readonly projectTemplateId: string | null;
}

export interface TaskTemplateCopy {
  readonly templatesLoading: string;
  readonly pickProjectFirst: string;
  readonly showcaseTitle: string;
  readonly showcaseDetail: string;
  readonly showcasePrompt: string;
  readonly toolTitle: string;
  readonly toolDetail: string;
  readonly toolPrompt: string;
  readonly modifyTitle: string;
  readonly modifyDetail: string;
  readonly modifyPrompt: string;
}

export function buildTaskTemplates(input: {
  readonly hasWorkspace: boolean;
  readonly hasProjectTemplates: boolean;
  readonly copy: TaskTemplateCopy;
}): readonly TaskTemplateView[] {
  const { copy } = input;
  return [
    {
      id: "showcase",
      title: copy.showcaseTitle,
      detail: input.hasProjectTemplates ? copy.showcaseDetail : copy.templatesLoading,
      prompt: copy.showcasePrompt,
      available: true,
      projectTemplateId: "static-site",
    },
    {
      id: "tool",
      title: copy.toolTitle,
      detail: input.hasProjectTemplates ? copy.toolDetail : copy.templatesLoading,
      prompt: copy.toolPrompt,
      available: true,
      projectTemplateId: "form-widget",
    },
    {
      id: "modify",
      title: copy.modifyTitle,
      detail: input.hasWorkspace ? copy.modifyDetail : copy.pickProjectFirst,
      prompt: copy.modifyPrompt,
      available: input.hasWorkspace,
      projectTemplateId: null,
    },
  ];
}

export function taskTemplateById(
  templates: readonly TaskTemplateView[],
  id: TaskTemplateId,
): TaskTemplateView | null {
  return templates.find((template) => template.id === id) ?? null;
}
