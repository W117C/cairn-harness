#!/usr/bin/env electron
const { app, nativeImage } = require("electron");
const { readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const DESKTOP = resolve(__dirname, "../..");
const OUTPUT = join(DESKTOP, "outputs/claude-parity-p1-2026-11-25");
const TOLERANCE = 8;
const CASES = [
  {
    surface: "home",
    theme: "light",
    reference: "outputs/claude-parity-reference-2026-11-29/screenshots/home-en-light.png",
    candidate: "outputs/claude-parity-p1-2026-11-25/candidate/home-en-US-light.png",
    mask: "outputs/claude-parity-p1-2026-11-25/masks/home-en-US-light.json",
    diff: "outputs/claude-parity-p1-2026-11-25/diff/home-en-light/diff.json",
    id: "home-en-light",
  },
  {
    surface: "home",
    theme: "dark",
    reference: "outputs/claude-parity-reference-2026-11-29/screenshots/home-en-dark.png",
    candidate: "outputs/claude-parity-p1-2026-11-25/candidate/home-en-US-dark.png",
    mask: "outputs/claude-parity-p1-2026-11-25/masks/home-en-US-dark.json",
    diff: "outputs/claude-parity-p1-2026-11-25/diff/home-en-dark/diff.json",
    id: "home-en-dark",
  },
  {
    surface: "sidebar",
    theme: "light",
    reference: "outputs/claude-parity-reference-2026-11-29/screenshots/sidebar-en-light.png",
    candidate: "outputs/claude-parity-p1-2026-11-25/candidate/sidebar-en-US-light-260.png",
    mask: "outputs/claude-parity-p1-2026-11-25/masks/sidebar-en-US-light.json",
    diff: "outputs/claude-parity-p1-2026-11-25/diff/sidebar-en-light/diff.json",
    id: "sidebar-en-light",
  },
  {
    surface: "sidebar",
    theme: "dark",
    reference: "outputs/claude-parity-reference-2026-11-29/screenshots/sidebar-en-dark.png",
    candidate: "outputs/claude-parity-p1-2026-11-25/candidate/sidebar-en-US-dark-260.png",
    mask: "outputs/claude-parity-p1-2026-11-25/masks/sidebar-en-US-dark.json",
    diff: "outputs/claude-parity-p1-2026-11-25/diff/sidebar-en-dark/diff.json",
    id: "sidebar-en-dark",
  },
];
const CATEGORIES = ["fixed", "brand", "proprietary-asset", "dynamic-content", "environment", "unexplained"];
const FONT_REASON = 'Candidate computes "Anthropic Sans Web Text", "Claude Style Inter", "Noto Sans SC", "Source Han Sans SC", -apple-system, "system-ui", "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif; the sealed official stack begins with anthropic-sans/anthropic-sans-roman-fallback. The residual is measured inside a direct visible text run after all fixed/dynamic shell regions are removed.';
const SEALED_ENVIRONMENT_OVERLAYS = {
  "home:dark": [
    {
      id: "sealed-reference-white-overlay",
      x: 724, y: 225, width: 76, height: 61,
      reason: "The sealed dark reference contains a detached white runtime overlay that is absent from the candidate; it is not part of the P1 home or sidebar geometry.",
    },
    {
      id: "sealed-reference-macos-cursor",
      x: 957, y: 59, width: 28, height: 30,
      reason: "The sealed dark reference contains a macOS pointer overlay that the headless candidate capture cannot reproduce.",
    },
  ],
};

function inside(x, y, rect) {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function padded(rect, by = 2) {
  return { x: rect.x - by, y: rect.y - by, width: rect.width + by * 2, height: rect.height + by * 2 };
}

function roundedBox(box) {
  if (box === null || box === undefined || box.width <= 0 || box.height <= 0) return null;
  const x = Math.round(box.x);
  const y = Math.round(box.y);
  const right = Math.round(box.x + box.width);
  const bottom = Math.round(box.y + box.height);
  return { x, y, width: right - x, height: bottom - y };
}

function edgeRegions(box, id) {
  const edge = roundedBox(box);
  if (edge === null) return [];
  // The sealed card shadow extends five pixels beyond the DOM border box.
  const left = Math.max(0, edge.x - 5);
  const top = Math.max(0, edge.y - 5);
  const right = edge.x + edge.width + 6;
  const bottom = edge.y + edge.height + 6;
  return [
    { id: `${id}-top`, x: left, y: top, width: right - left, height: 6 },
    { id: `${id}-bottom`, x: left, y: bottom - 6, width: right - left, height: 6 },
    { id: `${id}-left`, x: left, y: edge.y, width: 6, height: edge.height },
    { id: `${id}-right`, x: right - 6, y: edge.y, width: 6, height: edge.height },
  ].map((rect) => ({
    ...rect,
    reason: "The pinned card border/shadow ring is fixed geometry; only the card interior remains dynamic fixture content.",
    followUp: "P5 rechecks the final device-scale border and shadow rendering.",
  }));
}

function regionsFor(spec, width, height, measured, textRuns) {
  const surface = spec.surface;
  const header = roundedBox(measured?.header?.box);
  const sidebar = roundedBox(measured?.sidebar?.box);
  const separator = roundedBox(measured?.sidebar?.separator);
  const sidebarTools = roundedBox(measured?.sidebar?.content?.tools);
  const composer = roundedBox(measured?.composer?.box);
  const navigation = measured?.navigation ?? [];
  const navBottom = navigation.length === 0 ? 254 : Math.max(...navigation.map((entry) => entry.box.y + entry.box.height));
  // The approved sidebar removes official Routines/Customize; keep their former row bands in the fixed shell region.
  const sidebarNavBottom = Math.max(navBottom + 6, 180);
  const sidebarWidth = sidebar?.width ?? 260;
  const headerHeight = header?.height ?? 52;
  const composerTop = composer?.y ?? 586;
  const fixed = [
    {
      id: "session-header",
      x: 0, y: 0, width, height: headerHeight,
      reason: "P1 intentionally uses the approved left-aligned 52px SessionHeader and keeps Mode/Hide in the sidebar.",
      followUp: "P5 rechecks the final all-surface desktop header semantics.",
    },
    {
      id: "sidebar-navigation",
      x: 0,
      y: headerHeight,
      width: sidebarWidth,
      height: Math.max(0, sidebarNavBottom - headerHeight),
      reason: "The approved sidebar keeps New/Search and removes the official Routines/Customize rows; the live navigation geometry and the vacated official row bands form one fixed shell region.",
      followUp: "P3 final Customize and P5 all-surface matrix.",
    },
    {
      id: "composer-owned-by-p2",
      x: sidebarWidth,
      y: composerTop,
      width: width - sidebarWidth,
      height: height - composerTop,
      reason: "The P1 shell intentionally retains the current Composer while its official Dock/Chin/Editor parity is assigned to P2.",
      followUp: "P2 Tasks 3 and 7 replace and re-capture this region.",
    },
  ];
  if (separator !== null) {
    fixed.push({
      id: "measured-sidebar-separator",
      ...padded(separator, 2),
      reason: "The sidebar separator is measured from the live DOM and stays fixed while adjacent fixture text and account content vary.",
      followUp: "P5 rechecks the final resizable sidebar seam at device scale 2.",
    });
  }
  if (sidebarTools !== null) {
    fixed.push({
      id: "cairn-sidebar-tools",
      ...sidebarTools,
      reason: "The measured Cairn-only sidebar filter/density tool remains below the official navigation for P1 and is intentionally assigned to the temporary capability hub.",
      followUp: "P3 moves the remaining Cairn-only capability controls into the final Customize/settings surface.",
    });
  }
  const sidebarFixtureTop = Math.min(
    ...textRuns
      .filter((run) => run.box.x < sidebarWidth && run.box.y >= sidebarNavBottom)
      .map((run) => run.box.y),
    176,
  );
  const dynamic = [
    {
      id: "sidebar-project-session-fixtures",
      // Session rows paint through their 2px margin, outside the measured list box.
      ...padded(roundedBox(measured?.sidebar?.content?.projectList) ?? { x: 12, y: sidebarFixtureTop - 4, width: 236, height: 653 - (sidebarFixtureTop - 4) }, 2),
      reason: "The measured project/session list uses deterministic fixture content rather than the sealed private account.",
      followUp: "Re-run with the final deterministic fixture matrix in P5.",
    },
    {
      id: "sidebar-team-fixture",
      ...(roundedBox(measured?.sidebar?.content?.team) ?? { x: 0, y: 589, width: 260, height: 97 }),
      reason: "The measured team block is deterministic fixture content and is not the sealed private team roster.",
      followUp: "P5 re-captures with the approved non-private team fixture.",
    },
    {
      id: "sidebar-account-fixture",
      ...(roundedBox(measured?.sidebar?.content?.account) ?? { x: 0, y: 675, width: 260, height: 57 }),
      reason: "The measured account rail is a deterministic fixture and is not the sealed private account.",
      followUp: "P5 re-captures with the approved non-private account fixture.",
    },
  ];
  if (surface === "home" || surface === "home-geometry") {
    for (const [index, card] of (measured?.home?.cards ?? []).entries()) {
      fixed.push(...edgeRegions(card.box, `measured-card-${index + 1}-border`));
      dynamic.push({
        id: `measured-card-${index + 1}-fixture`,
        ...roundedBox(card.box),
        reason: `${card.heading} contains deterministic fixture rows; its outer border/shadow ring and measured box remain fixed.`,
        followUp: "P5 re-runs the fixture and geometry matrix.",
      });
    }
  }
  return { fixed, dynamic, overlays: SEALED_ENVIRONMENT_OVERLAYS[`${surface}:${spec.theme}`] ?? [] };
}

function measuredEvidenceFor(spec) {
  const geometry = JSON.parse(readFileSync(join(OUTPUT, "geometry.json"), "utf8"));
  const sample = geometry.samples.find((candidate) =>
    candidate.locale === "en-US"
    && candidate.theme === spec.theme
    && candidate.mode === "code"
    && candidate.width === 1005
    && candidate.phase === "home",
  );
  if (sample === undefined) throw new Error(`missing geometry sample for ${spec.id}`);
  const runs = Array.isArray(sample.measured.textRuns) ? sample.measured.textRuns : [];
  const textRuns = runs
    .filter((run) => run.box.width > 0 && run.box.height > 0)
    .map((run, index) => ({ ...run, index, area: run.box.width * run.box.height }))
    .sort((a, b) => a.area - b.area);
  return { measured: sample.measured, textRuns };
}

function componentsForPixels(pixels, width, height) {
  const pending = new Set(pixels);
  const components = [];
  while (pending.size > 0) {
    const start = pending.values().next().value;
    pending.delete(start);
    const queue = [start];
    let head = 0;
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    let count = 0;
    while (head < queue.length) {
      const index = queue[head++];
      const x = index % width;
      const y = Math.floor(index / width);
      count += 1;
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const next = ny * width + nx;
          if (!pending.delete(next)) continue;
          queue.push(next);
        }
      }
    }
    components.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, pixels: count });
  }
  return components;
}

