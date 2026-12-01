// 缓存对齐（2026-11-30）：模型面装配里「每轮会变的块」不得排在历史之前。
//
// 为什么要一条专门的判据：OpenAI 兼容端点的自动前缀缓存吃的是整个请求的最长公共前缀。
// M7 的 RECALL 段随本轮问话变 ⇒ 它若排在历史之前，每次新用户发言都会在那里分叉，
// 把后面的整段历史一起重写。稳定记忆（ARCH/DECISIONS/索引/教训）跨轮基本不变，留在前缀里。
//
// 判据不测「命中率」（上游行为，离线不可控），只测我们这一侧确定的事：
// **首轮请求里排在 RECALL 之前的那一段，必须逐字成为次轮的前缀。**
import { describe, expect, it } from "vitest";
import { composeTurnMessages } from "../src/agent/session-provider";
import { lcpChars, serializeLayer } from "../src/agent/prefix-churn";
import type { ContextMessage } from "../src/agent/context";

const STABLE = '<memory source="project">STABLE-MEMORY</memory>';
const RECALL1 = "<memory-recall>RECALL-FOR-TURN-1</memory-recall>";
const RECALL2 = "<memory-recall>RECALL-FOR-TURN-2</memory-recall>";

function longHistory(): ContextMessage[] {
  const out: ContextMessage[] = [];
  for (let i = 0; i < 40; i++) {
    out.push({ role: i % 2 === 0 ? "user" : "assistant", content: `turn-${String(i)} ` + "x".repeat(200) });
  }
  return out;
}

const memory = (recallBlock: string | null) => ({ project: STABLE, global: null, recallBlock });

describe("装配顺序：稳定记忆在前缀、RECALL 在历史之后", () => {
  it("首轮的稳定记忆 + 整段历史成为次轮的前缀（RECALL 变化不切断它）", () => {
    const history = longHistory();
    const first = composeTurnMessages({ system: "SYS", skills: "SKILLS", memory: memory(RECALL1), history });
    const second = composeTurnMessages({
      system: "SYS", skills: "SKILLS", memory: memory(RECALL2),
      history: [...history, { role: "user", content: "NEXT-TURN" }],
    });
    const a = serializeLayer(first);
    const b = serializeLayer(second);
    expect(a.indexOf(RECALL1), "RECALL 块没进装配（判据无分辨力）").toBeGreaterThan(0);
    // 去掉最后一条（RECALL）后的一切：system + 稳定记忆 + skills + 整段历史。
    const headA = serializeLayer(first.slice(0, -1));
    expect(lcpChars(a, b), "RECALL 切断了历史前缀：次轮会重写整段历史").toBeGreaterThanOrEqual(headA.length);
  });

  it("反向对照：旧排布（稳定+RECALL 同块放在历史之前）在同一份数据上只共享到块首", () => {
    const history = longHistory();
    const legacyA = serializeLayer([
      { role: "system", content: "SYS" },
      { role: "system", content: `${STABLE}${RECALL1}` },
      ...history,
    ] as never);
    const legacyB = serializeLayer([
      { role: "system", content: "SYS" },
      { role: "system", content: `${STABLE}${RECALL2}` },
      ...history,
      { role: "user", content: "NEXT-TURN" },
    ] as never);
    // 旧排布的公共前缀止于 RECALL 分叉处（≈ 基础提示 + 稳定记忆），历史一个字都保不住。
    expect(lcpChars(legacyA, legacyB)).toBeLessThan(500);
  });

  it("落位顺序：稳定记忆/说明在历史之前，RECALL/附件在历史之后、临时 turn 之前", () => {
    const msgs = composeTurnMessages({
      system: "SYS",
      memory: memory(RECALL1),
      memoryNote: "MEM-NOTE",
      skills: "SKILLS",
      history: [{ role: "user", content: "H" }],
      attachmentContext: "ATTACH",
      ephemeralUserTurn: "TAIL",
    });
    const texts = msgs.map((m) => (typeof m.content === "string" ? m.content : ""));
    const at = (needle: string) => texts.findIndex((t) => t.includes(needle));
    expect(at("STABLE-MEMORY")).toBeGreaterThan(at("SYS"));
    expect(at("STABLE-MEMORY")).toBeLessThan(at("H"));
    expect(at("MEM-NOTE")).toBeLessThan(at("SKILLS"));
    expect(at("RECALL-FOR-TURN-1")).toBeGreaterThan(at("H"));
    expect(at("ATTACH")).toBeGreaterThan(at("RECALL-FOR-TURN-1"));
    expect(at("TAIL")).toBeGreaterThan(at("ATTACH"));
  });
});
