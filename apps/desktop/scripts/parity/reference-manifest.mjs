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
    if (!surface || typeof surface !== "object") {
      errors.push(`surface ${index} must be an object`);
      continue;
    }
    if (ids.has(surface.id)) errors.push(`duplicate surface: ${surface.id}`);
    ids.add(surface.id);
    if (typeof surface.id !== "string" || surface.id === "") errors.push(`surface ${index} id is required`);
    if (typeof surface.name !== "string" || surface.name === "") errors.push(`surface ${surface.id} name is required`);
    if (typeof surface.required !== "boolean") errors.push(`surface ${surface.id} required must be a boolean`);
    if (!Array.isArray(surface.masks)) errors.push(`surface ${surface.id} masks must be an array`);
    for (const mask of surface.masks ?? []) {
      if (!mask || ![mask.x, mask.y, mask.width, mask.height].every(Number.isInteger) || mask.x < 0 || mask.y < 0 || mask.width <= 0 || mask.height <= 0) {
        errors.push(`surface ${surface.id} has invalid mask`);
      }
    }
  }

  const matrix = m.matrix && typeof m.matrix === "object" ? m.matrix : {};
  for (const key of ["themes", "referenceLanguages", "sizes"]) {
    if (!Array.isArray(matrix[key]) || matrix[key].length === 0) errors.push(`matrix.${key} must be a non-empty array`);
  }
  const themes = Array.isArray(matrix.themes) ? matrix.themes : [];
  const languages = Array.isArray(matrix.referenceLanguages) ? matrix.referenceLanguages : [];
  for (const size of Array.isArray(matrix.sizes) ? matrix.sizes : []) {
    if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width <= 0 || size.height <= 0) {
      errors.push("matrix.sizes has invalid size");
    }
  }

  if (!Array.isArray(m.artifacts)) {
    errors.push("artifacts must be an array");
  } else {
    const seen = new Set();
    for (const [index, artifact] of m.artifacts.entries()) {
      if (!artifact || typeof artifact !== "object") {
        errors.push(`artifact ${index} must be an object`);
        continue;
      }
      for (const key of ["path", "surface", "theme", "language"]) {
        if (typeof artifact[key] !== "string" || artifact[key] === "") errors.push(`artifact ${index} ${key} is required`);
      }
      for (const key of ["width", "height", "bytes"]) {
        if (!Number.isInteger(artifact[key]) || artifact[key] <= 0) errors.push(`artifact ${index} ${key} must be a positive integer`);
      }
      if (typeof artifact.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(artifact.sha256)) {
        errors.push(`artifact ${index} sha256 must be 64 lowercase hex characters`);
      }
      const key = `${artifact.surface}:${artifact.theme}:${artifact.language}`;
      if (seen.has(key)) errors.push(`duplicate artifact: ${key}`);
      seen.add(key);
      if (!ids.has(artifact.surface)) errors.push(`artifact ${index} references unknown surface: ${artifact.surface}`);
      if (!themes.includes(artifact.theme)) errors.push(`artifact ${index} references unknown theme: ${artifact.theme}`);
      if (!languages.includes(artifact.language)) errors.push(`artifact ${index} references unknown language: ${artifact.language}`);
    }
    for (const surface of (Array.isArray(m.surfaces) ? m.surfaces : []).filter((item) => item?.required)) {
      for (const theme of themes) {
        for (const language of languages) {
          const key = `${surface.id}:${theme}:${language}`;
          if (!seen.has(key)) errors.push(`missing required artifact: ${key}`);
        }
      }
    }
  }
  return errors.length ? { ok: false, errors } : { ok: true, manifest: m };
}
