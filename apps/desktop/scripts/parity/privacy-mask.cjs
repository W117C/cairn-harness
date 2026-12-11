#!/usr/bin/env node
// Produce or verify the privacy-safe P1 home geometry reference from the sealed, ignored raw capture.
// Paths, source hash, dimensions, glyph regions, and generator provenance are fixed: this utility fails
// closed rather than masking an arbitrary screenshot. The raw capture is never copied into outputs.
const { createHash } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } = require("node:fs");
const { dirname, relative, resolve } = require("node:path");
const { inflateSync } = require("node:zlib");

const EXPECTED_RAW_SHA256 = "7463c81e8169b1907fd48d51c1951a43b0f495bd0a5f8c7e799116df3084e407";
const EXPECTED_RAW_BYTES = 103576;
const EXPECTED_WIDTH = 1005;
const EXPECTED_HEIGHT = 732;
const desktopRoot = resolve(__dirname, "../..");
const rawPath = resolve(desktopRoot, ".cache/claude-parity-reference-raw/home-en-light.png");
const outputPath = resolve(desktopRoot, "outputs/claude-parity-p1-2026-11-25/official/home-geometry-en-light.png");
const ledgerPath = resolve(desktopRoot, "outputs/claude-parity-p1-2026-11-25/reference-geometry.json");
const scriptPath = __filename;

// Each sidebar run begins at x=18..19, not x=38. The account run extends to x=236, not x=139.
// Rectangles include a small glyph bearing margin and leave the sidebar seam and card geometry intact.
const masks = [
  { reason: "dynamic-sidebar-project-group", x: 14, y: 213, width: 126, height: 14 },
  { reason: "dynamic-sidebar-project", x: 14, y: 250, width: 52, height: 11 },
  { reason: "dynamic-sidebar-environment", x: 14, y: 285, width: 106, height: 13 },
  { reason: "dynamic-sidebar-session", x: 14, y: 317, width: 90, height: 17 },
  { reason: "dynamic-sidebar-session", x: 14, y: 351, width: 118, height: 17 },
  { reason: "dynamic-sidebar-session", x: 14, y: 384, width: 104, height: 18 },
  { reason: "dynamic-sidebar-group", x: 14, y: 473, width: 170, height: 15 },
  { reason: "dynamic-sidebar-session", x: 14, y: 504, width: 184, height: 18 },
  { reason: "dynamic-account", x: 43, y: 700, width: 198, height: 21 },
  { reason: "dynamic-environment-card-project", x: 506, y: 276, width: 36, height: 14 },
  { reason: "dynamic-environment-card-name", x: 506, y: 310, width: 122, height: 15 },
  { reason: "dynamic-composer-attachment", x: 279, y: 705, width: 98, height: 16 },
  { reason: "dynamic-composer-project", x: 418, y: 705, width: 138, height: 16 },
  { reason: "dynamic-composer-branch", x: 664, y: 705, width: 104, height: 16 },
  { reason: "dynamic-composer-context", x: 779, y: 705, width: 34, height: 16 },
  { reason: "dynamic-composer-permission-mode", x: 826, y: 705, width: 124, height: 16 },
];

// Independent complete-run bounds, measured from the sealed raw glyphs. Coverage detects dark,
// low-chroma foreground pixels in each region and requires every one to fall inside a mask.
const textRegions = [
  { reason: "dynamic-sidebar-project-group", x: 14, y: 210, width: 126, height: 22 },
  { reason: "dynamic-sidebar-project", x: 14, y: 245, width: 52, height: 21 },
  { reason: "dynamic-sidebar-environment", x: 14, y: 280, width: 106, height: 21 },
  { reason: "dynamic-sidebar-session", x: 14, y: 314, width: 90, height: 22 },
  { reason: "dynamic-sidebar-session", x: 14, y: 348, width: 118, height: 22 },
  { reason: "dynamic-sidebar-session", x: 14, y: 381, width: 104, height: 24 },
  { reason: "dynamic-sidebar-group", x: 14, y: 470, width: 170, height: 20 },
  { reason: "dynamic-sidebar-session", x: 14, y: 501, width: 184, height: 24 },
  { reason: "dynamic-account", x: 43, y: 700, width: 198, height: 23 },
  { reason: "dynamic-environment-card-project", x: 506, y: 273, width: 36, height: 21 },
  { reason: "dynamic-environment-card-name", x: 506, y: 307, width: 122, height: 23 },
  { reason: "dynamic-composer-attachment", x: 279, y: 702, width: 98, height: 24 },
  { reason: "dynamic-composer-project", x: 418, y: 702, width: 138, height: 24 },
  { reason: "dynamic-composer-branch", x: 664, y: 702, width: 104, height: 24 },
  { reason: "dynamic-composer-context", x: 779, y: 702, width: 34, height: 24 },
  { reason: "dynamic-composer-permission-mode", x: 826, y: 702, width: 124, height: 24 },
];

