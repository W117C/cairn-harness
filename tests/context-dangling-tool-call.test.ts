// 半截会话续用时的孤儿 tool_call（真实现场量出来的）。
// 动因：全机唯一一条真·持久化会话（`~/Library/Application Support/cairn-harness/sessions/会话 2026-09-10 03:13.jsonl`）
// 逐字以 `{id:"c3",name:"run_shell",args:{command:"pnpm test"}}` 收尾——那次进程切在工具调用中途，
// 盘上没有它的 tool_result。而 `projectContext` 是"一条 tool_call 推一条 assistant.tool_calls、
// 一条 tool_result 推一条 role:tool"的逐事件投影（投影里 tool_call / tool_result 两个分支；坐标不写死行号——该文件是并发会话热点，写死即漂移磁铁）⇒
// 重开这条会话时送给模型的序列以"要调工具、但永远等不到结果"的 assistant 结尾。
// OpenAI 兼容端的硬要求正是「带 tool_calls 的 assistant 之后必须紧跟覆盖这些 id 的 tool 消息」，
// 不满足是 400 请求体错误——也就是说：**这条真会话现在续不了**。
// 本文件的判据不复制实现：直接按 provider 那条规则量投影结果。
import { describe, expect, it } from "vitest";
import type { AgentEvent } from "../src/events";
import { closeDanglingToolCalls, projectContext, type ContextMessage } from "../src/agent/context";

const user = (content: string): AgentEvent => ({ type: "user_message", content });
const assistant = (content: string): AgentEvent => ({ type: "assistant_message", content });
const call = (id: string, name = "run_shell", args: Record<string, unknown> = { command: "pnpm test" }): AgentEvent =>
  ({ type: "tool_call", id, name, args });
const result = (callId: string, ok = true): AgentEvent =>
  ({ type: "tool_result", callId, ok, output: ok ? "done" : "boom" });

/** provider 侧的合法性：每个带 tool_calls 的 assistant 之后，必须**紧邻**一批 tool 消息把它的 id 全覆盖。 */
function firstIllegal(msgs: ContextMessage[]): string | null {
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m?.tool_calls || m.tool_calls.length === 0) continue;
    const need = new Set(m.tool_calls.map((c) => c.id));
    let j = i + 1;
    while (j < msgs.length && msgs[j]?.role === "tool") {
      const id = msgs[j]?.tool_call_id;
      if (id !== undefined) need.delete(id);
      j++;
    }
    if (need.size > 0) return `第 ${String(i)} 条 assistant 的 tool_calls 缺结果：${[...need].join(",")}`;
  }
  return null;
}

/** 每个声明后的紧邻 tool 段必须恰好覆盖声明 id：不许多、不许少、不许重复。 */
function firstDuplicateOrMissingResult(msgs: ContextMessage[]): string | null {
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (!m?.tool_calls || m.tool_calls.length === 0) continue;
    const need = m.tool_calls.map((call) => call.id).sort();
    const got: string[] = [];
    for (let j = i + 1; j < msgs.length && msgs[j]?.role === "tool"; j++) {
      const id = msgs[j]?.tool_call_id;
      if (id !== undefined) got.push(id);
    }
    got.sort();
    if (JSON.stringify(got) !== JSON.stringify(need)) {
      return `第 ${String(i)} 条 assistant 期望 [${need.join(",")}]，实际 [${got.join(",")}]`;
    }
  }
  return null;
}

