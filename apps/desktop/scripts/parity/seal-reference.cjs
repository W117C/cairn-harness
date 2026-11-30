const { app, nativeImage } = require("electron");
const { readdirSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const requiredThemes = ["light", "dark"];
const commonMasks = [
  { x: 8, y: 8, width: 30, height: 30, reason: "brand" },
  { x: 12, y: 198, width: 236, height: 455, reason: "dynamic-sidebar" },
  { x: 40, y: 675, width: 120, height: 57, reason: "dynamic-account" },
  { x: 250, y: 690, width: 755, height: 42, reason: "dynamic-composer" },
];
const mascotMask = { x: 730, y: 225, width: 70, height: 55, reason: "brand-mascot" };
const environmentMask = { x: 470, y: 270, width: 270, height: 190, reason: "dynamic-environments" };
const newSessionMasks = [...commonMasks, mascotMask, environmentMask];
const sidebarMasks = commonMasks.filter((mask) => mask.reason !== "dynamic-composer");
const sessionMenuMasks = [
  commonMasks[0],
  { x: 12, y: 198, width: 236, height: 90, reason: "dynamic-sidebar-above-menu" },
  { x: 12, y: 660, width: 236, height: 30, reason: "dynamic-sidebar-below-menu" },
  { x: 35, y: 290, width: 275, height: 45, reason: "dynamic-session-menu-header" },
  { x: 12, y: 288, width: 298, height: 372, reason: "private-session-menu-overlap" },
  commonMasks[2],
  commonMasks[3],
  mascotMask,
  environmentMask,
];
const settingsMasks = [
  { x: 0, y: 0, width: 930, height: 24, reason: "window-frame" },
  { x: 0, y: 676, width: 930, height: 24, reason: "window-frame" },
  { x: 0, y: 0, width: 24, height: 700, reason: "window-frame" },
  { x: 906, y: 0, width: 24, height: 700, reason: "window-frame" },
  { x: 200, y: 24, width: 620, height: 34, reason: "dynamic-session-title" },
  { x: 0, y: 646, width: 930, height: 54, reason: "dynamic-status" },
];

const surfaces = [
  {
    id: "home",
    name: "New session",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: newSessionMasks,
  },
  {
    id: "sidebar",
    name: "Sidebar",
    required: true,
    minWidth: 250,
    minHeight: 700,
    masks: sidebarMasks,
  },
  {
    id: "session",
    name: "Code session",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: [
      ...commonMasks,
      { x: 254, y: 0, width: 511, height: 60, reason: "dynamic-session-title" },
      { x: 254, y: 55, width: 511, height: 540, reason: "private-transcript" },
      { x: 765, y: 0, width: 240, height: 732, reason: "dynamic-context" },
    ],
  },
  {
    id: "composer",
    name: "Composer",
    required: true,
    minWidth: 700,
    minHeight: 150,
    masks: [
      { x: 0, y: 95, width: 755, height: 67, reason: "dynamic-composer" },
    ],
  },
  {
    id: "model-menu",
    name: "Model menu",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: [
      ...commonMasks,
      mascotMask,
      environmentMask,
      { x: 470, y: 300, width: 535, height: 390, reason: "dynamic-models" },
    ],
  },
  {
    id: "permissions-menu",
    name: "Permissions menu",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: [
      ...commonMasks,
      mascotMask,
      { x: 470, y: 270, width: 220, height: 190, reason: "dynamic-environments" },
    ],
  },
  {
    id: "add-menu",
    name: "Add menu",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: newSessionMasks,
  },
  {
    id: "session-menu",
    name: "Session menu",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: sessionMenuMasks,
  },
  {
    id: "context",
    name: "Context pane",
    required: true,
    minWidth: 230,
    minHeight: 700,
    masks: [
      { x: 0, y: 120, width: 325, height: 70, reason: "private-project-path" },
      { x: 0, y: 220, width: 150, height: 370, reason: "dynamic-context-labels" },
      { x: 150, y: 220, width: 175, height: 370, reason: "dynamic-context-values" },
      { x: 0, y: 584, width: 325, height: 44, reason: "dynamic-connector-count" },
    ],
  },
  {
    id: "settings-general",
    name: "Settings General",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: settingsMasks,
  },
  {
    id: "settings-claude-code",
    name: "Settings Claude Code",
    required: true,
    minWidth: 800,
    minHeight: 600,
    masks: settingsMasks,
  },
];

app.whenReady().then(async () => {
  const root = process.argv[2] ? resolve(process.argv[2]) : resolve(__dirname, "../../outputs/claude-parity-reference-2026-11-29");
  const referenceCss = JSON.parse(readFileSync(join(root, "reference-css.json"), "utf8"));
  const upstream = JSON.parse(readFileSync(resolve(__dirname, "../../src/renderer/vendor/cds-official/UPSTREAM.json"), "utf8"));
  const { sha256File, validateReferenceManifest } = await import("./reference-manifest.mjs");
  const artifacts = [];
  const seen = new Set();
  const files = readdirSync(join(root, "screenshots")).filter((name) => name.endsWith(".png")).sort();

  for (const file of files) {
    const match = /^(.+)-en-(light|dark)\.png$/.exec(file);
    if (!match) throw new Error(`unexpected screenshot filename: ${file}`);
    const [, surfaceId, theme] = match;
    const surface = surfaces.find((item) => item.id === surfaceId);
    if (!surface) throw new Error(`unknown screenshot surface: ${file}`);
    const artifactKey = `${surfaceId}:${theme}`;
    if (seen.has(artifactKey)) throw new Error(`duplicate screenshot surface/theme: ${artifactKey}`);
    seen.add(artifactKey);

    const path = join(root, "screenshots", file);
    const bytes = readFileSync(path);
    if (bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
      throw new Error(`invalid PNG signature: ${file}`);
    }
    const image = nativeImage.createFromPath(path);
    if (image.isEmpty()) throw new Error(`cannot decode ${file}`);
    const size = image.getSize();
    if (size.width < surface.minWidth || size.height < surface.minHeight) {
      throw new Error(`screenshot too small for ${surfaceId}: ${size.width}x${size.height}`);
    }
    for (const mask of surface.masks) {
      if (
        ![mask.x, mask.y, mask.width, mask.height].every(Number.isInteger)
        || mask.x < 0
        || mask.y < 0
        || mask.width <= 0
        || mask.height <= 0
        || mask.x + mask.width > size.width
        || mask.y + mask.height > size.height
      ) {
        throw new Error(`mask out of bounds for ${surfaceId}: ${JSON.stringify(mask)}`);
      }
    }
    artifacts.push({
      path: `screenshots/${file}`,
      surface: surfaceId,
      theme,
      language: "en",
      width: size.width,
      height: size.height,
      sha256: sha256File(path),
      bytes: statSync(path).size,
    });
  }

  for (const surface of surfaces.filter((item) => item.required)) {
    for (const theme of requiredThemes) {
      if (!seen.has(`${surface.id}:${theme}`)) {
        throw new Error(`missing required screenshot surface/theme: ${surface.id}:${theme}`);
      }
    }
  }

  const manifest = {
    schemaVersion: 1,
    reference: {
      app: "Claude",
      bundleId: upstream.extractedFrom.bundleId,
      shortVersion: referenceCss.shortVersion,
      platform: "darwin",
      mode: "code",
      asarSha256: referenceCss.asarSha256,
      rendererCssSha256: referenceCss.rendererCss.sha256,
      capturedAt: new Date().toISOString(),
    },
    matrix: {
      themes: requiredThemes,
      candidateLanguages: ["zh", "en"],
      referenceLanguages: ["en"],
      sizes: [{ width: 1440, height: 900 }, { width: 1100, height: 700 }, { width: 880, height: 700 }],
    },
    surfaces,
    artifacts,
  };
  const validation = validateReferenceManifest(manifest);
  if (!validation.ok) throw new Error(`invalid manifest: ${validation.errors.join("; ")}`);
  writeFileSync(join(root, "reference-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(JSON.stringify({ artifacts: artifacts.length, manifest: join(root, "reference-manifest.json") }));
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
