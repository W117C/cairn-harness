# Claude Desktop Full Parity P0: Reference Evidence Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a reproducible Claude Desktop 6.28899.6 reference manifest, sealed screenshot corpus, screenshot-diff engine, and evidence gate before any Cairn UI is changed.

**Architecture:** P0 separates official reference facts from Cairn implementation. A versioned JSON manifest records app/CSS/screenshot hashes and surface metadata; an Electron `nativeImage` diff engine compares RGBA bitmaps with explicit masks; a checker fails on missing artifacts, hash drift, stale evidence, or unclassified differences. P0 does not modify the renderer.

**Tech Stack:** Node.js 24, Electron 44 `nativeImage`, Vitest 5, existing `extract-cds-tokens.py`, Qoder Computer Use for official screenshots.

**Spec:** `docs/superpowers/specs/2026-11-24-claude-desktop-full-parity-design.md`

## Global Constraints

- Reference baseline is Claude Desktop `6.28899.6`, bundle ID `com.anthropic.claudefordesktop`, macOS, Code mode.
- Default product language is Chinese; English is a required second locale. P0 records both locale axes but only seals official English reference screenshots until Cairn has an English renderer.
- Brand marks, proprietary Anthropic fonts/icons, and dynamic text/data are masked explicitly; no silent ignore regions.
- Fixed geometry and computed-style parity are separate gates; screenshot diff is diagnostic and cannot replace them.
- `outputs/` contains evidence only: JSON, PNG, logs. No TypeScript source copies.
- Official CSS extraction cache lives under `apps/desktop/.cache/claude-parity-css/` and is never committed.
- Do not edit `apps/desktop/src/renderer/vendor/cds-official/tokens.css` by hand.
- Do not add dependencies; use Electron `nativeImage` for PNG decode/encode.
- Do not create commits unless the owner explicitly asks. Leave each task reviewed and uncommitted otherwise.
- Preserve the three unrelated untracked planning/spec files and all other dirty work.

## File Structure

- `apps/desktop/scripts/parity/reference-manifest.mjs` — manifest types, capture-matrix builder, validation, hashing.
- `apps/desktop/scripts/parity/diff-rgba.mjs` — pure RGBA diff and mask logic.
- `apps/desktop/scripts/parity/compare-screenshots.cjs` — Electron PNG decode/encode CLI around the pure diff.
- `apps/desktop/scripts/parity/check-evidence.mjs` — artifact/hash/matrix/diff verification.
- `apps/desktop/scripts/parity/seal-reference.cjs` — scans official PNGs, measures dimensions/bytes/hashes, and writes the sealed manifest.
- `apps/desktop/tests/parity-manifest.test.ts` — schema, matrix, hash, and mask tests.
- `apps/desktop/tests/parity-diff.test.ts` — exact diff, tolerance, mask, and dimension tests.
- `apps/desktop/tests/parity-evidence.test.ts` — checker tests with temporary evidence directories.
- `apps/desktop/outputs/claude-parity-reference-2026-11-24/reference-manifest.json` — sealed official reference metadata.
- `apps/desktop/outputs/claude-parity-reference-2026-11-24/screenshots/*.png` — official reference captures.
- `apps/desktop/outputs/claude-parity-reference-2026-11-24/reference-css.json` — official CSS member hash and extracted component facts, not a source copy.
- `apps/desktop/package.json` — `parity:reference`, `parity:seal`, `parity:diff`, `parity:check`, `parity:self-check` scripts.

## Follow-on Plans

This spec spans independent subsystems. P0 is the only plan in this document. Subsequent plans must be written and approved separately:

- P1: bilingual string foundation, official window shell, sidebar, and home.
- P2: Composer, conversation components, menus, and Context pane.
- P3: settings window, secondary pages, and navigation remapping.
- P4: real CLI import, Routines/Customize/Connectors wiring, and Mode profiles.
- P5: full screenshot matrix, regression suite, and final parity certification.

---

### Task 1: Reference manifest schema and capture matrix

**Files:**
- Create: `apps/desktop/scripts/parity/reference-manifest.mjs`
- Create: `apps/desktop/tests/parity-manifest.test.ts`

