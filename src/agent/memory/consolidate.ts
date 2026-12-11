// M7 · 系统级巩固（「睡眠 pass」）：会话结束在 distill 里跑一次的确定性整理，零模型调用。
//
// 这是从人脑记忆与 2024-26 SOTA 记忆系统（Mem0/Zep/Letta/HippoRAG 等，台账见 PROGRESS 对应页）
// 合并出来的最小完备机制集，每条都能指回一个出处：
// · **补偿性学习系统（CLS，McClelland）**：海马体快写（会话 JSONL + remember 即时落盘）
//   与新皮层慢整理（本 pass：衰减、休眠、查重）分开跑——快通道保证「当晚就能用」，
//   慢通道保证「长期不烂」；
// · **睡眠 replay / 突触稳态（Tononi；Richards & Bhatt 2017「遗忘即学习」）**：巩固时
//   全库按半衰期衰减一次（整体削弱）、把又弱又久没用过的条目标休眠（保留相对重要的）——
//   遗忘不是删除文件，是**降低提取优先级**：休眠条目索引行不注、正文不注，但正文仍在盘上，
//   记忆面板可见、词面强命中可唤醒（墓碑态，同 Human-Inspired Memory Architecture 的 L5）；
// · **再巩固（Nader）**：记忆被重新触碰时可被改写——这里落成「查重递条子」：确定性检出
//   疑似重复对，写进沉淀指令让**下一轮蒸馏**经 remember op=replace（原审批面不动）合并；
//   本 pass 自己不合并不删除：删除仅用户（§8.1.7），合并需要语义判断（确定性查重只给证据）。
//
// 与 lessons.ts 的分工：lessons 提炼「这次失败该学什么」（写入侧），本 pass 整理「库里面
// 已经有什么」（维护侧）。两个消费者、两种生命周期，不合并。
import { tokensOf } from "../map/retrieve.js";
import { decayStrength, shouldDormant, WAKE_STRENGTH, type MemoryStat } from "./strength.js";
import { listTopics, readStats, readTopicBody, repairMemoryIndex, updateStats, type MemoryIOOptions, type MemoryUnrepaired, type TopicEntry } from "./store.js";
import { anonymousMemoryPrincipal, memoryScopesOf, type MemoryPrincipal } from "./principal.js";
import { scopeAllowed } from "./scope.js";

export interface DuplicatePair {
  a: string;
  b: string;
  /** 词集 Jaccard 相似度 0..1。 */
  score: number;
}

export interface ConsolidationReport {
  dir: string;
  topics: number;
  /** 这次跑完强度账里一共多少条（含新建账）。 */
  tracked: number;
  /** 强度有下降的条数（「衰减了多少」的读数面，具体值在账本里）。 */
  decayed: number;
  /** 本次新标休眠的 topic（已休眠的不重复计）。 */
  dormantMarked: string[];
  /** 检出的疑似重复对（同 type、词集 Jaccard ≥ 阈值；条数有界）。 */
  duplicates: DuplicatePair[];
  /** 崩溃残迹确定性修复（第 1393 页台账第 3 条）：本次实际删掉的幽灵索引行（字典序）。同次修复内与补行同一次索引重写完成。 */
  ghostIndexRemoved?: string[];
  /** 本次实际补上索引行的孤儿正文（字典序）。 */
  orphanIndexed?: string[];
  /** 没修的残迹点名（索引超硬上限放弃整段、或不合规名不碰）：topic + 哪支（ghostIndex/orphanBody） + 为什么。 */
  unrepaired?: MemoryUnrepaired[];
}

/** 词集 Jaccard 的入选阈值。0.6 = 六成词面重合：同一件事两次独立沉淀的常见形状；
 *  低于它的大多是「同域不同事」，自动并是乱并。 */
export const DUPLICATE_JACCARD_MIN = 0.6;
/** 查重报告条数上限（O(n²) 全对比较的**输出**必须有界；n ≤ 200 也只报最像的 5 对）。 */
export const DUPLICATE_PAIRS_MAX = 5;
/** 参与查重的正文字节帽：超大正文（写入侧失控的信号）不进比较——两份 100KB 的「重复」
 *  该由用户在面板里看，不该塞进指令。 */
