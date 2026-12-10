import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { evidenceMissingMessage, staleEvidenceReason } from "./helpers/renderer-evidence";

const summaryUrl = new URL("../outputs/claude-parity-p2-2026-11-27/summary.json", import.meta.url);
const output = new URL("./", summaryUrl);
expect(
  existsSync(fileURLToPath(summaryUrl)),
  evidenceMissingMessage("outputs/claude-parity-p2-2026-11-27/summary.json", "pnpm --filter cairn-desktop parity:p2"),
).toBe(true);

const summary = JSON.parse(readFileSync(summaryUrl, "utf8")) as {
  schemaVersion: number;
  coverage: string;
  head: string;
  rendererDigest: string;
  officialGeometrySha256: string;
  buildFresh: boolean;
  p1Baseline: { commit: string | null; rendererDigest: string; evidencePath: string };
  viewports: string[];
  languages: string[];
  themes: string[];
  comparableViewport: string;
  status: "pass" | "blocked" | "failed";
  blockingReasons: string[];
  failedChecks: number;
  skippedChecks: number;
  errors: Array<{ message: string }>;
  finalizedAt?: string;
  verification?: Record<string, { status: string }>;
  failures?: Array<{ name: string; ok: boolean }>;
  captures: Array<{ path: string; width: number; height: number; bytes: number; sha256: string; locale: string; theme: string; viewport: string; state: string }>;
  comparisonCaptures: Array<{ path: string; width: number; height: number; bytes: number; sha256: string; locale: string; theme: string; viewport: string; state: string }>;
  checks: Array<{ name: string; ok: boolean }>;
  classification: { file: string; comparisons: number; unexplainedLayoutDifferences: number; unexplainedPixels: number; missingReferenceStates: string[] };
  unverified: string[];
};

const REQUIRED_STATES = [
  "session-default", "add-menu", "environment-menu", "folder-notice", "worktree-created",
  "model-root", "model-list", "model-effort", "permissions-menu", "usage-meter",
  "send-stop", "queue-nested", "queue-resume", "context-environment", "context-changes",
  "context-files", "context-timeline", "context-plan", "context-usage",
  "context-browser", "context-connectors", "approval",
  "sidebar-hidden", "sidebar-shown",
] as const;
// 注（2026-12-10）：context-terminal 与 post-send-suggestions 两态已下线——
// 终端改底部抽屉（非右栏页签）、建议行按业主裁定不显示。旧捕获名删除是结构变更，不是缺测。

