import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evidenceMissingMessage, staleEvidenceReason } from "./helpers/renderer-evidence";

const summaryUrl = new URL("../outputs/claude-parity-p1-2026-11-25/summary.json", import.meta.url);
const output = new URL("./", summaryUrl);
expect(
  existsSync(fileURLToPath(summaryUrl)),
  evidenceMissingMessage("outputs/claude-parity-p1-2026-11-25/summary.json", "node scripts/parity/summarize-p1-evidence.cjs"),
).toBe(true);
const summary = JSON.parse(readFileSync(summaryUrl, "utf8")) as {
  base: string;
  head: string;
  rendererDigest: string;
  buildFresh: boolean;
  captures: Array<{ path: string; width: number; height: number; bytes: number; sha256: string }>;
  diffs: Array<{ path: string; changedPixels: number; changedRatio: number }>;
  commands: string[];
  classification: {
    file: string;
    unexplainedLayoutDifferences: number;
    subFindings: Record<string, number>;
    pixelCounts: Record<string, number>;
  };
  verification: {
    parityP1: { checks: number; passed: number; failed: number; skipped: number };
    focused: { files: number; tests: number; status: "pass" | "fail" };
    desktop: { files: number; tests: number };
    core: { files: number; tests: number };
  };
  failures: unknown[];
  skips: unknown[];
  probes: Array<{ rendererDigest: string; buildFresh: boolean }>;
};
const checks = JSON.parse(readFileSync(new URL("checks.json", output), "utf8")) as {
  counts: { total: number; passed: number; failed: number; skipped: number };
  errors: unknown[];
};
const captures = JSON.parse(readFileSync(new URL("captures.json", output), "utf8")) as {
  captures: Array<{ width: number; height: number; bytes: number; sha256: string }>;
};
const geometry = JSON.parse(readFileSync(new URL("geometry.json", output), "utf8")) as {
  samples: Array<{
    locale: string;
    theme: string;
    mode: string;
    width: number;
    phase: string;
    measured: { navigation: Array<{ box: { x: number; y: number; width: number; height: number } }> };
  }>;
};
type Rectangle = { x: number; y: number; width: number; height: number };

function intersects(a: Rectangle, b: Rectangle): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

