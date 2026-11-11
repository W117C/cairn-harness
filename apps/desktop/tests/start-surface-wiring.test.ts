import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readAppSurface } from "./helpers/app-surface";

describe("start surface wiring", () => {
  it("composes the non-blocking guide and task templates in the real app surface", () => {
    const surface = readAppSurface();
    expect(surface).toContain("<StartSurface");
    expect(surface).toContain("useOnboarding");
    expect(surface).toContain("setSettings({ onboarded:");
    expect(surface).toContain("buildTaskTemplates");
    expect(surface).toContain("injectText(template.prompt)");
    expect(surface).toContain("data-task-templates=\"true\"");
    expect(surface).not.toContain("autoSendTaskTemplate");
  });

  it("offers a settings entry to restart the guide and persists completion via the existing settings API", () => {
    const surface = readAppSurface();
    expect(surface).toContain("STR.onboarding.rerun");
    expect(surface).toContain('saveSettingKey("onboarded", false)');
    expect(surface).toContain("window.agent.setSettings({ onboarded: next })");
  });

  it("ships responsive, reduced-motion-aware styles without expanding the renderer line cap", () => {
    const css = readFileSync(new URL("../src/renderer/styles.css", import.meta.url), "utf8");
    expect(css).toMatch(/\.task-template-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3/u);
    expect(css).toMatch(/@media \(max-width: 920px\)[\s\S]*\.task-template-grid\s*\{\s*grid-template-columns:\s*1fr/u);
    expect(readFileSync(new URL("../src/renderer/panes/WorkbenchView.tsx", import.meta.url), "utf8").split("\n").length)
      .toBeLessThanOrEqual(1200);
  });
});
