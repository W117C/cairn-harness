import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { OnboardingCard } from "../src/renderer/components/OnboardingCard";
import { TaskTemplates } from "../src/renderer/components/TaskTemplates";
import { buildOnboardingSteps } from "../src/renderer/derived/onboarding";
import { buildTaskTemplates } from "../src/renderer/derived/task-templates";
import { STR } from "../src/renderer/strings";

describe("OnboardingCard", () => {
  it("renders four labelled steps, progress as text, and an explicit skip action", () => {
    const steps = buildOnboardingSteps({
      providerOk: true,
      hasWorkspace: false,
      hasTemplate: false,
      hasInjectedTask: false,
      completed: false,
    });
    const html = renderToStaticMarkup(<OnboardingCard steps={steps} progress={1} onAction={() => undefined} onSkip={() => undefined} />);
    expect(html).toContain(STR.onboarding.title);
    expect(html).toContain(STR.onboarding.progress.replace("{n}", "1"));
    expect(html).toContain('aria-label="' + STR.onboarding.skip + '"');
    for (const step of steps) {
      expect(html).toContain(step.title);
      expect(html).toContain(`data-onboarding-step="${step.id}"`);
    }
    expect(html).toContain('data-onboarding-action="project"');
    expect(html).toContain('data-onboarding-action="finish"');
  });
});

describe("TaskTemplates", () => {
  it("renders three keyboard-reachable cards with accessible names and text state", () => {
    const templates = buildTaskTemplates({ hasWorkspace: false, hasProjectTemplates: true, copy: STR.taskTemplates });
    const html = renderToStaticMarkup(<TaskTemplates templates={templates} onPick={() => undefined} />);
    expect(html).toContain('data-task-templates="true"');
    expect(html).toContain(STR.taskTemplates.subtitle);
    expect((html.match(/data-task-template=/g) ?? []).length).toBe(3);
    expect(html).toContain('data-task-template="modify" data-available="false"');
    expect(html).toContain(STR.taskTemplates.pickProjectFirst);
    expect(html).not.toContain("下载量");
    expect(html).not.toContain("评分");
  });
});
