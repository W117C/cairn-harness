// 空任务判定（2026-12-03 业主批准：A+B 可清、C 默认不清；清理=归档不删盘）的核心判卷。
//
// 与 `apps/desktop/tests/empty-sessions.test.ts` 同口径：桌面套件不收集根 `tests/`，
// 根套件也要有自己的值导入执行路径（`tests/src-execution-path.test.ts` 的 reach 图只扫根 tests）。
// 每条规则都成对断言：该命中的命中、不该命中的没命中 —— 只测命中等于不知道判据有多宽。
import { describe, expect, it } from "vitest";
import {
  classifyEmptySession,
  EMPTY_SESSION_MIN_AGE_MS,
  emptySessionCandidates,
  emptySessionExclusion,
  type EmptySessionFacts,
} from "../src/main/empty-sessions";

const NOW = 1_800_000_000_000;
const OLD = NOW - EMPTY_SESSION_MIN_AGE_MS - 1000; // 刚好超过 24 小时
const FRESH = NOW - 1000; // 1 秒前

const facts = (over: Partial<EmptySessionFacts> = {}): EmptySessionFacts => ({
  id: "t1",
  lines: 0,
  mtimeMs: OLD,
  ...over,
});

describe("空任务判定 · 三档", () => {
  it("A 档：0 行命中，默认勾选", () => {
    const c = classifyEmptySession(facts({ lines: 0 }));
    expect(c).toEqual({ id: "t1", lines: 0, tier: "A", why: "没有任何内容", preselect: true });
  });

  it("A 档反例：0 行之外不越权 —— 1 行非 fork 不判 A", () => {
    expect(classifyEmptySession(facts({ lines: 1 }))).toBeNull();
  });

  it("B 档：1 行且首行是 fork 元数据命中，默认勾选", () => {
    const c = classifyEmptySession(facts({ lines: 1, headIsForkMeta: true }));
    expect(c).toEqual({ id: "t1", lines: 1, tier: "B", why: "只有分叉记录", preselect: true });
  });

  it("B 档反例：1 行但不是 fork 记录 ⇒ 不命中（可能是用户一句话的任务）", () => {
    expect(classifyEmptySession(facts({ lines: 1, headIsForkMeta: false }))).toBeNull();
    expect(classifyEmptySession(facts({ lines: 1 }))).toBeNull();
  });

  it("C 档：只有用户消息命中，但默认不勾选（含用户输入）", () => {
    const c = classifyEmptySession(
      facts({ lines: 2, eventTypes: ["session_meta", "user_message"] }),
    );
    expect(c).toEqual({ id: "t1", lines: 2, tier: "C", why: "只有你发的话，没有回复", preselect: false });
  });

  it("C 档反例：有回复就不是空", () => {
    expect(
      classifyEmptySession(facts({ lines: 4, eventTypes: ["session_meta", "user_message", "assistant_message"] })),
    ).toBeNull();
  });

  it("C 档反例：事件类型未采集时不判 C —— 不知道里面是什么就不许当空", () => {
    expect(classifyEmptySession(facts({ lines: 3 }))).toBeNull();
    expect(classifyEmptySession(facts({ lines: 3, eventTypes: [] }))).toBeNull();
  });

  it("C 档反例：只有 session_meta 没有 user_message（lines>=2 的矛盾数据）不判 C", () => {
    expect(classifyEmptySession(facts({ lines: 2, eventTypes: ["session_meta"] }))).toBeNull();
  });

  it("有实质内容 ⇒ 三档都不命中", () => {
    expect(
      classifyEmptySession(
        facts({ lines: 40, eventTypes: ["session_meta", "user_message", "tool_call", "assistant_message"] }),
      ),
    ).toBeNull();
  });
});

