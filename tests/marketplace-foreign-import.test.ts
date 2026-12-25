import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CURATED_MARKETPLACE_ENTRIES,
  curatedMarketplaceCatalog,
} from "../src/agent/plugins/curated-catalog";
import { PluginRuntime, userPluginsDirOf } from "../src/agent/plugins";
import { classifyForeignPlugin } from "../src/agent/plugins/foreign";
import {
  parseMarketplaceCatalog,
  signedMarketplaceEnvelope,
} from "../src/agent/plugins/marketplace";
import {
  normalizeGitHubPluginInput,
  stageGitPlugin,
  type GitRunner,
} from "../src/main/plugin-git-stage";
import {
  PluginInstallJobManager,
  type PluginSourceResolver,
} from "../src/main/plugin-install-jobs";
import {
  buildPluginInstallPreview,
  setPluginFeatureToggles,
} from "../src/main/plugin-install-operations";
import {
  InstalledPluginRegistry,
  type InstalledPluginRecord,
} from "../src/main/plugin-install-registry";
import {
  loadAnthropicPlugins,
  loadMarketplaceWithCuratedFallback,
  marketplaceSourceConfigFromEnv,
} from "../src/main/plugin-marketplace-store";
import { ANTHROPIC_PLUGINS_REPO, parsePluginSource, samePluginSourceIdentity } from "../src/main/plugin-source";
import { pluginDirectorySha256 } from "../src/main/plugin-local-stage";

const NOW = Date.parse("2026-12-16T02:00:00.000Z");
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const pair = generateKeyPairSync("ed25519");
const PUBLIC_KEY = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
const PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();

const dirs: string[] = [];

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-m4-track-c-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeFileTree(root: string, relPath: string, content: string): void {
  const full = join(root, relPath);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content, "utf8");
}

