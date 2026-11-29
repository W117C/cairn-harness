import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCaptureMatrix, isInsideMask, sha256File, validateReferenceManifest } from "../scripts/parity/reference-manifest.mjs";

const manifest = {
  schemaVersion: 1,
  reference: {
    app: "Claude", bundleId: "com.anthropic.claudefordesktop", shortVersion: "6.28899.6",
    platform: "darwin", mode: "code", asarSha256: "a".repeat(64),
    rendererCssSha256: "b".repeat(64), capturedAt: "2026-11-24T00:00:00.000Z",
  },
  matrix: {
    themes: ["light", "dark"], candidateLanguages: ["zh", "en"], referenceLanguages: ["en"],
    sizes: [{ width: 1440, height: 900 }, { width: 1100, height: 700 }, { width: 880, height: 700 }],
  },
  surfaces: [{ id: "home", name: "New session", required: true, masks: [] }],
  artifacts: [
    { path: "screenshots/home-en-light.png", surface: "home", theme: "light", language: "en", width: 1005, height: 732, sha256: "a".repeat(64), bytes: 1234 },
    { path: "screenshots/home-en-dark.png", surface: "home", theme: "dark", language: "en", width: 1005, height: 732, sha256: "b".repeat(64), bytes: 1234 },
  ],
};

describe("reference manifest", () => {
  it("builds a stable Cartesian capture matrix", () => {
    const cases = buildCaptureMatrix(manifest);
    expect(cases).toHaveLength(6);
    expect(cases[0]).toEqual({ surface: "home", theme: "light", language: "en", width: 1440, height: 900 });
    expect(new Set(cases.map((c) => JSON.stringify(c))).size).toBe(cases.length);
  });

  it("rejects a missing reference version", () => {
    const result = validateReferenceManifest({ ...manifest, reference: { ...manifest.reference, shortVersion: "" } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("shortVersion");
  });

  it("rejects duplicate surface ids and invalid masks", () => {
    const result = validateReferenceManifest({
      ...manifest,
      surfaces: [manifest.surfaces[0], { ...manifest.surfaces[0], masks: [{ x: -1, y: 0, width: 2, height: 2 }] }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toContain("duplicate surface");
      expect(result.errors.join("\n")).toContain("mask");
    }
  });

  it("rejects an empty artifact matrix", () => {
    const result = validateReferenceManifest({ ...manifest, artifacts: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toContain("home:light:en");
  });

  it("rejects malformed and duplicate artifact entries", () => {
    const malformed = validateReferenceManifest({
      ...manifest,
      artifacts: [{ ...manifest.artifacts[0], sha256: "placeholder", bytes: 0 }, manifest.artifacts[1]],
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.errors.join("\n")).toContain("sha256");
      expect(malformed.errors.join("\n")).toContain("bytes");
    }

    const duplicate = validateReferenceManifest({
      ...manifest,
      artifacts: [manifest.artifacts[0], { ...manifest.artifacts[0], path: "screenshots/copy.png" }, manifest.artifacts[1]],
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.errors.join("\n")).toContain("duplicate artifact");
  });

  it("hashes file bytes", () => {
    const dir = mkdtempSync(join(tmpdir(), "cairn-parity-manifest-"));
    try {
      const path = join(dir, "artifact.png");
      writeFileSync(path, Buffer.from([0, 1, 2, 255]));
      expect(sha256File(path)).toBe("3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses inclusive-exclusive mask bounds", () => {
    const mask = { x: 10, y: 20, width: 5, height: 6 };
    expect(isInsideMask(10, 20, mask)).toBe(true);
    expect(isInsideMask(14, 25, mask)).toBe(true);
    expect(isInsideMask(15, 25, mask)).toBe(false);
    expect(isInsideMask(14, 26, mask)).toBe(false);
  });
});
