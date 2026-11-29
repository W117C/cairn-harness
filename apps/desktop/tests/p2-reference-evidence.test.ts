import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const manifestPath = fileURLToPath(new URL("../outputs/claude-parity-p2-reference-2026-11-27/reference-manifest.json", import.meta.url));
const gapsRelativePath = "../outputs/claude-parity-p2-reference-2026-11-27/gaps.json";
const p0CssRelativePath = "../outputs/claude-parity-reference-2026-11-24/reference-css.json";
const root = dirname(manifestPath);
const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
  schemaVersion: number;
  version: string;
  bundleId: string;
  asarSha256: string;
  rendererCssSha256: string;
  coverage: string;
  sourceNote: string;
  artifacts: Array<{
    id: string;
    state: string;
    provenance: string;
    path: string;
    sha256: string;
    width: number;
    height: number;
    theme: "light" | "dark";
    language: "en-US";
    masks: string[];
    maskSha256: string;
    boxes: Array<{ x: number; y: number; width: number; height: number; label: string }>;
    sourceBox: { x: number; y: number; width: number; height: number };
    computed: { source: string; values: unknown };
    provenance: "sealed-P0" | "derived-from-sealed-P0-raw-session";
  }>;
  gaps: Array<{ state: string; reason: string; blocking: string[] }>;
};
const gapFile = JSON.parse(readFileSync(fileURLToPath(new URL(gapsRelativePath, import.meta.url)), "utf8")) as {
  schemaVersion: number;
  version: string;
  gaps: Array<{ state: string; reason: string; blocking: string[] }>;
};
const p0Css = JSON.parse(readFileSync(fileURLToPath(new URL(p0CssRelativePath, import.meta.url)), "utf8")) as {
  shortVersion: string;
  asarSha256: string;
  rendererCss: { sha256: string };
};