describe("curated marketplace catalog & offline fallback", () => {
  it("provides built-in curated entries including office-xlsx, office-docx, office-pptx and workflows", () => {
    const ids = CURATED_MARKETPLACE_ENTRIES.map((entry) => entry.id);
    expect(ids).toEqual(expect.arrayContaining([
      "office-xlsx",
      "office-docx",
      "office-pptx",
      "code-review-workflow",
      "deep-research-workflow",
    ]));
    for (const entry of CURATED_MARKETPLACE_ENTRIES) {
      expect(entry.version).toMatch(/^\d+\.\d+\.\d+/);
      expect(["AGPL-3.0-only", "MIT"]).toContain(entry.license);
      expect(entry.readWriteScope.length).toBeGreaterThan(0);
      expect(Array.isArray(entry.permissions)).toBe(true);
      expect(["direct", "needs-env", "needs-adapter"]).toContain(entry.compatibility);
    }

    const catalog = curatedMarketplaceCatalog();
    expect(parseMarketplaceCatalog(catalog).entries).toHaveLength(CURATED_MARKETPLACE_ENTRIES.length);
  });

  it("reports remoteStatus=unconfigured while keeping curated entries browsable when env vars are unset", async () => {
    const readout = await loadMarketplaceWithCuratedFallback(
      { refresh: "auto" },
      marketplaceSourceConfigFromEnv({}),
      {
        dir: scratch(),
        now: () => NOW,
        fetchImpl: vi.fn(async () => {
          throw new Error("should not fetch when unconfigured");
        }) as unknown as typeof fetch,
      },
    );
    expect(readout.status).toBe("unavailable");
    expect(readout.remoteStatus).toBe("unconfigured");
    expect(readout.catalog).toBeNull();
    expect(readout.note).toContain("CAIRN_PLUGIN_MARKETPLACE_URL");
    expect(readout.curated?.entries.map((e) => e.id)).toContain("office-xlsx");
  });

  it("preserves Ed25519 signature verification and cache fallback when remote env vars are configured", async () => {
    const dir = scratch();
    const remoteCatalog = parseMarketplaceCatalog({
      schemaVersion: 1,
      revision: "2026-12-16.1",
      generatedAt: "2026-12-15T00:00:00.000Z",
      expiresAt: "2026-12-25T00:00:00.000Z",
      packageHosts: ["plugins.example.com"],
      entries: [{
        id: "remote-tool",
        name: "Remote Tool",
        summary: "Signed remote plugin.",
        author: "Cairn",
        sourceUrl: "https://github.com/example/remote-tool",
        license: "MIT",
        version: "1.0.0",
        publishedAt: "2026-12-15T00:00:00.000Z",
        packageUrl: "https://plugins.example.com/remote-tool-1.0.0.tgz",
        sha256: "b".repeat(64),
        sizeBytes: 2048,
        capabilities: { skills: 1, commands: 0, agents: 0, hooks: 0, mcp: 0, lsp: 0 },
        permissions: ["filesystem:read"],
        minAppVersion: "0.1.0",
      }],
      shelves: [{ id: "featured", title: "精选", entryIds: ["remote-tool"] }],
    });
    const envelope = signedMarketplaceEnvelope(remoteCatalog, PRIVATE_KEY, "k1");
    const config = marketplaceSourceConfigFromEnv({
      CAIRN_PLUGIN_MARKETPLACE_URL: "https://catalog.example.com/marketplace.json",
      CAIRN_PLUGIN_MARKETPLACE_KEYS_JSON: JSON.stringify([{ id: "k1", pem: PUBLIC_KEY }]),
    });

    const live = await loadMarketplaceWithCuratedFallback(
      { refresh: "force" },
      config,
      {
        dir,
        now: () => NOW,
        fetchImpl: async () => new Response(JSON.stringify(envelope), { status: 200 }),
      },
    );
    expect(live.status).toBe("ready");
    expect(live.remoteStatus).toBe("ready");
    expect(live.origin).toBe("live");
    expect(live.catalog?.entries[0]?.id).toBe("remote-tool");
    expect(live.curated?.entries.length).toBeGreaterThan(0);

    // Tampered response rolls back to verified cache
    const tampered = await loadMarketplaceWithCuratedFallback(
      { refresh: "force" },
      config,
      {
        dir,
        now: () => NOW,
        fetchImpl: async () => new Response(JSON.stringify({
          ...envelope,
          signature: Buffer.alloc(64, 1).toString("base64"),
        }), { status: 200 }),
      },
    );
    expect(tampered.status).toBe("ready");
    expect(tampered.origin).toBe("cache");
    expect(tampered.remoteStatus).toBe("ready");
  });
});

describe("unified GitHub HTTPS normalization & staging", () => {
  it("normalizes GitHub shorthand, repo URL, and /tree/<ref> URLs safely", () => {
    expect(normalizeGitHubPluginInput({ repositoryUrl: "acme/demo-plugin" })).toEqual({
      repositoryUrl: "https://github.com/acme/demo-plugin",
    });
    expect(normalizeGitHubPluginInput({ repositoryUrl: "https://github.com/acme/demo-plugin/tree/v2.1.0" })).toEqual({
      repositoryUrl: "https://github.com/acme/demo-plugin",
      ref: "v2.1.0",
    });
    expect(normalizeGitHubPluginInput({
      repositoryUrl: "https://github.com/acme/demo-plugin/tree/feat/alpha",
      ref: "override-branch",
    })).toEqual({
      repositoryUrl: "https://github.com/acme/demo-plugin",
      ref: "override-branch",
    });
  });

  it("stages normalized /tree/<ref> and rejects SSH, credentials, non-HTTPS, and private IPs", async () => {
    const runGit: GitRunner = vi.fn(async (args) => {
      if (args.includes("clone")) {
        const dest = args.at(-1)!;
        writeFileTree(dest, ".claude-plugin/plugin.json", JSON.stringify({ name: "demo-plugin", version: "1.0.0" }));
        mkdirSync(join(dest, ".git"), { recursive: true });
        return "";
      }
      if (args.includes("rev-parse")) return COMMIT;
      throw new Error("unexpected git command");
    });

    const staged = await stageGitPlugin({
      repositoryUrl: "https://github.com/acme/demo-plugin/tree/release-1.0",
      destination: join(scratch(), "clone"),
      runGit,
      lookup: async () => ["140.82.114.4"],
    });
    expect(staged.source).toEqual({
      kind: "git",
      repositoryUrl: "https://github.com/acme/demo-plugin",
      ref: "release-1.0",
      commit: COMMIT,
    });

    for (const bad of [
      "http://github.com/acme/demo",
      "git@github.com:acme/demo.git",
      "ssh://git@github.com/acme/demo.git",
      "https://user:pass@github.com/acme/demo",
      "https://127.0.0.1/acme/demo",
      "https://192.168.1.10/acme/demo",
    ]) {
      await expect(stageGitPlugin({
        repositoryUrl: bad,
        destination: join(scratch(), "bad"),
        runGit,
        lookup: async () => ["140.82.114.4"],
      })).rejects.toThrow();
    }
  });
});

