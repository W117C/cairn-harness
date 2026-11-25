// 团队档案的落点（ADR 0015 §五 B3：registry ＝ 投影）。
//
// 一句话：**没有 team.json**。成员档案是一条一条追加进事件日志的补丁
// （`session_meta_update` 的 `member.<id>.<字段>` 键），名单由投影现算。
// 这样删人不需要「改文件」，只需要再追加一条 `removed=1`；重放能得到同一份名单。
//
// 为什么用 `createEventLog` 而不是自己 `appendFile`：写入面已有一份——单一写者、未知事件类型
// 当场拒、半行修复都在那里。团队日志没有理由再造第二套写盘语义。
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createEventLog, isEventRecord, replay, type AgentEvent } from "../../../../src/events";
import type { AgentPermissionMode } from "../../../../src/events/types";
import { MEMBER_FIELDS, MEMBER_KEY_PREFIX, memberPatch, projectMembers, type MemberField, type MemberPatchRecord, type MemberRoster } from "../../../../src/agent/team/members";
import { withMemberMemoryLock } from "../../../../src/agent/memory/principal";
import { GRANT_KEY_PREFIX } from "../../../../src/agent/team/secrets";

/** 团队日志落点：`<userData>/team/events.jsonl`（与会话/编排日志同级，不在工作区里）。 */
export function teamLogPath(userData: string): string {
  return join(userData, "team", "events.jsonl");
}

/** 读：日志 → 补丁记录。行号即 `at`（单调即可，投影不比大小，只按顺序累积）。 */
export async function readTeamRecords(path: string): Promise<MemberPatchRecord[]> {
  let events: AgentEvent[];
  try {
    events = await replay(path);
  } catch {
    // 文件还没建（全新用户）：空名单是合法状态，不是错误。
    return [];
  }
  const out: MemberPatchRecord[] = [];
  events.forEach((event, index) => {
    if (event.type !== "session_meta_update") return;
    const patch = event.patch;
    if (patch === null || typeof patch !== "object") return;
    // 团队日志里现在有两族键：成员档案（member.*）与密钥授权（grant.*）。两族都要读，
    // 各自投影；不认识的键仍在各自投影里被点名为 rejected。
    if (!Object.keys(patch).some((key) => key.startsWith(MEMBER_KEY_PREFIX) || key.startsWith(GRANT_KEY_PREFIX))) return;
    out.push({ at: index + 1, patch });
  });
  return out;
}

/** 身份裁决用严格事件读：只有文件缺席是空历史；每个非空行都必须是合法事件。 */
export async function readEventsStrict(path: string): Promise<AgentEvent[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const events: AgentEvent[] = [];
  raw.split("\n").forEach((line, index) => {
    if (line.trim() === "") return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`日志第 ${String(index + 1)} 行不是合法 JSON`);
    }
    if (!isEventRecord(parsed)) throw new Error(`日志第 ${String(index + 1)} 行不是事件记录`);
    events.push(parsed);
  });
  return events;
}

/** 身份裁决用严格团队读：只有文件缺席是空名单；坏行与其它 IO 错误都必须上抛。 */
export async function readTeamRecordsStrict(path: string): Promise<MemberPatchRecord[]> {
  const events = await readEventsStrict(path);
  const out: MemberPatchRecord[] = [];
  events.forEach((event, index) => {
    if (event.type !== "session_meta_update") return;
    const patch: unknown = event.patch;
    if (patch === null || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("团队日志会话元数据补丁必须是对象");
    }
    const entries = Object.entries(patch);
    if (!entries.some(([key]) => key.startsWith(MEMBER_KEY_PREFIX) || key.startsWith(GRANT_KEY_PREFIX))) return;
    if (entries.some(([, value]) => typeof value !== "string")) {
      // Do not echo keys or values: this log can contain private profile/capability data.
      throw new Error("团队日志相关补丁值必须是字符串");
    }
    out.push({ at: index + 1, patch: patch as Record<string, string> });
  });
  return out;
}

/** 写：只追加。校验过的补丁才该走到这里（`memberPatch` 是唯一的构造器）。 */
export async function appendTeamPatch(path: string, patch: Record<string, string>): Promise<void> {
  if (Object.keys(patch).length === 0) throw new Error("空的成员补丁：没有任何键可写");
  // 目录不存在是全新用户的常态：先建目录再追加（与会话/编排日志同一条落盘纪律）。
  await mkdir(dirname(path), { recursive: true });
  await createEventLog(path).append({ type: "session_meta_update", patch } as AgentEvent);
}

/**
 * 读名单：同一份日志重放两次逐字相同（`projectMembers` 是纯函数，这里只做落盘 → 记录的搬运）。
 * `teamTier` 是成员档的上界；调用方给当前用户档（成员不得宽于团队）。
 */
export async function readTeamRoster(
  path: string,
  teamTier: AgentPermissionMode,
): Promise<MemberRoster & { records: number }> {
  const records = await readTeamRecords(path);
  return { ...projectMembers(records, teamTier), records: records.length };
}

type LifecycleFields = Omit<Partial<Record<MemberField, string | readonly string[] | null>>, "memoryGeneration">;
type TrustedFields = Partial<Record<MemberField, string | readonly string[] | null>>;

/** Runtime allowlist as well as type contract: action-owned fields never enter through `fields`. */
function trustedLifecycleFields(fields: LifecycleFields | undefined): TrustedFields {
  const trusted: TrustedFields = {};
  if (fields === undefined) return trusted;
  for (const field of MEMBER_FIELDS) {
    if (field === "memoryGeneration" || field === "removed") continue;
    if (field in fields) trusted[field] = fields[field];
  }
  return trusted;
}

/** Build a profile patch without letting callers choose or preserve a generation themselves. */
export function memberLifecyclePatch(input: {
  id: string;
  mode: "create" | "edit" | "remove" | "restore";
  fields?: LifecycleFields;
}): Record<string, string> {
  if (input.mode === "remove") return memberPatch(input.id, { removed: "1" });
  if (input.mode === "restore") return memberPatch(input.id, { removed: "0", memoryGeneration: randomUUID() });
  return memberPatch(input.id, {
    ...trustedLifecycleFields(input.fields),
    ...(input.mode === "create" ? { memoryGeneration: randomUUID() } : {}),
  });
}

/**
 * Read/decide/append under the same member lock used by memory IO. The roster must be
 * read after acquiring the lock, otherwise concurrent create/remove/restore actions can
 * choose a lifecycle mode from stale state and mint the wrong generation.
 */
export async function saveTeamMemberLifecycle(input: {
  path: string;
  memoryHome: string;
  teamTier: AgentPermissionMode;
  member: {
    id: string;
    remove?: boolean;
    restore?: boolean;
    fields?: LifecycleFields;
  };
}): Promise<MemberRoster & { records: number }> {
  const { path, memoryHome, teamTier, member } = input;
  return withMemberMemoryLock(memoryHome, member.id, async () => {
    const current = await readTeamRoster(path, teamTier);
    const mode = member.restore === true
      ? "restore" as const
      : member.remove === true
        ? "remove" as const
        : current.members.some((profile) => profile.id === member.id) ? "edit" as const : "create" as const;
    if ((mode === "create" || mode === "edit") && Object.keys(trustedLifecycleFields(member.fields)).length === 0) {
      throw new Error("没有要写的字段");
    }
    await appendTeamPatch(path, memberLifecyclePatch({ id: member.id, mode, fields: member.fields }));
    return readTeamRoster(path, teamTier);
  });
}
