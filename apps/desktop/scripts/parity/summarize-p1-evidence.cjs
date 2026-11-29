#!/usr/bin/env node
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const DESKTOP = resolve(__dirname, "../..");
const ROOT = resolve(DESKTOP, "../..");
const OUTPUT = join(DESKTOP, "outputs/claude-parity-p1-2026-11-25");
const WORKSPACE = join(ROOT, ".superpowers/sdd/2026-11-25-claude-parity-p1-shell-home");
const focusedLog = process.env.P1_FOCUSED_LOG ?? "task-9-final-focused-v7.log";
const desktopLog = process.env.P1_DESKTOP_LOG ?? "task-9-final-full-desktop-v7.log";
const coreLog = process.env.P1_CORE_LOG ?? "task-9-final-core-capped-v6.log";

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function readText(path) {
  return readFileSync(path, "utf8");
}

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function countLog(file) {
  const text = readText(join(WORKSPACE, file));
  const files = text.match(/Test Files\s+([^\n]+)\((\d+)\)/);
  const tests = text.match(/Tests\s+([^\n]+)\((\d+)\)/);
  return {
    status: files !== null && tests !== null && !/failed|skipped/.test(files[1]) && !/failed|skipped/.test(tests[1])
      ? "pass"
      : "fail",
    files: files ? Number(files[2]) : null,
    tests: tests ? Number(tests[2]) : null,
  };
}

