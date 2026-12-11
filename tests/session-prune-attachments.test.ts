// 生产入口证明：会话型 provider 每轮组装时真的把被裁原文落到 <日志同级>/prune-attachments，
// 且模型看到的那句尾注与「附件在不在工作区里」这个事实**一致**（#33：原先无条件说「存附件 <绝对路径>，
// 需要时 read_file 取回」，而那七个工具第一句就拒绝对路径 ⇒ 空话）。
// 这里跑的是 createSessionProvider 的真实 assemble() 路径——只测 computePrune 纯函数
// 不足以证明这条：那正是本仓反复点名的「两头断」。
import { readdirSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEventLog, type AgentEvent } from "../src/events";
import { createSessionProvider } from "../src/agent/session-provider";
import { attachmentPathFor, PRUNED_PLACEHOLDER } from "../src/agent/prune";
import { read_file } from "../src/tools/read_file";
import { prefixChurn, serializeLayer } from "../src/agent/prefix-churn";
import type { GlmMessage } from "../src/providers/glm";

vi.mock("../src/agent/memory/inject", async () =>
  (await import("./helpers/memory-inject-mock")).memoryInjectMock({ project: null, global: null }));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, readdirSync: vi.fn(fs.readdirSync) };
});

vi.mock("node:fs/promises", async (original) => {
  const fs = await original<typeof import("node:fs/promises")>();
  return { ...fs, readdir: vi.fn(fs.readdir) };
});

const KB = 1024;
let dir = "";
let logPath = "";

function round(n: number, ch: string): AgentEvent[] {
  return [
    { type: "user_message", content: "r" + String(n) },
    { type: "tool_call", id: ch, name: "read_file", args: { path: ch + ".ts" } },
    { type: "tool_result", callId: ch, ok: true, output: ch.repeat(120 * KB) },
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

function requestReader(pruneBatching: boolean | { requireCacheHit: boolean }, workspace: string): () => Promise<GlmMessage[]> {
  let captured: GlmMessage[] = [];
  const provider = createSessionProvider(logPath, {
    map: false,
    workspace,
    ...(pruneBatching ? { pruneBatching, ctxWindow: 1_000_000, model: "deepseek-v4-pro" } : {}),
    transport: async function* (messages) {
      captured = messages;
      yield { type: "assistant_message", content: "收到" };
    },
  });
  return async () => {
    captured = [];
    for await (const _ of provider.stream([])) { /* drain */ }
    return captured;
  };
}

async function oneRequest(pruneBatching: boolean | { requireCacheHit: boolean } = false, workspace = dir): Promise<GlmMessage[]> {
  return requestReader(pruneBatching, workspace)();
}

afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = "";
});