const algorithm = "nativeImage.createFromPath(raw).crop({rect}).resize({width:8,height:8}).resize({width:rect.width,height:rect.height}); copy each pixelated mask's raw bitmap bytes into the source bitmap; nativeImage.createFromBitmap(bitmap, source.getSize()).toPNG()";
const textDetection = "Within each independently measured text region, a raw pixel is glyph foreground when max(R,G,B) < 180 and max(R,G,B) - min(R,G,B) < 45. Every foreground pixel must be inside a mask; no 8-connected run of two or more unchanged foreground pixels may survive (isolated block-average color matches are counted); every pixel outside all masks must be byte-identical in raw and output.";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function validateSource(bytes, width, height) {
  if (sha256(bytes) !== EXPECTED_RAW_SHA256) throw new Error("raw sha256 mismatch: only the sealed 6.28899.6 capture is allowed");
  if (bytes.byteLength !== EXPECTED_RAW_BYTES) throw new Error("raw bytes mismatch");
  if (width !== EXPECTED_WIDTH || height !== EXPECTED_HEIGHT) {
    throw new Error(`raw dimension mismatch: expected ${EXPECTED_WIDTH}x${EXPECTED_HEIGHT}, received ${width}x${height}`);
  }
}

function validateRects(rects, width, height, label) {
  if (!Array.isArray(rects) || rects.length === 0) throw new Error(`${label} must be a non-empty array`);
  for (const rect of rects) {
    if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isInteger)
      || rect.x < 0 || rect.y < 0 || rect.width <= 0 || rect.height <= 0
      || rect.x + rect.width > width || rect.y + rect.height > height) {
      throw new Error(`${label} out of bounds: ${JSON.stringify(rect)}`);
    }
  }
}

function verifyPixels(raw, output, width, height, rects, regions) {
  const expectedLength = width * height * 4;
  if (width <= 0 || height <= 0 || raw.length !== expectedLength || output.length !== expectedLength) {
    throw new Error("RGBA buffer length does not match dimension");
  }
  validateRects(rects, width, height, "mask");
  validateRects(regions, width, height, "text region");
  const insideMask = new Uint8Array(width * height);
  let maskedPixels = 0;
  for (const rect of rects) {
    for (let y = rect.y; y < rect.y + rect.height; y += 1) {
      for (let x = rect.x; x < rect.x + rect.width; x += 1) {
        const index = y * width + x;
        if (insideMask[index] === 0) maskedPixels += 1;
        insideMask[index] = 1;
      }
    }
  }

  let changedOutsideMasks = 0;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    if (insideMask[pixel]) continue;
    const offset = pixel * 4;
    if (raw[offset] !== output[offset] || raw[offset + 1] !== output[offset + 1]
      || raw[offset + 2] !== output[offset + 2] || raw[offset + 3] !== output[offset + 3]) {
      changedOutsideMasks += 1;
    }
  }
  if (changedOutsideMasks > 0) {
    throw new Error(`${changedOutsideMasks} pixels changed outside masks; card and shell geometry must remain byte-identical`);
  }

  let textPixels = 0;
  let uncoveredTextPixels = 0;
  const unchangedTextPixels = new Set();
  for (const region of regions) {
    let regionTextPixels = 0;
    for (let y = region.y; y < region.y + region.height; y += 1) {
      for (let x = region.x; x < region.x + region.width; x += 1) {
        const offset = (y * width + x) * 4;
        const max = Math.max(raw[offset], raw[offset + 1], raw[offset + 2]);
        const min = Math.min(raw[offset], raw[offset + 1], raw[offset + 2]);
        if (max >= 180 || max - min >= 45) continue;
        regionTextPixels += 1;
        if (!insideMask[y * width + x]) {
          uncoveredTextPixels += 1;
        } else if (raw[offset] === output[offset] && raw[offset + 1] === output[offset + 1]
          && raw[offset + 2] === output[offset + 2] && raw[offset + 3] === output[offset + 3]) {
          unchangedTextPixels.add(`${x},${y}`);
        }
      }
    }
    if (regionTextPixels === 0) throw new Error(`no raw text pixels detected in ${region.reason}; coverage check cannot pass vacuously`);
    textPixels += regionTextPixels;
  }
  if (uncoveredTextPixels > 0) {
    throw new Error(`${uncoveredTextPixels} uncovered raw text pixels survive outside masks`);
  }
  // Pixelation can coincidentally reproduce an isolated raw color. That is not a readable glyph
  // stroke. Any 8-connected run of two or more unchanged foreground pixels fails closed.
  let survivingTextPixels = 0;
  let isolatedColorMatchPixels = 0;
  const visited = new Set();
  for (const start of unchangedTextPixels) {
    if (visited.has(start)) continue;
    const queue = [start];
    visited.add(start);
    let componentSize = 0;
    while (queue.length > 0) {
      const key = queue.pop();
      const [x, y] = key.split(",").map(Number);
      componentSize += 1;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const neighbor = `${x + dx},${y + dy}`;
          if (unchangedTextPixels.has(neighbor) && !visited.has(neighbor)) {
            visited.add(neighbor);
            queue.push(neighbor);
          }
        }
      }
    }
    if (componentSize > 1) survivingTextPixels += componentSize;
    else isolatedColorMatchPixels += 1;
  }
  if (survivingTextPixels > 0) {
    throw new Error(`${survivingTextPixels} raw text pixels survive unchanged inside masks`);
  }
  return {
    changedOutsideMasks,
    uncoveredTextPixels,
    survivingTextPixels,
    isolatedColorMatchPixels,
    textPixels,
    comparedOutsideMasks: width * height - maskedPixels,
  };
}

