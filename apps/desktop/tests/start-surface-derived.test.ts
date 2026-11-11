import { describe, expect, it } from "vitest";
import { buildOnboardingSteps, onboardingComplete, onboardingProgress } from "../src/renderer/derived/onboarding";
import { buildTaskTemplates, taskTemplateById } from "../src/renderer/derived/task-templates";
import { STR } from "../src/renderer/strings";

const COPY = STR.taskTemplates;
const templateInput = (overrides: { hasWorkspace?: boolean; hasProjectTemplates?: boolean } = {}) => ({
  hasWorkspace: overrides.hasWorkspace ?? false,
  hasProjectTemplates: overrides.hasProjectTemplates ?? true,
  copy: COPY,
});

describe("first-run onboarding projection", () => {
  it("starts with three real steps and never marks a step done without evidence", () => {
    const steps = buildOnboardingSteps({
      providerOk: null,
      hasWorkspace: false,
      hasTemplate: false,
      hasInjectedTask: false,
      completed: false,
    });
    expect(steps.map((step) => step.id)).toEqual(["provider", "project", "task", "done"]);
    expect(steps.slice(0, 3).every((step) => !step.done)).toBe(true);
    expect(steps[0]?.action).toBe("provider");
    expect(onboardingProgress(steps)).toBe(0);
    expect(onboardingComplete(steps)).toBe(false);
  });

  it("uses provider, project, and injected task state independently", () => {
    const steps = buildOnboardingSteps({
      providerOk: true,
      hasWorkspace: true,
      hasTemplate: false,
      hasInjectedTask: false,
      completed: false,
    });
    expect(steps.map((step) => step.done)).toEqual([true, true, false, false]);
    expect(onboardingProgress(steps)).toBe(2);
    expect(steps[1]?.action).toBeNull();
    expect(steps[2]?.action).toBe("templates");
  });

  it("allows an explicitly completed guide without pretending setup succeeded", () => {
    const steps = buildOnboardingSteps({
      providerOk: false,
      hasWorkspace: false,
      hasTemplate: false,
      hasInjectedTask: false,
      completed: true,
    });
    expect(steps[3]?.done).toBe(true);
    expect(onboardingComplete(steps)).toBe(false);
  });
});

describe("ordinary-user task templates", () => {
  it("provides the three ADR 0004 task types without fabricated claims", () => {
    const templates = buildTaskTemplates(templateInput({ hasWorkspace: true }));
    expect(templates.map((template) => template.id)).toEqual(["showcase", "tool", "modify"]);
    expect(templates.every((template) => template.available)).toBe(true);
    expect(templates[0]?.projectTemplateId).toBe("static-site");
    expect(templates[1]?.projectTemplateId).toBe("form-widget");
    expect(templates[2]?.projectTemplateId).toBeNull();
    expect(templates.map((template) => template.prompt)).toEqual([
      STR.taskTemplates.showcasePrompt,
      STR.taskTemplates.toolPrompt,
      STR.taskTemplates.modifyPrompt,
    ]);
  });

  it("requires a project for modifying an existing project", () => {
    const templates = buildTaskTemplates(templateInput());
    const modify = taskTemplateById(templates, "modify");
    expect(modify?.available).toBe(false);
    expect(modify?.detail).toBe(STR.taskTemplates.pickProjectFirst);
  });

  it("does not claim project templates are available while loading", () => {
    const templates = buildTaskTemplates(templateInput({ hasProjectTemplates: false }));
    expect(templates[0]?.detail).toBe(STR.taskTemplates.templatesLoading);
    expect(templates[0]?.available).toBe(true);
  });
});