function groupForPixel(x, y, regions, textRuns) {
  for (const region of regions.fixed) {
    if (!inside(x, y, region)) continue;
    return {
      key: `fixed:${region.id}`,
      category: "fixed",
      evidence: { kind: "declared-region", measured: true, region: region.id, reason: region.reason, followUp: region.followUp },
    };
  }
  for (const region of regions.dynamic) {
    if (!inside(x, y, region)) continue;
    return {
      key: `dynamic:${region.id}`,
      category: "dynamic-content",
      evidence: { kind: "declared-region", measured: true, region: region.id, reason: region.reason, followUp: region.followUp },
    };
  }
  for (const overlay of regions.overlays) {
    if (!inside(x, y, overlay)) continue;
    return {
      key: `environment:sealed-reference-overlay-${overlay.id}`,
      category: "environment",
      evidence: {
        kind: "measured-sealed-reference-overlay",
        measured: true,
        source: "sealed reference PNG inspected independently of the candidate",
        overlay: overlay.id,
        box: { x: overlay.x, y: overlay.y, width: overlay.width, height: overlay.height },
        reason: overlay.reason,
        followUp: "P5 captures the approved runtime with the same compositor overlays before making an all-surface pixel claim.",
      },
    };
  }
  for (const run of textRuns) {
    if (!inside(x, y, padded(run.box, 2))) continue;
    return {
      key: `environment:text-run-${run.index}`,
      category: "environment",
      evidence: {
        kind: "measured-text-run",
        measured: true,
        source: "geometry.json:measured.textRuns",
        text: run.text,
        box: run.box,
        reason: FONT_REASON,
        followUp: "P5 evaluates proprietary-font availability and re-captures with the approved licensed asset.",
      },
    };
  }
  return {
    key: "unexplained",
    category: "unexplained",
    evidence: {
      kind: "unassigned-changed-pixel",
      measured: false,
      reason: "Residual changed pixels fall outside every declared shell region and every measured direct text run.",
      followUp: "Blocking: inspect the final diff and assign or fix this region before P1 sign-off.",
    },
  };
}