// Minimal decoder for the sealed 8-bit, non-interlaced RGBA PNGs. It lets --check compare decoded
// pixels without a second image library and catches PNG re-encoding drift outside the masks.
function decodePng(bytes) {
  if (bytes.length < 33 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new Error("invalid PNG signature");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const colorType = bytes[25];
  if (bytes[24] !== 8 || (colorType !== 2 && colorType !== 6) || bytes[28] !== 0) {
    throw new Error("expected non-interlaced 8-bit RGB or RGBA PNG");
  }
  const channels = colorType === 6 ? 4 : 3;
  const chunks = [];
  let offset = 8;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new Error("truncated PNG chunk");
    if (type === "IDAT") chunks.push(bytes.subarray(offset + 8, offset + 8 + length));
    offset = end;
  }
  const packed = inflateSync(Buffer.concat(chunks));
  const packedStride = width * channels;
  const stride = width * 4;
  if (packed.length !== (packedStride + 1) * height) throw new Error("unexpected PNG scanline length");
  const rgba = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = packed[y * (packedStride + 1)];
    const rowStart = y * stride;
    for (let x = 0; x < packedStride; x += 1) {
      const value = packed[y * (packedStride + 1) + 1 + x];
      const channel = x % channels;
      const target = rowStart + Math.floor(x / channels) * 4 + channel;
      const left = x >= channels ? rgba[target - 4] : 0;
      const up = y > 0 ? rgba[target - stride] : 0;
      const upperLeft = y > 0 && x >= channels ? rgba[target - stride - 4] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upperLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upperLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upperLeft;
      } else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`);
      rgba[target] = (value + predictor) & 255;
      if (channels === 3 && channel === 2) rgba[target + 1] = 255;
    }
  }
  return { width, height, rgba };
}

function validateProvenance(supplement, facts) {
  if (!supplement || typeof supplement !== "object") throw new Error("missing privacySupplement provenance");
  if (supplement.output?.sha256 !== facts.outputSha256) throw new Error("privacySupplement output sha256 mismatch");
  if (supplement.output?.bytes !== facts.outputBytes) throw new Error("privacySupplement output bytes mismatch");
  if (supplement.output?.width !== EXPECTED_WIDTH || supplement.output?.height !== EXPECTED_HEIGHT) {
    throw new Error("privacySupplement output dimension mismatch");
  }
  if (supplement.generator?.path !== "apps/desktop/scripts/parity/privacy-mask.cjs"
    || supplement.generator?.sha256 !== facts.scriptSha256) throw new Error("privacySupplement generator sha256 mismatch");
  if (JSON.stringify(supplement.rectangles) !== JSON.stringify(masks)) throw new Error("privacySupplement rectangles are stale");
  if (JSON.stringify(supplement.textRegions) !== JSON.stringify(textRegions)) throw new Error("privacySupplement textRegions are stale");
  if (!supplement.coverage || JSON.stringify(supplement.coverage.metrics) !== JSON.stringify(facts.coverage)) {
    throw new Error("privacySupplement coverage metrics are stale");
  }
  if (supplement.reviewerConfirmation?.confirmed !== true || !supplement.reviewerConfirmation.finding?.trim()) {
    throw new Error("privacySupplement reviewer confirmation is missing");
  }
}

function readLedger() {
  return JSON.parse(readFileSync(ledgerPath, "utf8"));
}

function check() {
  const rawBytes = readFileSync(rawPath);
  const outputBytes = readFileSync(outputPath);
  const rawImage = decodePng(rawBytes);
  const outputImage = decodePng(outputBytes);
  validateSource(rawBytes, rawImage.width, rawImage.height);
  if (outputImage.width !== EXPECTED_WIDTH || outputImage.height !== EXPECTED_HEIGHT) throw new Error("output dimension mismatch");
  const coverage = verifyPixels(rawImage.rgba, outputImage.rgba, rawImage.width, rawImage.height, masks, textRegions);
  const facts = {
    outputSha256: sha256(outputBytes),
    outputBytes: outputBytes.byteLength,
    scriptSha256: sha256(readFileSync(scriptPath)),
    coverage,
  };
  const ledger = readLedger();
  validateProvenance(ledger.privacySupplement, facts);
  const rawSource = ledger.privacySupplement.rawSource;
  if (rawSource?.path !== "apps/desktop/.cache/claude-parity-reference-raw/home-en-light.png"
    || rawSource.sha256 !== EXPECTED_RAW_SHA256 || rawSource.bytes !== EXPECTED_RAW_BYTES || rawSource.committed !== false) {
    throw new Error("privacySupplement raw source provenance is stale");
  }
  return { ok: true, rawSha256: EXPECTED_RAW_SHA256, outputSha256: facts.outputSha256, width: EXPECTED_WIDTH, height: EXPECTED_HEIGHT, coverage };
}

function generate(nativeImage) {
  const rawBytes = readFileSync(rawPath);
  const source = nativeImage.createFromPath(rawPath);
  if (source.isEmpty()) throw new Error("cannot decode sealed raw capture");
  const size = source.getSize();
  validateSource(rawBytes, size.width, size.height);
  validateRects(masks, size.width, size.height, "mask");
  const bitmap = source.toBitmap();
  for (const mask of masks) {
    const pixelated = source
      .crop({ x: mask.x, y: mask.y, width: mask.width, height: mask.height })
      .resize({ width: 8, height: 8 })
      .resize({ width: mask.width, height: mask.height })
      .toBitmap();
    const rowBytes = mask.width * 4;
    for (let row = 0; row < mask.height; row += 1) {
      pixelated.copy(bitmap, ((mask.y + row) * size.width + mask.x) * 4, row * rowBytes, row * rowBytes + rowBytes);
    }
  }
  const png = nativeImage.createFromBitmap(bitmap, size).toPNG();
  const rawImage = decodePng(rawBytes);
  const outputImage = decodePng(png);
  const coverage = verifyPixels(rawImage.rgba, outputImage.rgba, size.width, size.height, masks, textRegions);
  const ledger = readLedger();
  const generator = { path: "apps/desktop/scripts/parity/privacy-mask.cjs", sha256: sha256(readFileSync(scriptPath)) };
  ledger.privacySupplement = {
    ...ledger.privacySupplement,
    rawSource: {
      path: "apps/desktop/.cache/claude-parity-reference-raw/home-en-light.png",
      sha256: EXPECTED_RAW_SHA256,
      bytes: EXPECTED_RAW_BYTES,
      committed: false,
    },
    output: {
      path: "official/home-geometry-en-light.png",
      sha256: sha256(png),
      bytes: png.byteLength,
      width: size.width,
      height: size.height,
    },
    algorithm,
    generator,
    rectangles: masks,
    textRegions,
    coverage: { method: textDetection, metrics: coverage },
    // Generation deliberately invalidates the old review. A human must review the new PNG and
    // replace this pending record before --check can pass.
    reviewerConfirmation: {
      confirmed: false,
      reviewer: "pending post-generation privacy review",
      finding: "PNG regenerated; review the complete glyph runs and card geometry before confirming.",
    },
  };
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, png);
  writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`);
  return {
    rawPath: relative(desktopRoot, rawPath),
    rawSha256: EXPECTED_RAW_SHA256,
    outputPath: relative(desktopRoot, outputPath),
    outputSha256: sha256(png),
    width: size.width,
    height: size.height,
    coverage,
    masks,
    reviewRequired: true,
  };
}

// Electron 44 loads the entry with require.main.filename === "electron", so require.main === module
// is false even for the actual CLI entry. Match the real entry path as well; plain Node imports stay
// side-effect free for the unit tests.
const isEntry = require.main === module
  || (process.argv[1] && existsSync(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(__filename));
if (isEntry) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== "--check")) {
    console.error("privacy-mask.cjs does not accept path arguments; raw and output paths are fixed");
    process.exitCode = 1;
  } else {
    // nativeImage works in Electron's main process without app readiness. Avoid app.whenReady():
    // this headless utility has no BrowserWindow, and waiting for it can hang indefinitely on macOS.
    try {
      const { nativeImage } = require("electron");
      const result = args[0] === "--check" ? check() : generate(nativeImage);
      console.log(JSON.stringify(result, null, 2));
      // nativeImage keeps Electron's headless main process alive; no window/app lifecycle is used.
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  }
}

module.exports = {
  EXPECTED_RAW_SHA256,
  EXPECTED_WIDTH,
  EXPECTED_HEIGHT,
  masks,
  textRegions,
  sha256,
  validateSource,
  validateProvenance,
  verifyPixels,
  decodePng,
  check,
};