**Interfaces:**
- Consumes: no earlier task.
- Produces:
  - `buildCaptureMatrix(input)` returns deterministic `CaptureCase[]`.
  - `validateReferenceManifest(input)` returns `{ ok: true, manifest } | { ok: false, errors }`.
  - `sha256File(path)` returns a lowercase hex digest.
  - `isInsideMask(x, y, mask)` returns boolean.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from "vitest";
import { buildCaptureMatrix, isInsideMask, validateReferenceManifest } from "../scripts/parity/reference-manifest.mjs";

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
  artifacts: [],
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

  it("uses inclusive-exclusive mask bounds", () => {
    const mask = { x: 10, y: 20, width: 5, height: 6 };
    expect(isInsideMask(10, 20, mask)).toBe(true);
    expect(isInsideMask(14, 25, mask)).toBe(true);
    expect(isInsideMask(15, 25, mask)).toBe(false);
    expect(isInsideMask(14, 26, mask)).toBe(false);
  });
});
```

- [ ] **Step 2: Run tests and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/parity-manifest.test.ts --config vitest.config.ts`

Expected: FAIL because `reference-manifest.mjs` does not exist.

- [ ] **Step 3: Implement the manifest module**

```js
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function buildCaptureMatrix(manifest) {
  const out = [];
  for (const surface of manifest.surfaces.filter((s) => s.required)) {
    for (const theme of manifest.matrix.themes) {
      for (const language of manifest.matrix.referenceLanguages) {
        for (const size of manifest.matrix.sizes) {
          out.push({ surface: surface.id, theme, language, width: size.width, height: size.height });
        }
      }
    }
  }
  return out;
}

export function isInsideMask(x, y, mask) {
  return x >= mask.x && x < mask.x + mask.width && y >= mask.y && y < mask.y + mask.height;
}

export function sha256File(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function validateReferenceManifest(input) {
  const errors = [];
  const m = input && typeof input === "object" ? input : {};
  if (m.schemaVersion !== 1) errors.push("schemaVersion must be 1");
  for (const key of ["app", "bundleId", "shortVersion", "platform", "mode", "asarSha256", "rendererCssSha256", "capturedAt"]) {
    if (typeof m.reference?.[key] !== "string" || m.reference[key] === "") errors.push(`reference.${key} is required`);
  }
  if (!Array.isArray(m.surfaces)) errors.push("surfaces must be an array");
  const ids = new Set();
  for (const [index, surface] of (m.surfaces ?? []).entries()) {
    if (ids.has(surface.id)) errors.push(`duplicate surface: ${surface.id}`);
    ids.add(surface.id);
    if (typeof surface.id !== "string" || surface.id === "") errors.push(`surface ${index} id is required`);
    if (!Array.isArray(surface.masks)) errors.push(`surface ${surface.id} masks must be an array`);
    for (const mask of surface.masks ?? []) {
      if (![mask.x, mask.y, mask.width, mask.height].every(Number.isInteger) || mask.x < 0 || mask.y < 0 || mask.width <= 0 || mask.height <= 0) {
        errors.push(`surface ${surface.id} has invalid mask`);
      }
    }
  }
  if (!Array.isArray(m.artifacts)) errors.push("artifacts must be an array");
  return errors.length ? { ok: false, errors } : { ok: true, manifest: m };
}
```

- [ ] **Step 4: Run tests and verify GREEN**

Run: `pnpm --filter cairn-desktop exec vitest run tests/parity-manifest.test.ts --config vitest.config.ts`

Expected: 4 tests PASS.

- [ ] **Step 5: Run typecheck for the new test import**

Run: `node --import tsx scripts/typecheck.ts`

Expected: 0 errors. If TypeScript requires a declaration for the `.mjs` module, add `apps/desktop/scripts/parity/reference-manifest.d.mts` with the exported signatures; do not use `any`.

---

### Task 2: Seal official CSS and screenshot reference corpus

**Files:**
- Create: `apps/desktop/outputs/claude-parity-reference-2026-11-24/reference-manifest.json`
- Create: `apps/desktop/outputs/claude-parity-reference-2026-11-24/reference-css.json`
- Create: `apps/desktop/outputs/claude-parity-reference-2026-11-24/screenshots/*.png`
- Create: `apps/desktop/scripts/parity/seal-reference.cjs`
- Modify: `apps/desktop/scripts/extract-cds-tokens.py` to extract both legacy template-literal and current single-quoted token strings.

