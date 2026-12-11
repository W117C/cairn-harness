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
