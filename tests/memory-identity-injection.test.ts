import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  anonymousMemoryPrincipal,
  memberMemoryPrincipal,
  MemoryIdentityError,
  withMemberMemoryLock,
  type MemoryAuthority,
} from "../src/agent/memory/principal";
import { memberMemoryDir } from "../src/agent/memory/scope";
import { selectRecallHybrid, type HybridRecallOutcome } from "../src/agent/memory/semantic";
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
  updateStats,
} from "../src/agent/memory/store";

vi.mock("../src/agent/memory/store", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent/memory/store")>();
  return {
    ...actual,
    listTopics: vi.fn(actual.listTopics),
    readStats: vi.fn(actual.readStats),
    readTextOrNull: vi.fn(actual.readTextOrNull),
    readTopicBody: vi.fn(actual.readTopicBody),
    updateStats: vi.fn(actual.updateStats),
  };
});

vi.mock("../src/agent/memory/semantic", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/agent/memory/semantic")>();
  return { ...actual, selectRecallHybrid: vi.fn(actual.selectRecallHybrid) };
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
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(member, "alpha", "MEMBER_EMBED_CANARY");
    await rm(join(member, MEMORY_STATS_FILE));
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const actualSemantic = await vi.importActual<typeof import("../src/agent/memory/semantic")>("../src/agent/memory/semantic");
    let revoked = false;
    let picksAccessed = false;
    let authorityCalls = 0;
    let postEmbeddingChecks = 0;
    let embeddingCalls = 0;
    let realOutcome: HybridRecallOutcome | undefined;
    vi.mocked(selectRecallHybrid).mockImplementationOnce(async (...args) => {
      realOutcome = await actualSemantic.selectRecallHybrid(...args);
      return {
        mode: realOutcome.mode,
        ...(realOutcome.reason === undefined ? {} : { reason: realOutcome.reason }),
        get picks() {
          picksAccessed = true;
          return realOutcome!.picks;
        },
      };
    });
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => {
        authorityCalls += 1;
        if (!revoked) return;
        postEmbeddingChecks += 1;
        expect(picksAccessed, "post-embedding revalidation must precede picks access").toBe(false);
        throw new MemoryIdentityError("member_removed");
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
          id: "revoke-member-after-embed",
          embed: async (texts) => {
            embeddingCalls += 1;
            const vectors = texts.map(() => [1, 0]);
            revoked = true;
            return vectors;
          },
        },
      },
    })).rejects.toBeInstanceOf(MemoryIdentityError);

    expect(embeddingCalls).toBe(1);
    expect(vi.mocked(selectRecallHybrid)).toHaveBeenCalledTimes(1);
    expect(realOutcome?.picks.map((pick) => pick.topic)).toEqual(["alpha"]);
    expect(authorityCalls).toBe(3);
    expect(postEmbeddingChecks).toBe(1);
    expect(picksAccessed).toBe(false);
    await flushRecallHits();
    await expect(readFile(join(member, MEMORY_STATS_FILE), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("member principal without authority fails before any memory read", async () => {
    const { workspace, globalRoot } = await fixture();
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(member, "member-topic", "MEMBER_BODY");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");

    await expect(buildMemoryInjection({
      workspace,
      globalRoot,
      principal,
      queryText: "MEMBER_BODY",
      refState: { approved: [], declined: [] },
    })).rejects.toMatchObject({ name: "MemoryIdentityError", code: "invalid_principal" });
    expect(vi.mocked(readStats)).not.toHaveBeenCalled();
    expect(vi.mocked(readTextOrNull)).not.toHaveBeenCalled();
    expect(vi.mocked(readTopicBody)).not.toHaveBeenCalled();
    expect(vi.mocked(listTopics)).not.toHaveBeenCalled();
  });

  test("member index, stats, and bodies are read under lock while embedding runs after release", async () => {
    const { workspace, globalRoot } = await fixture();
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(member, "member-topic", "MEMBER_BODY");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let lockHeld = false;
    let embeddingAfterRelease = false;
    const assertionDepths: boolean[] = [];
    const actualReadStats = vi.mocked(readStats).getMockImplementation()!;
    const actualReadText = vi.mocked(readTextOrNull).getMockImplementation()!;
    const actualReadBody = vi.mocked(readTopicBody).getMockImplementation()!;
    const memberStatsReadLocks: boolean[] = [];
    const memberIndexReadLocks: boolean[] = [];
    const memberBodyReadLocks: boolean[] = [];
    vi.mocked(readStats).mockImplementation(async (...args) => {
      if (args[0] === member) memberStatsReadLocks.push(lockHeld);
      return actualReadStats(...args);
    });
    vi.mocked(readTextOrNull).mockImplementation(async (...args) => {
      if (String(args[0]) === join(member, MEMORY_INDEX)) memberIndexReadLocks.push(lockHeld);
      return actualReadText(...args);
    });
    vi.mocked(readTopicBody).mockImplementation(async (...args) => {
      if (args[0] === member) memberBodyReadLocks.push(lockHeld);
      return actualReadBody(...args);
    });
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => { assertionDepths.push(lockHeld); },
      withMemberLock: async (_memberId, fn) => {
        lockHeld = true;
        try {
          return await fn();
        } finally {
          lockHeld = false;
        }
      },
    };

    try {
      const out = await buildMemoryInjection({
        workspace,
        globalRoot,
        queryText: "MEMBER_BODY",
        principal,
        authority,
        refState: { approved: [], declined: [] },
        embedding: {
          provider: {
            id: "member-after-lock",
            embed: async () => {
              embeddingAfterRelease = !lockHeld;
              return [[1, 0], [1, 0]];
            },
          },
        },
      });

      expect(out.recall).toEqual(["member-topic"]);
      expect(out.recallBlock).toContain("MEMBER_BODY");
      expect(memberStatsReadLocks.length).toBeGreaterThan(0);
      expect(memberIndexReadLocks.length).toBeGreaterThan(0);
      expect(memberBodyReadLocks.length).toBeGreaterThan(0);
      expect(memberStatsReadLocks.every(Boolean)).toBe(true);
      expect(memberIndexReadLocks.every(Boolean)).toBe(true);
      expect(memberBodyReadLocks.every(Boolean)).toBe(true);
      expect(embeddingAfterRelease).toBe(true);
      expect(assertionDepths).toContain(true);

      await flushRecallHits();
      const stats = await readStats(member);
      expect(stats["member-topic"]?.hits).toBe(1);
      expect(assertionDepths.filter(Boolean).length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.mocked(readStats).mockImplementation(actualReadStats);
      vi.mocked(readTextOrNull).mockImplementation(actualReadText);
      vi.mocked(readTopicBody).mockImplementation(actualReadBody);
    }
  });

  test("revoked pending member RECALL hit is discarded after lock wait without warning or write", async () => {
    const { workspace, globalRoot } = await fixture();
    const home = globalRoot;
    const member = memberMemoryDir(home, "m1", GENERATION);
    await seedLayer(member, "member-topic", "alpha beta gamma");
    await rm(join(member, MEMORY_STATS_FILE));
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let removed = false;
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => { if (removed) throw new MemoryIdentityError("member_removed"); },
      withMemberLock: (memberId, fn) => withMemberMemoryLock(home, memberId, fn),
    };
    const injected = await buildMemoryInjection({
      workspace,
      globalRoot,
      queryText: "alpha beta gamma",
      principal,
      authority,
      refState: { approved: [], declined: [] },
    });
    expect(injected.recall).toEqual(["member-topic"]);

    let releaseHolder!: () => void;
    let notifyHolder!: () => void;
    const holderEntered = new Promise<void>((resolve) => { notifyHolder = resolve; });
    const holderGate = new Promise<void>((resolve) => { releaseHolder = resolve; });
    const holder = withMemberMemoryLock(home, "m1", async () => {
      notifyHolder();
      await holderGate;
    });
    await holderEntered;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const flushing = flushRecallHits();
    removed = true;
    releaseHolder();
    await holder;
    await flushing;

    expect(warning).not.toHaveBeenCalled();
    await expect(readFile(join(member, MEMORY_STATS_FILE), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("revoked pending shared RECALL hits from a member are discarded under the member lock", async () => {
    const { workspace, globalRoot } = await fixture();
    const project = projectMemoryDir(workspace);
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(project, "project-topic", "alpha beta gamma");
    await seedLayer(globalRoot, "team-topic", "alpha beta gamma");
    await seedLayer(member, "member-topic", "alpha beta gamma");
    await Promise.all([
      rm(join(project, MEMORY_STATS_FILE)),
      rm(join(globalRoot, MEMORY_STATS_FILE)),
      rm(join(member, MEMORY_STATS_FILE)),
    ]);
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let removed = false;
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => { if (removed) throw new MemoryIdentityError("member_removed"); },
      withMemberLock: (memberId, fn) => withMemberMemoryLock(globalRoot, memberId, fn),
    };
    const injected = await buildMemoryInjection({
      workspace,
      globalRoot,
      queryText: "alpha beta gamma",
      principal,
      authority,
      refState: { approved: [], declined: [] },
    });
    expect(injected.recall).toEqual(["project-topic", "team-topic", "member-topic"]);

    let releaseHolder!: () => void;
    let notifyHolder!: () => void;
    const holderEntered = new Promise<void>((resolve) => { notifyHolder = resolve; });
    const holderGate = new Promise<void>((resolve) => { releaseHolder = resolve; });
    const holder = withMemberMemoryLock(globalRoot, "m1", async () => {
      notifyHolder();
      await holderGate;
    });
    await holderEntered;
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const flushing = flushRecallHits();
    removed = true;
    releaseHolder();
    await holder;
    await flushing;

    expect(warning).not.toHaveBeenCalled();
    await expect(readFile(join(project, MEMORY_STATS_FILE), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(globalRoot, MEMORY_STATS_FILE), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(join(member, MEMORY_STATS_FILE), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("revocation during member embedding discards the whole batch", async () => {
    const { workspace, globalRoot } = await fixture();
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(member, "member-topic", "alpha MEMBER_EMBED_CANARY");
    await rm(join(member, MEMORY_STATS_FILE));
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let revoked = false;
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => { if (revoked) throw new MemoryIdentityError("member_removed"); },
      withMemberLock: async (_memberId, fn) => fn(),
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
          id: "revoke-member-after-embed",
          embed: async () => {
            revoked = true;
            return [[1, 0], [1, 0]];
          },
        },
      },
    })).rejects.toBeInstanceOf(MemoryIdentityError);
    await flushRecallHits();
    await expect(readFile(join(member, MEMORY_STATS_FILE), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("ordinary member stats IO failure still warns", async () => {
    const { workspace, globalRoot } = await fixture();
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(member, "member-topic", "alpha beta gamma");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => {},
      withMemberLock: async (_memberId, fn) => fn(),
    };
    const injected = await buildMemoryInjection({
      workspace,
      globalRoot,
      queryText: "alpha beta gamma",
      principal,
      authority,
      refState: { approved: [], declined: [] },
    });
    expect(injected.recall).toEqual(["member-topic"]);
    vi.mocked(updateStats).mockRejectedValueOnce(new Error("disk unavailable"));
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});

    await flushRecallHits();

    expect(warning).toHaveBeenCalledTimes(1);
    expect(String(warning.mock.calls[0]?.[1])).toContain("disk unavailable");
  });

  test("identity is revalidated after external-reference approval before returning", async () => {
    const { workspace, globalRoot } = await fixture();
    const member = memberMemoryDir(globalRoot, "m1", GENERATION);
    await seedLayer(member, "member-topic", "MEMBER_BODY");
    await mkdir(join(workspace, ".agent"), { recursive: true });
    await writeFile(join(workspace, ".agent", "ARCHITECTURE.md"), "see @/outside/reference.md");
    const principal = memberMemoryPrincipal("m1", GENERATION, "session");
    let revoked = false;
    const authority: MemoryAuthority = {
      resolveSession: async () => principal,
      resolveAgent: async () => principal,
      assertCurrent: async () => { if (revoked) throw new MemoryIdentityError("member_removed"); },
      withMemberLock: async (_memberId, fn) => fn(),
    };

    await expect(buildMemoryInjection({
      workspace,
      globalRoot,
      principal,
      authority,
      refState: { approved: [], declined: [] },
      onExternalRef: async () => { revoked = true; return true; },
      persistRefDecision: async () => {},
    })).rejects.toBeInstanceOf(MemoryIdentityError);
  });
});
