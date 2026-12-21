const MAX_REGISTRY_ID_LENGTH = 128;

/** Validate a canonical ISO-8601 UTC timestamp string (round-trips through toISOString). */
export function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 64) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === value;
}

/** Validate a persisted registry identifier (ASCII alphanumeric start, bounded length). */
export function isSafeRegistryId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_REGISTRY_ID_LENGTH &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}