const DUP_BODY_MAX_BYTES = 16 * 1024;
/** 陈账超过现存 topic 数这个倍数时，即使强度没变化也落一次盘清账（有界那一条的落点）。 */
const STATS_ENTRIES_FACTOR = 2;

/** 极性词：同一骨架上的「必须」与「禁止」是两条相反的决议，不能被查重报成可合并重复。
 *  长词在前（「不是必须」先于「必须」），否则前缀会被短词吃掉。 */
const POLARITY_RE = /不是必须|并非必须|不需要|必须|禁止|不得|不能|不要|无需|无须|不可|不允许|不准|\b(?:must\s+not|must|not|never|no|false)\b/giu;
type Polarity = "affirmative" | "negative";

/** 把正文拆成「去掉极性词的子句骨架 → 该骨架在本文件里出现过的极性」。
 *  只默认单极性子句：一个子句里出现多个极性词时，它到底肯定还是否定靠规则判不了，跳过。 */
function polarityClauses(text: string): Map<string, Set<Polarity>> {
  const out = new Map<string, Set<Polarity>>();
  for (const clause of text.split(/[，,。；;！？!?\n]+|并且|而且|同时|且|以及|\band\b|\bwhile\b/giu)) {
    const matches = [...clause.matchAll(POLARITY_RE)];
    if (matches.length !== 1) continue;
    const match = matches[0]!;
    const marker = match[0].toLowerCase().replace(/\s+/gu, " ");
    const skeleton = (clause.slice(0, match.index) + clause.slice(match.index + match[0].length))
      .toLowerCase().replace(/\s+/gu, "");
    if (skeleton === "") continue;
    const polarity: Polarity = marker === "必须" || marker === "must" ? "affirmative" : "negative";
    const seen = out.get(skeleton) ?? new Set<Polarity>();
    seen.add(polarity);
    out.set(skeleton, seen);
  }
  return out;
}

/** 两份正文对同一骨架给出相反且互不包含的极性 ⇒ 矛盾，不得报为可合并重复。
 *  互不包含（双方各有对方没有的极性）而非「一有一无」：同一文件自己就两种都写了时，
 *  它本身已经是歧义的，不靠这一条来判。 */
function contradictoryPolarity(
  left: Map<string, Set<Polarity>>,
  right: Map<string, Set<Polarity>>,
): boolean {
  for (const [skeleton, leftPolarities] of left) {
    const rightPolarities = right.get(skeleton);
    if (rightPolarities === undefined) continue;
    if ([...leftPolarities].some((p) => !rightPolarities.has(p)) &&
      [...rightPolarities].some((p) => !leftPolarities.has(p))) return true;
  }
  return false;
}

/** 会话结束的确定性整理（对**一个**记忆目录跑；项目层与全局层各跑一次）。
 *  写面两格、判卷分开钉（新契约，2026-12-11 起）：memory-stats.json 照写；topic 正文**一字节不碰**
 *  （判卷 canary 钉这条：健康目录下正文逐字不变）；MEMORY.md 只在崩溃残迹确定性修复时动——
 *  删幽灵行/补孤儿行是修「索引地图」（正文领土不碰、不删孤儿正文），在 dir 写锁内一次重写完成，
 *  无残迹时索引一字节不动（健康 canary 的索引行断言由此仍成立）。注入面只告警不改盘的裁决不变。
 *  强度整理整段在 dir 锁里（`updateStats`）：与命中落账（inject 侧 flush）并发时不丢更新。
 *  失败语义：listTopics/锁内 IO 失败 → 抛给调用方（distill 侧 emit 留痕）；账本损坏由
 *  readStats 内部按空账告警继续——强度模型挂了不等于整理挂了。 */