**Interfaces:**
- Consumes: Task 1 `validateReferenceManifest`, `sha256File`.
- Produces: a complete `reference-manifest.json` whose artifacts cover every required reference capture and whose hashes match the files on disk.

- [ ] **Step 1: Update the token extractor and extract official CSS into the repository-local cache**

The current build embeds `tokens.vanilla.css` in a single-quoted JS string and minifies the anchor. The legacy extractor only recognizes the old pretty-printed template-literal anchor. First run the focused upstream test and record the RED extraction error:

```bash
pnpm --filter cairn-desktop exec vitest run tests/cds-upstream-drift.test.ts --config vitest.config.ts
```

Then replace the single `TOKENS_START` constant with both anchors and add a delimiter-aware extractor:

```python
TOKENS_STARTS = (
    ':root {\\n  --radius: calc(0.5rem * var(--cds-rem-scale, 1));',
    ':root{--radius: calc(0.5rem * var(--cds-rem-scale, 1));',
)

def extract_js_string(chunk, anchor):
    start = chunk.find(anchor)
    if start < 0:
        return None
    openings = [pos for pos in (
        chunk.rfind("'", 0, start),
        chunk.rfind('"', 0, start),
        chunk.rfind("`", 0, start),
    ) if pos >= 0]
    if not openings:
        return None
    opening = max(openings)
    quote = chunk[opening]
    i = start
    while i < len(chunk):
        if chunk[i] == "\\":
            i += 2
            continue
        if chunk[i] == quote:
            return js_unescape(chunk[opening + 1:i]), i
        i += 1
    return None
```

In the existing chunk loop, try each anchor and accept only a result whose closing delimiter is followed by `TOKENS_END`:

```python
for anchor in TOKENS_STARTS:
    extracted = extract_js_string(chunk, anchor)
    if extracted is None:
        continue
    tokens_text, end = extracted
    if chunk.find(TOKENS_END, end) >= 0:
        tokens_member = path
        break
```

Run the extraction and component extraction:

```bash
mkdir -p apps/desktop/.cache/claude-parity-css
python3 apps/desktop/scripts/extract-cds-tokens.py \
  --write apps/desktop/.cache/claude-parity-css \
  --css-out apps/desktop/.cache/claude-parity-css/MainWindowPage.css
node apps/desktop/scripts/extract-cds-components.mjs \
  apps/desktop/.cache/claude-parity-css/MainWindowPage.css \
  apps/desktop/.cache/claude-parity-css/components