describe("Anthropic GitHub discovery", () => {
  it("keeps only direct official children and rejects an invalid feed", async () => {
    const plugin = { name: "code-review", source: "./plugins/code-review", description: "Review" };
    const plugins = [plugin, plugin, { ...plugin, source: "../escape" },
      { ...plugin, name: "external", source: { source: "url", url: "https://example.com" } },
      { ...plugin, name: "../escape", source: "./plugins/../escape" }];
    expect(await loadAnthropicPlugins(async () => Response.json({ name: "claude-plugins-official", plugins })))
      .toEqual([{ name: "code-review", description: "Review" }]);
    await expect(loadAnthropicPlugins(async () => Response.json({ plugins }))).rejects.toThrow();
  });

  it("stages and fingerprints only the selected directory, keeping source identity on reload", async () => {
    const staged = await stageGitPlugin({
      repositoryUrl: ANTHROPIC_PLUGINS_REPO, ref: "main", subdir: "plugins/code-review",
      destination: join(scratch(), "clone"), lookup: async () => ["140.82.114.4"],
      runGit: async (args) => {
        if (!args.includes("clone")) return COMMIT;
        writeFileTree(args.at(-1)!, "plugins/code-review/.claude-plugin/plugin.json", '{"name":"code-review"}');
        writeFileTree(args.at(-1)!, "plugins/other/file.txt", "unrelated");
        return "";
      },
    });
    expect(staged.root).toMatch(/plugins\/code-review$/);
    expect(staged.packageSha256).toBe(await pluginDirectorySha256(staged.root));
    expect(parsePluginSource(staged.source)).toEqual(staged.source);
    const other = parsePluginSource({ ...staged.source, subdir: "plugins/other" });
    expect(samePluginSourceIdentity(other, staged.source)).toBe(false);
    expect(() => parsePluginSource({ ...staged.source, subdir: "plugins/../escape" })).toThrow();
    expect(() => parsePluginSource({ ...staged.source, repositoryUrl: "https://example.com/other" })).toThrow();
  });
});

