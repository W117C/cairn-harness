const { app, nativeImage } = require("electron");
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");

const usage = "usage: electron scripts/parity/compare-screenshots.cjs <reference.png> <candidate.png> <out-dir> [masks.json]";
const tolerance = 8;

app.whenReady().then(async () => {
  const args = process.argv.slice(2);
  if (args[0] === "--") args.shift();
  const [referencePath, candidatePath, outDir, masksPath] = args;
  if (!referencePath || !candidatePath || !outDir) {
    console.error(usage);
    app.exit(2);
    return;
  }

  const reference = nativeImage.createFromPath(resolve(referencePath));
  const candidate = nativeImage.createFromPath(resolve(candidatePath));
  if (reference.isEmpty() || candidate.isEmpty()) throw new Error("cannot decode PNG");

  const referenceSize = reference.getSize();
  const candidateSize = candidate.getSize();
  const { width, height } = referenceSize;
  if (width !== candidateSize.width || height !== candidateSize.height) {
    throw new Error(`dimension mismatch: ${width}x${height} vs ${candidateSize.width}x${candidateSize.height}`);
  }

  const masks = masksPath ? JSON.parse(readFileSync(resolve(masksPath), "utf8")) : [];
  if (!Array.isArray(masks)) throw new Error("masks JSON must be an array");
  for (const [index, mask] of masks.entries()) {
    if (
      !mask
      || typeof mask !== "object"
      || Array.isArray(mask)
      || ![mask.x, mask.y, mask.width, mask.height].every(Number.isInteger)
      || mask.x < 0
      || mask.y < 0
      || mask.width <= 0
      || mask.height <= 0
      || mask.x + mask.width > width
      || mask.y + mask.height > height
    ) {
      throw new Error(`invalid mask at index ${index}`);
    }
  }

  const [{ diffRgba }, { isInsideMask }] = await Promise.all([
    import("./diff-rgba.mjs"),
    import("./reference-manifest.mjs"),
  ]);
  const referenceBitmap = reference.toBitmap();
  const candidateBitmap = candidate.toBitmap();
  const summary = diffRgba(referenceBitmap, candidateBitmap, { width, height, masks, tolerance });

  const outputDir = resolve(outDir);
  mkdirSync(outputDir, { recursive: true });
  writeFileSync(join(outputDir, "diff.json"), `${JSON.stringify(summary, null, 2)}\n`);

  const outputBitmap = Buffer.from(referenceBitmap);
  for (let pixel = 0, i = 0; pixel < width * height; pixel += 1, i += 4) {
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (masks.some((mask) => isInsideMask(x, y, mask))) continue;
    const delta = Math.max(
      Math.abs(referenceBitmap[i] - candidateBitmap[i]),
      Math.abs(referenceBitmap[i + 1] - candidateBitmap[i + 1]),
      Math.abs(referenceBitmap[i + 2] - candidateBitmap[i + 2]),
      Math.abs(referenceBitmap[i + 3] - candidateBitmap[i + 3]),
    );
    if (delta <= tolerance) continue;
    outputBitmap[i] = 255;
    outputBitmap[i + 1] = 0;
    outputBitmap[i + 2] = 255;
    outputBitmap[i + 3] = 255;
  }

  const diffImage = nativeImage.createFromBitmap(outputBitmap, { width, height });
  const diffPng = diffImage.toPNG();
  if (diffImage.isEmpty() || diffPng.length === 0) throw new Error("cannot encode diff PNG");
  writeFileSync(join(outputDir, "diff.png"), diffPng);
  console.log(JSON.stringify(summary));
  app.quit();
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
