export interface ReferenceMask {
  x: number;
  y: number;
  width: number;
  height: number;
  reason?: string;
}

export interface CaptureSize {
  width: number;
  height: number;
}

export interface CaptureCase {
  surface: string;
  theme: string;
  language: string;
  width: number;
  height: number;
}

export interface ReferenceSurface {
  id: string;
  name: string;
  required: boolean;
  masks: ReferenceMask[];
}

export interface ReferenceMetadata {
  app: string;
  bundleId: string;
  shortVersion: string;
  platform: string;
  mode: string;
  asarSha256: string;
  rendererCssSha256: string;
  capturedAt: string;
}

export interface CaptureMatrix {
  themes: string[];
  candidateLanguages: string[];
  referenceLanguages: string[];
  sizes: CaptureSize[];
}

export interface ReferenceArtifact {
  path: string;
  surface: string;
  theme: string;
  language: string;
  width: number;
  height: number;
  sha256: string;
  bytes: number;
}

export interface ReferenceManifest {
  schemaVersion: 1;
  reference: ReferenceMetadata;
  matrix: CaptureMatrix;
  surfaces: ReferenceSurface[];
  artifacts: ReferenceArtifact[];
}

export type ReferenceManifestValidation =
  | { ok: true; manifest: ReferenceManifest }
  | { ok: false; errors: string[] };

export function buildCaptureMatrix(manifest: Pick<ReferenceManifest, "surfaces" | "matrix">): CaptureCase[];
export function isInsideMask(x: number, y: number, mask: ReferenceMask): boolean;
export function sha256File(path: string): string;
export function validateReferenceManifest(input: unknown): ReferenceManifestValidation;
