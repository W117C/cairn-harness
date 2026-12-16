export interface UserProfile {
  id: string;
  name: string;
  email?: string;
  role?: "admin" | "member" | "guest";
}

export interface AuthSession {
  authenticated: boolean;
  issuedAt: number;
  profile: UserProfile | null;
}

export function isAuthenticated(session: AuthSession | null | undefined): boolean {
  return Boolean(session && session.authenticated && session.profile !== null);
}

export function selectUserId(session: AuthSession | null | undefined): string | null {
  if (!session || !session.profile) {
    return null;
  }
  return session.profile.id;
}

export function selectUserRole(session: AuthSession | null | undefined): string {
  if (!session || !session.profile || !session.profile.role) {
    return "guest";
  }
  return session.profile.role;
}

export function normalizeHandle(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, "-");
}

/**
 * Returns the display name for the login banner.
 * BUG at line 42: crashes with TypeError when profile is null.
 * Expected when not logged in: "访客".
 */
export function selectDisplayName(profile: UserProfile | null): string {
  return profile.name;
}

export function formatSessionBadge(session: AuthSession | null): string {
  const display = selectDisplayName(session ? session.profile : null);
  return isAuthenticated(session) ? `已登录: ${display}` : display;
}
