// 空屏起始面：首启引导 + 普通用户任务模板 + 项目感知建议。
// 属于 panes 编排层：连接 state/derived 与纯展示组件，不自动发送任务。
import { useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { buildTaskTemplates, type TaskTemplateView } from "../derived/task-templates";
import { useOnboarding } from "../state/onboarding";
import { STR } from "../strings";
import { OnboardingCard } from "../components/OnboardingCard";
import { QuickStarts } from "../components/QuickStarts";
import { TaskTemplates } from "../components/TaskTemplates";
import type { SectionId } from "../app-controls";

export interface StartSurfaceProps {
  readonly providerOk: boolean | null;
  readonly activeWorkspace: string | null;
  readonly hasProjectTemplates: boolean;
  readonly quickStarts: readonly string[];
  readonly injectText: (text: string) => void;
  readonly setSettingsSection: Dispatch<SetStateAction<SectionId | undefined>>;
  readonly setSettingsOpen: Dispatch<SetStateAction<boolean>>;
  readonly setNewProjectOpen: Dispatch<SetStateAction<boolean>>;
  readonly onError: (message: string, sessionId?: string) => void;
}

export function StartSurface(props: StartSurfaceProps): React.JSX.Element {
  const [picked, setPicked] = useState(false);
  const templates = buildTaskTemplates({
    hasWorkspace: props.activeWorkspace !== null,
    hasProjectTemplates: props.hasProjectTemplates,
    copy: STR.taskTemplates,
  });
  const pick = (template: TaskTemplateView): void => {
    if (!template.available) return;
    props.injectText(template.prompt);
    setPicked(true);
  };
  const onboarding = useOnboarding({
    providerOk: props.providerOk,
    hasWorkspace: props.activeWorkspace !== null,
    hasTemplate: picked && props.hasProjectTemplates,
    hasInjectedTask: picked,
    onError: props.onError,
  });
  const action = (kind: "provider" | "project" | "templates" | "finish"): void => {
    if (kind === "provider") {
      props.setSettingsSection("provider");
      props.setSettingsOpen(true);
    } else if (kind === "project") props.setNewProjectOpen(true);
    else if (kind === "templates") {
      document.querySelector<HTMLButtonElement>(".task-template-card")?.focus();
    } else onboarding.complete();
  };
  return (
    <>
      {onboarding.visible && (
        <div className="start-guide-slot">
          <OnboardingCard
            steps={onboarding.steps}
            progress={onboarding.progress}
            onAction={action}
            onSkip={onboarding.complete}
          />
        </div>
      )}
      <TaskTemplates templates={templates} onPick={pick} />
      <QuickStarts
        items={props.quickStarts}
        firstRunSub={STR.empty.firstRunSub}
        onPick={(t) => { props.injectText(t); setPicked(true); }}
      />
      <div className="empty-tail" aria-hidden="true" />
    </>
  );
}
