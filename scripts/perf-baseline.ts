#!/usr/bin/env node
// 性能基线：固定工作负载 + N 次取中位。不是门禁（时序门在共享机器上会假红），
// 是「改之前/改之后同口径」的尺。用法：
//   node --import tsx scripts/perf-baseline.ts [--runs=7] [--events=2000] [--json=out.json]
//
// 量什么（都是生产热路径，不是合成玩具）：
//   replay            全量读盘 + 逐行 JSON.parse（会话打开、审计、压缩入口）
//   replayIncremental 冷启动（首访整份解析）与热路径（只读追加段）
//   projectContext    事件流 → 模型消息（每轮请求前都要做）
//   projectIncremental 复用折叠器逐事件 push + 每步 finalize（loop 的目标形态）
//   listSessions      会话列表（桌面首屏）
//   perTurn           会话长到全部事件后，下一轮请求前要付的装配成本（session-provider 每轮路径）
//
// 纪律：单跑抖动可达 1.6×（见 perf-summarize.ts 头），所以只报区间与中位；
// 不拿单点对单点宣称倍数。
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import type { AgentEvent } from "../src/events";
import { replay, replayIncremental } from "../src/events/log";
import { createContextProjector, projectContext } from "../src/agent/context";
import { anchoredContextTokens, calibrateFactor, estimateContextTextTokens } from "../src/agent/compaction";
import { computePrune } from "../src/agent/prune";
import { planSurfaceBudget } from "../src/agent/model-surface";
import { imageTokensOfMessages, serializedRequestTokens } from "../src/agent/image-budget";
import { gateToolSpecs } from "../src/agent/session-provider";
import { listSessions } from "../src/main/sessions";

export interface Spread {
  min: number;
  median: number;
  max: number;
  spread: number;
}

/** 中位数（偶数取中间两数平均）。空数组抛错——不许把「没读数」算成 0。 */
export function spreadOf(values: readonly number[]): Spread {
  if (values.length === 0) throw new Error("没有读数");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  const min = sorted[0]!;
  const max = sorted[sorted.length - 1]!;
  return { min, median, max, spread: min === 0 ? Number.POSITIVE_INFINITY : max / min };
}

/** 造一份形状真实的会话：一条 user → (assistant 正文 + tool_call → tool_result) × N。
 *
 *  为什么只放**一条** user：一轮 run 内 loop 的 `seen` 只在开头落一条用户消息，其余都是
 *  模型/工具事件。每轮都插 user 会触发折叠器的 `user_message` 失效语义（契约锚点会动），
 *  量出来的就不是「同一轮内的增量」了。
 *
 *  工具结果带一段 192 字符的正文——`escapeControlTags` 的成本跟正文字符数走，
 *  只造 `{}` 会让投影看起来比生产便宜一个数量级。 */
export function syntheticEvents(turns: number): AgentEvent[] {
  const out: AgentEvent[] = [];
  const body = "0123456789abcdef".repeat(12); // 192 字符
  out.push({ type: "session_meta", id: "perf", created: "2026-01-01T00:00:00.000Z", cwd: "/tmp" } as AgentEvent);
  out.push({ type: "user_message", content: "把这批文件里的常量改成配置项" });
  for (let i = 0; i < turns; i++) {
    out.push({ type: "assistant_delta", callId: `c${String(i)}`, text: "我先看看。" });
    out.push({
      type: "tool_call",
      id: `c${String(i)}`,
      name: "read_file",
      args: { path: `src/file-${String(i)}.ts` },
    });
    out.push({ type: "tool_result", callId: `c${String(i)}`, ok: true, output: body });
    out.push({ type: "usage", inputTokens: 100, outputTokens: 20 });
  }
  return out;
}

export function toJsonl(events: readonly AgentEvent[]): string {
  return events.map((e) => JSON.stringify(e)).join("\n") + "\n";
}

async function timeIt(fn: () => Promise<unknown> | unknown, runs: number): Promise<Spread> {
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    await fn();
    samples.push(performance.now() - t0);
  }
  return spreadOf(samples);
}

/** 每轮装配：五项都在 session-provider 的一轮路径上，且都随事件数线性增长。
 *  量的是「会话已长到全部事件时，下一轮请求前要重做一遍」的那部分 CPU。 */