describe("prune 存盘回取的生产入口", () => {
  it("工作区内的附件提供真实相对路径，原文可取回", async () => {
    await seed();
    const msgs = await oneRequest();
    const stub = msgs.find((message) => message.tool_call_id === "F");
    expect(stub?.content).toContain(PRUNED_PLACEHOLDER);
    const relative = stub?.content?.match(/原文已存附件 (prune-attachments\/\S+\.txt)，/u)?.[1];
    expect(relative).toBeDefined();
    expect(await readFile(join(dir, relative!), "utf8")).toBe("F".repeat(120 * KB));
    const recovered = await read_file.run({ path: relative }, { workspace: dir, callId: "recover-prune" });
    expect(recovered.ok).toBe(true);
    expect(recovered.output).toContain("F".repeat(100));
  });

  it("工作区外的附件给出真实说明，不向模型提供路径", async () => {
    await seed();
    const msgs = await oneRequest(false, tmpdir() + "/different-workspace");
    const stubbed = msgs.filter((m) => m.role === "tool" && typeof m.content === "string" && m.content.startsWith(PRUNED_PLACEHOLDER));
    expect(stubbed.length).toBeGreaterThan(0);
    for (const m of stubbed) {
      expect(m.content).toContain("读不到");
      expect(m.content).toContain("由用户打开");
      expect(m.content).not.toMatch(/附件 \S/u); // 不递假地址
      expect(m.content).not.toContain("prune-attachments"); // 绝对路径一个字节都不进上下文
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
    expect(raws.sort()).toEqual(["F".repeat(120 * KB), "G".repeat(120 * KB)]); // 逐字等于被裁原文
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

  it("同一次调用的两份旧回执各自可取回，重开会话仍指向原文", async () => {
    dir = await mkdtemp(join(tmpdir(), "prune-multiple-results-"));
    logPath = join(dir, "events.jsonl");
    await append([
      ...round(1, "F"), { type: "tool_result", callId: "F", ok: true, output: "S".repeat(120 * KB) },
      ...round(2, "G"), ...round(3, "H"), ...round(4, "I"),
    ]);

    const messages = await oneRequest();
    const content = messages.find((m) => m.tool_call_id === "F")?.content ?? "";
    const paths = [...content.matchAll(/原文已存附件 (prune-attachments\/\S+\.txt)，/gu)].map((match) => match[1]!);
    expect(new Set(paths).size).toBe(2);
    expect(await Promise.all(paths.map((path) => readFile(join(dir, path), "utf8")))).toEqual([
      "F".repeat(120 * KB), "S".repeat(120 * KB),
    ]);
    expect(await oneRequest(true)).toEqual(messages);
  });

  it("resolves a directory of stored prune attachments once while preserving the model request", async () => {
    dir = await mkdtemp(join(tmpdir(), "prune-resolve-once-"));
    logPath = join(dir, "events.jsonl");
    const events: AgentEvent[] = [];
    for (let i = 0; i < 100; i++) {
      const callId = `configuration-${i}`;
      events.push(
        { type: "user_message", content: `检查配置 ${i}` },
        { type: "tool_call", id: callId, name: "read_file", args: { path: `${callId}.txt` } },
        { type: "tool_result", callId, ok: true, output: "example configuration line\n".repeat(150) },
      );
    }
    await append(events);
    const attachments = join(dir, "prune-attachments");
    await mkdir(attachments);
    await writeFile(join(attachments, "unrelated.txt"), "另一个会话的附件");
    const realAttachments = realpathSync.native(attachments);
    const resolve = vi.spyOn(realpathSync, "native");
    const scans = [vi.mocked(readdirSync), vi.mocked(readdir)];
    try {
      const attachmentResolutions = () => resolve.mock.calls.filter(([path]) => String(path).startsWith(attachments)).length;
      const attachmentScans = () => scans.reduce((total, scan) =>
        total + scan.mock.calls.filter(([path]) => path === attachments || path === realAttachments).length, 0);
      const first = await oneRequest();
      expect((await readdir(attachments)).length).toBeGreaterThan(50);
      expect(attachmentResolutions()).toBeLessThanOrEqual(2);
      resolve.mockClear();
      for (const scan of scans) scan.mockClear();
      const second = await oneRequest();
      expect(second).toEqual(first);
      expect(attachmentResolutions()).toBeLessThanOrEqual(2);
      expect(attachmentScans()).toBe(1);

      const lost = attachmentPathFor(attachments, "events", "configuration-0");
      await unlink(lost);
      expect(await oneRequest()).toEqual(first);
      expect(await readFile(lost, "utf8")).toBe("example configuration line\n".repeat(150));

      const request = requestReader(false, dir);
      await delay(10);
      expect(await request()).toEqual(first);
      const before = await stat(attachments, { bigint: true });
      for (const scan of scans) scan.mockClear();
      expect(await request()).toEqual(first);
      if (before.ctimeNs % 1_000_000n !== 0n && before.ctimeNs + 2_000_000n < BigInt(Date.now()) * 1_000_000n) {
        expect(attachmentScans()).toBe(0);
      }

      await rename(attachments, join(dir, "previous-attachments"));
      await mkdir(attachments);
      await mkdir(lost);
      const replaced = await request();
      expect(replaced.find((message) => message.tool_call_id === "configuration-0")?.content)
        .toBe("example configuration line\n".repeat(150));
      expect(replaced.find((message) => message.tool_call_id === "configuration-1")?.content).toContain(PRUNED_PLACEHOLDER);
    } finally {
      resolve.mockRestore();
    }
  });

  it.each([false, true])("keeps the original result when its attachment name is occupied by a directory (batching %s)", async (batching) => {
    await seed();
    const attachments = join(dir, "prune-attachments");
    await mkdir(attachmentPathFor(attachments, "events", "F"), { recursive: true });

    const messages = await oneRequest(batching);
    expect(messages.find((message) => message.tool_call_id === "F")?.content).toBe("F".repeat(120 * KB));
    expect(messages.find((message) => message.tool_call_id === "G")?.content).toContain(PRUNED_PLACEHOLDER);
    expect(await readFile(attachmentPathFor(attachments, "events", "G"), "utf8")).toBe("G".repeat(120 * KB));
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
    expect(deferred.find((message) => message.tool_call_id === "H")?.content).toBe("H".repeat(120 * KB));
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
    expect(warm.find((message) => message.tool_call_id === "H")?.content).toBe("H".repeat(120 * KB));

    await append([{
      type: "usage", model: "deepseek-v4-pro", inputTokens: 92_000, outputTokens: 0, cacheReadInputTokens: 0,
    }]);
    const cold = await oneRequest(policy);
    expect(cold.find((message) => message.tool_call_id === "H")?.content?.startsWith(PRUNED_PLACEHOLDER)).toBe(true);
  });
});
