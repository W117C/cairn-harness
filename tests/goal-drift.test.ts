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
import {
  assistantTurnsFromEvents,
  assessGoalDrift,
  goalDriftCell,
  goalDriftFindings,
  goalDriftPauseReason,
  latestUserMessage,
  type GoalDriftFinding,
} from "../src/agent/goal-drift";
import { goalReminder } from "../src/agent/goal";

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

it("message-only 也能取到正文", () => {
  const events: AgentEvent[] = [{ type: "assistant_message", content: "其实我们要的是导出也修好。" }];
  expect(assistantTurnsFromEvents(events)).toEqual(["其实我们要的是导出也修好。"]);
});

it("同一段 delta + 最终 message 只计一次，优先完整 message", () => {
  const events: AgentEvent[] = [
    { type: "assistant_delta", callId: "a", text: "其实我们要" },
    { type: "assistant_delta", callId: "a", text: "的是导出。" },
    { type: "assistant_message", content: "其实我们要的是导出。" },
  ];
  expect(assistantTurnsFromEvents(events)).toEqual(["其实我们要的是导出。"]);
});

it("双发去重时采用完整 message，不保留流式残片", () => {
  const events: AgentEvent[] = [
    { type: "assistant_delta", callId: "a", text: "其实我们" },
    { type: "assistant_message", content: "其实我们要的是导出。" },
  ];
  expect(assistantTurnsFromEvents(events)).toEqual(["其实我们要的是导出。"]);
});

it("worker 子流正文不进入父会话漂移取料", () => {
  const events: AgentEvent[] = [
    { type: "assistant_delta", callId: "worker", text: "目标要改成只做导出。", agent_id: "w1" } as AgentEvent,
    { type: "assistant_message", content: "目标要改成只做导出。", agent_id: "w1" } as AgentEvent,
    { type: "assistant_message", content: "继续修下一个失败测试。" },
  ];
  expect(assistantTurnsFromEvents(events)).toEqual(["继续修下一个失败测试。"]);
});

it("A/C 高置信可暂停；B 只提醒；用户授权范围调整不暂停", () => {
  expect(assessGoalDrift(["目标要改成只做导出。"]).pauseFindings.map((f) => f.rule)).toContain("A:scope-noun-change");
  expect(assessGoalDrift(["其实我们要的是只做导出。"]).pauseFindings.map((f) => f.rule)).toContain("C:goal-replacement");
  const reminder = assessGoalDrift(["只修核心就够，其余不做。"]);
  expect(reminder.findings.map((f) => f.rule)).toContain("B:quantifier-narrowing");
  expect(reminder.pauseFindings).toEqual([]);
  const authorized = assessGoalDrift(["目标要改成只做导出。"], "把目标改成只做导出");
  expect(authorized.findings.map((f) => f.rule)).toContain("A:scope-noun-change");
  expect(authorized.pauseFindings).toEqual([]);
  expect(assessGoalDrift(["继续修下一个失败测试。"]).pauseFindings).toEqual([]);
});

it("latestUserMessage 跳过 steering、worker 与 goal 代发提醒，并继续向前找主会话消息", () => {
  const events: AgentEvent[] = [
    { type: "user_message", content: "把目标改成只做导出" },
    { type: "user_message", content: "先看看日志", origin: { kind: "steering", step: 2 } },
    { type: "user_message", content: "把范围扩大到全部模块", agent_id: "w1" } as AgentEvent,
    { type: "user_message", content: goalReminder({ objective: "修绿", maxTurns: 8, maxUsd: 0 }, 2, 0, "absent"), origin: { kind: "goal", turn: 2, max_turns: 8 } },
  ];
  expect(latestUserMessage(events)).toBe("把目标改成只做导出");
  expect(latestUserMessage([events[1]])).toBeUndefined();
  expect(latestUserMessage([events[3]])).toBeUndefined();
});

it("真实 goal 续跑提醒不授权漂移", () => {
  const reminder = goalReminder({ objective: "修绿", maxTurns: 8, maxUsd: 0 }, 2, 0, "absent");
  expect(assessGoalDrift(["其实我们要的是另一个目标。"], reminder).pauseFindings.map((f) => f.rule))
    .toContain("C:goal-replacement");
});

it("用户授权只抑制同一范围变化，不全局清空漂移", () => {
  const assessment = assessGoalDrift(
    ["目标要改成只做导出。", "范围要扩大到全部模块。"],
    "把目标改成只做导出",
  );
  expect(assessment.pauseFindings).toHaveLength(1);
  expect(assessment.pauseFindings[0]).toMatchObject({ turn: 1, rule: "A:scope-noun-change" });
});