describe("P1 machine evidence summary", () => {
  it("pins the uncommitted working-tree base without claiming HEAD certification", () => {
    expect(summary.base).toBe("d99944674d6617f5e90005a0a6ffae26e4f1733b");
    expect(summary.head).toBe(summary.base);
    expect(summary.buildFresh).toBe(true);
    expect(staleEvidenceReason(summary)).toBeNull();
  });

  it("matches the capture and check counts instead of carrying a hand-copied total", () => {
    expect(summary.captures).toHaveLength(24);
    expect(summary.verification.parityP1).toMatchObject({
      checks: checks.counts.total,
      passed: checks.counts.passed,
      failed: checks.counts.failed,
      skipped: checks.counts.skipped,
    });
    expect(summary.verification.parityP1).toMatchObject({ checks: 228, passed: 228, failed: 0, skipped: 0 });
    expect(checks.errors).toEqual([]);
    expect(captures.captures).toHaveLength(summary.captures.length);
  });

  it("re-hashes every declared capture and rejects byte or dimension drift", () => {
    for (const capture of summary.captures) {
      const bytes = readFileSync(new URL(capture.path.replace(/^outputs\/claude-parity-p1-2026-11-25\//, ""), output));
      expect(bytes.byteLength, capture.path).toBe(capture.bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), capture.path).toBe(capture.sha256);
      expect(bytes.readUInt32BE(16), capture.path).toBe(capture.width);
      expect(bytes.readUInt32BE(20), capture.path).toBe(capture.height);
    }
  });

  it("matches every diff metric and leaves no unexplained classified region", () => {
    expect(summary.diffs).toHaveLength(5);
    for (const diff of summary.diffs) {
      const actual = JSON.parse(readFileSync(new URL(diff.path.replace(/^outputs\/claude-parity-p1-2026-11-25\//, ""), output), "utf8")) as {
        changedPixels: number;
        changedRatio: number;
      };
      expect(actual.changedPixels, diff.path).toBe(diff.changedPixels);
      expect(actual.changedRatio, diff.path).toBe(diff.changedRatio);
    }
    expect(summary.classification.unexplainedLayoutDifferences).toBe(0);
    expect(summary.classification.subFindings.unexplained).toBe(0);
    expect(Object.values(summary.classification.subFindings).reduce((total, count) => total + count, 0)).toBeGreaterThan(0);
    const classified = JSON.parse(readFileSync(
      new URL(summary.classification.file.replace(/^outputs\/claude-parity-p1-2026-11-25\//, ""), output),
      "utf8",
    )) as {
      coverage: string;
      pixelCounts: Record<string, number>;
      classifications: Array<{
        changedPixels: number;
        classifiedPixels: number;
        counts: Record<string, number>;
        subFindings: Array<{
          category: string;
          bounds: Rectangle & { pixels: number };
          evidence?: { kind: string; measured?: boolean; reason?: string; source?: string };
        }>;
      }>;
    };
    expect(classified.coverage).toBe("unmasked-changed-pixels");
    for (const item of classified.classifications) {
      expect(item.classifiedPixels, "逐像素分类必须覆盖全部未遮罩差异").toBe(item.changedPixels);
      expect(item.subFindings.reduce((total, finding) => total + finding.bounds.pixels, 0), "每个分类组件都必须带真实像素数").toBe(item.changedPixels);
      for (const finding of item.subFindings) {
        expect(finding.bounds.pixels, finding.category).toBeGreaterThan(0);
        expect(["fixed", "dynamic-content", "environment", "unexplained", "brand", "proprietary-asset"]).toContain(finding.category);
        if (finding.category === "environment") {
          expect(["measured-text-run", "measured-sealed-reference-overlay"]).toContain(finding.evidence?.kind);
          expect(finding.evidence, "environment 必须由实测证据证明").toMatchObject({ measured: true });
          if (finding.evidence?.kind === "measured-sealed-reference-overlay") {
            expect(finding.evidence.source).toContain("sealed reference PNG");
            expect(finding.evidence.reason?.length ?? 0).toBeGreaterThan(20);
          }
        }
      }
      expect(Object.values(item.counts).reduce((total, count) => total + count, 0)).toBe(item.subFindings.length);
    }
    const overlayEvidence = classified.classifications
      .flatMap((item) => item.subFindings)
      .filter((finding) => finding.evidence?.kind === "measured-sealed-reference-overlay");
    expect(overlayEvidence.length).toBeGreaterThan(0);
    expect(classified.pixelCounts.unexplained ?? 0).toBe(0);
    expect(Object.values(classified.pixelCounts).reduce((total, count) => total + count, 0))
      .toBe(classified.classifications.reduce((total, item) => total + item.changedPixels, 0));
  });

  it("keeps every measured navigation row visible in all comparison masks", () => {
    const surfaceMasks: Array<[string, string, string]> = [
      ["home", "light", "home-en-US-light.json"],
      ["home", "dark", "home-en-US-dark.json"],
      ["sidebar", "light", "sidebar-en-US-light.json"],
      ["sidebar", "dark", "sidebar-en-US-dark.json"],
      ["home-geometry", "light", "home-geometry-en-light.json"],
    ];
    for (const [surface, theme, file] of surfaceMasks) {
      const sample = geometry.samples.find((candidate) =>
        candidate.locale === "en-US"
        && candidate.theme === theme
        && candidate.mode === "code"
        && candidate.width === 1005
        && candidate.phase === "home"
      );
      expect(sample, `${surface}/${theme} geometry`).toBeDefined();
      const navigation = sample!.measured.navigation.map((entry) => entry.box);
      const masks = JSON.parse(readFileSync(new URL(`masks/${file}`, output), "utf8")) as Rectangle[];
      for (const nav of navigation) {
        const covered = masks.filter((mask) => intersects(mask, nav));
        expect(covered, `${surface}/${theme} navigation ${JSON.stringify(nav)}`).toEqual([]);
      }
    }
  });

  it("records exact reproducible diff and focused-test commands", () => {
    const expectedDiffs = [
      ["home-en-light", "screenshots/home-en-light.png", "candidate/home-en-US-light.png"],
      ["home-en-dark", "screenshots/home-en-dark.png", "candidate/home-en-US-dark.png"],
      ["sidebar-en-light", "screenshots/sidebar-en-light.png", "candidate/sidebar-en-US-light-260.png"],
      ["sidebar-en-dark", "screenshots/sidebar-en-dark.png", "candidate/sidebar-en-US-dark-260.png"],
      ["home-geometry-en-light", "official/home-geometry-en-light.png", "candidate/home-en-US-light.png"],
    ] as const;
    for (const [id, reference, candidate] of expectedDiffs) {
      const command = summary.commands.find((entry) => entry.startsWith("pnpm --filter cairn-desktop parity:diff --"));
      expect(command, `${id} exact parity:diff command`).toBeDefined();
      const referencePath = id === "home-geometry-en-light"
        ? `outputs/claude-parity-p1-2026-11-25/${reference}`
        : `outputs/claude-parity-reference-2026-11-24/${reference}`;
      const matching = summary.commands.filter((entry) =>
        entry.startsWith("pnpm --filter cairn-desktop parity:diff --")
        && entry.includes(referencePath)
        && entry.includes(`outputs/claude-parity-p1-2026-11-25/${candidate}`)
        && entry.includes(`outputs/claude-parity-p1-2026-11-25/diff/${id}`)
      );
      expect(matching, id).toHaveLength(1);
    }
    const focused = summary.commands.find((entry) => entry.includes("vitest run") && entry.includes("parity-evidence.test.ts"));
    expect(focused).toBeDefined();
    const expectedFiles = [
      "cds-components.test.ts",
      "cds-parity.test.ts",
      "evidence-ledger.test.ts",
      "ime-guard.test.ts",
      "overlay-mutex.test.ts",
      "queue-key.test.ts",
      "parity-evidence.test.ts",
      "parity-manifest.test.ts",
      "parity-diff.test.ts",
    ];
    for (const file of expectedFiles) expect(focused).toContain(`tests/${file}`);
    expect(focused).not.toContain("<");
    // 2026-11-27（P2 Task 4）：聚焦集加了 cds-parity 的 @property 大小写回归，
    // focused 用例数从 149 变 154。数字跟着事实走，不是手抄。
    expect(summary.verification.focused).toEqual({ files: 9, tests: 154, status: "pass" });
  });

  it("keeps all probes on the same fresh renderer generation and records no failures or skips", () => {
    expect(summary.probes.length).toBe(4);
    expect(summary.probes.every((probe) => probe.rendererDigest === summary.rendererDigest && probe.buildFresh === true)).toBe(true);
    expect(summary.failures).toEqual([]);
    expect(summary.skips).toEqual([]);
    expect(summary.verification.desktop.files).toBeGreaterThan(0);
    expect(summary.verification.desktop.tests).toBeGreaterThan(0);
    expect(summary.verification.core.files).toBeGreaterThan(0);
    expect(summary.verification.core.tests).toBeGreaterThan(0);
  });

  it("keeps the committed evidence files readable as real PNGs", () => {
    expect(
      readFileSync(fileURLToPath(new URL("official/home-geometry-en-light.png", output))).subarray(0, 8).toString("hex"),
    ).toBe("89504e470d0a1a0a");
  });
});
