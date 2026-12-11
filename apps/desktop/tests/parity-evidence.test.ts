import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkReferenceEvidence } from "../scripts/parity/check-evidence.mjs";

// Valid 1x1 and 2x1 RGBA PNGs, including their real CRCs and compressed pixel data.
const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4nGP4DwQACfsD/fteaysAAAAASUVORK5CYII=",
  "base64",
);
const PNG_2X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAC0lEQVR4nGP4DwUAI+UH+Yo0eLMAAAAASUVORK5CYII=",
  "base64",
);
const checkerPath = fileURLToPath(new URL("../scripts/parity/check-evidence.mjs", import.meta.url));
const tempDirs: string[] = [];

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fixture() {
  const temp = mkdtempSync(join(tmpdir(), "cairn-parity-evidence-"));
  tempDirs.push(temp);
  const root = join(temp, "evidence");
  mkdirSync(join(root, "screenshots"), { recursive: true });
  writeFileSync(join(root, "screenshots/home.png"), PNG_1X1);

  const manifest = {
    schemaVersion: 1,
    reference: {
      app: "Claude",
      bundleId: "com.anthropic.claudefordesktop",
      shortVersion: "6.28899.6",
      platform: "darwin",
      mode: "code",
      asarSha256: "a".repeat(64),
      rendererCssSha256: "b".repeat(64),
      capturedAt: "2026-11-24T00:00:00.000Z",
    },
    matrix: {
      themes: ["dark"],
      candidateLanguages: ["zh", "en"],
      referenceLanguages: ["en"],
      sizes: [{ width: 1, height: 1 }],
    },
    surfaces: [{ id: "home", name: "Home", required: true, masks: [] }],
    artifacts: [{
      path: "screenshots/home.png",
      surface: "home",
      theme: "dark",
      language: "en",
      width: 1,
      height: 1,
      sha256: sha256(PNG_1X1),
      bytes: PNG_1X1.length,
    }],
  };
  const referenceCss = {
    app: "Claude",
    shortVersion: "6.28899.6",
    asarSha256: "a".repeat(64),
    rendererCss: {
      member: ".vite/renderer/main_window/assets/MainWindowPage-test.css",
      sha256: "b".repeat(64),
      bytes: 258170,
    },
    tokensSha256: "c".repeat(64),
    componentsSha256: "d".repeat(64),
    componentCount: 55,
    note: "Measured facts only.",
  };
  writeJson(join(root, "reference-manifest.json"), manifest);
  writeJson(join(root, "reference-css.json"), referenceCss);
  return { temp, root, manifest, referenceCss };
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function expectFailure(result: ReturnType<typeof checkReferenceEvidence>, pattern: RegExp): void {
  expect(result.ok).toBe(false);
  expect(Array.isArray(result.errors)).toBe(true);
  expect(result.errors.join("\n")).toMatch(pattern);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("checkReferenceEvidence", () => {
  it("passes a complete fixture with one real PNG artifact", () => {
    const { root } = fixture();
    expect(checkReferenceEvidence(root)).toEqual({ ok: true, errors: [], artifactCount: 1 });
  });

  it("fails on artifact hash drift", () => {
    const { root, manifest } = fixture();
    writeFileSync(join(root, "screenshots/home.png"), PNG_2X1);
    manifest.artifacts[0].bytes = PNG_2X1.length;
    manifest.artifacts[0].width = 2;
    writeJson(join(root, "reference-manifest.json"), manifest);

    const result = checkReferenceEvidence(root);
    expectFailure(result, /sha256 mismatch/i);
    expect(result.artifactCount).toBe(1);
  });

  it("fails on placeholder manifest values", () => {
    const { root, manifest } = fixture();
    manifest.reference.asarSha256 = "<measured>";
    writeJson(join(root, "reference-manifest.json"), manifest);
    expectFailure(checkReferenceEvidence(root), /placeholder/i);
  });

  it("fails on placeholder CSS values", () => {
    const { root, referenceCss } = fixture();
    referenceCss.componentsSha256 = "TODO";
    writeJson(join(root, "reference-css.json"), referenceCss);
    expectFailure(checkReferenceEvidence(root), /placeholder/i);
  });

  it("fails on artifact byte drift", () => {
    const { root } = fixture();
    writeFileSync(join(root, "screenshots/home.png"), Buffer.concat([PNG_1X1, Buffer.from([0])]));
    expectFailure(checkReferenceEvidence(root), /bytes mismatch/i);
  });

  it("fails when the actual PNG IHDR dimensions drift from the manifest", () => {
    const { root, manifest } = fixture();
    writeFileSync(join(root, "screenshots/home.png"), PNG_2X1);
    manifest.artifacts[0].bytes = PNG_2X1.length;
    manifest.artifacts[0].sha256 = sha256(PNG_2X1);
    writeJson(join(root, "reference-manifest.json"), manifest);
    expectFailure(checkReferenceEvidence(root), /IHDR dimension mismatch/i);
  });

  it("rejects a PNG without the required signature even when its hash matches", () => {
    const { root, manifest } = fixture();
    const bytes = Buffer.from([1, 2, 3]);
    writeFileSync(join(root, "screenshots/home.png"), bytes);
    manifest.artifacts[0].bytes = bytes.length;
    manifest.artifacts[0].sha256 = sha256(bytes);
    writeJson(join(root, "reference-manifest.json"), manifest);
    expectFailure(checkReferenceEvidence(root), /PNG signature/i);
  });

  it("fails closed on artifact path traversal", () => {
    const { temp, root, manifest } = fixture();
    const outside = join(temp, "outside.png");
    writeFileSync(outside, PNG_1X1);
    manifest.artifacts[0].path = "../outside.png";
    writeJson(join(root, "reference-manifest.json"), manifest);
    expectFailure(checkReferenceEvidence(root), /outside root|escapes/i);
  });

  it("fails closed when an in-root symlink points outside the evidence root", () => {
    const { temp, root } = fixture();
    const outside = join(temp, "outside.png");
    writeFileSync(outside, PNG_1X1);
    rmSync(join(root, "screenshots/home.png"));
    symlinkSync(outside, join(root, "screenshots/home.png"));
    expectFailure(checkReferenceEvidence(root), /outside.*evidence root|escapes/i);
  });

  it("returns structured errors for a missing manifest", () => {
    const { root } = fixture();
    rmSync(join(root, "reference-manifest.json"));
    expect(() => checkReferenceEvidence(root)).not.toThrow();
    expect(checkReferenceEvidence(root)).toMatchObject({ ok: false, artifactCount: 0 });
  });

  it("returns structured errors for invalid manifest JSON", () => {
    const { root } = fixture();
    writeFileSync(join(root, "reference-manifest.json"), "{not json");
    expect(() => checkReferenceEvidence(root)).not.toThrow();
    const result = checkReferenceEvidence(root);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("reference-manifest.json");
    expect(result.artifactCount).toBe(0);
  });

  it("returns structured errors for malformed manifest and artifact entries", () => {
    const { root } = fixture();
    writeJson(join(root, "reference-manifest.json"), {
      schemaVersion: 1,
      reference: null,
      surfaces: [null],
      matrix: { themes: [null], referenceLanguages: [], sizes: [null] },
      artifacts: [null, { path: 42 }],
    });
    expect(() => checkReferenceEvidence(root)).not.toThrow();
    const result = checkReferenceEvidence(root);
    expectFailure(result, /artifact 0 must be an object/);
    expect(result.artifactCount).toBe(2);
  });

  it("does not throw when malformed artifact facts cannot be stringified", () => {
    const { root, manifest } = fixture();
    writeJson(join(root, "reference-manifest.json"), {
      ...manifest,
      artifacts: [{
        ...manifest.artifacts[0],
        width: { toString: null },
        height: { toString: null },
        bytes: { toString: null },
      }],
    });
    expect(() => checkReferenceEvidence(root)).not.toThrow();
    expectFailure(checkReferenceEvidence(root), /artifact 0 width|bytes mismatch/);
  });

  it("fails when reference-css.json is missing", () => {
    const { root } = fixture();
    rmSync(join(root, "reference-css.json"));
    expectFailure(checkReferenceEvidence(root), /reference-css\.json/);
  });

  it.each(["shortVersion", "asarSha256"] as const)("rejects a CSS %s mismatch", (key) => {
    const { root, referenceCss } = fixture();
    referenceCss[key] = key === "shortVersion" ? "6.28899.7" : "e".repeat(64);
    writeJson(join(root, "reference-css.json"), referenceCss);
    expectFailure(checkReferenceEvidence(root), new RegExp(`reference-css\\.${key}`));
  });

  it("rejects a renderer CSS hash mismatch", () => {
    const { root, referenceCss } = fixture();
    referenceCss.rendererCss.sha256 = "e".repeat(64);
    writeJson(join(root, "reference-css.json"), referenceCss);
    expectFailure(checkReferenceEvidence(root), /reference-css\.rendererCss\.sha256/);
  });

  it("rejects malformed measured CSS facts", () => {
    const { root, referenceCss } = fixture();
    referenceCss.rendererCss.bytes = 0;
    referenceCss.componentCount = -1;
    writeJson(join(root, "reference-css.json"), referenceCss);
    expectFailure(checkReferenceEvidence(root), /reference-css\.rendererCss\.bytes/);
  });

  it("preserves required surface/theme/language matrix validation", () => {
    const { root, manifest } = fixture();
    manifest.matrix.themes = ["light", "dark"];
    writeJson(join(root, "reference-manifest.json"), manifest);
    expectFailure(checkReferenceEvidence(root), /missing required artifact: home:light:en/);
  });

  it("returns a missing-artifact error instead of throwing", () => {
    const { root } = fixture();
    rmSync(join(root, "screenshots/home.png"));
    expect(() => checkReferenceEvidence(root)).not.toThrow();
    expectFailure(checkReferenceEvidence(root), /missing artifact/i);
  });

  it("exits zero through the CLI for a complete fixture", () => {
    const { root } = fixture();
    const run = spawnSync(process.execPath, [checkerPath, root], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ ok: true, errors: [], artifactCount: 1 });
  });

  it("defaults the CLI to the current sealed reference corpus", () => {
    const run = spawnSync(process.execPath, [checkerPath], { encoding: "utf8" });
    expect(run.status).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: true, errors: [], artifactCount: 22 });
  });

  it("exits nonzero through the CLI when evidence is invalid", () => {
    const { root } = fixture();
    rmSync(join(root, "screenshots/home.png"));
    const run = spawnSync(process.execPath, [checkerPath, root], { encoding: "utf8" });
    expect(run.status).toBe(1);
    expect(JSON.parse(run.stdout)).toMatchObject({ ok: false, artifactCount: 1 });
  });
});