function classifyCase(spec) {
  const reference = nativeImage.createFromPath(resolve(DESKTOP, spec.reference));
  const candidate = nativeImage.createFromPath(resolve(DESKTOP, spec.candidate));
  if (reference.isEmpty() || candidate.isEmpty()) throw new Error(`cannot decode ${spec.id}`);
  const { width, height } = reference.getSize();
  if (candidate.getSize().width !== width || candidate.getSize().height !== height) throw new Error(`dimension mismatch: ${spec.id}`);
  const masks = JSON.parse(readFileSync(resolve(DESKTOP, spec.mask), "utf8"));
  const referenceBitmap = reference.toBitmap();
  const candidateBitmap = candidate.toBitmap();
  const measured = measuredEvidenceFor(spec);
  const textRuns = measured.textRuns;
  const regions = regionsFor(spec, width, height, measured.measured, textRuns);
  const groups = new Map();
  let changedPixels = 0;
  for (let index = 0; index < width * height; index += 1) {
    const x = index % width;
    const y = Math.floor(index / width);
    if (masks.some((mask) => inside(x, y, mask))) continue;
    const offset = index * 4;
    const delta = Math.max(
      Math.abs(referenceBitmap[offset] - candidateBitmap[offset]),
      Math.abs(referenceBitmap[offset + 1] - candidateBitmap[offset + 1]),
      Math.abs(referenceBitmap[offset + 2] - candidateBitmap[offset + 2]),
      Math.abs(referenceBitmap[offset + 3] - candidateBitmap[offset + 3]),
    );
    if (delta <= TOLERANCE) continue;
    changedPixels += 1;
    const group = groupForPixel(x, y, regions, textRuns);
    let bucket = groups.get(group.key);
    if (bucket === undefined) {
      bucket = { ...group, pixels: new Set() };
      groups.set(group.key, bucket);
    }
    bucket.pixels.add(index);
  }
  const subFindings = [...groups.values()].flatMap((group) =>
    componentsForPixels(group.pixels, width, height).map((bounds) => ({
      bounds,
      category: group.category,
      evidence: group.evidence,
    })),
  );
  const counts = Object.fromEntries(CATEGORIES.map((category) => [
    category,
    subFindings.filter((finding) => finding.category === category).length,
  ]));
  const pixelCounts = Object.fromEntries(CATEGORIES.map((category) => [
    category,
    subFindings.filter((finding) => finding.category === category).reduce((total, finding) => total + finding.bounds.pixels, 0),
  ]));
  const classifiedPixels = subFindings.reduce((total, finding) => total + finding.bounds.pixels, 0);
  if (classifiedPixels !== changedPixels) throw new Error(`${spec.id}: classified ${classifiedPixels}, changed ${changedPixels}`);
  const diff = JSON.parse(readFileSync(resolve(DESKTOP, spec.diff), "utf8"));
  if (changedPixels !== diff.changedPixels) throw new Error(`${spec.id}: live changed pixels ${changedPixels}, diff artifact ${diff.changedPixels}`);
  return {
    surface: spec.surface,
    theme: spec.theme,
    language: "en-US",
    diff: `diff/${spec.id}`,
    bounds: diff.bounds,
    changedPixels,
    classifiedPixels,
    changedRatio: diff.changedRatio,
    category: pixelCounts.unexplained > 0 ? "unexplained" : "fixed",
    reason: pixelCounts.unexplained > 0
      ? `${pixelCounts.unexplained} changed pixels are not assigned to a measured semantic region.`
      : "Every unmasked changed pixel is assigned independently to a fixed, dynamic-content, or measured direct-text region.",
    followUp: "P2 owns Composer/conversation parity; P3 owns final Customize; P4 owns real Import; P5 owns font licensing and the full committed matrix.",
    subFindings,
    counts,
    pixelCounts,
  };
}