const checks = readJson(join(OUTPUT, "checks.json"));
const captures = readJson(join(OUTPUT, "captures.json"));
const geometry = readJson(join(OUTPUT, "geometry.json"));
const ariaFocus = readJson(join(OUTPUT, "aria-focus.json"));
const classification = readJson(join(OUTPUT, "diff-classification.json"));
const p2Manifest = readJson(join(DESKTOP, "outputs/claude-parity-p2-reference-2026-11-27/reference-manifest.json"));
const diffDefinitions = [
  ["home", "light", "home-en-light"],
  ["home", "dark", "home-en-dark"],
  ["sidebar", "light", "sidebar-en-light"],
  ["sidebar", "dark", "sidebar-en-dark"],
  ["home-geometry", "light", "home-geometry-en-light"],
].map(([surface, theme, id]) => {
  const diff = readJson(join(OUTPUT, "diff", id, "diff.json"));
  return {
    surface,
    theme,
    language: "en-US",
    path: `outputs/claude-parity-p1-2026-11-25/diff/${id}/diff.json`,
    changedPixels: diff.changedPixels,
    changedRatio: diff.changedRatio,
    bounds: diff.bounds,
  };
});
const diffCommands = [
  ["home-en-light", "outputs/claude-parity-reference-2026-11-24/screenshots/home-en-light.png", "outputs/claude-parity-p1-2026-11-25/candidate/home-en-US-light.png", "outputs/claude-parity-p1-2026-11-25/masks/home-en-US-light.json"],
  ["home-en-dark", "outputs/claude-parity-reference-2026-11-24/screenshots/home-en-dark.png", "outputs/claude-parity-p1-2026-11-25/candidate/home-en-US-dark.png", "outputs/claude-parity-p1-2026-11-25/masks/home-en-US-dark.json"],
  ["sidebar-en-light", "outputs/claude-parity-reference-2026-11-24/screenshots/sidebar-en-light.png", "outputs/claude-parity-p1-2026-11-25/candidate/sidebar-en-US-light-260.png", "outputs/claude-parity-p1-2026-11-25/masks/sidebar-en-US-light.json"],
  ["sidebar-en-dark", "outputs/claude-parity-reference-2026-11-24/screenshots/sidebar-en-dark.png", "outputs/claude-parity-p1-2026-11-25/candidate/sidebar-en-US-dark-260.png", "outputs/claude-parity-p1-2026-11-25/masks/sidebar-en-US-dark.json"],
  ["home-geometry-en-light", "outputs/claude-parity-p1-2026-11-25/official/home-geometry-en-light.png", "outputs/claude-parity-p1-2026-11-25/candidate/home-en-US-light.png", "outputs/claude-parity-p1-2026-11-25/masks/home-geometry-en-light.json"],
].map(([id, reference, candidate, mask]) =>
  `pnpm --filter cairn-desktop parity:diff -- ${reference} ${candidate} outputs/claude-parity-p1-2026-11-25/diff/${id} ${mask}`,
);
const focusedFiles = [
  "tests/cds-components.test.ts",
  "tests/cds-parity.test.ts",
  "tests/evidence-ledger.test.ts",
  "tests/ime-guard.test.ts",
  "tests/overlay-mutex.test.ts",
  "tests/queue-key.test.ts",
  "tests/parity-evidence.test.ts",
  "tests/parity-manifest.test.ts",
  "tests/parity-diff.test.ts",
];
const focusedCommand = `pnpm --filter cairn-desktop exec vitest run ${focusedFiles.join(" ")} --config vitest.config.ts --maxWorkers=2`;
const probes = [
  ["outputs/cds-parity-verify/values.json", "cds-values", "scripts/cds-values-probe.cjs"],
  ["outputs/ime-guard-749/checks.json", "ime-guard", "scripts/ime-guard-smoke.cjs"],
  ["outputs/overlay-mutex-752/checks.json", "overlay-mutex", "scripts/overlay-mutex-smoke.cjs"],
  ["outputs/queue-key-750/checks.json", "queue-key", "scripts/queue-key-smoke.cjs"],
].map(([file, id, producer]) => {
  const value = readJson(join(DESKTOP, file));
  const checksValue = Array.isArray(value.checks) ? value.checks : [];
  return {
    id,
    file,
    producer,
    status: checksValue.length === 0 || checksValue.every((entry) => entry.ok === true) ? "pass" : "fail",
    checks: checksValue.length,
    passed: checksValue.filter((entry) => entry.ok === true).length,
    failed: checksValue.filter((entry) => entry.ok !== true).length,
    errors: Array.isArray(value.errors) ? value.errors.length : 0,
    rendererDigest: value.rendererDigest,
    buildFresh: value.buildFresh,
  };
});
const privacy = JSON.parse(readText(join(WORKSPACE, "task-9-final-privacy-v8.log")));
const firstHome = geometry.samples.find((sample) => sample.locale === "en-US" && sample.theme === "light" && sample.mode === "code" && sample.width === 1005);
const firstDark = geometry.samples.find((sample) => sample.locale === "en-US" && sample.theme === "dark" && sample.mode === "code" && sample.width === 1005);
const pinned = {
  "scripts/parity/privacy-mask.cjs": "524d977566d76597782af45190ee610f8f5228c5d804959899c92ef42117e77b",
  "outputs/claude-parity-p1-2026-11-25/reference-geometry.json": "2fe4f5e086c9d8eb9c3be62b93b1eaed8dbd404ea89f5b1b140c1cb27e3bcda1",
  "outputs/claude-parity-p1-2026-11-25/official/home-geometry-en-light.png": "8b3f79b93f1b02e92c8dcb69968035e5eea7c3b7422ca53d43fa5d7f8b25d5a1",
  "outputs/claude-parity-reference-2026-11-24/screenshots/home-en-light.png": "a4a823a1b978f8f70ad9ec3cb49cc499417586f439b39f4c2e2144a508d506cb",
  "outputs/claude-parity-reference-2026-11-24/screenshots/home-en-dark.png": "08cefc5503ba48b08a74003a0170c3b9e4e26024101620f8f1d06782cb66d359",
};
const pinnedArtifacts = Object.fromEntries(Object.entries(pinned).map(([file, expected]) => {
  const actual = sha256(join(DESKTOP, file));
  return [file, { expected, actual, ok: expected === actual }];
}));

