// 压力场景 fixture（2026-12-07 业主第 4 项）：三种真实规模的数据面必须在。
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const seedFixture = readFileSync(new URL("../scripts/seed-fixture.mjs", import.meta.url), "utf8");
const snapshot = readFileSync(new URL("../scripts/snapshot.mjs", import.meta.url), "utf8");

interface StressModel {
  id: string;
  reasoningEfforts?: string[];
  price?: unknown;
}
interface StressEvent {
  type: string;
  ok?: boolean;
}
interface StressModule {
  STRESS_MODEL_COUNT: number;
  STRESS_MODELS: StressModel[];
  STRESS_LONG_EVENTS: StressEvent[];
  STRESS_HIDDEN_DIRS: string[];
  STRESS_DEEP_PATH: string[];
}

describe("三种压力场景的数据面", () => {
  it("① 240 个模型的供应商（含长名/思考声明/价格的分布）", async () => {
    // .mjs 无 .d.ts：tsc 会报 TS7016。这里要的是运行期真值（真数组长度/真分布），
    // 所以显式承认无类型而不是去补一份会与 fixture 脱节的声明。
    // @ts-expect-error 脚本 fixture 无类型声明
    const m = (await import("../scripts/fixtures/seed-data.mjs")) as StressModule;
    expect(m.STRESS_MODEL_COUNT).toBe(240);
    expect(m.STRESS_MODELS).toHaveLength(240);
    // 长名（截断压力）、思考声明、价格三类都得有，否则弹窗的三条分支没被盖到
    expect(m.STRESS_MODELS.some((x) => x.id.length > 60)).toBe(true);
    expect(m.STRESS_MODELS.some((x) => x.reasoningEfforts !== undefined)).toBe(true);
    expect(m.STRESS_MODELS.some((x) => x.price !== undefined)).toBe(true);
    expect(m.STRESS_MODELS.some((x) => x.reasoningEfforts === undefined)).toBe(true);
  });

  it("② 长对话：≥5 段思考 + 多簇工具 + 至少一次失败", async () => {
    // .mjs 无 .d.ts：tsc 会报 TS7016。这里要的是运行期真值（真数组长度/真分布），
    // 所以显式承认无类型而不是去补一份会与 fixture 脱节的声明。
    // @ts-expect-error 脚本 fixture 无类型声明
    const m = (await import("../scripts/fixtures/seed-data.mjs")) as StressModule;
    const thinks = m.STRESS_LONG_EVENTS.filter((e) => e.type === "thinking_delta");
    const calls = m.STRESS_LONG_EVENTS.filter((e) => e.type === "tool_call");
    const fails = m.STRESS_LONG_EVENTS.filter((e) => e.type === "tool_result" && e.ok === false);
    expect(thinks.length).toBeGreaterThanOrEqual(5);
    expect(calls.length).toBeGreaterThanOrEqual(5);
    expect(fails.length).toBeGreaterThanOrEqual(1);
  });

  it("③ 隐藏目录多 + 目录深", async () => {
    // .mjs 无 .d.ts：tsc 会报 TS7016。这里要的是运行期真值（真数组长度/真分布），
    // 所以显式承认无类型而不是去补一份会与 fixture 脱节的声明。
    // @ts-expect-error 脚本 fixture 无类型声明
    const m = (await import("../scripts/fixtures/seed-data.mjs")) as StressModule;
    expect(m.STRESS_HIDDEN_DIRS.length).toBeGreaterThanOrEqual(8);
    expect(m.STRESS_HIDDEN_DIRS).toContain(".git");
    expect(m.STRESS_DEEP_PATH.length).toBeGreaterThanOrEqual(6);
  });
});

describe("接线：--stress 开关 + snapshot 取证面", () => {
  it("seed 只在 --stress 时注入（默认 seed 字节不变，旧基线仍可比）", () => {
    expect(seedFixture).toContain("const stress = opts.stress === true;");
    expect(seedFixture).toContain("if (stress) {");
    // 三个数据面都真的落盘
    expect(seedFixture).toContain("STRESS_MODELS.map");
    expect(seedFixture).toContain("STRESS_LONG_EVENTS");
    expect(seedFixture).toContain("STRESS_HIDDEN_DIRS");
    expect(seedFixture).toContain("STRESS_DEEP_PATH");
  });
  it("snapshot 有 --stress 且五个压力面都在", () => {
    expect(snapshot).toContain('const STRESS = flag("--stress")');
    expect(snapshot).toContain("stress: STRESS");
    for (const name of ["11-stress-long-folded", "12-stress-long-open", "13-stress-files-hidden", "14-stress-files-shown", "15-stress-provider-240"]) {
      expect(snapshot, `压力面缺证：${name}`).toContain(name);
    }
  });
  it("文件面板判据用面板本体（单窗格模式下导航条不渲染，拿它当判据会误判）", () => {
    expect(snapshot).toContain('page.locator(".file-pane")');
  });
});