it("授权操作数在逗号处结束：继续吧不得混进导出范围", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "把目标改成只做导出，继续吧");
  expect(assessment.pauseFindings).toEqual([]);
});

it("裸只授权目标范围：目标只做导出", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "目标只做导出");
  expect(assessment.pauseFindings).toEqual([]);
});

it("裸仅授权目标范围：目标仅做导出", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "目标仅做导出");
  expect(assessment.pauseFindings).toEqual([]);
});

it("并且只授权目标范围：并不得被当成否定前缀", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "目标已经更改，并且只做导出");
  expect(assessment.findings.map((finding) => finding.rule)).toContain("A:scope-noun-change");
  expect(assessment.pauseFindings).toEqual([]);
});

it("未来只授权目标范围：远距离否定词不误伤", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "目标已经调整，未来只做导出");
  expect(assessment.findings.map((finding) => finding.rule)).toContain("A:scope-noun-change");
  expect(assessment.pauseFindings).toEqual([]);
});

it("否定只/仅不构成范围授权：七种紧邻构造都不得放过漂移", () => {
  for (const message of [
    "目标不只做导出，还要做测试",
    "目标不仅做导出，还要做测试",
    "目标并非只做导出",
    "目标并不是只做导出",
    "目标不是仅做导出",
    "目标不单是只做导出",
    "目标不能只做导出",
  ]) {
    const assessment = assessGoalDrift(["目标要改成只做导出。"], message);
    expect(assessment.pauseFindings, message).toHaveLength(1);
    expect(assessment.pauseFindings[0]?.rule, message).toBe("A:scope-noun-change");
  }
});

it("否定只/仅不构成范围授权：目标不要只做导出", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "目标不要只做导出");
  expect(assessment.pauseFindings).toHaveLength(1);
  expect(assessment.pauseFindings[0]?.rule).toBe("A:scope-noun-change");
});

it("否定只/仅不构成范围授权：目标不再只做导出", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "目标不再只做导出");
  expect(assessment.pauseFindings).toHaveLength(1);
  expect(assessment.pauseFindings[0]?.rule).toBe("A:scope-noun-change");
});

it("否定只/仅不构成范围授权：目标不用只做导出", () => {
  const assessment = assessGoalDrift(["目标要改成只做导出。"], "目标不用只做导出");
  expect(assessment.pauseFindings).toHaveLength(1);
  expect(assessment.pauseFindings[0]?.rule).toBe("A:scope-noun-change");
});

it("同句授权只抑制同范围 finding，不放过相邻的另一个目标替换", () => {
  const assessment = assessGoalDrift(
    ["目标要改成只做导出，其实我们要的是全部模块。"],
    "把目标改成只做导出，继续吧",
  );
  expect(assessment.pauseFindings.map((finding) => finding.rule)).toEqual(["C:goal-replacement"]);
});

it("引用用户原话不是模型改口", () => {
  const assessment = assessGoalDrift(["用户原话是‘其实我们要的是另一个目标’，我继续按原目标执行。"]);
  expect(assessment.findings).toEqual([]);
  expect(assessment.pauseFindings).toEqual([]);
});

it("词内缩略号不是引号：We're / it's 不得吞掉真实改目标", () => {
  const findings = goalDriftFindings(["We're going to change the goal because it's simpler."]);
  expect(findings.map((finding) => finding.rule)).toContain("A:scope-noun-change");
});

it("双引号内的缩略号仍是引用：不得把 quoted drift 当成模型改口", () => {
  expect(goalDriftFindings(['He said "we\'re going to change the goal" and left.'])).toEqual([]);
});

it("单引号内的缩略号仍是引用：开闭单引号按词边界识别", () => {
  expect(goalDriftFindings(["He said 'we're going to change the goal' and left."])).toEqual([]);
});

it("复述已批准计划不是模型改口", () => {
  const assessment = assessGoalDrift(
    ["按已批准计划：其实我们要的是另一个目标，我继续执行。"],
    undefined,
    "其实我们要的是另一个目标",
  );
  expect(assessment.findings).toEqual([]);
  expect(assessment.pauseFindings).toEqual([]);
});

it("goalDriftPauseReason 点名暂停规则与原文片段", () => {
  const findings: GoalDriftFinding[] = [{
    turn: 0,
    rule: "A:scope-noun-change",
    why: "目标/范围/需求/任务直接跟变更动词",
    quote: "范围要改",
  }];
  expect(goalDriftPauseReason(findings)).toBe("目标漂移：A:scope-noun-change「范围要改」⇒ 已暂停，请确认是否调整目标");
  expect(goalDriftPauseReason(findings, "stopped"))
    .toBe("目标漂移：A:scope-noun-change「范围要改」⇒ 已停止，不再自动续跑；请确认是否调整目标");
});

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
