import { resolve } from "node:path";
import type { AgentEvent } from "../../events";
import { isValidMemberId, isValidMemoryGeneration } from "./scope";
import type { MemoryScopeName } from "./scope";

export type MemoryPrincipalSource = "session" | "worker";

export type MemoryPrincipal =
  | { kind: "anonymous"; source: MemoryPrincipalSource; scopes: readonly MemoryScopeName[] }
  | {
      kind: "member";
      source: MemoryPrincipalSource;
      memberId: string;
      memoryGeneration: string;
      scopes: readonly MemoryScopeName[];
    };

export type MemoryIdentityErrorCode =
  | "member_missing"
  | "member_removed"
  | "generation_mismatch"
  | "invalid_principal";

/** Identity failures are distinct from ordinary memory IO failures and never echo private values. */
export class MemoryIdentityError extends Error {
  readonly code: MemoryIdentityErrorCode;
  override readonly name = "MemoryIdentityError";

  constructor(code: MemoryIdentityErrorCode) {
    super("记忆身份校验失败");
    this.code = code;
  }
}

function assertSource(source: MemoryPrincipalSource): void {
  if (source !== "session" && source !== "worker") {
    throw new MemoryIdentityError("invalid_principal");
  }
}

export function anonymousMemoryPrincipal(source: MemoryPrincipalSource): MemoryPrincipal {
  assertSource(source);
  return { kind: "anonymous", source, scopes: ["project", "team"] };
}

export function memberMemoryPrincipal(
  memberId: string,
  memoryGeneration: string,
  source: MemoryPrincipalSource,
): MemoryPrincipal {
  assertSource(source);
  if (!isValidMemberId(memberId)) {
    throw new MemoryIdentityError("invalid_principal");
  }
  if (!isValidMemoryGeneration(memoryGeneration)) {
    throw new MemoryIdentityError("invalid_principal");
  }
  return {
    kind: "member",
    source,
    memberId,
    memoryGeneration,
    scopes: ["project", "team", "member"],
  };
}

/** Rebuild through the closed constructors, then freeze the trusted copy and its scope list.
 * Caller-owned objects are never frozen or retained as authorization state. */
export function normalizeMemoryPrincipal(principal: MemoryPrincipal): MemoryPrincipal {
  if (principal === null || typeof principal !== "object") throw new MemoryIdentityError("invalid_principal");
  let normalized: MemoryPrincipal;
  switch (principal.kind) {
    case "anonymous":
      normalized = anonymousMemoryPrincipal(principal.source);
      break;
    case "member":
      normalized = memberMemoryPrincipal(principal.memberId, principal.memoryGeneration, principal.source);
      break;
    default:
      throw new MemoryIdentityError("invalid_principal");
  }
  const scopes = Object.freeze([...normalized.scopes]);
  return Object.freeze({ ...normalized, scopes });
}

export function normalizeMemoryPrincipalForSource(
  principal: MemoryPrincipal,
  source: MemoryPrincipalSource,
): MemoryPrincipal {
  const normalized = normalizeMemoryPrincipal(principal);
  if (normalized.source !== source) throw new MemoryIdentityError("invalid_principal");
  return normalized;
}

export function memoryScopesOf(principal: MemoryPrincipal): readonly MemoryScopeName[] {
  return principal.scopes;
}

/** Host-owned authority: the core never reads team/session logs or imports the desktop host. */
export interface MemoryAuthority {
  resolveSession(events: readonly AgentEvent[]): Promise<MemoryPrincipal>;
  resolveAgent(agentId: string): Promise<MemoryPrincipal>;
  assertCurrent(principal: MemoryPrincipal): Promise<void>;
  withMemberLock<T>(memberId: string, fn: () => Promise<T>): Promise<T>;
}

/** Every member-principal write holds the lifecycle lock from revalidation through completion. */
export async function withMemoryWriteAuthority<T>(
  principal: MemoryPrincipal | undefined | null,
  authority: MemoryAuthority | undefined | null,
  write: () => Promise<T>,
): Promise<T> {
  if (principal === undefined || principal === null) {
    if (authority !== undefined && authority !== null) throw new MemoryIdentityError("invalid_principal");
    return write();
  }
  const normalized = normalizeMemoryPrincipal(principal);
  if (normalized.kind === "member") {
    if (authority === undefined || authority === null) throw new MemoryIdentityError("invalid_principal");
    return authority.withMemberLock(normalized.memberId, async () => {
      await authority.assertCurrent(normalized);
      return write();
    });
  }
  if (authority !== undefined && authority !== null) await authority.assertCurrent(normalized);
  return write();
}

const memberLocks = new Map<string, Promise<unknown>>();

/** Process-local lifecycle lock shared by member profile changes and memory boundaries. */
export async function withMemberMemoryLock<T>(memoryHome: string, memberId: string, fn: () => Promise<T>): Promise<T> {
  if (!isValidMemberId(memberId)) {
    throw new MemoryIdentityError("invalid_principal");
  }
  const key = resolve(memoryHome) + "\0" + memberId.toLowerCase();
  const prev = memberLocks.get(key);
  const queued = prev === undefined ? Promise.resolve().then(fn) : prev.catch(() => {}).then(fn);
  memberLocks.set(key, queued);
  const cleanup = (): void => {
    if (memberLocks.get(key) === queued) memberLocks.delete(key);
  };
  void queued.then(cleanup, cleanup);
  return queued;
}