export async function consolidateMemoryDir(opts: {
  dir: string;
  nowISO: string;
  onCorrupt?: (reason: string) => void;
  io?: MemoryIOOptions;
}): Promise<ConsolidationReport> {
  const topics = await listTopics(opts.dir, opts.io);
  // 查重在锁外跑：只读 topic 正文与一份可能略旧的账（休眠过滤用），不与强度账竞争。
  // 旧账最坏后果：把一条即将休眠的条目也算进比较，多报一对——查重是「递条子」不是判决，可容。
  const staleStats = await readStats(opts.dir, opts.onCorrupt ?? opts.io?.onCorrupt, opts.io);
  const duplicates = await detectDuplicates(opts.dir, topics, staleStats, opts.io);

  // 崩溃残迹确定性修复（store 层入口自带两层锁）：在强度整理之外的一段，只改索引地图、
  // 正文不碰；超限放弃整段时名字经 unrepaired 点名，不静默。
  const repair = await repairMemoryIndex(opts.dir, opts.io);

  return await updateStats(opts.dir, async (stats) => {
    const next: Record<string, MemoryStat> = {};
    let decayed = 0;
    const dormantMarked: string[] = [];
    for (const t of topics) {
      const prev = stats[t.topic];
      if (prev === undefined) {
        // 新建账：强度 1（「刚写入」），锚点取 topic 自己的 modified——modified 缺失（手写文件）
        // 用 nowISO（衰减从今天起算，不从盘古开天算）。
        next[t.topic] = { topic: t.topic, hits: 0, lastRetrieved: t.modified || opts.nowISO, strength: 1 };
        continue;
      }
      // **重写/追加过的 topic 必须醒**：writeTopic/appendTopic 会刷新索引行的 modified，
      // 而统计账的锚点仍是旧 lastRetrieved——只按旧锚衰减，一条被重新写入的休眠条目
      // 会永远停在 dormant（40% 真实库条目处于这种"新内容仍不可召回"的状态）。
      // 语义：modified 新于检索锚 = 有新证据写进来 ⇒ 锚推到 modified、强度至少回到唤醒值、清休眠。
      const modifiedNewer = t.modified !== "" && prev.lastRetrieved !== "" && t.modified > prev.lastRetrieved;
      const anchor = modifiedNewer ? t.modified : prev.lastRetrieved;
      const baseStrength = modifiedNewer ? Math.max(prev.strength, WAKE_STRENGTH) : prev.strength;
      const strength = decayStrength(baseStrength, anchor, opts.nowISO);
      if (strength < baseStrength) decayed += 1;
      // 休眠判定必须喂锚点原账 prev（量纲：lastRetrieved 那刻的强度），让 shouldDormant 内部按同一锚点衰减恰好一次。
      // 上面已算好的 strength 是衰减到 now 的当前值，只供 decayed 计数；再喂回去会二次衰减、提前误判休眠。
      // 非 modifiedNewer 时 anchor === prev.lastRetrieved，两个锚点一致——这正是传 prev 原值的成立条件。
      const dormant = modifiedNewer ? false : (prev.dormant === true || shouldDormant(prev, opts.nowISO));
      if (dormant && prev.dormant !== true) dormantMarked.push(t.topic);
      // 不把衰减值写回：`strength` 的契约是「lastRetrieved 那一刻的强度」，读者
      // （retrieval / semantic / shouldDormant）每次按锚点惰性衰减。写回等于把同一段
      // 天数在账上算两遍——连续巩固 N 次就是 N 倍半衰期（实测同锚点 5 次 0.437→0.085），
      // 而休眠判定又按同一锚点再算一次，账本与名次一起失真。
      next[t.topic] = { topic: t.topic, hits: prev.hits, lastRetrieved: anchor, strength: baseStrength, ...(dormant ? { dormant: true } : {}) };
    }
    // 本会话刚被 RECALL 唤醒的条目可能还带 dormant 标记（落账在 flush，先于本 pass 跑完）：
    // 它有更新的 lastRetrieved，shouldDormant 不会再度判休，上面的分支已按非休眠落账。
    const report: ConsolidationReport = {
      dir: opts.dir,
      topics: topics.length,
      tracked: Object.keys(next).length,
      decayed,
      dormantMarked,
      duplicates,
      ghostIndexRemoved: repair.ghostIndexRemoved,
      orphanIndexed: repair.orphanIndexed,
      unrepaired: repair.unrepaired,
    };
    // 账本只在有变化（或陈账该清）时写——纯读会话不该每次都 touch 盘。
    // 陈账清理是形状保证而不是一条独立逻辑：next 只装现存 topic，已删 topic 的旧账天然不进新账。
    const stale = Object.keys(stats).length > Object.keys(next).length * STATS_ENTRIES_FACTOR;
    const wrote = changed(stats, next) || stale;
    return { value: report, next: wrote ? next : null };
  }, opts.io);
}

