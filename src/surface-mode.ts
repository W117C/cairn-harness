import type { PermissionMode } from "./permissions";

export const SESSION_SURFACE_MODES = ["claude", "code"] as const;
export type SessionSurfaceMode = (typeof SESSION_SURFACE_MODES)[number];

export function isSessionSurfaceMode(value: unknown): value is SessionSurfaceMode {
  return typeof value === "string" && (SESSION_SURFACE_MODES as readonly string[]).includes(value);
}

/** Claude is a conversation surface; Code retains the user's selected permission policy. */
export function permissionModeForSurface(mode: PermissionMode, surface: SessionSurfaceMode): PermissionMode {
  return surface === "claude" ? "read-only" : mode;
}
