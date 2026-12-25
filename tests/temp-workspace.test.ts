import { mkdirSync, symlinkSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultWorksRoot, ensureTempWorkspace, isTempWorkspace, listTempWorkspaces, tempWorkspacesRoot } from "../src/main/temp-workspace";
import { WindowWorkspaceContext } from "../apps/desktop/src/main/window-workspace-context";
import { INVOKE_CHANNELS } from "../apps/desktop/src/main/channels";
import { IPC_PROTOCOL_VERSION } from "../src/main/ipc-protocol";

const dirs: string[] = [];

function makeBaseDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cairn-tempws-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("ensureTempWorkspace & isTempWorkspace", () => {
  it("creates an isolated temp workspace under <baseDir>/temp-workspaces/<id> with .agent ready and temporary marker", () => {
    const base = makeBaseDir();
    const res = ensureTempWorkspace(base, "session-abc");
    expect(res.temporary).toBe(true);
    expect(res.created).toBe(true);
    expect(res.workspace.startsWith(tempWorkspacesRoot(base))).toBe(true);
    expect(existsSync(join(res.workspace, ".agent"))).toBe(true);
    expect(existsSync(join(res.workspace, ".agent", "sessions"))).toBe(true);
    expect(isTempWorkspace(res.workspace)).toBe(true);

    const marker = JSON.parse(readFileSync(join(res.workspace, ".agent", "temp-workspace.json"), "utf8")) as {
      temporary: boolean;
      sessionHint?: string;
    };
    expect(marker.temporary).toBe(true);
    expect(marker.sessionHint).toBe("session-abc");

    // Reusing the same hint is idempotent
    const second = ensureTempWorkspace(base, "session-abc");
    expect(second.workspace).toBe(res.workspace);
    expect(second.created).toBe(false);
  });

  it("sanitizes sessionHint against path traversal and generates distinct isolated workspaces when omitted", () => {
    const base = makeBaseDir();
    const escaped = ensureTempWorkspace(base, "../../etc/passwd");
    expect(escaped.workspace.startsWith(tempWorkspacesRoot(base))).toBe(true);
    expect(isTempWorkspace(escaped.workspace)).toBe(true);

    const a = ensureTempWorkspace(base);
    const b = ensureTempWorkspace(base);
    expect(a.workspace).not.toBe(b.workspace);
    expect(isTempWorkspace(a.workspace)).toBe(true);
    expect(isTempWorkspace(b.workspace)).toBe(true);
    expect(isTempWorkspace(base)).toBe(false);
  });

  it("rediscovers marked chats after restart without admitting links or unrelated folders", async () => {
    const base = makeBaseDir();
    expect(await listTempWorkspaces(base)).toEqual([]);
    const first = ensureTempWorkspace(base).workspace;
    const root = tempWorkspacesRoot(base);
    mkdirSync(join(root, "other"));
    const outside = ensureTempWorkspace(makeBaseDir()).workspace;
    symlinkSync(outside, join(root, "ws-link"));
    mkdirSync(join(root, "ws-nested"));
    symlinkSync(join(outside, ".agent"), join(root, "ws-nested", ".agent"));
    expect(await listTempWorkspaces(base)).toEqual([first]);
  });

  it("rejects empty baseDir", () => {
    expect(() => ensureTempWorkspace("")).toThrow("不能为空");
  });

  it("defaultWorksRoot 落在家目录 CairnWorks", () => {
    expect(defaultWorksRoot("/Users/demo")).toBe("/Users/demo/CairnWorks");
  });
});

describe("WindowWorkspaceContext.resolveOrTemp", () => {
  it("keeps require() fail-closed while resolveOrTemp() lazily caches an isolated temp workspace per window", async () => {
    const base = makeBaseDir();
    const ctx = new WindowWorkspaceContext(async (p) => p);
    const winA = {};
    const winB = {};

    let createdCount = 0;
    const alloc = () => {
      createdCount += 1;
      return ensureTempWorkspace(base).workspace;
    };

    const wsA1 = ctx.run(winA, () => {
      expect(ctx.current()).toBeNull();
      expect(() => ctx.require()).toThrow("工作区未知");
      return ctx.resolveOrTemp(alloc);
    });
    const wsA2 = ctx.run(winA, () => ctx.resolveOrTemp(alloc));
    const wsB = ctx.run(winB, () => ctx.resolveOrTemp(alloc));

    expect(wsA1).toBe(wsA2);
    expect(wsA1).not.toBe(wsB);
    expect(createdCount).toBe(2);
    expect(isTempWorkspace(wsA1)).toBe(true);
    expect(isTempWorkspace(wsB)).toBe(true);

    // Explicit selection takes precedence over temp workspace
    await ctx.run(winA, () => ctx.select("/real/project"));
    expect(ctx.run(winA, () => ctx.resolveOrTemp(alloc))).toBe("/real/project");
    expect(ctx.run(winA, () => ctx.require())).toBe("/real/project");
  });
});

describe("IPC v55 temp workspace & plugin feature toggles wiring", () => {
  it("bumps protocol version to 55 and registers ensureTempWorkspace & setPluginFeatureToggles channels", () => {
    expect(IPC_PROTOCOL_VERSION).toBe(62);
    expect(INVOKE_CHANNELS.ensureTempWorkspace).toBe("agent:ensure-temp-workspace");
    expect(INVOKE_CHANNELS.setPluginFeatureToggles).toBe("agent:plugin-set-feature-toggles");
  });

  it("wires resolveWorkspaceOrTemp and both v55 channels in desktop main index", () => {
    const mainSrc = readFileSync(join(import.meta.dirname, "..", "apps", "desktop", "src", "main", "index.ts"), "utf8");
    expect(mainSrc).toContain("resolveWorkspaceOrTemp");
    expect(mainSrc).toContain("ensureTempWorkspace:");
    expect(mainSrc).toContain("setPluginFeatureToggles:");
  });
});