describe("半截会话的投影必须仍可发送（孤儿 tool_call 要合上）", () => {
  it("真实现场形状（末笔调用没有结果）⇒ 投影里不许留下未答的 tool_calls", () => {
    const msgs = projectContext([
      user("给待办应用加个开关"), assistant("先读文件"), call("c1", "read_file", { path: "src/todo.ts" }), result("c1"),
      assistant("修复完成，跑测试验证。"), call("c3"),
    ]);
    expect(firstIllegal(msgs)).toBeNull();
    const closed = msgs.filter((m) => m.role === "tool" && m.tool_call_id === "c3");
    expect(closed.length).toBe(1);
    expect(closed[0]?.content ?? "").toContain("没有收到结果");
  });

  it("反面对手：完整配对的会话 ⇒ 投影逐字不变（这条修的不许给正常历史加东西）", () => {
    const events = [user("t"), call("c1"), result("c1"), assistant("完成")];
    const before = JSON.stringify(projectContext(events));
    expect(firstIllegal(projectContext(events))).toBeNull();
    // 幂等 + 零注入：同一事件列表再投一次仍逐字相同，且没有多出任何 tool 消息
    expect(JSON.stringify(projectContext(events))).toBe(before);
    expect(projectContext(events).filter((m) => m.role === "tool").length).toBe(1);
  });

  it("中段就断（后面还有别的事件）⇒ 也要合上，不能只补尾巴那一格", () => {
    const msgs = projectContext([user("t"), call("c1"), user("换个说法"), call("c2"), result("c2")]);
    expect(firstIllegal(msgs)).toBeNull();
    expect(msgs.filter((m) => m.role === "tool" && m.tool_call_id === "c1").length).toBe(1);
  });

  it("多条未答调用各补一条（一次中断可能吞掉同轮并行的几笔）", () => {
    const msgs = projectContext([user("t"), call("a"), call("b"), assistant("算了")]);
    expect(firstIllegal(msgs)).toBeNull();
    for (const id of ["a", "b"]) {
      expect(msgs.some((m) => m.role === "tool" && m.tool_call_id === id), id).toBe(true);
    }
  });

  it("工具执行中途 emit 正文（结果在 assistant 之后才回）⇒ 绝不许说「没有收到结果」", () => {
    // 真实现场：`ctx.emit({type:"assistant_message"})` 会把一条 assistant 插在 tool_call 与它的
    // tool_result **之间**（persisted order 如此，`tests/loop.test.ts` 的 "closes the tool call
    // before keeping tool-emitted prose" 就是这条）。只按「紧邻」判缺位 ⇒ 这里凭空补一条假事实，
    // 而真结果就在下一格——同一个 id 同时有「没结果」和结果两份说法。
    const events = [user("t"), call("c1", "read_file"), assistant("EMITTED"), result("c1")];
    const before = JSON.stringify(events);
    const msgs = projectContext(events);
    expect(msgs.some((m) => (m.content ?? "").includes("没有收到结果")), JSON.stringify(msgs)).toBe(false);
    const answered = msgs.filter((m) => m.role === "tool" && m.tool_call_id === "c1");
    expect(answered.length).toBe(1);
    expect(answered[0]?.content).toBe("done");
    expect(firstIllegal(msgs)).toBeNull();
    expect(msgs.map((m) => m.content)).toEqual([ "t", null, "done", "EMITTED" ]);
    expect(JSON.stringify(events), "投影只改模型消息副本，原始事件顺序与内容必须逐字不变").toBe(before);
  });

  it("单独调用 closeDanglingToolCalls 时，未声明的无关回执保持原位且不静默消失", () => {
    const orphan: ContextMessage = { role: "tool", tool_call_id: "unrelated", content: "保留我" };
    const msgs = closeDanglingToolCalls([
      { role: "user", content: "t" },
      orphan,
      {
        role: "assistant", content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "c1", content: "done" },
    ]);
    expect(msgs[1]).toEqual(orphan);
    expect(msgs.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1", content: "done" });
  });

  it("单独调用 closeDanglingToolCalls 时，同一 id 的两次调用仍按出现次序逐次配对", () => {
    const msgs = closeDanglingToolCalls([
      {
        role: "assistant", content: null,
        tool_calls: [{ id: "same", type: "function", function: { name: "read_file", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "same", content: "第一次结果" },
      {
        role: "assistant", content: null,
        tool_calls: [{ id: "same", type: "function", function: { name: "read_file", arguments: "{}" } }],
      },
    ]);
    const tools = msgs.filter((m) => m.role === "tool" && m.tool_call_id === "same");
    expect(tools).toHaveLength(2);
    expect(tools[0]?.content).toBe("第一次结果");
    expect(tools[1]?.content).toContain("没有收到结果");
    expect(firstIllegal(msgs)).toBeNull();
    expect(firstDuplicateOrMissingResult(msgs)).toBeNull();
  });

  it("单独调用后原地追加真实回执 ⇒ 下一次调用重新扫描，不得重复旧补位", () => {
    const msgs: ContextMessage[] = [{
      role: "assistant", content: null,
      tool_calls: [{ id: "same", type: "function", function: { name: "read_file", arguments: "{}" } }],
    }];
    const first = closeDanglingToolCalls(msgs);
    expect(first).toHaveLength(2);
    expect(first[1]?.content).toContain("没有收到结果");
    expect(msgs).toHaveLength(1);

    msgs.push({ role: "tool", tool_call_id: "same", content: "真实结果" });
    const second = closeDanglingToolCalls(msgs);
    const tools = second.filter((m) => m.role === "tool" && m.tool_call_id === "same");
    expect(tools).toHaveLength(1);
    expect(tools[0]?.content).toBe("真实结果");
    expect(second.some((m) => (m.content ?? "").includes("没有收到结果"))).toBe(false);
    expect(firstIllegal(second)).toBeNull();
    expect(firstDuplicateOrMissingResult(second)).toBeNull();
  });

  it("并行调用各自的进度消息与迟到结果 ⇒ 每个 id 的结果都紧邻且只出现一次", () => {
    const msgs = projectContext([
      user("并行读两份"),
      { type: "thinking_delta", callId: "turn-1", text: "并行读", reasoning: { id: "r1", source: "test" } },
      { ...call("a", "read_file", { path: "a.ts" }), reasoningId: "r1" } as AgentEvent,
      { ...call("b", "read_file", { path: "b.ts" }), reasoningId: "r1" } as AgentEvent,
      assistant("执行中"),
      result("b"),
      result("a"),
    ]);
    expect(firstIllegal(msgs)).toBeNull();
    expect(firstDuplicateOrMissingResult(msgs)).toBeNull();
    expect(msgs.find((m) => m.tool_calls?.length === 2)?.tool_calls?.map((call) => call.id)).toEqual(["a", "b"]);
    expect(msgs.filter((m) => m.role === "tool" && m.tool_call_id === "a")).toHaveLength(1);
    expect(msgs.filter((m) => m.role === "tool" && m.tool_call_id === "b")).toHaveLength(1);
    expect(msgs.map((m) => m.content)).toEqual([
      "并行读两份", null, "done", "done", "执行中",
    ]);
  });

  it("同回合重复结果与跨回合复用同一 id ⇒ 每次调用各一条，回合内重复正文合并", () => {
    const msgs = projectContext([
      user("第一回合"),
      call("same", "read_file", { path: "first.ts" }),
      assistant("第一回合进度"),
      result("same"),
      { ...result("same"), output: "duplicate" } as AgentEvent,
      user("第二回合"),
      call("same", "read_file", { path: "second.ts" }),
      result("same"),
    ]);
    const tools = msgs.filter((m) => m.role === "tool" && m.tool_call_id === "same");
    expect(tools).toHaveLength(2);
    expect(tools[0]?.content).toBe("done\n\nduplicate");
    expect(tools[1]?.content).toBe("done");
    expect(firstIllegal(msgs)).toBeNull();
    expect(firstDuplicateOrMissingResult(msgs)).toBeNull();
  });

  it("跨回合复用同一 id 但第二回合缺失 ⇒ 只给缺失那次补位，旧回合结果不冒充", () => {
    const msgs = projectContext([
      user("第一回合"),
      call("same", "read_file", { path: "first.ts" }),
      assistant("第一回合进度"),
      result("same"),
      user("第二回合"),
      call("same", "read_file", { path: "second.ts" }),
      assistant("第二回合进度"),
    ]);
    const tools = msgs.filter((m) => m.role === "tool" && m.tool_call_id === "same");
    expect(tools).toHaveLength(2);
    expect(tools[0]?.content).toBe("done");
    expect(tools[1]?.content).toContain("没有收到结果");
    expect(firstIllegal(msgs)).toBeNull();
    expect(firstDuplicateOrMissingResult(msgs)).toBeNull();
  });

  it("整对重放同一 id ⇒ 两次调用各自闭合，不并成一次", () => {
    const msgs = projectContext([
      user("重放"),
      call("same", "read_file", { path: "a.ts" }),
      result("same"),
      call("same", "read_file", { path: "b.ts" }),
      result("same"),
    ]);
    expect(msgs.filter((m) => m.tool_calls?.some((call) => call.id === "same"))).toHaveLength(2);
    expect(msgs.filter((m) => m.role === "tool" && m.tool_call_id === "same")).toHaveLength(2);
    expect(firstIllegal(msgs)).toBeNull();
    expect(firstDuplicateOrMissingResult(msgs)).toBeNull();
  });

  it("压缩只摘掉调用或结果的一边 ⇒ 存活结果降级、存活调用补位，且不改原事件", () => {
    const events: AgentEvent[] = [
      user("压缩"),
      call("lost-result", "read_file", { path: "a.ts" }),
      result("lost-result"),
      call("lost-call", "read_file", { path: "b.ts" }),
      result("lost-call"),
      {
        type: "compaction", trigger: "manual", reason: "user_request",
        compressed_event_ids: [3, 4], summary: "S", summary_offset: 7,
        tokens_before: 9000, tokens_after: 100,
      },
    ];
    const before = JSON.stringify(events);
    const msgs = projectContext(events);
    expect(JSON.stringify(events)).toBe(before);
    expect(msgs.find((m) => (m.content ?? "").includes("lost-result"))?.content).toContain("没有收到结果");
    const demoted = msgs.find((m) => (m.content ?? "").includes("lost-call") && m.role === "user");
    expect(demoted?.content).toContain("没有配对的调用声明");
    expect(firstIllegal(msgs)).toBeNull();
  });

  it("worker 子流的调用不进主流上下文 ⇒ 补位也不许为它造 tool 消息", () => {
    const withWorker = [user("t"), { ...call("w1"), agent_id: "agent-1" }];
    const msgs = projectContext(withWorker as AgentEvent[]);
    expect(msgs.some((m) => m.tool_call_id === "w1")).toBe(false);
  });
});
