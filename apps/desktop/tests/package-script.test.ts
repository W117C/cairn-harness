import { fileURLToPath } from "node:url";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error -- package.mjs is plain ESM without a declaration file.
import { buildReleaseManifest, notarizationArgs, pruneRuntimeState, signingArgs, signingPlan } from "../scripts/package.mjs";

const temporary: string[] = [];
afterEach(() => { for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true }); });

const manifestInput = {
  version: "0.2.0",
  platform: "darwin",
  arch: "arm64",
  electronVersion: "44.9.1",
  archiveName: "Cairn.dmg",
  archiveSha256: "a".repeat(64),
  archiveBytes: 123,
  dependencyLockSha256: "b".repeat(64),
  sourceCommit: "c".repeat(40),
  sourceDirty: false,
};

describe("desktop packaging signing and notarization hooks", () => {
  it("默认环境保持 ad-hoc + 未公证，且清单默认形状不变", () => {
    const plan = signingPlan({});
    expect(plan).toMatchObject({ identity: null, signing: "ad-hoc", notarize: false, notaryProfile: null, appleId: null });
    expect(signingArgs(plan.identity, "/tmp/Cairn.app")).toEqual([
      "--force", "--sign", "-", "--preserve-metadata=entitlements,flags", "/tmp/Cairn.app",
    ]);
    expect(buildReleaseManifest(manifestInput)).toMatchObject({ signing: "ad-hoc", notarized: false });
  });

  it("Developer ID 签名走 hardened runtime 与时间戳，并可写进发行清单", () => {
    const plan = signingPlan({ CAIRN_SIGN_IDENTITY: "Developer ID Application: Cairn (TEAM123)" });
    expect(plan).toMatchObject({ identity: "Developer ID Application: Cairn (TEAM123)", signing: "developer-id", notarize: false });
    expect(signingArgs(plan.identity, "/tmp/Cairn.app")).toEqual([
      "--force", "--options", "runtime", "--timestamp", "--sign", "Developer ID Application: Cairn (TEAM123)",
      "--preserve-metadata=entitlements,flags", "/tmp/Cairn.app",
    ]);
    expect(buildReleaseManifest({ ...manifestInput, signing: "developer-id", notarized: true }))
      .toMatchObject({ signing: "developer-id", notarized: true });
  });

  it("公证支持 keychain profile 与 Apple ID 两条路径；缺签名身份则拒绝", () => {
    const keychain = signingPlan({
      CAIRN_SIGN_IDENTITY: "Developer ID Application: Cairn (TEAM123)",
      CAIRN_NOTARY_KEYCHAIN_PROFILE: "cairn-notary",
    });
    expect(keychain).toMatchObject({ notarize: true, notaryProfile: "cairn-notary" });
    expect(notarizationArgs(keychain, "/out/Cairn.dmg")).toEqual([
      "notarytool", "submit", "/out/Cairn.dmg", "--keychain-profile", "cairn-notary", "--wait",
    ]);
    const apple = signingPlan({
      CAIRN_SIGN_IDENTITY: "Developer ID Application: Cairn (TEAM123)",
      CAIRN_APPLE_ID: "release@example.com",
      CAIRN_APPLE_PASSWORD: "app-password",
      CAIRN_APPLE_TEAM_ID: "TEAM123",
    });
    expect(apple).toMatchObject({ notarize: true, appleId: "release@example.com" });
    expect(notarizationArgs(apple, "/out/Cairn.dmg")).toEqual([
      "notarytool", "submit", "/out/Cairn.dmg",
      "--apple-id", "release@example.com", "--password", "app-password", "--team-id", "TEAM123", "--wait",
    ]);
    expect(() => signingPlan({ CAIRN_NOTARY_KEYCHAIN_PROFILE: "p" })).toThrow(/CAIRN_SIGN_IDENTITY/);
    expect(() => notarizationArgs(signingPlan({ CAIRN_SIGN_IDENTITY: "ID", CAIRN_APPLE_ID: "release@example.com" }), "/out/Cairn.dmg"))
      .toThrow(/CAIRN_APPLE_PASSWORD/);
  });

  it("pruneRuntimeState 保留 plugins/ 下的插件文件，同时清除其中的机器状态", () => {
    const root = mkdtempSync(join(tmpdir(), "cairn-package-plugins-"));
    temporary.push(root);
    const files = {
      "plugins/office-docx/plugin.json": '{"id":"office-docx"}',
      "plugins/office-docx/.agent/state.json": "machine state",
      "plugins/office-pptx/node_modules/dep/index.js": "module",
      "plugins/office-xlsx/README.md": "xlsx",
    };
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), text);
    }
    pruneRuntimeState(root, new Set());
    expect(readFileSync(join(root, "plugins/office-docx/plugin.json"), "utf8")).toBe(files["plugins/office-docx/plugin.json"]);
    expect(readFileSync(join(root, "plugins/office-xlsx/README.md"), "utf8")).toBe(files["plugins/office-xlsx/README.md"]);
    expect(existsSync(join(root, "plugins/office-docx/.agent"))).toBe(false);
    expect(existsSync(join(root, "plugins/office-pptx/node_modules"))).toBe(false);
  });

  it("脚本源码声明了插件载荷与环境钩子", () => {
    const source = readFileSync(fileURLToPath(new URL("../scripts/package.mjs", import.meta.url)), "utf8");
    expect(source).toContain('["src", "fixtures", "plugins", "apps/desktop/src"]');
    expect(source).toContain("CAIRN_SIGN_IDENTITY");
    expect(source).toContain("CAIRN_NOTARY_KEYCHAIN_PROFILE");
    expect(source).toContain("CAIRN_APPLE_ID");
    expect(source).toContain("notarytool");
    expect(source).toContain("stapler");
    expect(source).toContain("if (hasIcon) cpSync(iconSource");
  });
});
