import {
  anonymousMemoryPrincipal,
  MemoryIdentityError,
  memberMemoryPrincipal,
  withMemberMemoryLock,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../../../../src/agent/memory/principal";
import { sessionMetaPatch } from "../../../../src/events";
import { readTeamRecordsStrict } from "./team-store";

/** 桌面可信身份面：会话归属只取日志投影，成员状态只取严格团队日志。 */
export function createMemoryAuthority(deps: { teamLogPath: string; memoryHome: string }): MemoryAuthority {
  const state = async (id: string) => {
    let records: Awaited<ReturnType<typeof readTeamRecordsStrict>>;
    try {
      records = await readTeamRecordsStrict(deps.teamLogPath);
    } catch {
      throw new MemoryIdentityError("invalid_principal");
    }
    let seen = false;
    let removed = false;
    let generation = "legacy";
    for (const record of records) {
      const prefix = `member.${id}.`;
      for (const [key, value] of Object.entries(record.patch)) {
        if (!key.startsWith(prefix)) continue;
        seen = true;
        if (key === `${prefix}removed`) removed = value === "1";
        if (key === `${prefix}memoryGeneration`) generation = value;
      }
    }
    return { seen, removed, generation };
  };
  const member = async (id: string, source: "session" | "worker"): Promise<MemoryPrincipal> => {
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new MemoryIdentityError("invalid_principal");
    const current = await state(id);
    if (!current.seen) throw new MemoryIdentityError("member_missing");
    if (current.removed) throw new MemoryIdentityError("member_removed");
    return memberMemoryPrincipal(id, current.generation, source);
  };
  return {
    resolveSession: async (events) => {
      const id = sessionMetaPatch(events).member;
      return id === undefined || id === "" ? anonymousMemoryPrincipal("session") : member(id, "session");
    },
    resolveAgent: async (agentId) => agentId.startsWith("member:")
      ? member(agentId.slice("member:".length), "worker")
      : anonymousMemoryPrincipal("worker"),
    assertCurrent: async (principal) => {
      if (principal.kind === "anonymous") return;
      const current = await state(principal.memberId);
      if (!current.seen) throw new MemoryIdentityError("member_missing");
      if (current.removed) throw new MemoryIdentityError("member_removed");
      if (current.generation !== principal.memoryGeneration) throw new MemoryIdentityError("generation_mismatch");
    },
    withMemberLock: (id, fn) => withMemberMemoryLock(deps.memoryHome, id, fn),
  };
}