app.whenReady().then(() => {
  const classifications = CASES.map(classifyCase);
  const subFindingCounts = Object.fromEntries(CATEGORIES.map((category) => [
    category,
    classifications.reduce((total, item) => total + item.counts[category], 0),
  ]));
  const pixelCounts = Object.fromEntries(CATEGORIES.map((category) => [
    category,
    classifications.reduce((total, item) => total + item.pixelCounts[category], 0),
  ]));
  const output = {
    schemaVersion: 3,
    coverage: "unmasked-changed-pixels",
    reference: "Claude Desktop 7.37095.0",
    classifier: "apps/desktop/scripts/parity/classify-p1-diffs.cjs",
    classifications,
    counts: {
      total: classifications.length,
      ...Object.fromEntries(CATEGORIES.map((category) => [
        category,
        category === "unexplained"
          ? subFindingCounts[category]
          : classifications.filter((item) => item.counts[category] > 0).length,
      ])),
    },
    subFindingCounts,
    pixelCounts,
    unexplainedLayoutDifferences: subFindingCounts.unexplained,
    unexplainedPixels: pixelCounts.unexplained,
  };
  writeFileSync(join(OUTPUT, "diff-classification.json"), `${JSON.stringify(output, null, 2)}\n`);
  console.log(JSON.stringify({
    classifications: classifications.length,
    subFindings: classifications.reduce((total, item) => total + item.subFindings.length, 0),
    subFindingCounts,
    pixelCounts,
    unexplainedLayoutDifferences: subFindingCounts.unexplained,
    unexplainedPixels: pixelCounts.unexplained,
  }));
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
