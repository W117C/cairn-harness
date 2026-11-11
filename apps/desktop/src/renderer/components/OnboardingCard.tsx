// 首启引导卡：四步但非阻断；只展示真实状态，不自动发送任务、不覆盖主区。
import { Check, X } from "lucide-react";
import type { OnboardingStep } from "../derived/onboarding";
import { STR } from "../strings";

export interface OnboardingCardProps {
  readonly steps: readonly OnboardingStep[];
  readonly progress: number;
  readonly onAction: (action: NonNullable<OnboardingStep["action"]>) => void;
  readonly onSkip: () => void;
}

export function OnboardingCard(props: OnboardingCardProps): React.JSX.Element {
  return (
    <section className="start-guide-card" aria-label={STR.onboarding.title} data-onboarding-visible="true">
      <header className="start-guide-head">
        <div>
          <strong>{STR.onboarding.title}</strong>
          <span>{STR.onboarding.progress.replace("{n}", String(props.progress))}</span>
        </div>
        <button type="button" className="start-guide-close" aria-label={STR.onboarding.skip} onClick={props.onSkip}>
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <ol className="start-guide-steps">
        {props.steps.map((step) => (
          <li key={step.id} data-onboarding-step={step.id} data-done={step.done ? "true" : "false"}>
            <span className="start-guide-check" aria-hidden="true">
              {step.done ? <Check size={13} /> : null}
            </span>
            <span className="start-guide-copy">
              <strong>{step.title}</strong>
              <span>{step.detail}</span>
            </span>
            {step.action !== null && (
              <button
                type="button"
                className="mini-btn"
                data-onboarding-action={step.action}
                onClick={() => { props.onAction(step.action!); }}
              >
                {step.action === "provider" ? STR.onboarding.connect
                  : step.action === "project" ? STR.onboarding.pickProject
                    : step.action === "templates" ? STR.onboarding.pickTask
                      : STR.onboarding.finish}
              </button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