describe("foreign 3-way compatibility classifier & pre-install preview", () => {
  it("classifies declarative + stdio-node MCP with mapped tools as direct (直接可用)", () => {
    const root = scratch();
    writeFileTree(root, ".claude-plugin/plugin.json", JSON.stringify({
      name: "clean-plugin",
      version: "1.2.0",
      license: "MIT",
      mcpServers: {
        localfs: { command: "node", args: ["server.mjs"] },
      },
    }));
    writeFileTree(root, "skills/hello/SKILL.md", "---\nname: hello\ndescription: Hello\nallowed-tools: Read, Grep\n---\nBody\n");
    writeFileTree(root, "agents/reviewer.md", "---\nname: reviewer\ntools: Read, Bash\n---\nReview\n");
    writeFileTree(root, "commands/check.md", "---\ndescription: Check\n---\nRun check\n");

    const classified = classifyForeignPlugin(root);
    expect(classified.classification).toBe("direct");
    expect(classified.label).toBe("直接可用");
    expect(classified.missingEnvOrConfig).toEqual([]);
    expect(classified.unsupportedFeatures).toEqual([]);

    const preview = buildPluginInstallPreview(root, undefined, classified);
    expect(preview).toMatchObject({
      version: "1.2.0",
      license: "MIT",
      compatibility: "direct",
      compatibilityLabel: "直接可用",
    });
    expect(preview.readWriteScope).toEqual(expect.arrayContaining(["skills/", "commands/", "agents/", "workspace:read"]));
    expect(preview.addedPermissions).toEqual(expect.arrayContaining(["mcp:localfs", "process:stdio", "command:check", "shell:run_shell"]));
  });

  it("classifies userConfig / API keys / external HTTP-SSE MCP as needs-env (需配置外部服务)", () => {
    const root = scratch();
    writeFileTree(root, ".claude-plugin/plugin.json", JSON.stringify({
      name: "remote-mcp-plugin",
      version: "2.0.0",
      license: "AGPL-3.0-only",
      userConfig: {
        API_KEY: { type: "string", sensitive: true, required: true },
      },
      mcpServers: {
        cloud: {
          type: "http",
          url: "https://api.example.com/mcp",
          headers: { Authorization: "Bearer ${user_config.API_KEY}" },
        },
      },
    }));

    const classified = classifyForeignPlugin(root);
    expect(classified.classification).toBe("needs-env");
    expect(classified.label).toBe("需配置外部服务");
    expect(classified.missingEnvOrConfig).toEqual(expect.arrayContaining([
      "userConfig:API_KEY",
      "mcp:cloud:http",
    ]));

    const objectClassified = classifyForeignPlugin({
      mcpServers: {
        sseSrv: { type: "sse", url: "https://events.example.com/sse", env: { SERVICE_TOKEN: "" } },
      },
    });
    expect(objectClassified.classification).toBe("needs-env");
    expect(objectClassified.label).toBe("需配置外部服务");
  });

  it("classifies in-process JS plugins, unmapped foreign tools, and agent hooks as needs-adapter (需要适配)", () => {
    const jsRoot = scratch();
    writeFileTree(jsRoot, ".claude-plugin/plugin.json", JSON.stringify({ name: "js-plugin", version: "1.0.0" }));
    writeFileTree(jsRoot, "extensions/runtime.ts", "export default function () {}");
    const jsClass = classifyForeignPlugin(jsRoot);
    expect(jsClass.classification).toBe("needs-adapter");
    expect(jsClass.label).toBe("需要适配");
    expect(jsClass.unsupportedFeatures).toContain("code-plugin:extensions");

    const toolRoot = scratch();
    writeFileTree(toolRoot, "agents/planner.md", "---\nname: planner\ntools: Read, UnknownForeignTool\n---\nBody\n");
    const toolClass = classifyForeignPlugin(toolRoot);
    expect(toolClass.classification).toBe("needs-adapter");
    expect(toolClass.unsupportedFeatures).toContain("tool:UnknownForeignTool");

    const hookClass = classifyForeignPlugin({
      hooks: {
        PreToolUse: [{ hooks: [{ type: "agent" }] }],
      },
    });
    expect(hookClass.classification).toBe("needs-adapter");
    expect(hookClass.label).toBe("需要适配");
    expect(hookClass.unsupportedFeatures).toContain("hook:PreToolUse:agent");
    expect(hookClass.reasons).toContain("Hook「PreToolUse」使用了不支持的处理器类型「agent」");

    const loadedHookClass = classifyForeignPlugin({
      hooks: [{ event: "PostToolUse", loaded: true, handler: { type: "agent" } }],
    });
    expect(loadedHookClass.classification).toBe("needs-adapter");
    expect(loadedHookClass.unsupportedFeatures).toContain("hook:PostToolUse:agent");
    expect(loadedHookClass.reasons).toContain("Hook「PostToolUse」使用了不支持的处理器类型「agent」");

    const rejectedHookClass = classifyForeignPlugin({
      hooks: [{ event: "PostToolUse", loaded: false, handler: { type: "command" } }],
    });
    expect(rejectedHookClass.classification).toBe("needs-adapter");
    expect(rejectedHookClass.unsupportedFeatures).toContain("hook:PostToolUse:rejected");
    expect(rejectedHookClass.reasons).toContain("Hook「PostToolUse」处理器形态不支持");
  });

  it("populates review.preview through PluginInstallJobManager", async () => {
    const pluginDataRoot = scratch();
    const registry = new InstalledPluginRegistry(join(pluginDataRoot, "installed.json"), () => NOW);
    const sourceResolver: PluginSourceResolver = {
      resolve: async (_req, context) => {
        const root = join(context.stageDir, "pkg");
        writeFileTree(root, ".claude-plugin/plugin.json", JSON.stringify({
          name: "github-demo",
          version: "1.4.0",
          license: "MIT",
          userConfig: { TOKEN: { type: "string", sensitive: true } },
        }));
        writeFileTree(root, "skills/s1/SKILL.md", "---\nname: s1\ndescription: Skill\n---\nBody\n");
        return {
          root,
          packageSha256: await pluginDirectorySha256(root),
          source: {
            kind: "git",
            repositoryUrl: "https://github.com/acme/github-demo",
            ref: "v1.4.0",
            commit: COMMIT,
          },
        };
      },
    };

    const jobs = new PluginInstallJobManager({
      pluginDataRoot,
      registry,
      now: () => NOW,
      sourceResolver,
    });

    const job = await jobs.startImport({
      kind: "git",
      repositoryUrl: "https://github.com/acme/github-demo/tree/v1.4.0",
    }, "user", null);
    const reviewed = await jobs.wait(job.id);
    expect(reviewed.state).toBe("review");
    expect(reviewed.review?.preview).toMatchObject({
      version: "1.4.0",
      license: "MIT",
      compatibility: "needs-env",
      compatibilityLabel: "需配置外部服务",
    });
  });
});

