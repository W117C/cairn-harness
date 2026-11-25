// 生产入口证明：会话型 provider 每轮组装时真的把被裁原文落到 <日志同级>/prune-attachments，
// 且模型看到的那句尾注与「附件在不在工作区里」这个事实**一致**（#33：原先无条件说「存附件 <绝对路径>，
// 需要时 read_file 取回」，而那七个工具第一句就拒绝对路径 ⇒ 空话）。
// 这里跑的是 createSessionProvider 的真实 assemble() 路径——只测 computePrune 纯函数
// 不足以证明这条：那正是本仓反复点名的「两头断」。
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEventLog, type AgentEvent } from "../src/events";
import { createSessionProvider } from "../src/agent/session-provider";
import { PRUNED_PLACEHOLDER } from "../src/agent/prune";
import { prefixChurn, serializeLayer } from "../src/agent/prefix-churn";
import type { GlmMessage } from "../src/providers/glm";
import { read_file } from "../src/tools/read_file";
import type { ToolContext } from "../src/tools/base";

vi.mock("../src/agent/memory/inject", async () =>
  (await import("./helpers/memory-inject-mock")).memoryInjectMock({ project: null, global: null }));

const KB = 1024;
const READBACK_LINE_CHARS = 1000;
const READBACK_LINES_PER_CALL = 40;
let dir = "";
let logPath = "";

function largeOutput(ch: string): string {
  const raw = ch.repeat(120 * KB);
  return Array.from(
    { length: Math.ceil(raw.length / READBACK_LINE_CHARS) },
    (_, i) => raw.slice(i * READBACK_LINE_CHARS, (i + 1) * READBACK_LINE_CHARS),
  ).join("\n");
}

function round(n: number, ch: string): AgentEvent[] {
  return [
    { type: "user_message", content: "r" + String(n) },
    { type: "tool_call", id: ch, name: "read_file", args: { path: ch + ".ts" } },
    { type: "tool_result", callId: ch, ok: true, output: largeOutput(ch) },
  ];
}

async function append(events: AgentEvent[]): Promise<void> {
  const log = createEventLog(logPath);
  try {
    for (const event of events) await log.append(event);
  } finally {
    await log.close?.();
  }
}

async function seed(): Promise<void> {
  dir = await mkdtemp(join(tmpdir(), "prune-prod-"));
  logPath = join(dir, "events.jsonl");
  // 4 个轮次 × 120KB 结果：保护区 40k 吞掉最新两条、最近 2 轮免剪 ⇒ 候选是 F 与 G
  await append([...round(1, "F"), ...round(2, "G"), ...round(3, "H"), ...round(4, "I")]);
}

async function readBack(rel: string): Promise<string> {
  const lines: string[] = [];
  const totalLines = Math.ceil((120 * KB) / READBACK_LINE_CHARS);
  // read_file 有 2000 字符行帽与 50KB 输出帽：把夹具切成短行，再按 40 行一段真实回读，
  // 保留「逐字原文」断言，而不是把验收降成只检查前 1000 字符。
  for (let offset = 1; offset <= totalLines; offset += READBACK_LINES_PER_CALL) {
    const got = await read_file.run(
      { path: rel, offset, limit: READBACK_LINES_PER_CALL },
      { workspace: dir, callId: "prune-readback", emit: async () => {} } as unknown as ToolContext,
    );
    expect(got.ok, got.output).toBe(true);
    const part = got.output.split("\n");
    if (part.at(-1)?.startsWith("[truncated:") || part.at(-1)?.startsWith("[offset:")) part.pop();
    lines.push(...part);
  }
  expect(lines).toHaveLength(totalLines);
  return lines.join("\n");
}

async function oneRequest(pruneBatching: boolean | { requireCacheHit: boolean } = false, workspace = dir): Promise<GlmMessage[]> {
  const captured: GlmMessage[][] = [];
  const provider = createSessionProvider(logPath, {
    map: false,
    workspace,
    ...(pruneBatching ? { pruneBatching, ctxWindow: 1_000_000, model: "deepseek-v4-pro" } : {}),
    transport: async function* (messages) {
      captured.push(messages);
      yield { type: "assistant_message", content: "收到" };
    },
  });
  for await (const _ of provider.stream([])) { /* drain */ }
  return captured[0] ?? [];
}

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = "";
});

