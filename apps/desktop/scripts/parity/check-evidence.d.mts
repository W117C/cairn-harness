export type ReferenceEvidenceResult =
  | { ok: true; errors: string[]; artifactCount: number }
  | { ok: false; errors: string[]; artifactCount: number };

export function checkReferenceEvidence(root: string): ReferenceEvidenceResult;