describe("空任务判定 · 硬性排除", () => {
  const cases: Array<[string, Partial<EmptySessionFacts>]> = [
    ["已置顶", { pinned: true }],
    ["定时任务", { origin: "scheduled" }],
    ["已绑定项目", { projectId: "p1" }],
    ["已归档", { archived: true }],
  ];
  for (const [why, over] of cases) {
    it(`${why} ⇒ 排除理由是「${why}」`, () => {
      expect(emptySessionExclusion(facts(over), NOW)).toBe(why);
    });
  }

  it("24 小时内还有写入 ⇒ 排除（刚开的新任务不该被列出来）", () => {
    expect(emptySessionExclusion(facts({ mtimeMs: FRESH }), NOW)).toBe("24 小时内还有写入");
  });

  it("刚好超过 24 小时 ⇒ 不再排除（边界值）", () => {
    expect(emptySessionExclusion(facts({ mtimeMs: OLD }), NOW)).toBeNull();
  });

  it("恰好等于 24 小时 ⇒ 不排除（等号边界：判据是 < 24h 才排除）", () => {
    expect(emptySessionExclusion(facts({ mtimeMs: NOW - EMPTY_SESSION_MIN_AGE_MS }), NOW)).toBeNull();
  });

  it("反例：一条干净的老空任务不被任何理由排除", () => {
    expect(emptySessionExclusion(facts(), NOW)).toBeNull();
  });

  it("排除优先于判档：置顶的 0 行任务不进候选", () => {
    expect(emptySessionCandidates([facts({ pinned: true })], NOW)).toEqual([]);
  });
});

describe("空任务判定 · 候选清单", () => {
  it("按 A→B→C 排序，同档按行数升序", () => {
    const out = emptySessionCandidates(
      [
        facts({ id: "c", lines: 2, eventTypes: ["session_meta", "user_message"] }),
        facts({ id: "b", lines: 1, headIsForkMeta: true }),
        facts({ id: "a", lines: 0 }),
      ],
      NOW,
    );
    expect(out.map((x) => x.id)).toEqual(["a", "b", "c"]);
    expect(out.map((x) => x.tier)).toEqual(["A", "B", "C"]);
  });

  it("同档按行数升序（让 a.lines - b.lines 分支真的执行）", () => {
    const out = emptySessionCandidates(
      [
        facts({ id: "c5", lines: 5, eventTypes: ["session_meta", "user_message"] }),
        facts({ id: "c2", lines: 2, eventTypes: ["session_meta", "user_message"] }),
        facts({ id: "b1", lines: 1, headIsForkMeta: true }),
      ],
      NOW,
    );
    expect(out.map((x) => x.id)).toEqual(["b1", "c2", "c5"]);
    expect(out.map((x) => x.tier)).toEqual(["B", "C", "C"]);
  });

  it("混合输入：只留下真正可清的，被排除的与有内容的都不出现", () => {
    const out = emptySessionCandidates(
      [
        facts({ id: "keep-a", lines: 0 }),
        facts({ id: "skip-pinned", lines: 0, pinned: true }),
        facts({ id: "skip-fresh", lines: 0, mtimeMs: FRESH }),
        facts({ id: "skip-scheduled", lines: 0, origin: "scheduled" }),
        facts({ id: "skip-real", lines: 30, eventTypes: ["session_meta", "assistant_message"] }),
        facts({ id: "keep-b", lines: 1, headIsForkMeta: true }),
      ],
      NOW,
    );
    expect(out.map((x) => x.id)).toEqual(["keep-a", "keep-b"]);
  });

  it("空输入 ⇒ 空结果（N 为 0 时界面不显示入口）", () => {
    expect(emptySessionCandidates([], NOW)).toEqual([]);
  });

  it("已归档的不进候选（实测 bug：归档成功但候选数不变）", () => {
    const out = emptySessionCandidates(
      [facts({ id: "just-archived", lines: 0, archived: true }), facts({ id: "still-empty", lines: 0 })],
      NOW,
    );
    expect(out.map((x) => x.id)).toEqual(["still-empty"]);
  });

  it("候选数量 = 可清数量（入口文案「整理空任务（N）」的 N 就是这个长度）", () => {
    const out = emptySessionCandidates(
      [facts({ id: "x" }), facts({ id: "y", lines: 1, headIsForkMeta: true }), facts({ id: "z", pinned: true })],
      NOW,
    );
    expect(out).toHaveLength(2);
  });
});
