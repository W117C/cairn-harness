import { describe, expect, it } from "vitest";
import { BASE_SYSTEM, systemPromptFor } from "../src/agent/system-prompt";

describe("system prompt efficiency", () => {
  it("starts from known targets and keeps inspection bounded", () => {
    expect(BASE_SYSTEM).toMatch(/known file|known error line/i);
    expect(BASE_SYSTEM).toMatch(/target location|failing test/i);
    expect(BASE_SYSTEM).toMatch(/read_file[^\n]*offset\/limit/i);
    expect(BASE_SYSTEM).toMatch(/do not assume[^\n]*(?:optional|focused)[^\n]*available/i);
    expect(BASE_SYSTEM).toMatch(/do not (?:list|scan)[^\n]*(?:whole )?director|unrelated files by default/i);
  });

  it("keeps implementation and delivery concise without assuming coding-only work", () => {
    const intro = BASE_SYSTEM.split("\n")[0] ?? "";
    expect(intro).toMatch(/software|coding/i);
    expect(intro).toMatch(/research/i);
    expect(intro).toMatch(/office/i);
    expect(BASE_SYSTEM).toMatch(/prefer existing (?:project )?librar/i);
    expect(BASE_SYSTEM).toMatch(/necessary files/i);
    expect(BASE_SYSTEM).toMatch(/actual verification|real verification/i);
    expect(BASE_SYSTEM).toMatch(/evidence/i);
    expect(BASE_SYSTEM).toMatch(/close-out|remaining risks|unverified items/i);
  });

  it("does not default to delegation or store task-specific exceptions", () => {
    expect(BASE_SYSTEM).toMatch(/simple tasks?[^\n]*(?:not default|proceed directly)|do not default[^\n]*delegation/i);
    expect(BASE_SYSTEM).toMatch(/task-specific exceptions?[^\n]*long-term memory/i);
    expect(BASE_SYSTEM).toMatch(/secrets/i);
    expect(BASE_SYSTEM).toMatch(/permission[^\n]*cannot be bypassed/i);
    expect(BASE_SYSTEM).toMatch(/irreversible[^\n]*confirm|confirm[^\n]*irreversible/i);
  });

  it("conditions preferred tools on the actual session surface", () => {
    expect(BASE_SYSTEM).toMatch(/only (?:call|use) tools? (?:actually )?(?:provided|available)/i);
    expect(BASE_SYSTEM).toMatch(/propose_plan[^\n]*(?:when|if)[^\n]*(?:provided|available)/i);
    expect(BASE_SYSTEM).toMatch(/verify[^\n]*(?:when|if)[^\n]*(?:provided|available)/i);
    expect(BASE_SYSTEM).toMatch(/verify[^\n]*(?:unavailable|not available)[^\n]*(?:equivalent|closest available)/i);
    expect(BASE_SYSTEM).toMatch(/todo_write[^\n]*(?:when|if)[^\n]*(?:provided|available)/i);
    expect(BASE_SYSTEM).toMatch(/do not bypass[^\n]*(?:approval|permission)/i);
  });

  it("delivers an explicitly requested evidence file immediately after a real check", () => {
    expect(BASE_SYSTEM).toMatch(/evidence file[^\n]*real check[^\n]*(?:succeeds|passes)[^\n]*immediately/i);
    expect(BASE_SYSTEM).toMatch(/requested format/i);
    expect(BASE_SYSTEM).toMatch(/not only[^\n]*(?:final|prose)|do not defer[^\n]*final/i);
  });

  it("keeps read-only evidence delivery descriptive and forbids write claims", () => {
    const readOnly = systemPromptFor("read-only");
    expect(readOnly).toMatch(/only (?:call|use) tools? (?:actually )?(?:provided|available)/i);
    expect(readOnly).toMatch(/verify[^\n]*(?:unavailable|not available)[^\n]*(?:equivalent|closest available)/i);
    expect(readOnly).toMatch(/evidence file[^\n]*(?:destination|content)[^\n]*do not claim[^\n]*created/i);
    expect(readOnly).not.toMatch(/write and deliver[^\n]*evidence file/i);
  });

  it.each(["auto", "read-only"] as const)("%s ends research once requested checks pass without repeated polish", (mode) => {
    const prompt = systemPromptFor(mode);
    expect(prompt).toMatch(/reconcile conflicts by authority and applicability/i);
    expect(prompt).toMatch(/dates, sources, and the requested format/i);
    expect(prompt).toMatch(/revise only substantive issues/i);
    expect(prompt).toMatch(/once those checks pass, answer directly/i);
    expect(prompt).toMatch(/without repeated polish/i);
    expect(prompt).toMatch(/required output or verification remains mandatory/i);
    expect(prompt).toMatch(/never claim unverified outcomes/i);
    expect(prompt).toMatch(/say explicitly when unknown/i);
  });

  it("is shorter than the previous prompt and stays shorter in read-only mode", () => {
    expect(BASE_SYSTEM.length).toBeLessThan(5_500);
    expect(BASE_SYSTEM.split("\n").length).toBeLessThanOrEqual(40);
    expect(systemPromptFor("read-only").length).toBeLessThan(BASE_SYSTEM.length);
  });
});