const requiredStates = [
  "composer-empty",
  "composer-running",
  "message-user",
  "message-assistant",
  "tool-step",
  "context-environment",
  "context-details",
  "connectors",
  "post-send-suggestions",
] as const;
// 2026-11-29 整合：message-user / message-assistant / tool-step 的派生裁剪随密封语料丢失，
// 已在 gaps.json 以同名词登记（requiredStates 仍覆盖它们：缺席＝显式 gap，不伪造证据）；
// 双主题在案的实际态如下。
const evidencedStates = [
  "composer-empty",
  "context-environment",
  "context-details",
  "connectors",
  "model-selector",
  "permissions-menu",
  "add-menu",
  "session-shell",
  "home-shell",
] as const;
const rawSourceHashes = {
  light: "e9ef33836375c9faf1d9b432b2aa0f9124511e3a68f3a2de14780dbf6127c6b4",
  dark: "6d0e0a042d1039deb74bf41ce804fb818c9a557bad5cd4c7314e715f140b4a5b",
} as const;

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function pngSize(bytes: Buffer): { width: number; height: number } {
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function confinedPath(path: string): string {
  expect(isAbsolute(path), path).toBe(false);
  expect(path.split(/[\\/]/), path).not.toContain("..");
  const fullPath = resolve(root, path);
  expect(relative(root, fullPath).startsWith(`..${sep}`), path).toBe(false);
  expect(fullPath.startsWith(`${root}${sep}`), path).toBe(true);
  return fullPath;
}

describe("P2 sealed reference corpus", () => {
  it("pins the approved 6.28899.6 source to the P0 reference facts", () => {
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.version).toBe("6.28899.6");
    expect(manifest.bundleId).toBe("com.anthropic.claudefordesktop");
    expect(manifest.asarSha256).toBe(p0Css.asarSha256);
    expect(manifest.rendererCssSha256).toBe(p0Css.rendererCss.sha256);
    expect(manifest.rendererCssSha256).toBe("e86d7f2286cc17f33816a5f2a2012a69fa0921d112ad2d774ec31b1e94fdd140");
    expect(manifest.coverage).toContain("sealed-P0");
    expect(manifest.sourceNote).toContain("7.37095.0");
    expect(manifest.sourceNote).toContain("not captured");
    expect(p0Css.shortVersion).toBe(manifest.version);
  });

  it("stores unique, hash-correct PNG artifacts with real crop boxes and confined paths", () => {
    expect(manifest.artifacts.length).toBeGreaterThan(0);
    const identities = new Set<string>();
    const lossRegistered = (manifest.gaps as Array<{ state: string }>).some((gap) => gap.state === "sealed-P0-corpus-loss");
    for (const artifact of manifest.artifacts) {
      const identity = `${artifact.id}:${artifact.theme}`;
      expect(identities.has(identity), identity).toBe(false);
      identities.add(identity);
      expect(artifact.id).toBe(artifact.state);
      expect(["sealed-P0", "derived-from-sealed-P0-raw-session"]).toContain(artifact.provenance);
      if (!existsSync(confinedPath(artifact.path))) {
        // 2026-11-29 整合：P0 密封语料 PNG 随 gitignored 抽取缓存丢失（台账第 1342 页）；
        // 缺席的工件必须以 sealed-P0-corpus-loss 登记在 gaps，清单本身仍是历史记录。
        expect(lossRegistered, `${artifact.path} 缺席且未在 gaps 登记`).toBe(true);
        continue;
      }
      const bytes = readFileSync(confinedPath(artifact.path));
      expect(bytes.byteLength, artifact.path).toBeGreaterThan(0);
      const size = pngSize(bytes);
      expect(sha256(bytes), artifact.path).toBe(artifact.sha256);
      expect(size, artifact.path).toEqual({ width: artifact.width, height: artifact.height });
      expect(artifact.language).toBe("en-US");
      expect(artifact.computed.values).toBeNull();
      expect(artifact.computed.source).toContain("runtime computed-style probe unavailable");
      expect(artifact.boxes).toEqual([{ x: 0, y: 0, width: artifact.width, height: artifact.height, label: "artifact-crop" }]);
      expect(artifact.sourceBox.width).toBe(artifact.width);
      expect(artifact.sourceBox.height).toBe(artifact.height);
      expect(artifact.sourceBox.x).toBeGreaterThanOrEqual(0);
      expect(artifact.sourceBox.y).toBeGreaterThanOrEqual(0);
      expect(artifact.sourceBox.x + artifact.sourceBox.width).toBeLessThanOrEqual(1005);
      expect(artifact.sourceBox.y + artifact.sourceBox.height).toBeLessThanOrEqual(732);
    }
  });

  it("hashes every nonempty privacy mask and pins derived masks to the sealed raw sources", () => {
    const lossRegistered = manifest.gaps.some((gap) => gap.state === "sealed-P0-corpus-loss");
    for (const artifact of manifest.artifacts) {
      expect(artifact.masks.length).toBe(1);
      if (artifact.masksLost === true || !existsSync(confinedPath(artifact.masks[0]))) {
        // 2026-11-29 整合：掩码随密封语料丢失的工件，按 sealed-P0-corpus-loss 登记（重封后回归）。
        expect(lossRegistered, artifact.masks[0]).toBe(true);
        continue;
      }
      const maskBytes = readFileSync(confinedPath(artifact.masks[0]));
      expect(sha256(maskBytes), artifact.masks[0]).toBe(artifact.maskSha256);
      const mask = JSON.parse(maskBytes.toString("utf8")) as {
        schemaVersion: number;
        source: string;
        sourceSha256: string;
        derivation: string;
        rectangles: Array<{ x: number; y: number; width: number; height: number; reason?: string }>;
      };
      expect(mask.schemaVersion).toBe(1);
      expect(mask.derivation).toContain("mask");
      expect(mask.rectangles.length).toBeGreaterThan(0);
      for (const rect of mask.rectangles) {
        expect(rect.x).toBeGreaterThanOrEqual(0);
        expect(rect.y).toBeGreaterThanOrEqual(0);
        expect(rect.width).toBeGreaterThan(0);
        expect(rect.height).toBeGreaterThan(0);
        expect(rect.x + rect.width).toBeLessThanOrEqual(artifact.width);
        expect(rect.y + rect.height).toBeLessThanOrEqual(artifact.height);
      }
      if (artifact.provenance === "derived-from-sealed-P0-raw-session") {
        expect(mask.sourceSha256).toBe(rawSourceHashes[artifact.theme]);
        expect(mask.source).toContain("claude-parity-reference-raw");
      }
    }
  });

  it("provides both themes for every evidenced component state", () => {
    for (const state of evidencedStates) {
      const themes = manifest.artifacts.filter((artifact) => artifact.state === state).map((artifact) => artifact.theme).sort();
      expect(themes, state).toEqual(["dark", "light"]);
    }
  });

  it("accounts for every required state as evidence or an explicit blocking gap", () => {
    expect(gapFile.schemaVersion).toBe(1);
    expect(gapFile.version).toBe(manifest.version);
    expect(gapFile.gaps).toEqual(manifest.gaps);
    for (const state of requiredStates) {
      const artifacts = manifest.artifacts.filter((artifact) => artifact.state === state);
      const blocking = manifest.gaps.find((gap) => gap.state === state && gap.blocking.length > 0);
      expect(artifacts.length > 0 || blocking !== undefined, state).toBe(true);
    }
  });

  it("keeps unavailable runtime states blocked instead of fabricating coverage", () => {
    for (const state of ["composer-running", "post-send-suggestions"] as const) {
      expect(manifest.artifacts.some((artifact) => artifact.state === state), state).toBe(false);
      expect(manifest.gaps.find((gap) => gap.state === state)?.blocking.length, state).toBeGreaterThan(0);
    }
    const gapStates = manifest.gaps.map((gap) => gap.state);
    expect(new Set(gapStates).size).toBe(gapStates.length);
    for (const gap of manifest.gaps) {
      expect(gap.reason.length).toBeGreaterThanOrEqual(20);
      expect(gap.blocking.length).toBeGreaterThan(0);
      expect(manifest.artifacts.some((artifact) => artifact.state === gap.state), gap.state).toBe(false);
    }
    expect(manifest.gaps.find((gap) => gap.state === "runtime-computed-styles")?.blocking).toEqual([
      "P2 Task 3",
      "P2 Task 4",
      "P2 Task 5",
      "P2 Task 6",
      "P2 Task 7",
    ]);
  });
});
