import type { ReferenceMask } from "./reference-manifest.mjs";

export interface DiffRgbaOptions {
  width: number;
  height: number;
  masks: ReferenceMask[];
  tolerance?: number;
}

export interface DiffBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DiffSummary {
  width: number;
  height: number;
  comparedPixels: number;
  changedPixels: number;
  changedRatio: number;
  maxChannelDelta: number;
  bounds: DiffBounds | null;
}

export function diffRgba(reference: Uint8Array, candidate: Uint8Array, options: DiffRgbaOptions): DiffSummary;