```

Expected: extraction reports the current 6.28899.6 member and hashes; renderer CSS hash equals `e86d7f2286cc17f33816a5f2a2012a69fa0921d112ad2d774ec31b1e94fdd140`. The vendored `UPSTREAM.json` still pins 6.6395.1 during P0, so `--check` is expected to report a hash mismatch after extraction succeeds. P0 seals current facts in `reference-css.json`; P1 re-vendors the official assets and updates `UPSTREAM.json`.

- [ ] **Step 2: Write `reference-css.json` from measured facts**

Create the file with this shape, filling values from the command output and `components/components.json`:

```json
{
  "app": "Claude",
  "shortVersion": "6.28899.6",
  "asarSha256": "4407fe8e7abe8452785b327ca68a6d0393c7c924391d94bccc73feef34e4c060",
  "rendererCss": {
    "member": ".vite/renderer/main_window/assets/MainWindowPage-DSoZMLIv.css",
    "sha256": "e86d7f2286cc17f33816a5f2a2012a69fa0921d112ad2d774ec31b1e94fdd140",
    "bytes": 258170
  },
  "tokensSha256": "71894fde66a855514d8beeede76afa8e4f508ab42853bc64747c5748eaa561c6",
  "componentsSha256": "4cc860f493144936f17c134c831ba90e378fc3ae978dbf767dbcecc474ba15cb",
  "componentCount": 55,
  "note": "Facts only. Full official CSS remains in the repository-local extraction cache and is not copied into outputs."
}
```

These hashes are the measured 6.28899.6 facts. Step 1 must reproduce them before this file is accepted. The old vendored assets remain untouched during P0.

- [ ] **Step 3: Capture official screenshots with Qoder Computer Use**

Use the `computer-use:computer-use` skill. Bind Claude, query the latest accessibility tree before each action, and save screenshots through the Node REPL. Use accessible names, not stale element IDs.

```js
var cua = await (await import("@qoder-space/computer-use")).ComputerUse.createAppClient();
var claude = await cua.getApp("Claude");
var fs = await import("node:fs/promises");
var shot = await claude.getScreenshot({ emit: false });
await fs.writeFile("/Users/ze/Downloads/Cairn/cairn/apps/desktop/outputs/claude-parity-reference-2026-11-24/screenshots/home-en-dark.png", Buffer.from(shot));
```

Capture at minimum:

- `home-en-dark.png` — New session home.
- `sidebar-en-dark.png` — sidebar with project groups and session rows.
- `session-en-dark.png` — existing Code session transcript.
- `composer-en-dark.png` — composer close-up at the same window scale.
- `model-menu-en-dark.png` — Model + Effort menu open.
- `permissions-menu-en-dark.png` — Permissions menu open.
- `add-menu-en-dark.png` — Add menu open.
- `session-menu-en-dark.png` — session row More options menu open.
- `context-en-dark.png` — Environment / Context / Connectors pane.
- `settings-general-en-dark.png` — Settings > General.
- `settings-claude-code-en-dark.png` — Settings > Claude Code.

Do not change Claude settings, send messages, delete data, or import anything. Navigation and opening read-only menus are allowed. Return Claude to New session after capture.

- [ ] **Step 4: Implement and run the reference sealer**

Create `apps/desktop/scripts/parity/seal-reference.cjs`:

```js
const { app, nativeImage } = require("electron");
const { readdirSync, readFileSync, statSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const surfaces = [
  { id: "home", name: "New session" },
  { id: "sidebar", name: "Sidebar" },
  { id: "session", name: "Code session" },
  { id: "composer", name: "Composer" },
  { id: "model-menu", name: "Model menu" },
  { id: "permissions-menu", name: "Permissions menu" },
  { id: "add-menu", name: "Add menu" },
  { id: "session-menu", name: "Session menu" },
  { id: "context", name: "Context pane" },
  { id: "settings-general", name: "Settings General" },
  { id: "settings-claude-code", name: "Settings Claude Code" },
].map((surface) => ({ ...surface, required: true, masks: [] }));

app.whenReady().then(async () => {
  const root = resolve(__dirname, "../../outputs/claude-parity-reference-2026-11-24");
  const upstream = JSON.parse(readFileSync(resolve(__dirname, "../../src/renderer/vendor/cds-official/UPSTREAM.json"), "utf8"));
  const { sha256File } = await import("./reference-manifest.mjs");
  const artifacts = [];
  for (const file of readdirSync(join(root, "screenshots")).filter((name) => name.endsWith("-en-dark.png")).sort()) {
    const surface = file.slice(0, -"-en-dark.png".length);
    if (!surfaces.some((item) => item.id === surface)) throw new Error(`unknown screenshot surface: ${file}`);
    const path = join(root, "screenshots", file);
    const image = nativeImage.createFromPath(path);
    if (image.isEmpty()) throw new Error(`cannot decode ${file}`);
    const size = image.getSize();
    artifacts.push({
      path: `screenshots/${file}`, surface, theme: "dark", language: "en",
      width: size.width, height: size.height, sha256: sha256File(path), bytes: statSync(path).size,
    });
  }
  const manifest = {
    schemaVersion: 1,
    reference: {
      app: "Claude",
      bundleId: upstream.extractedFrom.bundleId,
      shortVersion: upstream.extractedFrom.shortVersion,
      platform: "darwin",
      mode: "code",
      asarSha256: upstream.extractedFrom.asarSha256,
      rendererCssSha256: upstream.evidence[0].sha256,
      capturedAt: new Date().toISOString(),
    },
    matrix: {
      themes: ["light", "dark"],
      candidateLanguages: ["zh", "en"],
      referenceLanguages: ["en"],
      sizes: [{ width: 1440, height: 900 }, { width: 1100, height: 700 }, { width: 880, height: 700 }],
    },
    surfaces,
    artifacts,
  };
  writeFileSync(join(root, "reference-manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  console.log(JSON.stringify({ artifacts: artifacts.length, manifest: join(root, "reference-manifest.json") }));
  app.quit();
}).catch((error) => { console.error(error); app.exit(1); });
```

Add `"parity:seal": "electron scripts/parity/seal-reference.cjs"` to `apps/desktop/package.json`, then run:

```bash
pnpm --filter cairn-desktop parity:seal
```

Expected: one artifact per captured surface; dimensions, byte counts, and hashes are measured from disk. No manual hash or dimension entry is allowed.

- [ ] **Step 5: Validate the sealed corpus**

Run:

```bash
node --input-type=module -e 'import {readFileSync} from "node:fs"; import {validateReferenceManifest} from "./apps/desktop/scripts/parity/reference-manifest.mjs"; const m=JSON.parse(readFileSync("apps/desktop/outputs/claude-parity-reference-2026-11-24/reference-manifest.json","utf8")); const r=validateReferenceManifest(m); if(!r.ok){console.error(r.errors);process.exit(1)} console.log(`manifest ok: ${m.artifacts.length} artifacts`)'
```

Expected: `manifest ok` with the actual artifact count. Missing surfaces or placeholder hashes are failures.

---

### Task 3: Pure screenshot diff engine

**Files:**
- Create: `apps/desktop/scripts/parity/diff-rgba.mjs`
- Create: `apps/desktop/tests/parity-diff.test.ts`

**Interfaces:**
- Consumes: Task 1 `isInsideMask`.
- Produces:
  - `diffRgba(reference, candidate, options)` returns `DiffSummary`.
  - `DiffSummary = { width, height, comparedPixels, changedPixels, changedRatio, maxChannelDelta, bounds }`.

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, expect, it } from "vitest";
import { diffRgba } from "../scripts/parity/diff-rgba.mjs";

function rgba(pixels: number[][]): Buffer {
  return Buffer.from(pixels.flat());
}

describe("diffRgba", () => {
  it("returns zero for identical images", () => {
    const data = rgba([[10, 20, 30, 255], [40, 50, 60, 255]]);
    expect(diffRgba(data, data, { width: 2, height: 1, masks: [] })).toEqual({
      width: 2, height: 1, comparedPixels: 2, changedPixels: 0, changedRatio: 0, maxChannelDelta: 0, bounds: null,
    });
  });

  it("counts pixels above the channel tolerance", () => {
    const a = rgba([[0, 0, 0, 255], [100, 100, 100, 255]]);
    const b = rgba([[8, 0, 0, 255], [120, 100, 100, 255]]);
    const result = diffRgba(a, b, { width: 2, height: 1, masks: [], tolerance: 8 });
    expect(result.changedPixels).toBe(1);
    expect(result.changedRatio).toBe(0.5);
    expect(result.maxChannelDelta).toBe(20);
    expect(result.bounds).toEqual({ x: 1, y: 0, width: 1, height: 1 });
  });

  it("excludes masked pixels from numerator and denominator", () => {
    const a = rgba([[0, 0, 0, 255], [100, 100, 100, 255]]);
    const b = rgba([[255, 255, 255, 255], [100, 100, 100, 255]]);
    const result = diffRgba(a, b, { width: 2, height: 1, masks: [{ x: 0, y: 0, width: 1, height: 1 }], tolerance: 0 });
    expect(result.comparedPixels).toBe(1);
    expect(result.changedPixels).toBe(0);
  });

  it("fails closed on dimension or buffer mismatch", () => {
    expect(() => diffRgba(Buffer.alloc(4), Buffer.alloc(8), { width: 2, height: 1, masks: [] })).toThrow(/buffer/);
    expect(() => diffRgba(Buffer.alloc(8), Buffer.alloc(8), { width: 3, height: 1, masks: [] })).toThrow(/dimension/);
  });
});
```

- [ ] **Step 2: Run tests and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/parity-diff.test.ts --config vitest.config.ts`

Expected: FAIL because `diff-rgba.mjs` does not exist.

- [ ] **Step 3: Implement the pure diff**

```js
import { isInsideMask } from "./reference-manifest.mjs";

export function diffRgba(reference, candidate, options) {
  const { width, height, masks, tolerance = 8 } = options;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) throw new Error("invalid dimension");
  const expected = width * height * 4;
  if (reference.length !== expected || candidate.length !== expected) throw new Error("RGBA buffer length does not match dimension");
  let comparedPixels = 0;
  let changedPixels = 0;
  let maxChannelDelta = 0;
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (masks.some((mask) => isInsideMask(x, y, mask))) continue;
      comparedPixels += 1;
      const i = (y * width + x) * 4;
      const delta = Math.max(
        Math.abs(reference[i] - candidate[i]),
        Math.abs(reference[i + 1] - candidate[i + 1]),
        Math.abs(reference[i + 2] - candidate[i + 2]),
        Math.abs(reference[i + 3] - candidate[i + 3]),
      );
      maxChannelDelta = Math.max(maxChannelDelta, delta);
      if (delta > tolerance) {
        changedPixels += 1;
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
      }
    }
  }
  return {
    width, height, comparedPixels, changedPixels,
    changedRatio: comparedPixels === 0 ? 0 : changedPixels / comparedPixels,
    maxChannelDelta,
    bounds: maxX < 0 ? null : { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 },
  };
}
```

- [ ] **Step 4: Run tests and verify GREEN**

Run: `pnpm --filter cairn-desktop exec vitest run tests/parity-diff.test.ts --config vitest.config.ts`

Expected: 4 tests PASS.

---

### Task 4: Electron screenshot compare CLI

**Files:**
- Create: `apps/desktop/scripts/parity/compare-screenshots.cjs`
- Modify: `apps/desktop/package.json`

**Interfaces:**
- Consumes: Task 3 `diffRgba`.
- Produces: `parity:diff` command writing `diff.json` and `diff.png`.

- [ ] **Step 1: Add package scripts**

Modify `apps/desktop/package.json` scripts:

```json
{
  "parity:reference": "node scripts/parity/check-evidence.mjs",
  "parity:seal": "electron scripts/parity/seal-reference.cjs",
  "parity:diff": "electron scripts/parity/compare-screenshots.cjs",
  "parity:check": "node scripts/parity/check-evidence.mjs",
  "parity:self-check": "pnpm parity:reference && pnpm parity:diff -- outputs/claude-parity-reference-2026-11-24/screenshots/home-en-dark.png outputs/claude-parity-reference-2026-11-24/screenshots/home-en-dark.png /tmp/cairn-parity-self-diff"
}
```

- [ ] **Step 2: Implement the CLI**

```js
const { app, nativeImage } = require("electron");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { dirname, join, resolve } = require("node:path");

