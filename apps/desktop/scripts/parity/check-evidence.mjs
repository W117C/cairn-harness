import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { sha256File, validateReferenceManifest } from "./reference-manifest.mjs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const HASH_PATTERN = /^[a-f0-9]{64}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const PLACEHOLDER_PATTERN = /<[^>]+>|\b(?:TBD|TODO|FIXME)\b/i;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error) {
  if (error instanceof Error) return error.message;
  try {
    return String(error);
  } catch {
    return "unknown error";
  }
}

function formatFact(value) {
  try {
    if (typeof value === "string") return value;
    if (value === null) return "null";
    if (typeof value === "object") return JSON.stringify(value) ?? "undefined";
    return String(value);
  } catch {
    return `<${typeof value}>`;
  }
}

function hasPlaceholder(value) {
  const pending = [value];
  while (pending.length > 0) {
    const current = pending.pop();
    if (typeof current === "string" && PLACEHOLDER_PATTERN.test(current)) return true;
    if (current !== null && typeof current === "object") {
      for (const nested of Object.values(current)) pending.push(nested);
    }
  }
  return false;
}

function isHash(value) {
  return typeof value === "string" && HASH_PATTERN.test(value);
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function isInside(root, path) {
  const rel = relative(root, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function readJson(root, name, errors) {
  try {
    return JSON.parse(readFileSync(resolve(root, name), "utf8"));
  } catch (error) {
    errors.push(`cannot read ${name}: ${errorMessage(error)}`);
    return undefined;
  }
}

function validateMetadataHashes(reference, errors) {
  if (!isRecord(reference)) return;
  for (const key of ["asarSha256", "rendererCssSha256"]) {
    if (!isHash(reference[key])) errors.push(`reference.${key} must be 64 lowercase hex characters`);
  }
  if (typeof reference.shortVersion === "string" && !VERSION_PATTERN.test(reference.shortVersion)) {
    errors.push("reference.shortVersion must be a measured major.minor.patch version");
  }
}

function validateCssFacts(css, reference, errors) {
  if (!isRecord(css)) {
    errors.push("reference-css.json must contain an object");
    return;
  }
  if (typeof css.app !== "string" || css.app === "") {
    errors.push("reference-css.app is required");
  } else if (isRecord(reference) && css.app !== reference.app) {
    errors.push("reference-css.app does not match reference.app");
  }
  if (typeof css.shortVersion !== "string" || !VERSION_PATTERN.test(css.shortVersion)) {
    errors.push("reference-css.shortVersion must be a measured major.minor.patch version");
  } else if (isRecord(reference) && css.shortVersion !== reference.shortVersion) {
    errors.push("reference-css.shortVersion does not match reference.shortVersion");
  }

  if (!isHash(css.asarSha256)) {
    errors.push("reference-css.asarSha256 must be 64 lowercase hex characters");
  } else if (isRecord(reference) && css.asarSha256 !== reference.asarSha256) {
    errors.push("reference-css.asarSha256 does not match reference.asarSha256");
  }

  for (const key of ["tokensSha256", "componentsSha256"]) {
    if (!isHash(css[key])) errors.push(`reference-css.${key} must be 64 lowercase hex characters`);
  }
  if (!isPositiveInteger(css.componentCount)) errors.push("reference-css.componentCount must be a positive integer");

  const rendererCss = css.rendererCss;
  if (!isRecord(rendererCss)) {
    errors.push("reference-css.rendererCss must be an object");
    return;
  }
  if (
    typeof rendererCss.member !== "string"
    || !/^\.vite\/renderer\/main_window\/assets\/[^/]+\.css$/.test(rendererCss.member)
  ) {
    errors.push("reference-css.rendererCss.member must identify a renderer CSS asset");
  }
  if (!isHash(rendererCss.sha256)) {
    errors.push("reference-css.rendererCss.sha256 must be 64 lowercase hex characters");
  } else if (isRecord(reference) && rendererCss.sha256 !== reference.rendererCssSha256) {
    errors.push("reference-css.rendererCss.sha256 does not match reference.rendererCssSha256");
  }
  if (!isPositiveInteger(rendererCss.bytes)) errors.push("reference-css.rendererCss.bytes must be a positive integer");
}

export function validatePngArtifactBytes(bytes, artifact, path = artifact?.path ?? "artifact") {
  const errors = [];
  if (bytes.length < PNG_SIGNATURE.length || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    errors.push(`invalid PNG signature: ${path}`);
    return errors;
  }
  if (bytes.length < 33 || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") {
    errors.push(`invalid PNG IHDR: ${path}`);
    return errors;
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width !== artifact.width || height !== artifact.height) {
    errors.push(
      `IHDR dimension mismatch: ${path} (manifest ${formatFact(artifact.width)}x${formatFact(artifact.height)}, actual ${width}x${height})`,
    );
  }
  return errors;
}

function checkArtifact(root, canonicalRoot, artifact, index, errors) {
  if (!isRecord(artifact)) return;
  const path = artifact.path;
  if (typeof path !== "string" || path === "") return;
  const label = `artifact ${index} (${path})`;
  if (isAbsolute(path)) {
    errors.push(`${label} path must be relative to the evidence root`);
    return;
  }

  let candidate;
  try {
    candidate = resolve(root, path);
  } catch (error) {
    errors.push(`${label} has an invalid path: ${errorMessage(error)}`);
    return;
  }
  if (!isInside(root, candidate)) {
    errors.push(`${label} path escapes the evidence root`);
    return;
  }

  let realPath;
  try {
    realPath = realpathSync(candidate);
  } catch (error) {
    const code = error && typeof error === "object" ? error.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") errors.push(`missing artifact: ${path}`);
    else errors.push(`cannot access artifact ${path}: ${errorMessage(error)}`);
    return;
  }
  if (!isInside(canonicalRoot, realPath)) {
    errors.push(`${label} resolves outside the evidence root`);
    return;
  }

  let stat;
  try {
    stat = statSync(realPath);
  } catch (error) {
    errors.push(`cannot stat artifact ${path}: ${errorMessage(error)}`);
    return;
  }
  if (!stat.isFile()) {
    errors.push(`artifact is not a regular file: ${path}`);
    return;
  }

  let bytes;
  try {
    bytes = readFileSync(realPath);
  } catch (error) {
    errors.push(`cannot read artifact ${path}: ${errorMessage(error)}`);
    return;
  }
  if (bytes.length !== artifact.bytes) {
    errors.push(`bytes mismatch: ${path} (manifest ${formatFact(artifact.bytes)}, actual ${bytes.length})`);
  }

  let actualHash;
  try {
    actualHash = sha256File(realPath);
  } catch (error) {
    errors.push(`cannot hash artifact ${path}: ${errorMessage(error)}`);
    return;
  }
  if (actualHash !== artifact.sha256) errors.push(`sha256 mismatch: ${path}`);
  errors.push(...validatePngArtifactBytes(bytes, artifact, path));
}

/** Validate sealed reference evidence without requiring Claude or its extraction cache. */
export function checkReferenceEvidence(root) {
  const errors = [];
  let rootPath;
  try {
    rootPath = resolve(root);
  } catch (error) {
    return { ok: false, errors: [`invalid evidence root: ${errorMessage(error)}`], artifactCount: 0 };
  }

  const parsed = readJson(rootPath, "reference-manifest.json", errors);
  if (parsed === undefined) return { ok: false, errors, artifactCount: 0 };
  const manifest = isRecord(parsed) ? parsed : {};
  const artifacts = Array.isArray(manifest.artifacts) ? manifest.artifacts : [];
  const artifactCount = artifacts.length;

  try {
    const validation = validateReferenceManifest(parsed);
    if (!validation.ok) errors.push(...validation.errors);
  } catch (error) {
    errors.push(`cannot validate reference-manifest.json: ${errorMessage(error)}`);
  }
  if (hasPlaceholder(parsed)) errors.push("placeholder value in reference-manifest.json");
  if (artifacts.length === 0) errors.push("artifacts must be a non-empty array");
  validateMetadataHashes(manifest.reference, errors);

  const css = readJson(rootPath, "reference-css.json", errors);
  if (css !== undefined) {
    if (hasPlaceholder(css)) errors.push("placeholder value in reference-css.json");
    validateCssFacts(css, manifest.reference, errors);
  }

  let canonicalRoot;
  try {
    canonicalRoot = realpathSync(rootPath);
    if (!statSync(canonicalRoot).isDirectory()) throw new Error("evidence root is not a directory");
  } catch (error) {
    errors.push(`cannot access evidence root: ${errorMessage(error)}`);
    return { ok: false, errors, artifactCount };
  }

  for (const [index, artifact] of artifacts.entries()) checkArtifact(rootPath, canonicalRoot, artifact, index, errors);
  return { ok: errors.length === 0, errors, artifactCount };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const defaultRoot = fileURLToPath(new URL("../../outputs/claude-parity-reference-2026-11-24", import.meta.url));
  const result = checkReferenceEvidence(process.argv[2] ?? defaultRoot);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? 0 : 1;
}
