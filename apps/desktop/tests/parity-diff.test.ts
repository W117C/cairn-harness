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

  it("uses a default channel tolerance of 8 when tolerance is omitted", () => {
    const a = rgba([[0, 0, 0, 255]]);
    const b = rgba([[9, 0, 0, 255]]);
    const result = diffRgba(a, b, { width: 1, height: 1, masks: [] });
    expect(result.changedPixels).toBe(1);
    expect(result.maxChannelDelta).toBe(9);
    expect(result.bounds).toEqual({ x: 0, y: 0, width: 1, height: 1 });
  });

  it("detects differences in every RGBA channel", () => {
    const a = rgba([
      [10, 20, 30, 40],
      [10, 20, 30, 40],
      [10, 20, 30, 40],
      [10, 20, 30, 40],
    ]);
    const b = rgba([
      [19, 20, 30, 40],
      [10, 29, 30, 40],
      [10, 20, 39, 40],
      [10, 20, 30, 49],
    ]);
    expect(diffRgba(a, b, { width: 4, height: 1, masks: [] })).toEqual({
      width: 4, height: 1, comparedPixels: 4, changedPixels: 4, changedRatio: 1,
      maxChannelDelta: 9, bounds: { x: 0, y: 0, width: 4, height: 1 },
    });
  });

  it("reports full-image bounds for sparse changes across rows", () => {
    const a = rgba(Array.from({ length: 6 }, () => [10, 20, 30, 255]));
    const b = Buffer.from(a);
    b[0] = 19;
    b[5 * 4] = 19;
    expect(diffRgba(a, b, { width: 3, height: 2, masks: [] })).toEqual({
      width: 3, height: 2, comparedPixels: 6, changedPixels: 2, changedRatio: 2 / 6,
      maxChannelDelta: 9, bounds: { x: 0, y: 0, width: 3, height: 2 },
    });
  });

  it("excludes masked pixels from numerator and denominator", () => {
    const a = rgba([[0, 0, 0, 255], [100, 100, 100, 255]]);
    const b = rgba([[255, 255, 255, 255], [100, 100, 100, 255]]);
    const result = diffRgba(a, b, { width: 2, height: 1, masks: [{ x: 0, y: 0, width: 1, height: 1 }], tolerance: 0 });
    expect(result.comparedPixels).toBe(1);
    expect(result.changedPixels).toBe(0);
    expect(result.changedRatio).toBe(0);
    expect(result.maxChannelDelta).toBe(0);
    expect(result.bounds).toBeNull();
  });

  it("returns zero metrics when every pixel is masked", () => {
    const a = rgba([[0, 0, 0, 255], [100, 100, 100, 255]]);
    const b = rgba([[255, 255, 255, 255], [0, 0, 0, 255]]);
    expect(diffRgba(a, b, { width: 2, height: 1, masks: [{ x: 0, y: 0, width: 2, height: 1 }] })).toEqual({
      width: 2, height: 1, comparedPixels: 0, changedPixels: 0, changedRatio: 0, maxChannelDelta: 0, bounds: null,
    });
  });

  it("rejects invalid dimensions", () => {
    expect(() => diffRgba(Buffer.alloc(8), Buffer.alloc(8), { width: 0, height: 1, masks: [] })).toThrowError(/^invalid dimension$/);
  });

  it("rejects buffers whose lengths do not match the dimensions", () => {
    expect(() => diffRgba(Buffer.alloc(4), Buffer.alloc(8), { width: 2, height: 1, masks: [] })).toThrowError(/^RGBA buffer length does not match dimension$/);
  });
});
