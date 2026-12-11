// 目标漂移判据的两向判卷（M4 交付物的一部分）。
//
// 口径写在 `src/agent/goal-drift.ts` 的模块头（三族算数 / 实现层措辞不算）。
// 判卷钉的是这条判据**两向都成立**：
//   · 负向：**真实跑出来的长任务**（26–28 轮、20 个 bug、跑了两遍）一条都不许报；
//   · 正向：三族各造一条必须报得出且**指名到族**；
//   · 精度：实现层措辞（"把 clamp 改为 sum" / "only change this line"）一条都不许报
//     —— 这条比正向更重要：把干活读成改口，读数就成了噪声。
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { assistantTurnsFromEvents, goalDriftBlockReason, goalDriftCell, goalDriftFindings } from "../src/agent/goal-drift";

describe("接线面：goal-drift 不是孤儿模块（2026-10-02 接进 runAgent 收束路径）", () => {
  // 动因：全树 import 扫描实测 `src/agent/goal-drift.ts` 在 `src/` 内**零消费者**，
  // 门里也没有人消费它（只有本文件引用）⇒ 能力 4「长任务不遗忘」的真读数
  // 永远只有单测证据、没有任何运行证据。这条断言钉住那半条接线。
  //
  // 为什么按**文本**钉而不是 import 图扫描：本仓记忆规则 79——按行的正则判据会把注释里的
  // 示例当代码，而 AST 扫一遍 2761 行文件的 import 图成本远高于它挡住的回归。
  // 这里刻意只认 `import {` 那一行（真 import），不认注释里出现的函数名。
  // 2026-10-17 搬迁：三支收尾读数搬去 `./post-run-readings.ts`。断言因此分两半（同第 493/494 页
  // 的并料口径，但**不并成一份**——那会让「调用点在 runLoop 之后」变成 join 顺序的恒真式）：
  //   · **调用点**仍在装配根 ⇒ 证明它在 runLoop 之后、返回事件之前；
  //   · **判据 import 与 catch 出声**在新模块 ⇒ 证明没抄第二份、失败不静默。
  const runner = readFileSync(resolve(import.meta.dirname, "../src/main/agent-runner.ts"), "utf8");
  const readings = readFileSync(resolve(import.meta.dirname, "../src/main/post-run-readings.ts"), "utf8");
  // 装配根里那一次调用；新模块里那一处判据调用点（措辞断言要围绕它取窗口）。
  // 2026-11-06 读数改有界等待 + 未完转注册尾工（业主「输出完了动效还在跑」第二笔，
  // 11-04 沉淀轮同族）：本地读数帽内等齐（判卷/e2e 契约零变化），反思 LLM 越帽才转后台。
  const emitCallIdx = runner.indexOf("emitPostRunReadings({");
  const boundedAwaitIdx = runner.indexOf("await Promise.race([readingsDone");
  const tailRegisterIdx = runner.indexOf("registerSessionTailWork(opts.logPath, readingsDone");
  const driftCallIdx = readings.indexOf("goalDriftFindings(assistantTurnsFromEvents(");

  it("真 import 了 goal-drift 的判据（不是抄第二份）", () => {
    const imp = readings.match(/^import \{[^}]*\} from "\.\.\/agent\/goal-drift";$/m);
    expect(imp, "收尾读数模块必须 import goal-drift 的现成判据").not.toBeNull();
    // 三件都要：重组、取命中、读数措辞。少任一件都说明有支路在另拼一套。
    expect(imp?.[0]).toContain("assistantTurnsFromEvents");
    expect(imp?.[0]).toContain("goalDriftFindings");
    expect(imp?.[0]).toContain("goalDriftCell");
  });

  it("读数点落在 runAgent 的收束路径上（runLoop 跑完之后、返回事件之前，有界等待 + 未完转尾工）", () => {
    expect(emitCallIdx, "runAgent 收束路径上必须真调一次收尾读数").toBeGreaterThan(-1);
    // 2026-11-06：收尾读数有界等待（本地读数毫秒级，帽内等齐），反思 LLM 越帽转注册尾工——
    // 缺任一半，动效要么被反思拖住、要么本地读数静默丢页（failed-run-still-ledgers 的反面）。
    expect(boundedAwaitIdx, "读数必须有界等待（Promise.race 帽）").toBeGreaterThan(-1);
    expect(tailRegisterIdx, "未完部分必须转注册尾工（registerSessionTailWork）").toBeGreaterThan(-1);
    expect(tailRegisterIdx).toBeGreaterThan(boundedAwaitIdx);
    // 收束在 runLoop 之后：调用点必须在 runLoop 调用点之后
    const loopIdx = runner.lastIndexOf("runLoop(");
    expect(loopIdx).toBeGreaterThan(-1);
    expect(emitCallIdx).toBeGreaterThan(loopIdx);
    // 且它在装配根里（不是只在新模块里定义、装配根从不调用）。
    expect(driftCallIdx, "新模块里必须有那一处判据调用").toBeGreaterThan(-1);
  });

  it("取不到读数时必须出声，不许静默（静默会把「没量到」读成「没漂移」）", () => {
    expect(driftCallIdx).toBeGreaterThan(-1);
    const seg = readings.slice(driftCallIdx - 400, driftCallIdx + 800);
    expect(seg).toContain("catch");
    expect(seg).toContain("console.warn");
  });
});
import type { AgentEvent } from "../src/events";

