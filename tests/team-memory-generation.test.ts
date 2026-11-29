import { describe, expect, test } from "vitest";
import { memberPatch, projectMembers } from "../src/agent/team/members";

const generation = "11111111-1111-4111-8111-111111111111";
const records = (patch: Record<string, string>) => [{ at: 1, patch }];

describe("member memory generation profile", () => {
  test("new generation survives ordinary edits and removal", () => {
    const created = projectMembers(records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: generation })), "read-only");
    expect(created.members[0]?.memoryGeneration).toBe(generation);
    const edited = projectMembers([
      ...records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: generation })),
      { at: 2, patch: memberPatch("m1", { role: "R2" }) },
    ], "read-only");
    expect(edited.members[0]?.memoryGeneration).toBe(generation);
    const removed = projectMembers([
      ...records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: generation })),
      { at: 2, patch: memberPatch("m1", { removed: "1" }) },
      { at: 3, patch: memberPatch("m1", { removed: "0" }) },
    ], "read-only");
    expect(removed.members[0]?.memoryGeneration).toBe(generation);
  });

  test("malformed generation is rejected without creating half a profile", () => {
    const roster = projectMembers(records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: "../g1" })), "read-only");
    expect(roster.members).toEqual([]);
    expect(roster.rejected.length).toBeGreaterThan(0);
  });

  test("legacy generation remains an explicit valid profile value", () => {
    const roster = projectMembers(records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: "legacy" })), "read-only");
    expect(roster.members[0]?.memoryGeneration).toBe("legacy");
    expect(roster.rejected).toEqual([]);
  });

  test("malformed edit keeps the last valid generation", () => {
    const roster = projectMembers([
      ...records(memberPatch("m1", { name: "M", role: "R", memoryGeneration: generation })),
      { at: 2, patch: memberPatch("m1", { role: "R2", memoryGeneration: "not-a-uuid" }) },
    ], "read-only");
    expect(roster.members[0]).toMatchObject({ role: "R2", memoryGeneration: generation });
    expect(roster.rejected).toHaveLength(1);
  });
});
