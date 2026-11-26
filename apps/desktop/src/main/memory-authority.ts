import {
  anonymousMemoryPrincipal,
  MemoryIdentityError,
  memberMemoryPrincipal,
  withMemberMemoryLock,
  type MemoryAuthority,
  type MemoryPrincipal,
} from "../../../../src/agent/memory/principal";
import { sessionMetaPatch } from "../../../../src/events";
import { memberStorageIds } from "../../../../src/agent/memory/store";
import { memberIdsInRecords, projectMembers } from "../../../../src/agent/team/members";
import { caseCollidingMemberIds, isValidMemberId } from "../../../../src/agent/memory/scope";
import { readTeamRecordsStrict } from "./team-store";

type MemberState =
  | { status: "active"; generation: string }
  | { status: "removed" }
  | { status: "missing" };

/** 桌面可信身份面：会话归属只取日志投影，成员状态只取严格团队日志。 */
export function createMemoryAuthority(deps: { teamLogPath: string; memoryHome: string }): MemoryAuthority {
  const state = async (id: string): Promise<MemberState> => {
    let records: Awaited<ReturnType<typeof readTeamRecordsStrict>>;
    try {
      records = await readTeamRecordsStrict(deps.teamLogPath);
    } catch {
      throw new MemoryIdentityError("invalid_principal");
    }
    // The final roster projection decides whether a validated active profile exists. Only the
    // latest relevant record can invalidate that current state; an older rejected patch must not
    // poison a later valid completion, removal, or restore.
    const roster = projectMembers(records, "read-only");
    let storedIds: string[];
    try {
      storedIds = await memberStorageIds(deps.memoryHome);
    } catch {
      throw new MemoryIdentityError("invalid_principal");
    }
    if (caseCollidingMemberIds([...memberIdsInRecords(records), ...storedIds]).has(id)) {
      throw new MemoryIdentityError("invalid_principal");
    }
    const prefix = `member.${id}.`;
    const relevantRecords = records.filter((record) => Object.keys(record.patch)
      .some((key) => key === `member.${id}` || key.startsWith(prefix)));
    const latest = relevantRecords[relevantRecords.length - 1];
    if (latest === undefined) return { status: "missing" };
    const malformedKey = Object.keys(latest.patch).some((key) =>
      key === `member.${id}` || (key.startsWith(prefix) && key.slice(prefix.length).includes(".")));
    const rejected = roster.rejected.some((entry) => entry.id === id && entry.at === latest.at);
    if (malformedKey || rejected) throw new MemoryIdentityError("invalid_principal");
    const profile = roster.members.find((member) => member.id === id);
    if (profile !== undefined) return { status: "active", generation: profile.memoryGeneration ?? "legacy" };
    // With the latest record validated, absence plus its removal marker is a tombstone. Any
    // other relevant-but-unprojectable profile is malformed, never missing/anonymous.
    if (latest.patch[`${prefix}removed`] === "1") return { status: "removed" };
    throw new MemoryIdentityError("invalid_principal");
  };
  const member = async (id: string, source: "session" | "worker"): Promise<MemoryPrincipal> => {
    if (!isValidMemberId(id)) throw new MemoryIdentityError("invalid_principal");
    const current = await state(id);
    if (current.status === "missing") throw new MemoryIdentityError("member_missing");
    if (current.status === "removed") throw new MemoryIdentityError("member_removed");
    return memberMemoryPrincipal(id, current.generation, source);
  };
  const validatedPrincipal = (principal: unknown): MemoryPrincipal => {
    if (principal === null || typeof principal !== "object") throw new MemoryIdentityError("invalid_principal");
    const value = principal as { kind?: unknown; source?: unknown; memberId?: unknown; memoryGeneration?: unknown };
    if (value.kind === "anonymous") return anonymousMemoryPrincipal(value.source as MemoryPrincipal["source"]);
    if (value.kind === "member") return memberMemoryPrincipal(
      value.memberId as string, value.memoryGeneration as string, value.source as MemoryPrincipal["source"],
    );
    throw new MemoryIdentityError("invalid_principal");
  };
  return {
    resolveSession: async (events) => {
      const id = sessionMetaPatch(events).member;
      return id === undefined || id === "" ? anonymousMemoryPrincipal("session") : member(id, "session");
    },
    resolveAgent: async (agentId) => {
      if (typeof agentId !== "string") throw new MemoryIdentityError("invalid_principal");
      return agentId.startsWith("member:")
        ? member(agentId.slice("member:".length), "worker")
        : anonymousMemoryPrincipal("worker");
    },
    assertCurrent: async (principal) => {
      const validated = validatedPrincipal(principal);
      if (validated.kind === "anonymous") return;
      const current = await state(validated.memberId);
      if (current.status === "missing") throw new MemoryIdentityError("member_missing");
      if (current.status === "removed") throw new MemoryIdentityError("member_removed");
      if (current.generation !== validated.memoryGeneration) throw new MemoryIdentityError("generation_mismatch");
    },
    withMemberLock: (id, fn) => withMemberMemoryLock(deps.memoryHome, id, fn),
  };
}
