import { join } from "node:path";

// 记忆作用域（ADR 0015 §五 S1 的第二步：从「声明」到「检索过滤」）。
//
// 三个作用域与成员档案里的 `memoryScope` 同词（team / member / project）：
//  · team    —— 团队共享（谁都读得到）
//  · member  —— 成员私有（只有本人读得到；成员身份由调用方给，本层不猜）
//  · project —— 跟随项目（今天所有既有记忆都属于这一档）
//
// 纪律：
//  ① **缺席作用域 = project**：既有记忆没有 scope 字段，把它们读成「团队共享」会让私密内容
//     在升级后排错队；读成 project 与今天的实际行为一致。
//  ② 未给允许集（undefined）= 不过滤：默认路径零行为变化（老调用方逐字不变）。
//  ③ 空允许集 = 什么都读不到，不是「什么都读」——空集合是「这个人没有可读档」的表达。
export const MEMORY_SCOPES = ["team", "member", "project"] as const;
export type MemoryScopeName = (typeof MEMORY_SCOPES)[number];

/** 缺席 ⇒ project（见头注①）。认不出的值也按 project（不猜成更宽的 team）。 */
export function scopeOf(value: string | undefined): MemoryScopeName {
  return value === "team" || value === "member" ? value : "project";
}

/** 该条目在这一组允许集里读不读得到。`allowed` 缺席 ⇒ 全放行。 */
export function scopeAllowed(scope: string | undefined, allowed: readonly string[] | undefined): boolean {
  if (allowed === undefined) return true;
  return allowed.includes(scopeOf(scope));
}

/** 过滤候选（纯函数；保持原顺序，不做二次排序）。 */
export function filterByScope<T extends { scope?: string }>(
  items: readonly T[],
  allowed: readonly string[] | undefined,
): T[] {
  if (allowed === undefined) return [...items];
  return items.filter((item) => scopeAllowed(item.scope, allowed));
}

/** Runtime validators reject coercion at every member-identity boundary. */
export function isValidMemberId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

/** ASCII member ids share a directory namespace on case-insensitive filesystems. */
export function caseCollidingMemberIds(memberIds: Iterable<string>): Set<string> {
  const byCaseFold = new Map<string, Set<string>>();
  for (const id of memberIds) {
    if (!isValidMemberId(id)) continue;
    const folded = id.toLowerCase();
    const ids = byCaseFold.get(folded) ?? new Set<string>();
    ids.add(id);
    byCaseFold.set(folded, ids);
  }
  const collisions = new Set<string>();
  for (const ids of byCaseFold.values()) {
    if (ids.size > 1) for (const id of ids) collisions.add(id);
  }
  return collisions;
}

export function isValidMemoryGeneration(value: unknown): value is string {
  return typeof value === "string" && (
    value === "legacy" ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  );
}

/**
 * 成员私有记忆的落点：legacy 为 `<memory-home>/members/<id>`，新世代为
 * `<memory-home>/members/<id>/generations/<generation>`。
 * id 与世代都在这里挡路径穿越；目录本身不存在也算合法（第一次写入时创建）。
 */
export function memberMemoryDir(memoryHome: string, memberId: string, memoryGeneration = "legacy"): string {
  if (!isValidMemberId(memberId)) {
    throw new Error("成员 id 不合法");
  }
  if (!isValidMemoryGeneration(memoryGeneration)) {
    throw new Error("成员记忆世代不合法");
  }
  const base = join(memoryHome, "members", memberId);
  return memoryGeneration === "legacy" ? base : join(base, "generations", memoryGeneration);
}

/** 三个档位各自的落点描述（面板与文档共用一份，不各自拼路径）。 */
export function scopeDirs(memoryHome: string, projectDir: string, memberId?: string): { scope: MemoryScopeName; dir: string }[] {
  const out: { scope: MemoryScopeName; dir: string }[] = [
    { scope: "project", dir: projectDir },
    { scope: "team", dir: memoryHome },
  ];
  if (memberId !== undefined) out.push({ scope: "member", dir: memberMemoryDir(memoryHome, memberId) });
  return out;
}

/**
 * 按运行身份给允许集：成员线程（`agent_id = member:<id>`）能读三档；其余只能读 project/team。
 * 这条是「作用域接入运行期」的那一步——调用方只需把 `ctx.agentId` 递进来，不用自己拼集合。
 */
export function scopesForAgent(agentId: string | undefined): string[] {
  return typeof agentId === "string" && agentId.startsWith("member:") ? ["project", "team", "member"] : ["project", "team"];
}

/**
 * 从运行身份取成员 id：`member:<id>` 且 id 合法才返回；其余一律 null（fail closed）。
 * 写入口用它——**模型不能指定成员**，身份只能来自运行期。
 */
export function memberIdOf(agentId: string | undefined): string | null {
  if (typeof agentId !== "string" || !agentId.startsWith("member:")) return null;
  const id = agentId.slice("member:".length);
  return isValidMemberId(id) ? id : null;
}
