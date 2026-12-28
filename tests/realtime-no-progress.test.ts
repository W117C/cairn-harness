import { describe, expect, it } from "vitest";
import {
  observeRealtimeProgress,
  resetRealtimeProgress,
  type RealtimeProgressObservation,
  type RealtimeProgressResult,
  type RealtimeProgressState,
} from "../src/agent/no-progress";

const observation = (
  name: string,
  output: unknown,
  args: Record<string, unknown> = {},
  ok = true,
): RealtimeProgressObservation => ({ name, args, output, ok });

const run = (
  observations: readonly RealtimeProgressObservation[],
  initialState = resetRealtimeProgress(),
): { state: RealtimeProgressState; results: RealtimeProgressResult[] } => {
  let state = initialState;
  const results: RealtimeProgressResult[] = [];
  for (const current of observations) {
    const update = observeRealtimeProgress(state, current);
    state = update.state;
    results.push(update.result);
  }
  return { state, results };
};

const alternating = (a: RealtimeProgressObservation, b: RealtimeProgressObservation, length: number) =>
  Array.from({ length }, (_, index) => (index % 2 === 0 ? a : b));

const hits = (results: readonly RealtimeProgressResult[]) =>
  results.filter((result) => result !== "silent");

describe("实时交替后缀判定", () => {
  it("同一次查找的两种返回值轮换，不是两个动作", () => {
    expect(hits(run(alternating(observation("grep", "x"), observation("grep", "y"), 6)).results)).toEqual([]);
  });

  it.each([
    ["ABACBCBC", []], // C 前面是 A，不是 B
    ["ABACBCBCB", [9]], // 第 4–9 步才是完整的 CBCBCB
    ["ABACACAC", [8]],
    ["ABABABABABABABAB", [6]],
  ] as const)("按实际相邻后缀判 %s", (sequence, expected) => {
    const steps = Array.from(sequence, (pattern) => observation("grep", "same", { pattern }));
    expect(run(steps).results.flatMap((r, i) => r === "silent" ? [] : [i + 1])).toEqual(expected);
  });

  it("超过 200 字的结果与长参数都要比较到末尾", () => {
    const prefix = "a".repeat(500);
    const args = { pattern: prefix };
    const a = observation("grep", prefix, args);
    const b = observation("read_file", "beta");
    for (const changed of [
      observation("grep", prefix + "x", args),
      observation("grep", prefix, { pattern: prefix + "x" }),
    ]) {
      expect(hits(run([a, b, a, b, changed, b]).results)).toEqual([]);
    }
  });

  it("非默认阈值仍按完整周期计数", () => {
    const steps = alternating(observation("grep", "x"), observation("glob", "y"), 9);
    const { results } = run(steps, resetRealtimeProgress(4));
    expect(results.flatMap((r, i) => r === "silent" ? [] : [i + 1])).toEqual([8]);
  });

  it.each([4, 5])("ABAB/ABABA 在 %i 步时保持静默", (length) => {
    const a = observation("grep", "alpha");
    const b = observation("read_file", "beta");

    expect(hits(run(alternating(a, b, length)).results)).toEqual([]);
  });

  it("ABABAB 只在第六个回执触发一次，并返回工具对", () => {
    const a = observation("grep", "alpha");
    const b = observation("read_file", "beta");

    const results = run(alternating(a, b, 6)).results;

    expect(results.slice(0, 5)).toEqual(["silent", "silent", "silent", "silent", "silent"]);
    expect(results[5]).toEqual({
      kind: "alternating_thrash",
      cycles: 3,
      pair: { firstTool: "grep", secondTool: "read_file" },
    });
    expect(hits(results)).toHaveLength(1);
  });

  it("ABABABAB 不在同一段重复触发", () => {
    const results = run(
      alternating(observation("grep", "alpha"), observation("read_file", "beta"), 8),
    ).results;

    expect(hits(results)).toHaveLength(1);
  });

  it("ABABABC 在 C 的回执处不触发新提示", () => {
    const a = observation("grep", "alpha");
    const b = observation("read_file", "beta");
    const c = observation("glob", "gamma");

    const results = run([...alternating(a, b, 6), c]).results;

    expect(results[5]).not.toBe("silent");
    expect(results[6]).toBe("silent");
    expect(hits(results)).toHaveLength(1);
  });

  it.each([
    ["结果尾部变化", () => observation("grep", "alpha-tail-changed")],
    ["参数变化", () => observation("grep", "alpha", { path: "other.ts" })],
    ["第三个工具", () => observation("glob", "gamma")],
    ["失败结果", () => observation("grep", "alpha", {}, false)],
    ["非文本结果", () => observation("grep", { text: "alpha" })],
    ["写工具", () => observation("write_file", "alpha")],
  ])("%s 打断连续后缀且保持静默", (_label, interrupt) => {
    const a = observation("grep", "alpha");
    const b = observation("read_file", "beta");
    const prefix = alternating(a, b, 4);

    const results = run([...prefix, interrupt(), ...alternating(a, b, 2)]).results;

    expect(hits(results)).toEqual([]);
  });

  it("打断后重新完整 ABABAB 可以再次触发", () => {
    const a = observation("grep", "alpha");
    const b = observation("read_file", "beta");
    const first = run(alternating(a, b, 6));
    const interrupted = run([observation("glob", "gamma")], first.state);
    const resumed = run(alternating(a, b, 6), interrupted.state);

    expect(hits(first.results)).toHaveLength(1);
    expect(hits(resumed.results)).toHaveLength(1);
  });

  it("参数键顺序不同但内容相同仍使用稳定比较键", () => {
    const first = observation("grep", "alpha", { path: "src/a.ts", line: 1 });
    const second = observation("read_file", "beta", { path: "src/b.ts", line: 2 });
    const firstWithReorderedArgs = observation("grep", "alpha", { line: 1, path: "src/a.ts" });
    const secondWithReorderedArgs = observation("read_file", "beta", { line: 2, path: "src/b.ts" });

    expect(hits(run([
      first,
      second,
      firstWithReorderedArgs,
      secondWithReorderedArgs,
      first,
      second,
    ]).results)).toHaveLength(1);
  });

  it("不可序列化参数会重置连续状态并保持静默", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const a = observation("grep", "alpha");
    const b = observation("read_file", "beta");

    const results = run([
      a,
      b,
      a,
      b,
      observation("grep", "alpha", cyclic),
      a,
      b,
    ]).results;

    expect(hits(results)).toEqual([]);
  });
});