describe("prune 存盘回取的生产入口", () => {
  it("①生产形状：附件在工作区内 ⇒ 相对路径可被 read_file 逐字取回", async () => {
    await seed();
    const msgs = await oneRequest();
    const stubbed = msgs.filter((m) => m.role === "tool" && typeof m.content === "string" && m.content.startsWith(PRUNED_PLACEHOLDER));
    expect(stubbed.length).toBeGreaterThan(0);
    expect(stubbed.map((m) => m.tool_call_id).sort()).toEqual(["F", "G"]);
    const expectedByCallId = new Map([["F", largeOutput("F")], ["G", largeOutput("G")]]);
    const rels: string[] = [];
    for (const m of stubbed) {
      const expected = expectedByCallId.get(m.tool_call_id ?? "");
      expect(expected, `未知打桩 tool_call_id: ${String(m.tool_call_id)}`).toBeDefined();
      expect(m.content).not.toContain("读不到");
      const rel = /附件 (\S+?)，/u.exec(String(m.content))?.[1] ?? "";
      expect(rel).not.toBe("");
      expect(rel).not.toMatch(/^\//u);
      rels.push(rel);
      const got = await readBack(rel);
      expect(got, `tool_call_id ${String(m.tool_call_id)} 的回取指针串号`).toBe(expected);
    }
    expect(new Set(rels).size, "不同 tool_call_id 不得指向同一附件").toBe(rels.length);
  });

  it("日志在工作区外 ⇒ 不递路径，仍明确模型侧读不到", async () => {
    await seed();
    const externalWorkspace = join(dir, "ws");
    await mkdir(externalWorkspace, { recursive: true });
    const msgs = await oneRequest(false, externalWorkspace);
    const stubbed = msgs.filter((m) => m.role === "tool" && typeof m.content === "string" && m.content.startsWith(PRUNED_PLACEHOLDER));
    expect(stubbed.length).toBeGreaterThan(0);
    const attachmentsDir = join(dir, "prune-attachments");
    const attachmentFiles = await readdir(attachmentsDir);
    expect(attachmentFiles.length).toBe(stubbed.length);
    // 按真实落盘值逐项禁词，不依赖“附件 <路径>”这一种泄露措辞。
    const forbiddenPaths = [
      dir,
      logPath,
      attachmentsDir,
      ...attachmentFiles,
      ...attachmentFiles.map((name) => join(attachmentsDir, name)),
    ];
    for (const m of stubbed) {
      expect(m.content).toContain("读不到");
      expect(m.content).not.toContain("prune-attachments");
      for (const path of forbiddenPaths) expect(m.content, `模型侧泄露真实路径: ${path}`).not.toContain(path);
    }
  });

  it("②附件真落在盘上且逐字等于被裁原文（不是只写了个路径）", async () => {
    await seed();
    const msgs = await oneRequest();
    const stubbed = msgs.filter((m) => m.role === "tool" && typeof m.content === "string" && m.content.startsWith(PRUNED_PLACEHOLDER));
    expect(stubbed.length).toBeGreaterThan(0);
    // 路径来源改成**生产实际写出的那个目录**：旧写法从打桩文本里正则抠路径，文案一改就抠不到，
    // 而这一格要证的从来是"真落盘"，不是"文案里带不带路径"。
    const atDir = join(dir, "prune-attachments");
    const raws: string[] = [];
    for (const n of (await readdir(atDir)).sort()) raws.push(await readFile(join(atDir, n), "utf8"));
    expect(raws.length).toBe(stubbed.length); // 每条被裁的都有底，不多写也不漏写
    expect(raws.sort()).toEqual([largeOutput("F"), largeOutput("G")].sort()); // 逐字等于被裁原文
  });

  it("③重复装配不产生第二份、也不覆写（每轮都跑 assemble，幂等是硬要求）", async () => {
    await seed();
    await oneRequest();
    const first = await readdir(join(dir, "prune-attachments"));
    await oneRequest();
    await oneRequest();
    const after = await readdir(join(dir, "prune-attachments"));
    expect(after.sort()).toEqual(first.sort());
  });

  it("reuses earlier pruning across provider instances while new results wait for a batch", async () => {
    await seed();
    const first = await oneRequest(true);
    const atDir = join(dir, "prune-attachments");
    expect(await readdir(atDir)).toHaveLength(2);

    await append(round(5, "J"));
    const deferred = await oneRequest(true);
    const previous = serializeLayer(first);
    expect(prefixChurn(previous, serializeLayer(deferred))).toMatchObject({
      pureAppend: true, stableChars: previous.length, rewroteChars: 0,
    });
    expect(deferred.find((message) => message.tool_call_id === "H")?.content).toBe(largeOutput("H"));
    expect(await readdir(atDir)).toHaveLength(2);

    await append(round(6, "K"));
    const batched = await oneRequest(true);
    expect(batched.find((message) => message.tool_call_id === "H")?.content).toContain(PRUNED_PLACEHOLDER);
    expect(batched.find((message) => message.tool_call_id === "I")?.content).toContain(PRUNED_PLACEHOLDER);
    expect(await readdir(atDir)).toHaveLength(4);
  });

  it("defers a new cut on a measured warm prefix and applies it after a cache miss", async () => {
    await seed();
    const policy = { requireCacheHit: true };
    await oneRequest(policy);
    await append([...round(5, "J"), {
      type: "usage", model: "deepseek-v4-pro", inputTokens: 92_000, outputTokens: 0, cacheReadInputTokens: 65_000,
    }]);
    const warm = await oneRequest(policy);
    expect(warm.find((message) => message.tool_call_id === "H")?.content).toBe(largeOutput("H"));

    await append([{
      type: "usage", model: "deepseek-v4-pro", inputTokens: 92_000, outputTokens: 0, cacheReadInputTokens: 0,
    }]);
    const cold = await oneRequest(policy);
    expect(cold.find((message) => message.tool_call_id === "H")?.content?.startsWith(PRUNED_PLACEHOLDER)).toBe(true);
  });
});