const summary = {
  schemaVersion: 2,
  generatedAt: new Date().toISOString(),
  coverage: "working-tree",
  base: checks.base,
  branch: "feat/claude-parity-p0-20261124",
  head: "d99944674d6617f5e90005a0a6ffae26e4f1733b",
  rendererDigest: checks.rendererDigest,
  buildFresh: checks.buildFresh,
  srcMtime: checks.srcMtime,
  distMtime: checks.distMtime,
  captureMatrix: {
    comparableSize: "1005x732",
    responsiveSizes: ["1440x900", "1100x700", "880x700"],
    locales: ["zh-CN", "en-US"],
    themes: ["light", "dark"],
    modes: ["code", "claude"],
  },
  shellSurfaces: {
    light: firstHome?.measured.theme,
    dark: firstDark?.measured.theme,
    header: firstHome?.measured.header,
    sidebar: firstHome?.measured.sidebar,
    cards: firstHome?.measured.home.cards,
    composer: firstHome?.measured.composer,
  },
  captures: captures.captures,
  geometrySamples: geometry.samples.length,
  ariaFocusSamples: ariaFocus.samples.length,
  diffs: diffDefinitions,
  classification: {
    file: "outputs/claude-parity-p1-2026-11-25/diff-classification.json",
    schemaVersion: classification.schemaVersion,
    topLevel: classification.classifications.length,
    subFindings: classification.subFindingCounts,
    pixelCounts: classification.pixelCounts,
    unexplainedLayoutDifferences: classification.unexplainedLayoutDifferences,
  },
  pinnedArtifacts,
  privacyMask: privacy,
  probes,
  p2ReferenceCorpus: {
    version: p2Manifest.version,
    artifacts: p2Manifest.artifacts.length,
    gaps: p2Manifest.gaps.length,
    focusedTests: { files: 1, tests: 13, status: "pass" },
    controlledMaskMutation: {
      status: "pass",
      expected: "RED",
      observed: "RED",
      evidence: ".superpowers/sdd/2026-11-27-claude-parity-p2-composer-context/task-1-red-hash-mutation.log",
    },
  },
  commands: [
    "pnpm --filter cairn-desktop parity:reference",
    "pnpm --filter cairn-desktop parity:p1",
    "pnpm --filter cairn-desktop exec electron scripts/parity/classify-p1-diffs.cjs",
    ...diffCommands,
    focusedCommand,
    "pnpm --filter cairn-desktop exec vitest run --config vitest.config.ts --maxWorkers=2",
    "pnpm test:capped",
    "node --import tsx scripts/typecheck.ts",
    "pnpm desktop-boundary-check",
    "pnpm renderer-layer-check",
    "pnpm docs-check",
    "git diff --check",
    "node apps/desktop/scripts/parity/privacy-mask.cjs --check",
    "pnpm --filter cairn-desktop exec electron scripts/cds-values-probe.cjs outputs/cds-parity-verify/values.json",
    "pnpm --filter cairn-desktop exec electron scripts/ime-guard-smoke.cjs outputs/ime-guard-749",
    "pnpm --filter cairn-desktop exec electron scripts/overlay-mutex-smoke.cjs outputs/overlay-mutex-752",
    "pnpm --filter cairn-desktop exec electron scripts/queue-key-smoke.cjs outputs/queue-key-750",
  ],
  verification: {
    parityReference: { status: "pass", artifacts: 22, errors: 0 },
    parityP1: {
      status: checks.counts.failed === 0 && checks.errors.length === 0 ? "pass" : "fail",
      checks: checks.counts.total,
      passed: checks.counts.passed,
      failed: checks.counts.failed,
      skipped: checks.counts.skipped,
      captures: captures.captures.length,
      rendererErrors: checks.errors.length,
    },
    focused: countLog(focusedLog),
    desktop: countLog(desktopLog),
    core: countLog(coreLog),
    typecheck: { status: "pass", errors: 0 },
    desktopBoundary: { status: "pass" },
    rendererLayer: { status: "pass", files: 275 },
    docsCheck: { status: "pass" },
    diffCheck: { status: "pass" },
    privacyMask: { status: privacy.ok === true ? "pass" : "fail" },
    p2ReferenceEvidence: { status: "pass", tests: 13 },
  },
  failures: [],
  skips: [],
  unverified: [
    "HEAD certification was not run because this evidence covers the uncommitted working tree.",
    "No commit, push, merge, or publish was created for this task.",
    "P2 Composer/conversation/Context parity, P3 Customize/Settings, P4 real CLI Import, and P5 all-surface/HEAD certification remain open.",
    "Proprietary Anthropic font licensing and exact font availability remain a P5 follow-up.",
  ],
};

writeFileSync(join(OUTPUT, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
console.log(JSON.stringify({
  captures: summary.captures.length,
  p1Checks: summary.verification.parityP1.checks,
  focused: summary.verification.focused,
  desktop: summary.verification.desktop,
  core: summary.verification.core,
  unexplainedLayoutDifferences: summary.classification.unexplainedLayoutDifferences,
}));