export interface PerTurnBaseline {
  estimateContext: Spread;
  calibrateFactor: Spread;
  computePrune: Spread;
  planSurface: Spread;
  finalGate: Spread;
  historyMessages: number;
  historyChars: number;
  toolSpecChars: number;
}

export interface PerfBaseline {
  runs: number;
  turns: number;
  events: number;
  replay: Spread;
  replayIncrementalCold: Spread;
  replayIncrementalWarm: Spread;
  projectContext: Spread;
  projectIncremental: Spread;
  listSessions: Spread;
  perTurn: PerTurnBaseline;
  /** 同一份事件流：每步全量重投影 vs 复用折叠器。ratio = full/incr 的中位比。 */
  projectionRatio: number;
  /** 增量路径的最终投影与全量路径逐字节相同。false 时 measure() 已抛错。 */
  equivalent: boolean;
}

export async function measure(opts: { runs: number; turns: number }): Promise<PerfBaseline> {
  const root = await mkdtemp(join(tmpdir(), "cairn-perf-"));
  try {
    const events = syntheticEvents(opts.turns);
    const jsonl = toJsonl(events);
    const sessionsDir = join(root, "sessions");
    await mkdir(sessionsDir, { recursive: true });
    // listSessions 的取料面：每个会话都有首行 session_meta 与真实正文。
    for (let i = 0; i < 20; i++) {
      await writeFile(join(sessionsDir, `s${String(i)}.jsonl`), jsonl, "utf8");
    }
    const logPath = join(root, "perf.jsonl");
    await writeFile(logPath, jsonl, "utf8");

    // 冷重放：每跑一份新文件（路径不同 ⇒ 无缓存可复用），避免把缓存当冷启动。
    let coldSeq = 0;
    const replaySpread = await timeIt(async () => {
      const p = join(root, `cold-${String(coldSeq++)}.jsonl`);
      await writeFile(p, jsonl, "utf8");
      await replay(p);
    }, opts.runs);

    let incColdSeq = 0;
    const incCold = await timeIt(async () => {
      const p = join(root, `inc-cold-${String(incColdSeq++)}.jsonl`);
      await writeFile(p, jsonl, "utf8");
      await replayIncremental(p);
    }, opts.runs);

    // 热路径：同一文件首访建缓存，此后只读追加段（这里没有追加 ⇒ 命中缓存即返回副本）。
    await replayIncremental(logPath);
    const incWarm = await timeIt(async () => { await replayIncremental(logPath); }, opts.runs);

    // 模拟一次 run 的 N 步：每步 = 一轮工具调用（delta → tool_call → tool_result → usage）。
    // 批次必须收在 flush 边界上（以 usage 收尾），否则 finalize 会把未收口的 delta 落进快照、
    // 下一次 push 又 flush 一遍 ⇒ 那是「批边界切在回合中间」的调用方违约，不是折叠器的语义
    // （同一条纪律见 tests/projection-invariant.test.ts 的 `completeBatch`）。
    const stepSize = 4;
    const steps = Math.floor((events.length - 2) / stepSize);
    const endOf = (step: number): number => 2 + step * stepSize;
    const digestOf = (msgs: unknown): number => JSON.stringify(msgs).length;
    const proj = await timeIt(() => {
      let last = 0;
      for (let step = 1; step <= steps; step++) {
        last = digestOf(projectContext(events.slice(0, endOf(step))));
      }
      return last;
    }, opts.runs);
    const incrementalRun = (): { msgs: number; digest: string } => {
      // 折叠器要求「同一份数组原地 append」（invalidation 按数组身份判）。
      const live: AgentEvent[] = events.slice(0, endOf(1));
      const projector = createContextProjector(live);
      let last: ReturnType<typeof projector.finalize> = projector.finalize();
      for (let step = 2; step <= steps; step++) {
        const end = endOf(step);
        for (let i = live.length; i < end; i++) live.push(events[i]!);
        if (projector.invalidation(live) !== null) {
          throw new Error("基准用例不该触发折叠器失效");
        }
        for (let i = projector.count; i < end; i++) projector.push(i);
        last = projector.finalize();
      }
      return { msgs: last.length, digest: JSON.stringify(last) };
    };
    const incr = await timeIt(() => { incrementalRun(); }, opts.runs);

    // 等价性：增量路径的最终投影必须与全量重投影逐字节相同，否则「快」没有意义。
    const history = projectContext(events);
    const fullFinal = JSON.stringify(history);
    const incrementalFinal = incrementalRun().digest;
    const equivalent = fullFinal === incrementalFinal;
    if (!equivalent) {
      throw new Error("projectIncremental 与 projectContext 的最终投影不一致：基准用例已失真");
    }

    const list = await timeIt(() => listSessions(sessionsDir), opts.runs);
    const specs = gateToolSpecs();
    const coreNames = new Set(specs.map((s) => s.function.name));
    const perTurn: PerTurnBaseline = {
      // 生产触发侧现在是锚点优先（有 usage 走实报，无锚点回落文本尺）。
      estimateContext: await timeIt(() => anchoredContextTokens(events) ?? estimateContextTextTokens(history, {}), opts.runs),
      calibrateFactor: await timeIt(() => calibrateFactor(events), opts.runs),
      computePrune: await timeIt(() => computePrune({ events }), opts.runs),
      planSurface: await timeIt(() => planSurfaceBudget({ specs, systemChars: 0, coreNames }), opts.runs),
      finalGate: await timeIt(() => serializedRequestTokens(history, specs) + imageTokensOfMessages(history), opts.runs),
      historyMessages: history.length,
      historyChars: fullFinal.length,
      toolSpecChars: JSON.stringify(specs).length,
    };
    return {
      runs: opts.runs,
      turns: opts.turns,
      events: events.length,
      replay: replaySpread,
      replayIncrementalCold: incCold,
      replayIncrementalWarm: incWarm,
      projectContext: proj,
      projectIncremental: incr,
      listSessions: list,
      perTurn,
      projectionRatio: proj.median / incr.median,
      equivalent,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function fmt(s: Spread): string {
  return `${s.min.toFixed(1)}–${s.max.toFixed(1)}（中位 ${s.median.toFixed(1)}，离散 ${s.spread.toFixed(2)}×）`;
}

function parseArgs(argv: readonly string[]): { runs: number; turns: number; json: string | null } {
  let runs = 7;
  let turns = 400;
  let json: string | null = null;
  for (const a of argv) {
    if (a.startsWith("--runs=")) runs = Math.max(2, Number(a.slice(7)) || 7);
    else if (a.startsWith("--events=")) turns = Math.max(1, Math.round((Number(a.slice(9)) || 2000) / 5));
    else if (a.startsWith("--json=")) json = a.slice(7);
  }
  return { runs, turns, json };
}

async function main(argv: readonly string[]): Promise<number> {
  const { runs, turns, json } = parseArgs(argv);
  const r = await measure({ runs, turns });
  console.log(`[perf-baseline] 事件 ${String(r.events)} 条｜每项 ${String(r.runs)} 跑取中位`);
  console.log(`  replay              ${fmt(r.replay)}`);
  console.log(`  replayIncremental 冷 ${fmt(r.replayIncrementalCold)}`);
  console.log(`  replayIncremental 热 ${fmt(r.replayIncrementalWarm)}`);
  console.log(`  projectContext      ${fmt(r.projectContext)}`);
  console.log(`  projectIncremental  ${fmt(r.projectIncremental)}`);
  console.log(`  listSessions(20)    ${fmt(r.listSessions)}`);
  console.log(`  投影比（全量/增量）  ${r.projectionRatio.toFixed(2)}×`);
  console.log(`  增量=全量逐字节     ${r.equivalent ? "是" : "否"}`);
  console.log(`  每轮装配（${String(r.perTurn.historyMessages)} 消息 / ${String(r.perTurn.historyChars)} 字符 / 工具表 ${String(r.perTurn.toolSpecChars)} 字符）：`);
  console.log(`    estimateContext       ${fmt(r.perTurn.estimateContext)}`);
  console.log(`    calibrateFactor       ${fmt(r.perTurn.calibrateFactor)}`);
  console.log(`    computePrune          ${fmt(r.perTurn.computePrune)}`);
  console.log(`    planSurfaceBudget     ${fmt(r.perTurn.planSurface)}`);
  console.log(`    finalGate             ${fmt(r.perTurn.finalGate)}`);
  if (json !== null) {
    await writeFile(json, JSON.stringify(r, null, 2) + "\n", "utf8");
    console.log(`  写入 ${json}`);
  }
  return 0;
}

if (import.meta.main === true) process.exit(await main(process.argv.slice(2)));
