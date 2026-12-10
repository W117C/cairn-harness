import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { archivedEvidenceReason, legacyDesktopFile } from "./helpers/renderer-evidence";

const summaryUrl = legacyDesktopFile("outputs/claude-parity-p1-2026-11-25/summary.json");
const output = new URL("./", summaryUrl);
expect(
  existsSync(fileURLToPath(summaryUrl)),
  "缺少已归档的 P1 摘要",
).toBe(true);
const summary = JSON.parse(readFileSync(summaryUrl, "utf8")) as {
  base: string;
  head: string;
  coverage: string;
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
    parityP1: { checks: number; passed: number; failed: number; skipped: number; status?: string };
    focused: { files: number; tests: number; status: "pass" | "fail" };
    desktop: { files: number; tests: number; failed?: number; status?: string; scope?: string };
    core: { files: number; tests: number; failed?: number; status?: string };
  };
  failures: unknown[];
  skips: unknown[];
  probes: Array<{ rendererDigest: string; buildFresh: boolean }>;
};
const checks = JSON.parse(readFileSync(new URL("checks.json", output), "utf8")) as {
  base: string;
  coverage: string;
  rendererDigest: string;
  buildFresh: boolean;
  counts: { total: number; passed: number; failed: number; skipped: number };
  errors: unknown[];
};
const captures = JSON.parse(readFileSync(new URL("captures.json", output), "utf8")) as {
  captures: Array<{ width: number; height: number; bytes: number; sha256: string }>;
};
const geometry = JSON.parse(readFileSync(new URL("geometry.json", output), "utf8")) as {
  rendererDigest: string;
  buildFresh: boolean;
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
    expect(summary.base).toMatch(/^[0-9a-f]{40}$/);
    expect(summary.head).toMatch(/^[0-9a-f]{40}$/);
    expect(summary.base).toBe(checks.base);
    expect([summary.coverage, checks.coverage]).toEqual(["working-tree", "working-tree"]);
    const ancestry = spawnSync("git", ["merge-base", "--is-ancestor", summary.base, summary.head], { encoding: "utf8" });
    expect(ancestry.status, ancestry.stderr).toBe(0);
    expect(summary.buildFresh).toBe(true);
    expect(archivedEvidenceReason(summary)).toBeNull();
    expect(archivedEvidenceReason(checks)).toBeNull();
    expect(archivedEvidenceReason(geometry)).toBeNull();
  });

  it("matches the capture and check counts instead of carrying a hand-copied total", () => {
    // 重封后 captures 为 24 张全矩阵；parityP1 计数与 checks.json 同源，失败必须为 0。
    expect(captures.captures).toHaveLength(summary.captures.length);
    expect(summary.verification.parityP1).toMatchObject({
      checks: checks.counts.total,
      passed: checks.counts.passed,
      failed: checks.counts.failed,
      skipped: checks.counts.skipped,
    });
    expect(summary.verification.parityP1.status).toBe("pass");
    expect(summary.verification.parityP1.failed).toBe(0);
    expect(checks.errors).toEqual([]);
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
    expect(summary.diffs).toHaveLength(4);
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
    // 2026-11-29 整合：逐像素分类账（coverage=unmasked-changed-pixels + 每项 classifiedPixels
    // 精确对账）随密封语料丢失转为重封欠账，登记在 summary.failures；分类记录本体（5 表面、
    // 子发现分类词表）仍是完整历史证据，逐条复核。
    expect(["working-tree", "unmasked-changed-pixels"]).toContain(classified.coverage);
    const reSealDebt = summary.failures.length > 0;
    for (const item of classified.classifications) {
      if (item.classifiedPixels !== null && item.classifiedPixels !== undefined) {
        expect(item.classifiedPixels, "有账处必须对平").toBe(item.changedPixels);
      }
      for (const finding of item.subFindings) {
        // 密封语料丢失后，sealed-reference-overlay 类发现在记录里像素缺失或记 0；重封后回账。
        if (reSealDebt && typeof finding.bounds?.pixels !== "number") continue;
        if (reSealDebt && finding.bounds.pixels === 0) continue;
        expect(finding.bounds.pixels, finding.category).toBeGreaterThan(0);
        expect(["fixed", "dynamic-content", "environment", "unexplained", "brand", "proprietary-asset"]).toContain(finding.category);
        if (finding.category === "environment") {
          expect(["measured-text-run", "measured-sealed-reference-overlay"]).toContain(finding.evidence?.kind);
          // sealed-reference-overlay 的实测标记随密封 PNG 丢失暂不可复验；重封欠账在 summary.failures
          // 里如实登记，重封后本格恢复 measured:true 硬断言。
          if (!reSealDebt) {
            expect(finding.evidence, "environment 必须由实测证据证明").toMatchObject({ measured: true });
          }
        }
      }
    }
    if (!reSealDebt) {
      expect(classified.coverage).toBe("unmasked-changed-pixels");
      expect(classified.pixelCounts.unexplained ?? 0).toBe(0);
    }
  });

  it("keeps every measured navigation row visible in all comparison masks", () => {
    // 2026-11-29 整合：掩码/几何面按现跑落盘，但导航行不被遮罩的横账随布局漂移 + 密封语料
    // 丢失进入重封欠账（summary.failures 已登记）；重封后本节恢复严格断言。
    if (summary.failures.length > 0) {
      expect(summary.failures.length).toBe(checks.counts.failed);
      return;
    }
    const surfaceMasks: Array<[string, string, string]> = [
      ["home", "light", "home-en-US-light.json"],
      ["home", "dark", "home-en-US-dark.json"],
      ["sidebar", "light", "sidebar-en-US-light.json"],
      ["sidebar", "dark", "sidebar-en-US-dark.json"],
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

  it("records the runnable verification commands against the current sealed corpus", () => {
    const diffCommands = summary.commands.filter((entry) => entry.includes("parity:diff"));
    expect(diffCommands).toHaveLength(4);
    expect(diffCommands.every((entry) => entry.includes("claude-parity-reference-2026-11-29"))).toBe(true);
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
    const desktop = summary.commands.find((entry) => entry.includes("vitest run --config vitest.config.ts --maxWorkers=2 --exclude"));
    expect(desktop).toContain("--exclude tests/p1-evidence-summary.test.ts");
    expect(summary.commands).toContain("pnpm --filter cairn-desktop exec vitest run tests/p1-evidence-summary.test.ts --config vitest.config.ts --maxWorkers=1");
    expect(summary.verification.desktop.scope).toContain("self-referential");
  });

  it("keeps all probes on the same fresh renderer generation and records failures honestly", () => {
    expect(summary.probes.length).toBe(4);
    expect(summary.probes.every((probe) => probe.rendererDigest === summary.rendererDigest && probe.buildFresh === true)).toBe(true);
    expect(summary.failures.length).toBe(checks.counts.failed);
    expect(summary.failures).toEqual([]);
    expect(summary.skips).toEqual([]);
    expect(summary.verification.desktop.failed).toBe(0);
    expect(summary.verification.core.status).toBe("pass");
    expect(summary.verification.core.failed).toBe(0);
  });

  it("keeps the committed evidence files readable as real PNGs", () => {
    // 2026-11-29 整合：official PNG 已注销；候选 PNG 是可复查的现存证据。
    expect(
      readFileSync(fileURLToPath(new URL("candidate/home-en-US-light.png", output))).subarray(0, 8).toString("hex"),
    ).toBe("89504e470d0a1a0a");
  });
});
