// 随包插件目录的静态格式：bundle.json 与 public-key.json 的读取侧。
// 这里只做形状、路径与上限校验；签名校验仍走 marketplace.ts 的唯一入口。
import { isAbsolute } from "node:path";
import type { MarketplacePublicKey } from "../agent/plugins/marketplace";

const MAX_BUNDLE_BYTES = 64 * 1024;
const MAX_KEY_BYTES = 8 * 1024;
const MAX_PATH_LENGTH = 256;
const MAX_PACKAGES = 250;
const KEY_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

function record(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== "string" || value.trim() === "" || value.length > max) {
    throw new Error(`${label} must be a non-empty string of at most ${String(max)} characters`);
  }
  return value;
}

function date(value: unknown, label: string): string {
  const out = text(value, label, 64);
  if (!Number.isFinite(Date.parse(out))) throw new Error(`${label} must be a valid date`);
  return out;
}

/** 只允许 packages/ 下的相对 .tgz 路径；renderer 永远拿不到这些字符串。 */
export function safeBundlePackagePath(value: unknown, label: string): string {
  const path = text(value, label, MAX_PATH_LENGTH);
  if (isAbsolute(path) || path.includes("\\") || path.includes("\0")) {
    throw new Error(`${label} must be a relative POSIX path`);
  }
  if (path.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new Error(`${label} must not traverse directories`);
  }
  if (!path.startsWith("packages/") || !path.endsWith(".tgz")) {
    throw new Error(`${label} must point to packages/*.tgz`);
  }
  return path;
}

export interface PluginBundleManifest {
  readonly schemaVersion: 1;
  readonly revision: string;
  readonly fetchedAt: string;
  readonly packages: Readonly<Record<string, string>>;
}

export function parseBundleManifest(value: unknown): PluginBundleManifest {
  const raw = record(value, "plugin bundle");
  if (raw.schemaVersion !== 1) throw new Error("unsupported plugin bundle schemaVersion");
  const packages = record(raw.packages, "plugin bundle packages");
  const entries = Object.entries(packages);
  if (entries.length === 0 || entries.length > MAX_PACKAGES) {
    throw new Error(`plugin bundle packages must contain 1 to ${String(MAX_PACKAGES)} entries`);
  }
  const out: Record<string, string> = {};
  for (const [id, path] of entries) {
    if (!KEY_ID.test(id)) throw new Error(`plugin bundle package id must be kebab-case: ${id}`);
    out[id] = safeBundlePackagePath(path, `plugin bundle packages.${id}`);
  }
  return {
    schemaVersion: 1,
    revision: text(raw.revision, "plugin bundle revision", 128),
    fetchedAt: date(raw.fetchedAt, "plugin bundle fetchedAt"),
    packages: out,
  };
}

export function parsePublicKeyFileStrict(value: unknown): MarketplacePublicKey {
  const raw = record(value, "plugin public key file");
  if (raw.schemaVersion !== 1) throw new Error("unsupported plugin public key schemaVersion");
  const key = record(raw.key, "plugin public key");
  const id = text(key.id, "plugin public key id", 64);
  if (!KEY_ID.test(id)) throw new Error("plugin public key id must be kebab-case");
  const pem = text(key.pem, "plugin public key pem", MAX_KEY_BYTES);
  if (!pem.trim().startsWith("-----BEGIN PUBLIC KEY-----")) {
    throw new Error("plugin public key must be an SPKI PUBLIC KEY PEM");
  }
  return { id, pem: pem.trim() };
}

export function parseBoundedJson(raw: string, bytes: number, label: string): unknown {
  if (Buffer.byteLength(raw, "utf8") > bytes) throw new Error(`${label} exceeds ${String(bytes)} bytes`);
  try {
    return JSON.parse(raw) as unknown;
  } catch (error) {
    throw new Error(`${label} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const BUNDLE_FILE_CAPS = {
  catalog: 768 * 1024,
  key: MAX_KEY_BYTES,
  bundle: MAX_BUNDLE_BYTES,
} as const;

