import { describe, expect, it } from "vitest";
import { BASE_SYSTEM, systemPromptFor } from "../src/agent/system-prompt";

const lineStarting = (prompt: string, prefix: string): string => {
  const line = prompt.split("\n").find((candidate) => candidate.startsWith(prefix));
  if (line === undefined) throw new Error(`missing prompt line: ${prefix}`);
  return line;
};

describe("system prompt work strategy", () => {
  it("starts from user-named sources and reuses known capabilities", () => {
    expect(BASE_SYSTEM).toMatch(/user-named files\/materials/i);
    expect(BASE_SYSTEM).toMatch(/known file\/error line, or failing test/i);
    expect(BASE_SYSTEM).toMatch(/standard libraries for known formats/i);
    expect(BASE_SYSTEM).toMatch(/do not list whole directories or unrelated files by default/i);
  });

  it("produces requested files within budget and answers after verification", () => {
    expect(BASE_SYSTEM).toMatch(/produce requested files promptly within budget/i);
    expect(BASE_SYSTEM).toMatch(/use verify when provided/i);
    expect(BASE_SYSTEM).toMatch(/answer directly once checks pass/i);
    expect(BASE_SYSTEM).toMatch(/never claim unchecked success/i);
  });

  it("delegates only when complexity, independent verification, and parallel gain justify it", () => {
    const line = lineStarting(BASE_SYSTEM, "- Do not default to delegation");
    expect(line).toMatch(/complex, independently verifiable work/i);
    expect(line).toMatch(/parallel benefit outweighs added context and coordination cost/i);
    expect(line).toMatch(/simple work proceeds directly/i);
  });

  it("treats remembered lessons as background and avoids known dead ends", () => {
    expect(BASE_SYSTEM).toMatch(/lessons as background/i);
    expect(BASE_SYSTEM).toMatch(/verify current fit/i);
    expect(BASE_SYSTEM).toMatch(/do not repeat known dead ends/i);
  });

  it("uses natural concise Chinese without losing exact technical text", () => {
    expect(BASE_SYSTEM).toMatch(/match the user's language/i);
    expect(BASE_SYSTEM).toMatch(/natural, concise Chinese for Chinese/i);
    expect(BASE_SYSTEM).toMatch(/preserve code\/paths\/citations/i);
    expect(BASE_SYSTEM).toMatch(/avoid slogans and repetition/i);
  });

  it.each(["auto", "read-only"] as const)("%s keeps the shared delivery strategy", (mode) => {
    const prompt = systemPromptFor(mode);
    expect(prompt).toMatch(/user-named files\/materials/i);
    expect(prompt).toMatch(/standard libraries for known formats/i);
    expect(prompt).toMatch(/lessons as background/i);
    expect(prompt).toMatch(/match the user's language/i);
    expect(prompt).toMatch(/natural, concise Chinese for Chinese/i);
  });
});
