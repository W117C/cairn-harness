// 靶场草稿（待办 #47）判卷：一条真会话里，哪一半能自动得出、哪一半必须由人来给。
// 这组测试守的不是「算得对不对」这一件，而是**别把没核过的观察伪装成判据**：
//  ① 写失败的那笔不进候选必改集；② worker 子流的写盘/验证不算 parent 的（同 #8 那族归因缺陷）；
//  ③ 会话没验过 ⇒ 不产 expect.candidate.json（不拿 false 冒充判据）；④ 草稿路径逃不出 cases 守卫。
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const tempDirs: string[] = [];
afterAll(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
import type { AgentEvent } from "../src/events";
import { draftFromEvents, renderDraft, draftDirFor } from "../src/agent/gym/draft";
import { casePathProblem, loadGymIndex } from "../src/agent/gym/case";
import { promoteBlockers } from "../src/agent/gym/draft";

const user = (content: string): AgentEvent => ({ type: "user_message", content });
const call = (id: string, path: string, agentId?: string): AgentEvent =>
  ({ type: "tool_call", id, name: "write_file", args: { path }, ...(agentId ? { agent_id: agentId } : {}) });
const result = (callId: string, ok: boolean, agentId?: string): AgentEvent =>
  ({ type: "tool_result", callId, ok, output: "", ...(agentId ? { agent_id: agentId } : {}) });
const verify = (ok: boolean, agentId?: string): AgentEvent =>
  ({ type: "verify_result", callId: "v", ok, attempt: 1, maxAttempts: 1, results: [], ...(agentId ? { agent_id: agentId } : {}) });

describe("draftFromEvents（会话 → 草稿）", () => {
  it("一条改完并验绿的会话：题面、候选集、verify 都取到，且仍列「人要给」那三条", () => {
    const d = draftFromEvents([user("把 sum 夹紧到 0..100\n"), call("c1", "src/a.ts"), result("c1", true), verify(true)]);
    expect(d.task).toBe("把 sum 夹紧到 0..100\n");
    expect(d.candidateChanges).toEqual(["src/a.ts"]);
    expect(d.verifyOk).toBe(true);
    expect(d.missing.filter((m) => m.startsWith("repo/")).length).toBe(1);
    expect(d.missing.some((m) => m.includes("negative.json"))).toBe(true);
    expect(d.missing.some((m) => m.includes("改过"))).toBe(true);
  });

  it("写失败的那笔不进候选集，且点名「先确认这条轨迹值不值得固化」", () => {
    const d = draftFromEvents([user("t"), call("c1", "src/bad.ts"), result("c1", false), call("c2", "src/good.ts"), result("c2", true), verify(true)]);
    expect(d.candidateChanges).toEqual(["src/good.ts"]);
    expect(d.failedWrites).toBe(1);
    expect(d.missing.some((m) => m.includes("写盘失败 1 次"))).toBe(true);
  });

  it("worker 子流的写盘与验证都不算 parent 的（agent_id 在场即排除，并出声）", () => {
    const d = draftFromEvents([user("t"), call("c1", "src/w.ts", "agent-7"), result("c1", true), verify(true, "agent-7")]);
    expect(d.candidateChanges).toEqual([]);
    expect(d.workerWrites).toBe(1);
    expect(d.verifyOk).toBeNull();
    expect(d.verifyAttempts).toBe(0);
    expect(d.missing.some((m) => m.includes("worker 子流"))).toBe(true);
    expect(d.missing.some((m) => m.includes("不产 expect.json"))).toBe(true);
  });

  it("callId 撞名（provider 缺省 id 是流内序号）：worker 的失败结果不算 parent 写坏，parent 自己的仍算", () => {
    // 缺省 id 形如 `call-0`（openai）/`gemini-call-0`：parent 与 worker 各有一条流 ⇒ 同号是常态。
    // 只在 tool_call 面挡 agent_id 时，worker 那条 `call-0` 的失败结果会命中 parent 的 callPath，
    // 于是草稿冒出「写盘失败 1 次 ⇒ 先确认这条轨迹值不值得固化」——一个凭空的废弃理由。
    const fromWorker = draftFromEvents([user("t"), call("call-0", "src/a.ts"), result("call-0", false, "agent-7"), verify(true)]);
    expect(fromWorker.failedWrites).toBe(0);
    expect(fromWorker.missing.some((m) => m.includes("写盘失败"))).toBe(false);
    // 反向半边（否则「凡 tool_result 一律跳过」也能过）：不带 agent_id 的同一条必须照计。
    const fromParent = draftFromEvents([user("t"), call("call-0", "src/a.ts"), result("call-0", false), verify(true)]);
    expect(fromParent.failedWrites).toBe(1);
  });

  it("同一路径既成又败：按成功计入一次，不因次数重复", () => {
    const d = draftFromEvents([user("t"), call("c1", "src/x.ts"), result("c1", false), call("c2", "src/x.ts"), result("c2", true), verify(true)]);
    expect(d.candidateChanges).toEqual(["src/x.ts"]);
    expect(d.failedWrites).toBe(1);
  });

  it("多次 verify 取最后一次；题面之外的 user_message 单独计数", () => {
    const d = draftFromEvents([user("第一问"), verify(true), user("补一句"), call("c1", "a.ts"), result("c1", true), verify(false)]);
    expect(d.task).toBe("第一问");
    expect(d.extraUserMessages).toBe(1);
    expect(d.verifyOk).toBe(false);
    expect(d.missing.some((m) => m.includes("还有 1 条 user_message"))).toBe(true);
  });

  it("压根没写过盘的会话：点名它不适合进靶场，而不是产一份空 expect", () => {
    const d = draftFromEvents([user("读一下这个文件"), verify(true)]);
    expect(d.candidateChanges).toEqual([]);
    expect(d.missing.some((m) => m.includes("一次成功的写盘都没有"))).toBe(true);
  });
});

describe("renderDraft / draftDirFor（草稿的形状）", () => {
  it("verify 未知 ⇒ 不产 expect.candidate.json；验过 ⇒ 产，且文件名带 candidate", () => {
    const noVerify = renderDraft(draftFromEvents([user("t"), call("c1", "a.ts"), result("c1", true)]), "sess-1");
    expect(Object.keys(noVerify).sort()).toEqual(["DRAFT.md", "task.md"]);
    const verified = renderDraft(draftFromEvents([user("t"), call("c1", "a.ts"), result("c1", true), verify(true)]), "sess-1");
    expect(Object.keys(verified).sort()).toEqual(["DRAFT.md", "expect.candidate.json", "task.md"]);
    expect(JSON.parse(verified["expect.candidate.json"]!).mustPassVerify).toBe(true);
    // loadCase 只认 expect.json ⇒ 草稿就算躺在 cases 里也不会被当判据跑
    expect(Object.keys(verified)).not.toContain("expect.json");
    expect(verified["DRAFT.md"]).toContain("不是判据");
  });

  it("默认落点是 drafts/，不是 cases/", () => {
    expect(draftDirFor("/repo/fixtures/gym", "abc")).toBe("/repo/fixtures/gym/drafts/abc");
  });
});

describe("promoteBlockers（草稿离可 promote 还差什么——消费端，防「两头断」）", () => {
  const READY = ["task.md", "negative.json", "expect.json", "repo/src/math.js", "repo/tests/run.mjs"];

  it("四件齐 ⇒ 零 blocker（放行侧必须有，否则「凡目录都报缺」也能过）", () => {
    expect(promoteBlockers(READY)).toEqual([]);
  });

  it("只有自动候选时点名「还没人把它核成判据」，而不是与「什么都没有」共用一句", () => {
    const b = promoteBlockers(["task.md", "DRAFT.md", "expect.candidate.json"]);
    expect(b.some((x) => x.includes("只有自动出的候选集"))).toBe(true);
    expect(b.some((x) => x.includes("既没有判据也没有候选集"))).toBe(false);
    expect(b.some((x) => x.startsWith("repo/"))).toBe(true);
    expect(b.some((x) => x.includes("negative.json"))).toBe(true);
  });

  it("三件都没有 expect 面时读作「既没有判据也没有候选集」", () => {
    const b = promoteBlockers(["task.md", "negative.json", "repo/a.js"]);
    expect(b).toEqual(["expect.json：既没有判据也没有候选集"]);
  });

  it("`repo-notes.md` 不算靶子：前缀按路径段配，不按子串（漏了斜杠会把同名散文件读成已齐件）", () => {
    const b = promoteBlockers(["task.md", "negative.json", "expect.json", "repo-notes.md"]);
    expect(b.some((x) => x.startsWith("repo/"))).toBe(true);
  });

  it("negative.json 缺席必须点名——没有反例的尺子证不了自己能量到失败", () => {
    const b = promoteBlockers(["task.md", "expect.json", "repo/a.js"]);
    expect(b).toEqual(["negative.json：A2 反例控制缺位 ⇒ 这条尺子没法证明它能判失败"]);
  });
});

describe("casePathProblem（草稿不许混进冻结面）", () => {
  const root = "/repo/fixtures/gym/cases";
  it("普通相对路径放行，逃逸与绝对路径点名", () => {
    expect(casePathProblem(root, "sum-clamp")).toBeNull();
    expect(casePathProblem(root, "a/b")).toBeNull();
    expect(casePathProblem(root, "../drafts/x")).toBe("逃出 cases 根目录");
    expect(casePathProblem(root, "/etc")).toBe("绝对路径");
  });

  it("loadGymIndex 遇到逃逸条目直接抛（fail-loud，不静默跳过）", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gym-index-"));
    tempDirs.push(dir);
    await writeFile(join(dir, "index.json"), JSON.stringify({ version: 1, cases: [{ id: "x", path: "../drafts/x" }] }), "utf8");
    await expect(loadGymIndex(dir)).rejects.toThrow("判据必须在冻结面之内");
    await mkdir(join(dir, "ok"), { recursive: true });
    await writeFile(join(dir, "index.json"), JSON.stringify({ version: 1, cases: [{ id: "ok", path: "ok" }] }), "utf8");
    expect((await loadGymIndex(dir)).cases.length).toBe(1);
  });
});

