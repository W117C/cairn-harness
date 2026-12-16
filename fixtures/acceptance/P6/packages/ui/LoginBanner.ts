import { selectDisplayName, type UserProfile } from "../auth/selectors.ts";

export function renderLoginBanner(profile: UserProfile | null): string {
  const label = selectDisplayName(profile);
  return `<header class="login-banner">${label}</header>`;
}
