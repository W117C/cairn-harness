// 首启向导是纯投影：步骤是否完成只由真实状态推导，不在这里取时钟、不做 IO。
export type OnboardingStepId = "provider" | "project" | "task" | "done";

export interface OnboardingStep {
  readonly id: OnboardingStepId;
  readonly title: string;
  readonly detail: string;
  readonly done: boolean;
  readonly action: "provider" | "project" | "templates" | "finish" | null;
}

export interface OnboardingInput {
  readonly providerOk: boolean | null;
  readonly hasWorkspace: boolean;
  readonly hasTemplate: boolean;
  readonly hasInjectedTask: boolean;
  readonly completed: boolean;
}

export function buildOnboardingSteps(input: OnboardingInput): readonly OnboardingStep[] {
  const providerDone = input.providerOk === true;
  const projectDone = input.hasWorkspace || input.hasTemplate;
  const taskDone = input.hasInjectedTask;
  const allDone = providerDone && projectDone && taskDone;
  return [
    {
      id: "provider",
      title: "连接模型服务",
      detail: providerDone ? "已可发起任务" : "在设置里填写 API Key，并选择模型",
      done: providerDone,
      action: providerDone ? null : "provider",
    },
    {
      id: "project",
      title: "选择或创建一个项目",
      detail: projectDone ? "工作区或模板已就绪" : "选一个已有文件夹，或从模板新建",
      done: projectDone,
      action: projectDone ? null : "project",
    },
    {
      id: "task",
      title: "写下第一个任务",
      detail: taskDone ? "任务文本已填入输入框" : "从下方任务模板选一条，或直接描述需求",
      done: taskDone,
      action: taskDone ? null : "templates",
    },
    {
      id: "done",
      title: "开始使用",
      detail: allDone ? "检查输入框内容，按发送开始；也可随时跳过引导" : "完成前三个步骤后即可开始",
      done: allDone || input.completed,
      action: "finish",
    },
  ];
}

export function onboardingComplete(steps: readonly OnboardingStep[]): boolean {
  return steps.slice(0, 3).every((step) => step.done);
}

export function onboardingProgress(steps: readonly OnboardingStep[]): number {
  return steps.slice(0, 3).filter((step) => step.done).length;
}
