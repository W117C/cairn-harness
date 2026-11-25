import { resolve } from "node:path";
import type { AgentEvent } from "../../events";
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
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(memberId)) {
    throw new MemoryIdentityError("invalid_principal");
  }
  if (
    memoryGeneration !== "legacy" &&
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(memoryGeneration)
  ) {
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

const memberLocks = new Map<string, Promise<unknown>>();

/** Process-local lifecycle lock shared by member profile changes and memory boundaries. */
export async function withMemberMemoryLock<T>(memoryHome: string, memberId: string, fn: () => Promise<T>): Promise<T> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(memberId)) {
    throw new MemoryIdentityError("invalid_principal");
  }
  const key = resolve(memoryHome) + "\0" + memberId;
  const prev = memberLocks.get(key);
  const queued = prev === undefined ? Promise.resolve().then(fn) : prev.catch(() => {}).then(fn);
  memberLocks.set(key, queued);
  const cleanup = (): void => {
    if (memberLocks.get(key) === queued) memberLocks.delete(key);
  };
  void queued.then(cleanup, cleanup);
  return queued;
}
