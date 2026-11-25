import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  anonymousMemoryPrincipal,
  MemoryIdentityError,
  type MemoryAuthority,
} from "../src/agent/memory/principal";
import { memberMemoryDir } from "../src/agent/memory/scope";
import {
  buildMemoryInjection,
  buildMemoryInjectionSafe,
  flushRecallHits,
} from "../src/agent/memory/inject";
import {
  MEMORY_INDEX,
  MEMORY_STATS_FILE,
  listTopics,
  projectMemoryDir,
  readStats,
  readTextOrNull,
  readTopicBody,
} from "../src/agent/memory/store";

vi.mock("../src/agent/memory/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent/memory/store")>();
  return {
    ...actual,
    listTopics: vi.fn(actual.listTopics),
    readStats: vi.fn(actual.readStats),
    readTextOrNull: vi.fn(actual.readTextOrNull),
    readTopicBody: vi.fn(actual.readTopicBody),
  };
});

const GENERATION = "11111111-1111-4111-8111-111111111111";
const roots: string[] = [];

async function fixture(): Promise<{ workspace: string; globalRoot: string }> {
  const workspace = await mkdtemp(join(tmpdir(), "memory-inject-"));
  const globalRoot = await mkdtemp(join(tmpdir(), "memory-inject-home-"));
  roots.push(workspace, globalRoot);
  return { workspace, globalRoot };
}

async function seedLayer(dir: string, topic: string, body: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, MEMORY_INDEX), `- ${topic} · project · 2026-01-01 · ${body}\n`);
  await writeFile(join(dir, MEMORY_STATS_FILE), JSON.stringify({ version: 1, entries: {} }));
  await writeFile(join(dir, `${topic}.md`), body);
}

