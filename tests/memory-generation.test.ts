import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { memberMemoryDir } from "../src/agent/memory/scope";
import { memberMemoryWriteDir } from "../src/agent/memory/store";

const GENERATION_1 = "11111111-1111-4111-8111-111111111111";
const GENERATION_2 = "22222222-2222-4222-8222-222222222222";

describe("member generation directories", () => {
  test("legacy remains the old directory", () => {
    expect(memberMemoryDir("/tmp/memory", "m1")).toBe("/tmp/memory/members/m1");
  });
  test("new generations are isolated", () => {
    expect(memberMemoryDir("/tmp/memory", "m1", GENERATION_1)).toBe(`/tmp/memory/members/m1/generations/${GENERATION_1}`);
    expect(memberMemoryDir("/tmp/memory", "m1", GENERATION_2)).toBe(`/tmp/memory/members/m1/generations/${GENERATION_2}`);
  });
  test("id and generation cannot escape the member directory", () => {
    expect(() => memberMemoryDir("/tmp/memory", "../m1", GENERATION_1)).toThrow();
    expect(() => memberMemoryDir("/tmp/memory", "m1", "../g1")).toThrow();
    expect(() => memberMemoryDir("/tmp/memory", "m1", "legacy/../g1")).toThrow();
    expect(() => memberMemoryDir("/tmp/memory", "m1", "g1")).toThrow();
  });
});

describe("member write directory boundary", () => {
  test("legacy and generation writes resolve only the selected directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "cairn-member-generation-"));
    const home = join(root, "memory");
    try {
      await mkdir(home);
      const canonicalHome = await realpath(home);
      await expect(memberMemoryWriteDir(home, "m1", "legacy")).resolves.toBe(join(canonicalHome, "members", "m1"));
      await expect(memberMemoryWriteDir(home, "m1", GENERATION_1)).resolves.toBe(
        join(canonicalHome, "members", "m1", "generations", GENERATION_1),
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symbolic-link loop errors do not echo the memory path", async () => {
    const root = await mkdtemp(join(tmpdir(), "cairn-member-generation-"));
    const home = join(root, "memory");
    try {
      await mkdir(join(home, "members"), { recursive: true });
      await symlink("m1", join(home, "members", "m1"), "dir");
      const error = await memberMemoryWriteDir(home, "m1", GENERATION_1).then(
        () => null,
        (cause: unknown) => cause,
      );
      expect(error).toMatchObject({ code: "call_failed", message: "成员记忆不能通过符号链接访问" });
      expect(error).toBeInstanceOf(Error);
      if (error instanceof Error) expect(error.message).not.toContain(home);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("symbolic links cannot redirect a member write", async () => {
    const root = await mkdtemp(join(tmpdir(), "cairn-member-generation-"));
    const home = join(root, "memory");
    const outside = join(root, "outside");
    try {
      await mkdir(join(home, "members"), { recursive: true });
      await mkdir(outside);
      await symlink(outside, join(home, "members", "m1"), "dir");
      await expect(memberMemoryWriteDir(home, "m1", GENERATION_1)).rejects.toMatchObject({ code: "call_failed" });
      await expect(memberMemoryWriteDir(home, "m1", "legacy")).rejects.toMatchObject({ code: "call_failed" });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