/** 查重（纯读）：**同 type**、双方按旧账未休眠、词集 Jaccard ≥ 阈值；按相似度降序取前 K 对。
 *  同 type 是硬条件：同一段事实沉淀成 project 与 reference 是**两种记忆**，不是重复
 *  （类型本身就是写入时的用途标注，跨 type 合并会把用途抹掉）。 */
async function detectDuplicates(dir: string, topics: TopicEntry[], stats: Record<string, MemoryStat>, io?: MemoryIOOptions): Promise<DuplicatePair[]> {
  const bodies = new Map<string, { type: string; tokens: Set<string>; polarity: Map<string, Set<Polarity>> }>();
  for (const t of topics) {
    if (t.type === "unknown" || t.bytes > DUP_BODY_MAX_BYTES) continue;
    if (stats[t.topic]?.dormant === true) continue;
    const raw = await readTopicBody(dir, t.topic, io);
    if (raw === null) continue;
    bodies.set(t.topic, { type: t.type, tokens: new Set(tokensOf(t.topic + " " + raw)), polarity: polarityClauses(raw) });
  }
  const names = [...bodies.keys()].sort();
  const pairs: DuplicatePair[] = [];
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const a = names[i]!;
      const b = names[j]!;
      const ta = bodies.get(a)!;
      const tb = bodies.get(b)!;
      if (ta.type !== tb.type || contradictoryPolarity(ta.polarity, tb.polarity)) continue;
      let inter = 0;
      for (const tok of ta.tokens) if (tb.tokens.has(tok)) inter += 1;
      const union = ta.tokens.size + tb.tokens.size - inter;
      if (union === 0) continue;
      const score = inter / union;
      if (score >= DUPLICATE_JACCARD_MIN) pairs.push({ a, b, score });
    }
  }
  pairs.sort((x, y) => y.score - x.score || (x.a + x.b < y.a + y.b ? -1 : 1));
  return pairs.slice(0, DUPLICATE_PAIRS_MAX);
}

/** 查重报告 → 沉淀指令里的「合并条子」（无重复 → 空串，指令逐字不变）。
 *  合并动作**只指给 remember op=replace**：走原审批/免批分层，不新增写入口；
 *  条子只报证据（哪两层哪两题、相似度），不替模型下「必删」的结论。 */
export function consolidationDigest(
  reports: readonly { scope: "project" | "global" | "member"; report: ConsolidationReport }[],
  principal: MemoryPrincipal = anonymousMemoryPrincipal("session"),
): string {
  const scopes = memoryScopesOf(principal);
  const writableScopes = [
    ...(scopeAllowed("project", scopes) ? ["project"] : []),
    ...(scopeAllowed("team", scopes) ? ["global"] : []),
    ...(principal.kind === "member" && scopeAllowed("member", scopes) ? ["member"] : []),
  ];
  const lines: string[] = [];
  for (const { scope, report } of reports) {
    const allowed = scope === "project"
      ? scopeAllowed("project", scopes)
      : scope === "global"
        ? scopeAllowed("team", scopes)
        : principal.kind === "member" && scopeAllowed("member", scopes);
    if (!allowed) continue;
    for (const d of report.duplicates) {
      const label = scope === "project" ? "项目层" : scope === "global" ? "全局层" : "成员私有层";
      lines.push("- [" + label + "] " + d.a + " ↔ " + d.b + "（词面相似度 " + d.score.toFixed(2) + "）");
    }
  }
  if (lines.length === 0) return "";
  const guidance = "scope 只能取以下可写作用域 " + writableScopes.join("|");
  return "[巩固报告·疑似重复主题] 以下条目词面高度重合，像是同一件事沉淀了两次：\n" + lines.join("\n") +
    "\n若你确认它们是同一件事：用 remember 的 op=replace（" + guidance + "）把旧主题改写成合并后的内容（仍走既定审批分层），" +
    "不要新建第三个重复主题；不确定就保持现状并说明。";
}

function changed(before: Record<string, MemoryStat>, after: Record<string, MemoryStat>): boolean {
  const ak = Object.keys(after);
  if (Object.keys(before).length !== ak.length) return true;
  for (const k of ak) {
    const b = before[k];
    const a = after[k];
    if (b === undefined) return true;
    if (b.hits !== a.hits || b.lastRetrieved !== a.lastRetrieved || b.strength !== a.strength || (b.dormant === true) !== (a.dormant === true)) return true;
  }
  return false;
}
