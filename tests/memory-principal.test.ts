import { describe, expect, test } from "vitest";
import {
  MemoryIdentityError,
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  memoryScopesOf,
  withMemberMemoryLock,
} from "../src/agent/memory/principal";
const GENERATION = "11111111-1111-4111-8111-111111111111";

describe("memory principal policy", () => {
  test("anonymous and member scopes are closed and source-tagged", () => {
    expect(anonymousMemoryPrincipal("session")).toEqual({
      kind: "anonymous", source: "session", scopes: ["project", "team"],
    });
    expect(memberMemoryPrincipal("m1", GENERATION, "worker")).toEqual({
      kind: "member", source: "worker", memberId: "m1", memoryGeneration: GENERATION,
      scopes: ["project", "team", "member"],
    });
    expect(memoryScopesOf(memberMemoryPrincipal("m1", GENERATION, "session"))).toEqual(["project", "team", "member"]);
  });

  test("identity errors carry a stable non-content code", () => {
    const error = new MemoryIdentityError("member_removed");
    expect(error.code).toBe("member_removed");
    expect(error.message).not.toContain("/members/");
  });

  test("invalid member identities fail closed without echoing private values", () => {
    for (const memberId of ["../private", "a/b", "", "x".repeat(65)]) {
      expect(() => memberMemoryPrincipal(memberId, GENERATION, "worker")).toThrowError(
        expect.objectContaining({ name: "MemoryIdentityError", code: "invalid_principal" }),
      );
    }
    for (const generation of ["g1", "../private", "legacy/../g1", "11111111-1111-1111-8111-111111111111"]) {
      expect(() => memberMemoryPrincipal("m1", generation, "worker")).toThrowError(
        expect.objectContaining({ name: "MemoryIdentityError", code: "invalid_principal" }),
      );
    }
    expect(memberMemoryPrincipal("m1", "legacy", "worker")).toMatchObject({ memoryGeneration: "legacy" });
  });

  test("member lock serializes the same normalized home and id", async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const first = withMemberMemoryLock("/tmp/memory-lock-serialization", "m1", async () => {
      order.push("first:start"); await gate; order.push("first:end");
    });
    const second = withMemberMemoryLock("/tmp/memory-lock-serialization/", "m1", async () => { order.push("second"); });
    await Promise.resolve();
    expect(order).toEqual(["first:start"]);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(["first:start", "first:end", "second"]);
  });

  test("a rejected lock job does not poison its queue", async () => {
    const order: string[] = [];
    const first = withMemberMemoryLock("/tmp/memory-lock-rejection", "m1", async () => {
      order.push("first");
      throw new Error("expected failure");
    });
    const second = withMemberMemoryLock("/tmp/memory-lock-rejection", "m1", async () => { order.push("second"); });
    await expect(first).rejects.toThrow("expected failure");
    await expect(second).resolves.toBeUndefined();
    expect(order).toEqual(["first", "second"]);
  });
});