describe("independent MCP/Hooks disable & permission revocation", () => {
  it("persists mcpEnabled, hooksEnabled, and revokedPermissions cleanly in v2 registry", async () => {
    const pluginDataRoot = scratch();
    const registryFile = join(pluginDataRoot, "installed.json");
    const disabledRoot = join(pluginDataRoot, "marketplace", "disabled", "user", "toggle-plugin");
    writeFileTree(disabledRoot, ".claude-plugin/plugin.json", JSON.stringify({
      name: "toggle-plugin",
      version: "1.0.0",
    }));

    const registry = new InstalledPluginRegistry(registryFile, () => NOW);
    const initial: InstalledPluginRecord = {
      entryId: "toggle-plugin",
      manifestName: "toggle-plugin",
      version: "1.0.0",
      sha256: "a".repeat(64),
      fingerprint: "f".repeat(32),
      source: { kind: "local", sourcePath: "/tmp/toggle-plugin" },
      scope: "user",
      workspace: null,
      enabled: false,
      installedAt: new Date(NOW - 5_000).toISOString(),
      updatedAt: new Date(NOW - 5_000).toISOString(),
    };
    await registry.upsert(initial);

    // Existing v2 records without toggles remain untouched
    expect(await registry.get("toggle-plugin", "user", null)).toEqual(initial);

    const afterMcp = await setPluginFeatureToggles({
      pluginDataRoot,
      registry,
      entryId: "toggle-plugin",
      scope: "user",
      workspace: null,
      toggles: { mcpEnabled: false },
      now: () => NOW,
    });
    expect(afterMcp.mcpEnabled).toBe(false);
    expect(afterMcp.hooksEnabled).toBeUndefined();

    const afterHooksAndRevoke = await setPluginFeatureToggles({
      pluginDataRoot,
      registry,
      entryId: "toggle-plugin",
      scope: "user",
      workspace: null,
      toggles: {
        hooksEnabled: false,
        revokedPermissions: ["network:https", "shell:verify", "network:https"],
      },
      now: () => NOW + 1_000,
    });
    expect(afterHooksAndRevoke.mcpEnabled).toBe(false);
    expect(afterHooksAndRevoke.hooksEnabled).toBe(false);
    expect(afterHooksAndRevoke.revokedPermissions).toEqual(["network:https", "shell:verify"]);

    // Reload from disk to verify v2 persistence
    const reloaded = new InstalledPluginRegistry(registryFile, () => NOW);
    const persisted = await reloaded.get("toggle-plugin", "user", null);
    expect(persisted).toEqual(afterHooksAndRevoke);
    expect(JSON.parse(readFileSync(registryFile, "utf8")).schemaVersion).toBe(2);
  });

  it("enforces mcpEnabled, hooksEnabled, and revokedPermissions=['mcp'] in PluginRuntime.load while keeping the plugin loaded", async () => {
    const workspace = scratch();
    const pluginDataRoot = scratch();
    const userPluginsDir = userPluginsDirOf(pluginDataRoot);
    const pluginRoot = join(userPluginsDir, "toggled-runtime");

    writeFileTree(pluginRoot, ".claude-plugin/plugin.json", JSON.stringify({
      name: "toggled-runtime",
      version: "1.0.0",
      mcpServers: {
        localfs: { command: "node", args: ["server.mjs"] },
      },
    }));
    writeFileTree(pluginRoot, "skills/hello/SKILL.md", "---\nname: hello\ndescription: Hello skill\n---\nBody\n");
    writeFileTree(pluginRoot, "commands/check.md", "---\ndescription: Check\n---\nRun check\n");
    writeFileTree(pluginRoot, "agents/reviewer.md", "---\nname: reviewer\ntools: Read\n---\nReview\n");
    writeFileTree(pluginRoot, ".lsp.json", JSON.stringify({
      servers: { stub: { command: "node", args: ["server.mjs"] } },
    }));
    writeFileTree(pluginRoot, "hooks/hooks.json", JSON.stringify({
      hooks: {
        SessionStart: [{ hooks: [{ type: "prompt", prompt: "hello" }] }],
      },
    }));

    const registry = new InstalledPluginRegistry(join(pluginDataRoot, "installed.json"), () => NOW);
    await registry.upsert({
      entryId: "toggled-runtime",
      manifestName: "toggled-runtime",
      version: "1.0.0",
      sha256: "a".repeat(64),
      fingerprint: "f".repeat(32),
      source: { kind: "local", sourcePath: "/tmp/toggled-runtime" },
      scope: "user",
      workspace: null,
      enabled: true,
      installedAt: new Date(NOW).toISOString(),
      updatedAt: new Date(NOW).toISOString(),
    });

    const loadRt = async () => await PluginRuntime.load({
      workspace,
      pluginDataRoot,
      userPluginsDir,
      projectSkillsDir: "",
      foreignSources: [],
    });

    // Baseline: both MCP and hooks are present
    const baseline = await loadRt();
    try {
      const p = baseline.manifest.plugins.find((item) => item.name === "toggled-runtime");
      expect(p).toBeDefined();
      expect(p!.skills.map((s) => s.name)).toEqual(["hello"]);
      expect(p!.commands.map((c) => c.name)).toEqual(["check"]);
      expect(p!.agents.map((a) => a.name)).toEqual(["reviewer"]);
      expect(Object.keys(p!.lsp)).toEqual(["stub"]);
      expect(p!.mcp).toHaveLength(1);
      expect(p!.hooks).toHaveLength(1);
    } finally {
      await baseline.shutdown();
    }

    // 1) mcpEnabled: false -> strips p.mcp, keeps skills & hooks
    await setPluginFeatureToggles({
      pluginDataRoot,
      userPluginsDir,
      registry,
      entryId: "toggled-runtime",
      scope: "user",
      workspace: null,
      toggles: { mcpEnabled: false },
      now: () => NOW + 1_000,
    });
    const noMcp = await loadRt();
    try {
      const p = noMcp.manifest.plugins.find((item) => item.name === "toggled-runtime");
      expect(p).toBeDefined();
      expect(p!.skills.map((s) => s.name)).toEqual(["hello"]);
      expect(p!.mcp).toEqual([]);
      expect(p!.hooks).toHaveLength(1);
    } finally {
      await noMcp.shutdown();
    }

    // 2) hooksEnabled: false (with mcpEnabled restored) -> strips p.hooks, keeps skills & mcp
    await setPluginFeatureToggles({
      pluginDataRoot,
      userPluginsDir,
      registry,
      entryId: "toggled-runtime",
      scope: "user",
      workspace: null,
      toggles: { mcpEnabled: true, hooksEnabled: false },
      now: () => NOW + 2_000,
    });
    const noHooks = await loadRt();
    try {
      const p = noHooks.manifest.plugins.find((item) => item.name === "toggled-runtime");
      expect(p).toBeDefined();
      expect(p!.skills.map((s) => s.name)).toEqual(["hello"]);
      expect(p!.mcp).toHaveLength(1);
      expect(p!.hooks).toEqual([]);
    } finally {
      await noHooks.shutdown();
    }

    // 3) revokedPermissions: ["mcp"] -> strips p.mcp, keeps skills & hooks
    await setPluginFeatureToggles({
      pluginDataRoot,
      userPluginsDir,
      registry,
      entryId: "toggled-runtime",
      scope: "user",
      workspace: null,
      toggles: { hooksEnabled: true, revokedPermissions: ["mcp"] },
      now: () => NOW + 3_000,
    });
    const revokedMcp = await loadRt();
    try {
      const p = revokedMcp.manifest.plugins.find((item) => item.name === "toggled-runtime");
      expect(p).toBeDefined();
      expect(p!.skills.map((s) => s.name)).toEqual(["hello"]);
      expect(p!.commands).toHaveLength(1);
      expect(p!.agents).toHaveLength(1);
      expect(Object.keys(p!.lsp)).toEqual(["stub"]);
      expect(p!.mcp).toEqual([]);
      expect(p!.hooks).toHaveLength(1);
    } finally {
      await revokedMcp.shutdown();
    }

    // 4) catalog permission revocation (not mcp/hooks) -> fails closed and strips all surfaces
    await setPluginFeatureToggles({
      pluginDataRoot,
      userPluginsDir,
      registry,
      entryId: "toggled-runtime",
      scope: "user",
      workspace: null,
      toggles: { revokedPermissions: ["network:https"] },
      now: () => NOW + 4_000,
    });
    const revokedCatalog = await loadRt();
    try {
      const p = revokedCatalog.manifest.plugins.find((item) => item.name === "toggled-runtime");
      expect(p).toBeDefined();
      expect(p!.trust).toBe("trusted");
      expect(p!.skills).toEqual([]);
      expect(p!.commands).toEqual([]);
      expect(p!.agents).toEqual([]);
      expect(p!.mcp).toEqual([]);
      expect(p!.hooks).toEqual([]);
      expect(p!.lsp).toEqual({});
      expect(p!.warnings.join("\n")).toContain("network:https");
    } finally {
      await revokedCatalog.shutdown();
    }

    // 5) revokedPermissions: ["all"] -> also strips every executable surface
    await setPluginFeatureToggles({
      pluginDataRoot,
      userPluginsDir,
      registry,
      entryId: "toggled-runtime",
      scope: "user",
      workspace: null,
      toggles: { revokedPermissions: ["all"] },
      now: () => NOW + 5_000,
    });
    const revokedAll = await loadRt();
    try {
      const p = revokedAll.manifest.plugins.find((item) => item.name === "toggled-runtime");
      expect(p).toBeDefined();
      expect(p!.trust).toBe("trusted");
      expect(p!.skills).toEqual([]);
      expect(p!.commands).toEqual([]);
      expect(p!.agents).toEqual([]);
      expect(p!.mcp).toEqual([]);
      expect(p!.hooks).toEqual([]);
      expect(p!.lsp).toEqual({});
      expect(p!.warnings.join("\n")).toContain("all");
    } finally {
      await revokedAll.shutdown();
    }
  });
});