app.whenReady().then(() => {
  const [referencePath, candidatePath, outDir, masksPath] = process.argv.slice(2);
  if (!referencePath || !candidatePath || !outDir) {
    console.error("usage: electron scripts/parity/compare-screenshots.cjs <reference.png> <candidate.png> <out-dir> [masks.json]");
    app.exit(2);
  }
  const reference = nativeImage.createFromPath(resolve(referencePath));
  const candidate = nativeImage.createFromPath(resolve(candidatePath));
  if (reference.isEmpty() || candidate.isEmpty()) throw new Error("cannot decode PNG");
  const a = reference.getSize();
  const b = candidate.getSize();
  if (a.width !== b.width || a.height !== b.height) throw new Error(`dimension mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  const masks = masksPath ? JSON.parse(readFileSync(resolve(masksPath), "utf8")) : [];
  import("../scripts/parity/diff-rgba.mjs").then(({ diffRgba }) => {
    const summary = diffRgba(reference.toBitmap(), candidate.toBitmap(), { width: a.width, height: a.height, masks, tolerance: 8 });
    mkdirSync(resolve(outDir), { recursive: true });
    writeFileSync(join(resolve(outDir), "diff.json"), JSON.stringify(summary, null, 2) + "\n");
    const ref = reference.toBitmap();
    const cand = candidate.toBitmap();
    const out = Buffer.alloc(ref.length);
    for (let i = 0; i < ref.length; i += 4) {
      const changed = ref[i] !== cand[i] || ref[i + 1] !== cand[i + 1] || ref[i + 2] !== cand[i + 2];
      out[i] = changed ? 255 : ref[i];
      out[i + 1] = changed ? 0 : ref[i + 1];
      out[i + 2] = changed ? 0 : ref[i + 2];
      out[i + 3] = 255;
    }
    writeFileSync(join(resolve(outDir), "diff.png"), nativeImage.createFromBitmap(out, { width: a.width, height: a.height }).toPNG());
    console.log(JSON.stringify(summary));
    app.quit();
  });
}).catch((error) => { console.error(error); app.exit(1); });
```

- [ ] **Step 3: Verify the CLI against the sealed reference itself**

Run:

```bash
pnpm --filter cairn-desktop parity:diff -- \
  outputs/claude-parity-reference-2026-11-24/screenshots/home-en-dark.png \
  outputs/claude-parity-reference-2026-11-24/screenshots/home-en-dark.png \
  /tmp/cairn-parity-self-diff
```

Expected: `changedPixels: 0`, `changedRatio: 0`, `bounds: null`; `/tmp/cairn-parity-self-diff/diff.json` and `diff.png` exist.

---

### Task 5: Evidence checker and P0 gate

**Files:**
- Create: `apps/desktop/scripts/parity/check-evidence.mjs`
- Create: `apps/desktop/tests/parity-evidence.test.ts`

**Interfaces:**
- Consumes: Task 1 validation/hash helpers, Task 2 manifest, Task 4 diff output.
- Produces: `checkReferenceEvidence(root)` returning structured failures. Candidate comparison is added in P1 after a Cairn capture surface exists.

- [ ] **Step 1: Write the failing tests**

```ts
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkReferenceEvidence } from "../scripts/parity/check-evidence.mjs";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cairn-parity-test-"));
  mkdirSync(join(root, "screenshots"));
  writeFileSync(join(root, "screenshots/home.png"), Buffer.from([1, 2, 3]));
  const manifest = {
    schemaVersion: 1,
    reference: { app: "Claude", bundleId: "com.anthropic.claudefordesktop", shortVersion: "6.28899.6", platform: "darwin", mode: "code", asarSha256: "a".repeat(64), rendererCssSha256: "b".repeat(64), capturedAt: "2026-11-24T00:00:00.000Z" },
    matrix: { themes: ["dark"], candidateLanguages: ["zh", "en"], referenceLanguages: ["en"], sizes: [{ width: 1, height: 1 }] },
    surfaces: [{ id: "home", name: "Home", required: true, masks: [] }],
    artifacts: [{ path: "screenshots/home.png", surface: "home", theme: "dark", language: "en", width: 1, height: 1, sha256: "", bytes: 3 }],
  };
  writeFileSync(join(root, "reference-manifest.json"), JSON.stringify(manifest));
  return { root, manifest };
}

describe("checkReferenceEvidence", () => {
  it("passes a complete sealed artifact", async () => {
    const { root, manifest } = fixture();
    const { createHash } = await import("node:crypto");
    manifest.artifacts[0].sha256 = createHash("sha256").update(Buffer.from([1, 2, 3])).digest("hex");
    writeFileSync(join(root, "reference-manifest.json"), JSON.stringify(manifest));
    expect(checkReferenceEvidence(root)).toEqual({ ok: true, errors: [], artifactCount: 1 });
  });

  it("fails on hash drift", async () => {
    const { root, manifest } = fixture();
    manifest.artifacts[0].sha256 = "0".repeat(64);
    writeFileSync(join(root, "reference-manifest.json"), JSON.stringify(manifest));
    const result = checkReferenceEvidence(root);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("sha256");
  });

  it("fails on placeholder values", async () => {
    const { root, manifest } = fixture();
    manifest.reference.asarSha256 = "<measured>";
    writeFileSync(join(root, "reference-manifest.json"), JSON.stringify(manifest));
    const result = checkReferenceEvidence(root);
    expect(result.ok).toBe(false);
    expect(result.errors.join("\n")).toContain("placeholder");
  });
});
```

- [ ] **Step 2: Run tests and verify RED**

Run: `pnpm --filter cairn-desktop exec vitest run tests/parity-evidence.test.ts --config vitest.config.ts`

Expected: FAIL because `check-evidence.mjs` does not exist.

- [ ] **Step 3: Implement the checker**

```js
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256File, validateReferenceManifest } from "./reference-manifest.mjs";

export function checkReferenceEvidence(root) {
  const errors = [];
  const manifestPath = join(root, "reference-manifest.json");
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); }
  catch (error) { return { ok: false, errors: [`cannot read reference-manifest.json: ${error.message}`], artifactCount: 0 }; }
  const valid = validateReferenceManifest(manifest);
  if (!valid.ok) errors.push(...valid.errors);
  if (JSON.stringify(manifest).match(/<[^>]+>|\b(TBD|TODO|FIXME)\b/gi)) errors.push("placeholder value in reference manifest");
  for (const artifact of manifest.artifacts ?? []) {
    const path = resolve(root, artifact.path);
    let stat;
    try { stat = statSync(path); } catch { errors.push(`missing artifact: ${artifact.path}`); continue; }
    if (stat.size !== artifact.bytes) errors.push(`bytes mismatch: ${artifact.path}`);
    if (sha256File(path) !== artifact.sha256) errors.push(`sha256 mismatch: ${artifact.path}`);
    if (!Number.isInteger(artifact.width) || !Number.isInteger(artifact.height) || artifact.width <= 0 || artifact.height <= 0) errors.push(`invalid dimension: ${artifact.path}`);
  }
  const required = new Set((manifest.surfaces ?? []).filter((s) => s.required).map((s) => s.id));
  for (const id of required) {
    if (!(manifest.artifacts ?? []).some((a) => a.surface === id)) errors.push(`missing required surface artifact: ${id}`);
  }
  return { ok: errors.length === 0, errors, artifactCount: (manifest.artifacts ?? []).length };
}

if (process.argv[1] && process.argv[1].endsWith("check-evidence.mjs")) {
  const defaultRoot = fileURLToPath(new URL("../../outputs/claude-parity-reference-2026-11-24", import.meta.url));
  const root = resolve(process.argv[2] ?? defaultRoot);
  const result = checkReferenceEvidence(root);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ok ? 0 : 1);
}
```

- [ ] **Step 4: Run tests and verify GREEN**

Run: `pnpm --filter cairn-desktop exec vitest run tests/parity-evidence.test.ts --config vitest.config.ts`

Expected: 3 tests PASS.

- [ ] **Step 5: Run the real P0 gate**

Run:

```bash
pnpm --filter cairn-desktop parity:reference
pnpm --filter cairn-desktop exec vitest run tests/parity-manifest.test.ts tests/parity-diff.test.ts tests/parity-evidence.test.ts --config vitest.config.ts
node --import tsx scripts/typecheck.ts
pnpm docs-check
git diff --check
```

The full desktop suite is not a P0 gate because the vendored CDS assets intentionally remain on 6.6395.1 until P1. The two upstream-drift failures are a recorded baseline condition, not a P0 regression; P0 must not add any new failure.

Expected: reference checker `ok: true`; 11 parity tests PASS; root typecheck 0; docs-check green; diff check clean.

- [ ] **Step 6: Record P0 handoff**

Update `STATE.md` with a short current-state note pointing to the P0 plan and evidence directory. Do not append a new PROGRESS page until the P0 work is committed or the owner explicitly requests a ledger entry. Leave all changes uncommitted unless the owner asks for a commit.

---

## P0 Completion Definition

P0 is complete only when:

1. `reference-manifest.json` validates and contains no placeholders.
2. Every sealed screenshot hash and byte count matches disk.
3. Official CSS/asar hashes match Claude Desktop 6.28899.6.
4. The screenshot diff CLI reports zero diff for identical images.
5. All 11 P0 tests pass.
6. Root typecheck, docs-check, and `git diff --check` pass.
7. No renderer source file was changed by P0.
8. P1 can consume the manifest and corpus without re-deriving reference facts.