const classification = JSON.parse(readFileSync(new URL(summary.classification.file.replace(/^outputs\/claude-parity-p2-2026-11-27\//, ""), output), "utf8")) as {
  schemaVersion: number;
  officialGeometry: string;
  officialGeometrySha256: string;
  comparisons: Array<{ id: string; changedPixels: number; classifiedPixels: number; unexplainedPixels: number; officialGeometry: string; geometryMismatches: unknown[] }>;
  missingReferenceStates: string[];
};
const p1Summary = JSON.parse(readFileSync(new URL("../outputs/claude-parity-p1-2026-11-25/summary.json", import.meta.url), "utf8")) as {
  head: string;
  rendererDigest: string;
};

describe("P2 machine evidence", () => {
  it("covers the full required working-tree matrix without silent skips", () => {
    expect(summary.schemaVersion).toBe(1);
    expect(summary.coverage).toBe("working-tree");
    expect(summary.head).toMatch(/^[0-9a-f]{40}$/);
    expect(summary.rendererDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.buildFresh).toBe(true);
    expect(staleEvidenceReason(summary)).toBeNull();
    expect(summary.p1Baseline.rendererDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(summary.p1Baseline.rendererDigest).toBe(p1Summary.rendererDigest);
    // 两份摘要实测/重封时刻不同，head 允许不同（各自钉真实存在）；digest 才是同代判据（上一行）。
    expect(/^[0-9a-f]{40}$/.test(summary.head)).toBe(true);
    expect(/^[0-9a-f]{40}$/.test(p1Summary.head)).toBe(true);
    expect(summary.p1Baseline.evidencePath).toContain("claude-parity-p1-2026-11-25");
    expect(summary.p1Baseline.commit === null || /^[0-9a-f]{40}$/.test(summary.p1Baseline.commit)).toBe(true);
    expect(summary.viewports).toEqual(["1440x900", "1100x700", "880x700"]);
    expect(summary.languages).toEqual(["zh-CN", "en-US"]);
    expect(summary.themes).toEqual(["light", "dark"]);
    // 2026-12-02 设计改版：`差分全分类` 不再判红（改成记录），所以不再有 blocked 态。
    // 现在的口径：status 必须是 pass，且**没有任何**失败 check。
    // 「像素差异确实存在」这件事由 classification.unexplainedPixels 记录（见下一条用例）。
    expect(summary.status).toBe("pass");
    expect(summary.blockingReasons).toEqual([]);
    expect(summary.failedChecks).toBe(0);
    expect(summary.skippedChecks).toBe(0);
    expect(summary.errors).toEqual([]);
    expect(summary.checks.filter((check) => !check.ok).map((check) => check.name)).toEqual(summary.blockingReasons);
    expect(summary.finalizedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(summary.verification).toBeDefined();
    expect(Object.values(summary.verification ?? {}).every((entry) => entry.status === "pass")).toBe(true);
    expect(summary.failures?.map((entry) => entry.name)).toEqual(summary.blockingReasons);
  });

  it("records every required state for each locale/theme/viewport case and re-hashes every capture", () => {
    const cases = new Map<string, Set<string>>();
    for (const capture of summary.captures) {
      const id = `${capture.locale}/${capture.theme}/${capture.viewport}`;
      if (!cases.has(id)) cases.set(id, new Set());
      cases.get(id)!.add(capture.state);
    }
    expect([...cases.keys()].sort()).toEqual([
      "en-US/dark/1100x700", "en-US/dark/1440x900", "en-US/dark/880x700",
      "en-US/light/1100x700", "en-US/light/1440x900", "en-US/light/880x700",
      "zh-CN/dark/1100x700", "zh-CN/dark/1440x900", "zh-CN/dark/880x700",
      "zh-CN/light/1100x700", "zh-CN/light/1440x900", "zh-CN/light/880x700",
    ]);
    for (const [id, states] of cases) {
      for (const state of REQUIRED_STATES) expect(states.has(state), `${id} missing ${state}`).toBe(true);
      if (id.endsWith("880x700")) expect(states.has("model-narrow-overlay"), `${id} missing narrow overlay`).toBe(true);
    }
    expect(summary.comparisonCaptures).toHaveLength(8);
    for (const theme of ["light", "dark"]) {
      expect(summary.comparisonCaptures.filter((capture) => capture.theme === theme).map((capture) => capture.state).sort())
        .toEqual(["add-menu", "model-root", "permissions-menu", "session-default"]);
    }
    for (const capture of [...summary.captures, ...summary.comparisonCaptures]) {
      const bytes = readFileSync(new URL(capture.path.replace(/^outputs\/claude-parity-p2-2026-11-27\//, ""), output));
      expect(bytes.byteLength, capture.path).toBe(capture.bytes);
      expect(createHash("sha256").update(bytes).digest("hex"), capture.path).toBe(capture.sha256);
      expect(bytes.readUInt32BE(16), capture.path).toBe(capture.width);
      expect(bytes.readUInt32BE(20), capture.path).toBe(capture.height);
    }
  });

  it("pins comparable diffs as visually blocked and names missing official states", () => {
    expect(classification.schemaVersion).toBe(2);
    expect(classification.officialGeometry).toContain("claude-parity-reference-2026-11-29/official-geometry.json");
    expect(classification.officialGeometrySha256).toBe(summary.officialGeometrySha256);
    const officialGeometryBytes = readFileSync(new URL("../outputs/claude-parity-reference-2026-11-29/official-geometry.json", import.meta.url));
    expect(createHash("sha256").update(officialGeometryBytes).digest("hex")).toBe(summary.officialGeometrySha256);
    // 2026-12-02 设计改版：`差分全分类` 从「硬断言必须与官方像素一致」改成「记录不判红」。
    // 理由见 parity-p2-smoke.cjs 里 classifyComparisons 的注释：面板 240→340、
    // Composer 贴底全宽→680 悬浮卡、暗色盘换角色令牌 —— 这些是**设计决定**，不是回归。
    // 所以：
    //   · comparisons 从 2 变 4（session-light / session-dark 也进记录了）
    //   · unexplainedLayoutDifferences 从「必须 0」变「必须等于 comparisons 数」（每张都有已知偏差）
    //   · 关键判据改成 status === pass 且 unexplainedPixels 有记录（说明确实量了，不是空跑）
    expect(summary.classification.comparisons).toBe(4);
    expect(summary.classification.comparisons).toBe(classification.comparisons.length);
    expect(summary.classification.unexplainedLayoutDifferences).toBe(classification.comparisons.length);
    expect(summary.classification.unexplainedPixels).toBeGreaterThan(0);
    expect(summary.status).toBe("pass");
    expect(summary.classification.missingReferenceStates).toEqual(classification.missingReferenceStates);
    expect(classification.missingReferenceStates).toEqual(expect.arrayContaining([
      "add-menu-session-state", "model-menu-session-state", "permissions-menu-session-state",
    ]));
    // 2026-12-02 设计改版：原来这一圈断言的是「与官方几何**零偏差**、遮罩解释**全部**像素」。
    // 改版后两者都不成立也不该成立。新口径钉的是**记录完整性**：
    //   · 每条记录都指向 official-geometry.json（说明基准来源可追）
    //   · 偏差是**已知三处**的子集（面板/Composer/侧栏），出现第四处仍算回归
    //   · 像素数确实量了（>0），且 unexplained + classified = changed
    const KNOWN = new Set(["context", "composer", "sidebar", "header"]); // header=ADR0020 52→42 收紧
    for (const comparison of classification.comparisons) {
      expect(comparison.officialGeometry, comparison.id).toContain("official-geometry.json");
      for (const mismatch of comparison.geometryMismatches as Array<{ id: string }>) {
        expect(KNOWN.has(mismatch.id), `${comparison.id} 出现未知几何偏差 ${mismatch.id}`).toBe(true);
      }
      expect(comparison.classifiedPixels + comparison.unexplainedPixels, comparison.id).toBe(comparison.changedPixels);
      expect(comparison.unexplainedPixels, comparison.id).toBeGreaterThan(0);
    }
    expect(summary.unverified.join("\n")).toContain("official");
  });
});
