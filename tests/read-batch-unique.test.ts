import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { read_file, readBatchConcurrent } from "../src/tools/read_file";
import type { ToolContext } from "../src/tools";

let ws = "";
afterEach(async () => {
  if (ws !== "") await rm(ws, { recursive: true, force: true });
  ws = "";
});

async function newCtx(): Promise<ToolContext> {
  ws = await mkdtemp(join(tmpdir(), "read-batch-unique-"));
  return { workspace: ws };
}

describe("read_file 批读完全相同路径去重", () => {
  it("并发内核只读每个完全相同的字符串一次，并保持每个入参下标的契约", async () => {
    const paths = ["a", "a", "b", "a", "b", "c", "c"];
    const calls: string[] = [];
    let active = 0;
    let maxActive = 0;
    const out = await readBatchConcurrent(paths, async (rel) => {
      calls.push(rel);
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      if (rel === "b") throw new Error("boom");
      return "T:" + rel;
    }, 2);

    expect([...calls].sort()).toEqual(["a", "b", "c"]);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(out.map((item) => item.rel)).toEqual(paths);
    expect(out[0]).toMatchObject({ text: "T:a", ok: true });
    expect(out[1]).toMatchObject({ text: "T:a", ok: true });
    expect(out[2]).toMatchObject({ ok: false });
    expect(out[4]).toMatchObject({ ok: false, text: out[2]!.text });
    expect(out[5]).toMatchObject({ text: "T:c", ok: true });
    expect(out[6]).toMatchObject({ text: "T:c", ok: true });
  });

  it("按首次出现顺序交付，重复项只产生一行跳过说明", async () => {
    const ctx = await newCtx();
    await writeFile(join(ws, "a.txt"), "AAA\n", "utf8");
    await writeFile(join(ws, "b.txt"), "BBB\n", "utf8");
    await writeFile(join(ws, "c.txt"), "CCC\n", "utf8");

    const res = await read_file.run({ paths: ["a.txt", "b.txt", "a.txt", "c.txt", "b.txt"] }, ctx);

    expect(res.ok).toBe(true);
    expect(res.output).toBe(
      "--- a.txt ---\nAAA\n" +
      "--- b.txt ---\nBBB\n" +
      "--- c.txt ---\nCCC\n" +
      "[同批 paths 跳过 2 份完全相同的重复请求（内容以首次出现项为准）]",
    );
  });

  it("重复项不占 50KB 交付额，两份唯一大文件仍都完整交付", async () => {
    const ctx = await newCtx();
    const rows = (tag: string) => Array.from(
      { length: 650 },
      (_, i) => tag + "-" + String(i).padStart(6, "0") + "-" + "x".repeat(24),
    ).join("\n");
    await writeFile(join(ws, "first.txt"), rows("first"), "utf8");
    await writeFile(join(ws, "second.txt"), rows("second"), "utf8");

    const res = await read_file.run({ paths: ["first.txt", "first.txt", "second.txt"] }, ctx);

    expect(res.ok).toBe(true);
    expect(res.output).toContain("--- first.txt ---\nfirst-000000-");
    expect(res.output).toContain("first-000649-");
    expect(res.output).toContain("--- second.txt ---\nsecond-000000-");
    expect(res.output).toContain("second-000649-");
    expect(res.output).not.toContain("本次没有交付");
    expect(res.output.match(/\[同批 paths 跳过 1 份完全相同的重复请求/g)).toHaveLength(1);
  });

  it("完全相同的未找到路径只报一次失败，重复失败仍保持失败语义", async () => {
    const ctx = await newCtx();

    const res = await read_file.run({ paths: ["missing.txt", "missing.txt"] }, ctx);

    expect(res.ok).toBe(false);
    expect(res.output.match(/--- missing\.txt ---/g)).toHaveLength(1);
    expect(res.output.match(/\[读取失败\]/g)).toHaveLength(1);
    expect(res.output).toContain("跳过 1 份完全相同的重复请求");
  });

  it("不做路径归一化，只按完全相同的字符串去重", async () => {
    const ctx = await newCtx();
    await writeFile(join(ws, "same.txt"), "SAME\n", "utf8");

    const res = await read_file.run({ paths: ["same.txt", "./same.txt"] }, ctx);

    expect(res.ok).toBe(true);
    expect(res.output).toContain("--- same.txt ---\nSAME");
    expect(res.output).toContain("--- ./same.txt ---\nSAME");
    expect(res.output).not.toContain("重复请求");
  });

  it("失败不跨批缓存：下一批会独立重试并读到新建文件", async () => {
    const ctx = await newCtx();
    const first = await read_file.run({ paths: ["later.txt", "later.txt"] }, ctx);
    expect(first.ok).toBe(false);

    await writeFile(join(ws, "later.txt"), "ARRIVED\n", "utf8");
    const second = await read_file.run({ paths: ["later.txt", "later.txt"] }, ctx);

    expect(second.ok).toBe(true);
    expect(second.output).toContain("--- later.txt ---\nARRIVED");
    expect(second.output).toContain("跳过 1 份完全相同的重复请求");
  });

  it("内容不跨批缓存：同一 paths 在写后重读会拿到新内容", async () => {
    const ctx = await newCtx();
    await writeFile(join(ws, "mutable.txt"), "BEFORE\n", "utf8");
    const first = await read_file.run({ paths: ["mutable.txt", "mutable.txt"] }, ctx);
    expect(first.output).toContain("BEFORE");

    await writeFile(join(ws, "mutable.txt"), "AFTER\n", "utf8");
    const second = await read_file.run({ paths: ["mutable.txt", "mutable.txt"] }, ctx);

    expect(second.output).toContain("AFTER");
    expect(second.output).not.toContain("BEFORE");
  });

  it("无重复输入的原输出逐字不变", async () => {
    const ctx = await newCtx();
    await writeFile(join(ws, "a.txt"), "AAA\n", "utf8");
    await writeFile(join(ws, "b.txt"), "BBB\n", "utf8");

    const res = await read_file.run({ paths: ["a.txt", "b.txt"] }, ctx);

    expect(res.output).toBe("--- a.txt ---\nAAA\n--- b.txt ---\nBBB");
  });
});