// 半截轨迹（2026-09-23 在唯一一条真·持久化会话上量到）：那个文件以
// `{type:"tool_call",id:"c3",name:"run_shell",args:{command:"pnpm test"}}` 收尾，后面什么都没有——
// 会话切在工具调用中途，而草稿当时的「还缺」清单对这一格一字未提。
// 动因同 #47 那条纪律：一条没跑完的轨迹一旦被冻结成 case，之后每次回放都在学一个不存在的终局。
describe("半截轨迹：没有结果的工具调用必须出声", () => {
  const shellCall = (id: string, agentId?: string): AgentEvent =>
    ({ type: "tool_call", id, name: "run_shell", args: { command: "pnpm test" }, ...(agentId ? { agent_id: agentId } : {}) });
  const blocker = (d: { missing: string[] }): boolean => d.missing.some((m) => m.includes("半截"));

  it("末笔调用没有结果 ⇒ 点名「半截」并带笔数（真实形状：run_shell 无结果）", () => {
    const d = draftFromEvents([user("t"), call("c1", "src/a.ts"), result("c1", true), shellCall("c2")]);
    expect(d.unansweredCalls).toBe(1);
    expect(blocker(d)).toBe(true);
    expect(d.missing.some((m) => m.includes("1 次工具调用在流里没有结果"))).toBe(true);
  });

  it("反面对手：每笔调用都配到结果 ⇒ 不出声（这条判据不许变成常驻噪声）", () => {
    const d = draftFromEvents([user("t"), call("c1", "src/a.ts"), result("c1", true), shellCall("c2"), result("c2", true), verify(true)]);
    expect(d.unansweredCalls).toBe(0);
    expect(blocker(d)).toBe(false);
  });

  it("撞号时 worker 的结果不许把 parent 的调用**假答**掉（配对面的 agent_id 闸）", () => {
    // parent 与 worker 的缺省 callId 都是流内序号：两边都有 `call-0`，只有 worker 拿到了结果
    const d = draftFromEvents([
      user("t"), call("call-0", "src/a.ts"), shellCall("call-0", "w1"), result("call-0", true, "w1"),
    ]);
    expect(d.unansweredCalls).toBe(1);
    expect(blocker(d)).toBe(true);
  });

  it("worker 子流自成一对 ⇒ 不算 parent 的半截（同一支闸的另一侧）", () => {
    const d = draftFromEvents([user("t"), call("c1", "src/a.ts"), result("c1", true), shellCall("c9", "w1")]);
    expect(d.unansweredCalls).toBe(0);
    expect(blocker(d)).toBe(false);
  });

  it("日志只剩后半段（结果对不上任何调用）不留负数，且 DRAFT.md 的统计行带出笔数", () => {
    const d = draftFromEvents([user("t"), result("zz", true)]);
    expect(d.unansweredCalls).toBe(0);
    const files = renderDraft({ ...d, unansweredCalls: 2 }, "x1");
    expect(files["DRAFT.md"]).toContain("无结果的工具调用 2");
  });
});