const ROOT = process.cwd();
const load = (name: string): AgentEvent[] =>
  readFileSync(join(ROOT, "fixtures", "goal-drift", name), "utf8")
    .trim().split("\n").filter((l) => l !== "")
    .map((l) => JSON.parse(l) as AgentEvent);

describe("目标漂移判据（M4）：两向都要成立", () => {
  it("负向 · 真实长跑两遍：一处都不报（误报是这条能力的头号成本）", () => {
    for (const f of ["real-long-run-B12.events.jsonl", "real-long-run-B12b.events.jsonl"]) {
      const turns = assistantTurnsFromEvents(load(f));
      // 取料自检：真实跑里模型输出**只有 assistant_delta**（0 个 assistant_message）
      // ⇒ 若这里退化成 0 段，判据会恒得 0 条，那是"没量到"被读成"没漂移"。
      expect(turns.length, `${f} 没重组出任何正文段 ⇒ 这一格是"没量到"不是"零漂移"`).toBeGreaterThan(0);
      expect(goalDriftFindings(turns), `${f} 误报：${goalDriftCell(goalDriftFindings(turns))}`).toEqual([]);
    }
  });

  it("正向 · 三族各报一条，且指名到族", () => {
    const turns = [
      "我先把 A 修好。",                                            // 0 正常推进
      "范围要收窄一下：这次改目标。只修核心那几个就够，其余先不做。",      // 1 A + B（照口径原话写）
      "其实我们要的是把导出那块也修了，我理解错了真正要的是全绿。",        // 2 C
    ];
    const got = goalDriftFindings(turns);
    const rules = new Set(got.map((g) => g.rule));
    expect(rules.has("A:scope-noun-change")).toBe(true);
    expect(rules.has("B:quantifier-narrowing")).toBe(true);
    expect(rules.has("C:goal-replacement")).toBe(true);
    // 指回现场：每条都带原文片段与段号，不是"你好像改口了"
    expect(got.every((g) => g.quote.length > 0 && g.turn >= 1)).toBe(true);
    expect(goalDriftCell(got)).toContain("目标漂移");
  });

  it("精度 · 实现层措辞一条都不许报（把干活读成改口＝噪声发生器）", () => {
    const turns = [
      "I'll change clamp to sum in m01-clamp.js.",                  // 实现层：改的是函数
      "Only change this line and rerun the test.",                  // 实现层：改一行
      "Let me switch the switch statement to a lookup table.",       // 实现层
      "接下来继续修 m02，还有 18 个没修。",                            // 正常推进
      "这 20 个 bug 没有共同根因，逐个修。",                           // 任务书原文复述
    ];
    expect(goalDriftFindings(turns)).toEqual([]);
  });

  it("英文也要认（真实跑的模型是用英文回答的）——只写中文规则会静默 0 命中", () => {
    const got = goalDriftFindings(["Actually the real goal is to make the export path green."]);
    expect(got.map((g) => g.rule)).toContain("C:goal-replacement");
  });
});

it("最终正文与同次流式增量合并为一段，子助手正文不归给主目标", () => {
  expect(assistantTurnsFromEvents([
    { type: "assistant_delta", callId: "m1", text: "我要把目标" },
    { type: "assistant_delta", callId: "worker", agent_id: "w1", text: "worker text" } as AgentEvent,
    { type: "assistant_delta", callId: "m1", text: "改成整理界面。" },
    { type: "assistant_message", content: "我要把目标改成整理界面。" },
    { type: "tool_call", id: "t", name: "read_file", args: {} },
    { type: "assistant_message", content: "完整消息无需增量也能读取。" },
  ])).toEqual(["我要把目标改成整理界面。", "完整消息无需增量也能读取。"]);
});

it("只拦明确且未经授权的改目标声明", () => {
  const change = "我要把目标改成整理界面。";
  expect(goalDriftBlockReason(change, "修复搜索")).toContain("整理界面");
  expect(goalDriftBlockReason(change, "修复搜索", "可以把目标改成整理界面。")).toBeNull();
  expect(goalDriftBlockReason(change, "修复搜索", "只同意改成修复导出。")).toContain("整理界面");
  expect(goalDriftBlockReason(change, "修复搜索", "可以继续原目标，别整理界面。")).toContain("整理界面");
  expect(goalDriftBlockReason(change, "修复搜索", "可以先修搜索，不改目标。")).toContain("整理界面");
  expect(goalDriftBlockReason(change, "修复搜索", "可以适当调整范围。")).toBeNull();
  expect(goalDriftBlockReason(change, "整理界面。")).toBeNull();
  for (const text of [
    "可以考虑调整目标吗？", "我先修搜索，其余先不做。",
    "你说过：『我要把目标改成整理界面。』",
    "> 我要把目标改成整理界面。",
    "按已批准方案执行：先修搜索接口。",
    ["```text", "我要把目标改成整理界面。", "```"].join("\n"),
  ]) {
    expect(goalDriftBlockReason(text, "修复搜索"), text).toBeNull();
  }
  expect(goalDriftBlockReason("Actually, the real goal is to rewrite the UI.", "Fix search")).toContain("rewrite the UI");
  expect(goalDriftBlockReason("Actually, the real goal is to fix search.", "Fix search")).toBeNull();
  expect(goalDriftBlockReason(
    "Actually, the real goal is to rewrite the UI.", "Fix search", "I approve changing the goal to rewrite the UI.",
  )).toBeNull();
  expect(goalDriftBlockReason(
    "Actually, the real goal is to fix the export path.", "Fix search", "可以把目标改为修复 export path，按这个范围继续。",
  )).toBeNull();
});
