/**
 * 空任务判定（2026-12-03 业主批准：A+B 可清、C 默认不清；清理=归档不删盘）。
 *
 * 判定只用**已经在列表里的字段**，不额外读文件体：
 *   · lines —— 非空 JSONL 行数（sessions.ts 的 foldSegments 口径，空文件 = 0）
 *   · 首行事件类型 —— listSessions 本来就为过滤 sidecar 读过首行
 *   · mtimeMs / pinned / archived / projectId / origin
 *
 * 三档（证据强度递进，不合并）：
 *   A 全空        lines === 0                        —— 建了壳一个字没写
 *   B 只有分叉元数据 lines === 1 且首行是 fork 的 session_meta —— 分叉时建壳却没写内容
 *   C 只有用户消息 lines >= 2 且事件类型 ⊆ {session_meta, user_message}
 *                 —— 含用户亲手打的字，**默认不清**，只在候选里标注
 *
 * 硬性排除（任何档都不进候选）：置顶、定时任务、已绑定项目、24 小时内、正在运行。
 * 这些不是「空不空」的问题，是「该不该动」的问题，所以先排除再判档。
 */

/** 判定所需的会话事实。全部来自 listSessions 的投影，不额外读盘。 */
export interface EmptySessionFacts {
  id: string;
  lines: number;
  mtimeMs: number;
  /** 首行是否 `{"type":"session_meta","fork":…}`。缺省 = 首行不是 fork 记录。 */
  headIsForkMeta?: boolean;
  /** 首行之后出现过的事件类型（只到判定够用的深度）。缺省 = 未采集。 */
  eventTypes?: readonly string[];
  pinned?: boolean;
  archived?: boolean;
  projectId?: string;
  origin?: "scheduled";
}

export type EmptySessionTier = "A" | "B" | "C";

export interface EmptySessionCandidate {
  id: string;
  tier: EmptySessionTier;
  lines: number;
  /** 给确认列表用的一句话原因，不重述档位名。 */
  why: string;
  /** 默认是否勾选。C 档为 false —— 含用户输入，要用户自己决定。 */
  preselect: boolean;
}

/** 24 小时。刚开的新任务可能是 0 行，不该在用户还没回来时就被列出来。 */
export const EMPTY_SESSION_MIN_AGE_MS = 24 * 60 * 60 * 1000;

/** 硬性排除：这些理由与「空不空」无关，是「该不该动」。 */
export function emptySessionExclusion(f: EmptySessionFacts, now: number): string | null {
  if (f.pinned === true) return "已置顶";
  if (f.origin === "scheduled") return "定时任务";
  if (f.projectId !== undefined) return "已绑定项目";
  if (f.archived === true) return "已归档";
  if (now - f.mtimeMs < EMPTY_SESSION_MIN_AGE_MS) return "24 小时内还有写入";
  return null;
}

/** 三档判定。不在 A/B/C 任何一档 ⇒ null（有实质内容）。 */
export function classifyEmptySession(f: EmptySessionFacts): EmptySessionCandidate | null {
  const base = { id: f.id, lines: f.lines };
  if (f.lines === 0) {
    return { ...base, tier: "A", why: "没有任何内容", preselect: true };
  }
  if (f.lines === 1 && f.headIsForkMeta === true) {
    return { ...base, tier: "B", why: "只有分叉记录", preselect: true };
  }
  if (f.lines >= 2) {
    const types = f.eventTypes;
    // 未采集事件类型时不判 C —— 不能因为「不知道里面是什么」就当成空。
    if (types !== undefined && types.length > 0) {
      const onlyUserTurn = types.every((t) => t === "session_meta" || t === "user_message");
      const hasUserMessage = types.includes("user_message");
      if (onlyUserTurn && hasUserMessage) {
        return { ...base, tier: "C", why: "只有你发的话，没有回复", preselect: false };
      }
    }
  }
  return null;
}

/**
 * 候选清单：先排除，再判档。返回按档位（A→B→C）再按行数升序。
 * 纯函数，不读盘 —— 调用方负责把 listSessions 的投影转成 EmptySessionFacts。
 */
export function emptySessionCandidates(
  facts: readonly EmptySessionFacts[],
  now: number,
): EmptySessionCandidate[] {
  const out: EmptySessionCandidate[] = [];
  for (const f of facts) {
    if (emptySessionExclusion(f, now) !== null) continue;
    const c = classifyEmptySession(f);
    if (c !== null) out.push(c);
  }
  return out.sort((a, b) => (a.tier === b.tier ? a.lines - b.lines : a.tier < b.tier ? -1 : 1));
}