function readTextPaths(): string[] {
  return vi.mocked(readTextOrNull).mock.calls.map(([path]) => String(path));
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(async () => {
  await flushRecallHits();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("identity-bound memory injection", () => {
  test("anonymous injection never reads project fixed sections", async () => {
    const { workspace, globalRoot } = await fixture();
    const project = projectMemoryDir(workspace);
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(project, "project-topic", "PROJECT_BODY");
    await seedLayer(member, "member-topic", "MEMBER_BODY");
    await writeFile(join(workspace, ".agent", "ARCHITECTURE.md"), "PRIVATE ARCH");
    await writeFile(join(workspace, ".agent", "DECISIONS.md"), "PRIVATE DECISIONS");
    const principal = { ...anonymousMemoryPrincipal("session"), scopes: ["team"] as const };

    const out = await buildMemoryInjectionSafe({
      workspace,
      globalRoot,
      principal,
      queryText: "PROJECT_BODY MEMBER_BODY",
      refState: { approved: [], declined: [] },
    });

    expect(out.injection.project).toBeNull();
    expect(out.unavailable).toBeNull();
    const paths = readTextPaths();
    expect(paths.some((path) => path.endsWith("ARCHITECTURE.md"))).toBe(false);
    expect(paths.some((path) => path.endsWith("DECISIONS.md"))).toBe(false);
    expect(paths).not.toContain(join(project, MEMORY_INDEX));
    expect(paths).not.toContain(join(project, "project-topic.md"));
    expect(vi.mocked(readStats).mock.calls.some(([dir]) => dir === project)).toBe(false);
    expect(vi.mocked(readTopicBody).mock.calls.some(([dir]) => dir === project)).toBe(false);
    expect(vi.mocked(listTopics).mock.calls.some(([dir]) => dir === project)).toBe(false);
    expect(paths).not.toContain(join(member, MEMORY_INDEX));
    expect(vi.mocked(readStats).mock.calls.some(([dir]) => dir === member)).toBe(false);
    expect(vi.mocked(readTopicBody).mock.calls.some(([dir]) => dir === member)).toBe(false);
    expect(vi.mocked(listTopics).mock.calls.some(([dir]) => dir === member)).toBe(false);
  });

  test("project-only injection never reads team or member indexes, stats, or bodies", async () => {
    const { workspace, globalRoot } = await fixture();
    const project = projectMemoryDir(workspace);
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(project, "project-topic", "PROJECT_BODY");
    await seedLayer(globalRoot, "team-topic", "TEAM_BODY");
    await seedLayer(member, "member-topic", "MEMBER_BODY");
    const principal = { kind: "anonymous", source: "session", scopes: ["project"] } as const;

    const out = await buildMemoryInjection({
      workspace,
      globalRoot,
      principal,
      queryText: "PROJECT_BODY TEAM_BODY MEMBER_BODY",
      refState: { approved: [], declined: [] },
    });

    expect(out.project).toContain("PROJECT_BODY");
    expect(out.global).toBeNull();
    const paths = readTextPaths();
    expect(paths).not.toContain(join(globalRoot, MEMORY_INDEX));
    expect(paths).not.toContain(join(globalRoot, "team-topic.md"));
    expect(paths).not.toContain(join(member, MEMORY_INDEX));
    expect(paths).not.toContain(join(member, "member-topic.md"));
    for (const dir of [globalRoot, member]) {
      expect(vi.mocked(readStats).mock.calls.some(([candidate]) => candidate === dir)).toBe(false);
      expect(vi.mocked(readTopicBody).mock.calls.some(([candidate]) => candidate === dir)).toBe(false);
      expect(vi.mocked(listTopics).mock.calls.some(([candidate]) => candidate === dir)).toBe(false);
    }
  });

  test("absent principal reads project and team but never a member generation", async () => {
    const { workspace, globalRoot } = await fixture();
    const project = projectMemoryDir(workspace);
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(project, "project-topic", "PROJECT_BODY");
    await seedLayer(globalRoot, "team-topic", "TEAM_BODY");
    await seedLayer(member, "member-topic", "MEMBER_BODY");

    const out = await buildMemoryInjection({
      workspace,
      globalRoot,
      queryText: "PROJECT_BODY TEAM_BODY MEMBER_BODY",
      refState: { approved: [], declined: [] },
    });

    expect(out.project).toContain("PROJECT_BODY");
    expect(out.global).toContain("TEAM_BODY");
    expect(out.project).not.toContain("MEMBER_BODY");
    expect(out.global).not.toContain("MEMBER_BODY");
    expect(readTextPaths()).not.toContain(join(member, MEMORY_INDEX));
    expect(vi.mocked(readStats).mock.calls.some(([dir]) => dir === member)).toBe(false);
    expect(vi.mocked(readTopicBody).mock.calls.some(([dir]) => dir === member)).toBe(false);
    expect(vi.mocked(listTopics).mock.calls.some(([dir]) => dir === member)).toBe(false);
  });

  test("identity revocation escapes the safe wrapper", async () => {
    const { workspace } = await fixture();
    await seedLayer(projectMemoryDir(workspace), "private-topic", "PRIVATE_BODY");
    const authority: MemoryAuthority = {
      resolveSession: async () => anonymousMemoryPrincipal("session"),
      resolveAgent: async () => anonymousMemoryPrincipal("worker"),
      assertCurrent: async () => { throw new MemoryIdentityError("member_removed"); },
      withMemberLock: async (_id, fn) => fn(),
    };
    await expect(buildMemoryInjectionSafe({
      workspace,
      principal: anonymousMemoryPrincipal("session"),
      authority,
      refState: { approved: [], declined: [] },
    })).rejects.toBeInstanceOf(MemoryIdentityError);
    expect(vi.mocked(readStats)).not.toHaveBeenCalled();
    expect(vi.mocked(readTextOrNull)).not.toHaveBeenCalled();
    expect(vi.mocked(readTopicBody)).not.toHaveBeenCalled();
    expect(vi.mocked(listTopics)).not.toHaveBeenCalled();
  });

  test("revocation during embedding discards the whole batch", async () => {
    const { workspace, globalRoot } = await fixture();
    const project = projectMemoryDir(workspace);
    await seedLayer(project, "alpha", "MEMBER_EMBED_CANARY");
    const principal = anonymousMemoryPrincipal("session");
    let revoked = false;
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => {
        if (revoked) throw new MemoryIdentityError("member_removed");
      },
      withMemberLock: async (_id, fn) => fn(),
    };

    await expect(buildMemoryInjection({
      workspace,
      globalRoot,
      queryText: "alpha",
      principal,
      authority,
      refState: { approved: [], declined: [] },
      embedding: {
        provider: {
          id: "revoke-after-embed",
          embed: async () => {
            revoked = true;
            return [[1, 0], [1, 0]];
          },
        },
      },
    })).rejects.toBeInstanceOf(MemoryIdentityError);
  });
});
